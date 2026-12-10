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
  const account = await balanceService.findAccount(client, session.session_id, event.account_id, true);
  if (!account) {
    return null;
  }

  const isOutgoing = OUTGOING_EVENTS.has(event.type);
  const isIncoming = INCOMING_EVENTS.has(event.type);

  if (account.is_frozen && isOutgoing) {
    return buildDecisionResponse({
      decision: DECISIONS.DECLINE,
      reason_codes: [REASON_CODES.ACCOUNT_FROZEN],
      matched_rules: [],
      actions: [],
      balance_after: account.balance,
      facts: {},
      explanation: `DECLINE because account ${account.account_id} is frozen.`,
    });
  }

  if (isOutgoing && event.amount > account.balance) {
    return buildDecisionResponse({
      decision: DECISIONS.DECLINE,
      reason_codes: [REASON_CODES.INSUFFICIENT_FUNDS],
      matched_rules: [],
      actions: [],
      balance_after: account.balance,
      facts: {},
      explanation: `DECLINE because available balance ${account.balance} is less than ${event.amount}.`,
    });
  }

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
  let finalReasonCodes = ruleResult.reason_codes;
  let finalMatchedRules = ruleResult.matched_rules;
  let finalActions = ruleResult.actions;
  let finalExplanation = ruleResult.explanation;
  let balanceAfter = account.balance;

  for (const action of finalActions) {
    if (action === 'FREEZE_ACCOUNT') {
      await freezeService.freezeAccount(client, session.session_id, account.account_id);
    } else if (action === 'UNFREEZE_ACCOUNT') {
      await freezeService.unfreezeAccount(client, session.session_id, account.account_id);
    }
  }

  if (finalDecision === DECISIONS.HOLD && isOutgoing) {
    const holdsInHour = await holdService.countHoldsInHour(client, session.session_id, event.ts);
    if (holdsInHour >= session.hold_capacity_per_hour) {
      finalDecision = DECISIONS.DECLINE;
      finalReasonCodes = [REASON_CODES.HOLD_CAPACITY_EXCEEDED];
      finalExplanation = `DECLINE due to ${REASON_CODES.HOLD_CAPACITY_EXCEEDED} (capacity ${session.hold_capacity_per_hour}/hour).`;
    } else {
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
    }
  } else if (finalDecision === DECISIONS.APPROVE) {
    if (isOutgoing) {
      balanceAfter = await balanceService.debitAccount(
        client,
        session.session_id,
        account.account_id,
        event.amount,
        event.seq,
        'DEBIT'
      );
    } else if (isIncoming) {
      balanceAfter = await balanceService.creditAccount(
        client,
        session.session_id,
        account.account_id,
        event.amount,
        event.seq,
        'CREDIT'
      );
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
