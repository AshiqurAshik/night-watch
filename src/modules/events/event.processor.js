const { EVENT_TYPES, ERROR_CODES } = require('../../utils/constants');
const sessionRepository = require('../sessions/session.repository');
const eventRepository = require('./event.repository');
const ruleCompiler = require('../rules/rule.compiler');
const decisionEngine = require('../decisions/decision.engine');
const { buildAckResponse } = require('../decisions/decision.response');
const holdService = require('../banking/hold.service');
const { unknownAccount } = require('../../utils/errors');

const MONETARY_EVENTS = new Set([
  ...decisionEngine.OUTGOING_EVENTS,
  ...decisionEngine.INCOMING_EVENTS,
]);

async function processSingleEvent(client, session, event, { alreadyPending = false } = {}) {
  let httpStatus = 200;
  let response = buildAckResponse();

  if (event.type === EVENT_TYPES.SESSION_END) {
    await sessionRepository.endSession(client, session.session_id);
    session.status = 'ENDED';
  } else if (event.type === EVENT_TYPES.RULES_UPDATE) {
    const compileResult = ruleCompiler.compileRuleset(event.rules);

    if (compileResult.success) {
      await sessionRepository.deactivateRulesets(client, session.session_id);
      await sessionRepository.createRuleset(
        client,
        session.session_id,
        event.rules,
        compileResult.compiledRules,
        true,
        true
      );
    } else {
      await sessionRepository.createRuleset(
        client,
        session.session_id,
        event.rules,
        null,
        false,
        false
      );
      httpStatus = 422;
      response = {
        error: ERROR_CODES.COMPILATION_FAILED,
        message: `Ruleset compilation failed: ${compileResult.errors.join('; ')}`,
        errors: compileResult.errors,
      };
    }
  } else if (event.type === EVENT_TYPES.ANALYST_VERDICT) {
    await holdService.resolveHold(
      client,
      session.session_id,
      event.ref_seq,
      event.verdict,
      event.ts
    );
  } else if (MONETARY_EVENTS.has(event.type)) {
    const activeRuleset = await sessionRepository.findActiveRuleset(client, session.session_id);
    const compiledRules = activeRuleset ? activeRuleset.compiled_rules : null;
    const evaluated = await decisionEngine.evaluateMonetaryEvent(
      client,
      session,
      event,
      compiledRules
    );
    if (!evaluated) {
      throw unknownAccount(event.account_id);
    }
    response = evaluated;
  }

  if (alreadyPending) {
    await eventRepository.markEventProcessed(
      client,
      session.session_id,
      event.seq,
      response,
      httpStatus
    );
  } else {
    await eventRepository.saveEvent(
      client,
      event,
      response,
      httpStatus,
      'PROCESSED'
    );
  }

  await sessionRepository.updateLastProcessedSeq(client, session.session_id, event.seq);
  session.last_processed_seq = event.seq;

  return {
    status: httpStatus,
    body: response,
  };
}

module.exports = {
  processSingleEvent,
};
