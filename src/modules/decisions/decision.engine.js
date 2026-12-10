const { DECISIONS, REASON_CODES, EVENT_TYPES } = require('../../utils/constants');
const { evaluateRuleset } = require('../rules/rule.evaluator');
const balanceService = require('../banking/balance.service');
const freezeService = require('../banking/freeze.service');
const holdService = require('../banking/hold.service');
const { buildDecisionResponse } = require('./decision.response');

const OUTGOING_EVENTS = new Set([
  EVENT_TYPES.TRANSFER,
  EVENT_TYPES.MFS_CASHOUT,
  EVENT_TYPES.CARD_TXN,
  EVENT_TYPES.BILL_PAY,
]);

const INCOMING_EVENTS = new Set([
  EVENT_TYPES.REMITTANCE_IN,
  EVENT_TYPES.SALARY_CREDIT,
]);

async function loadFraudulentPayees(client, sessionId) {
  const result = await client.query(
    `SELECT payee_account_id FROM fraudulent_payees WHERE session_id = $1`,
    [sessionId]
  );
  return new Set(result.rows.map((r) => r.payee_account_id));
}

async function loadHistoryEvents(client, sessionId, beforeSeq) {
  const result = await client.query(
    `SELECT payload, response
     FROM events
     WHERE session_id = $1
       AND seq < $2
       AND processing_status = 'PROCESSED'
       AND (http_status IS NULL OR http_status = 200)
     ORDER BY seq ASC`,
    [sessionId, beforeSeq]
  );

  return result.rows.map((row) => ({
    ...row.payload,
    decision: row.response ? row.response.decision : undefined,
  }));
}

async function evaluateMonetaryEvent(client, session, event, compiledRules) {
  const isIncoming = INCOMING_EVENTS.has(event.type);
  const isInternalTransfer =
    event.type === EVENT_TYPES.TRANSFER &&
    event.rail === 'INTERNAL' &&
    event.counterparty &&
    event.counterparty.account_id;

  // Lock source (and receiver for INTERNAL transfers) in deterministic order to avoid deadlocks
  if (isInternalTransfer && event.counterparty.account_id !== event.account_id) {
    const idsToLock = [event.account_id, event.counterparty.account_id].sort();
    for (const id of idsToLock) {
      await balanceService.findAccount(client, session.session_id, id, true);
    }
  }

  const account = await balanceService.findAccount(client, session.session_id, event.account_id, true);
  if (!account) {
    return null;
  }

  // Step 1: Always credit money-in events (even when frozen); skip rule evaluation
  if (isIncoming) {
    const balanceAfter = await balanceService.creditAccount(
      client,
      session.session_id,
      account.account_id,
      event.amount,
      event.seq,
      'CREDIT'
    );

    return buildDecisionResponse({
      decision: DECISIONS.APPROVE,
      reason_codes: [REASON_CODES.NONE],
      matched_rules: [],
      actions: [],
      balance_after: balanceAfter,
      explanation: `APPROVE credit of ${event.amount} to ${account.account_id} (${event.type}); balance_after=${balanceAfter}.`,
    });
  }

  // Step 2: Check whether the source account is frozen
  if (account.is_frozen) {
    return buildDecisionResponse({
      decision: DECISIONS.DECLINE,
      reason_codes: [REASON_CODES.ACCOUNT_FROZEN],
      matched_rules: [],
      actions: [],
      balance_after: account.balance,
      explanation: `DECLINE because account ${account.account_id} is frozen (${REASON_CODES.ACCOUNT_FROZEN}).`,
    });
  }

  // Step 3: Check available funds
  if (event.amount > account.balance) {
    return buildDecisionResponse({
      decision: DECISIONS.DECLINE,
      reason_codes: [REASON_CODES.INSUFFICIENT_FUNDS],
      matched_rules: [],
      actions: [],
      balance_after: account.balance,
      explanation: `DECLINE because available balance ${account.balance} is less than ${event.amount} (${REASON_CODES.INSUFFICIENT_FUNDS}).`,
    });
  }

  // Step 4: Evaluate the active ruleset
  const historyEvents = await loadHistoryEvents(client, session.session_id, event.seq);
  const fraudulentPayees = await loadFraudulentPayees(client, session.session_id);

  const ruleResult = evaluateRuleset(compiledRules, {
    event,
    historyEvents,
    account,
    session,
    fraudulentPayees,
  });

  let finalDecision = ruleResult.decision;
  let finalReasonCodes = [...ruleResult.reason_codes];
  const finalMatchedRules = [...ruleResult.matched_rules];
  let finalActions = [...ruleResult.actions];
  let finalExplanation = ruleResult.explanation;
  let balanceAfter = account.balance;

  // Step 5: Enforce Dhaka clock-hour HOLD capacity
  if (finalDecision === DECISIONS.HOLD) {
    const holdsInHour = await holdService.countHoldsInDhakaHour(
      client,
      session.session_id,
      event.ts
    );

    if (holdsInHour >= session.hold_capacity_per_hour) {
      finalDecision = DECISIONS.APPROVE;
      finalReasonCodes = [REASON_CODES.HOLD_CAPACITY_EXCEEDED];
      finalActions = [];
      finalExplanation = `APPROVE due to ${REASON_CODES.HOLD_CAPACITY_EXCEEDED} (Dhaka hour capacity ${session.hold_capacity_per_hour} exhausted); matched_rules=${finalMatchedRules.join(',') || 'none'}.`;
    }
  }

  // Step 6: Apply any required freeze (only when final decision is DECLINE and freeze: true matched)
  if (finalDecision === DECISIONS.DECLINE && finalActions.includes('FREEZE')) {
    await freezeService.freezeAccount(client, session.session_id, account.account_id);
    finalActions = ['FREEZE'];
  } else {
    finalActions = [];
  }

  // Step 7: Apply money effect and set balance_after
  if (finalDecision === DECISIONS.HOLD) {
    balanceAfter = await balanceService.debitAccount(
      client,
      session.session_id,
      account.account_id,
      event.amount,
      event.seq,
      'HOLD'
    );
    await holdService.createHold(
      client,
      session.session_id,
      event.seq,
      account.account_id,
      event.amount,
      event.ts
    );
  } else if (finalDecision === DECISIONS.APPROVE) {
    balanceAfter = await balanceService.debitAccount(
      client,
      session.session_id,
      account.account_id,
      event.amount,
      event.seq,
      'DEBIT'
    );

    if (isInternalTransfer) {
      const receiver = await balanceService.findAccount(
        client,
        session.session_id,
        event.counterparty.account_id,
        true
      );
      if (receiver) {
        await balanceService.creditAccount(
          client,
          session.session_id,
          receiver.account_id,
          event.amount,
          event.seq,
          'INTERNAL_CREDIT'
        );
        if (receiver.account_id === account.account_id) {
          balanceAfter = Number((balanceAfter + Number(event.amount)).toFixed(2));
        }
      }
    }
  }

  return buildDecisionResponse({
    decision: finalDecision,
    reason_codes: finalReasonCodes,
    matched_rules: finalMatchedRules,
    actions: finalActions,
    balance_after: balanceAfter,
    facts: ruleResult.facts,
    explanation: finalExplanation,
  });
}

module.exports = {
  evaluateMonetaryEvent,
  OUTGOING_EVENTS,
  INCOMING_EVENTS,
};
