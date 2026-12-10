const pool = require('../../config/database');
const sessionRepository = require('./session.repository');
const eventRepository = require('../events/event.repository');
const ruleCompiler = require('../rules/rule.compiler');
const { buildAckResponse } = require('../decisions/decision.response');
const { arePayloadsEqual } = require('../../utils/json');
const { payloadMismatch } = require('../../utils/errors');
const { ERROR_CODES } = require('../../utils/constants');
const { withSessionLock } = require('../../utils/sessionLock');

async function resolveDuplicateSessionStart(event) {
  const client = await pool.connect();
  try {
    const existingEvent = await eventRepository.findEvent(client, event.session_id, event.seq);
    if (existingEvent && arePayloadsEqual(existingEvent.payload, event)) {
      return {
        status: existingEvent.http_status || 200,
        body: existingEvent.response || buildAckResponse(),
      };
    }
    throw payloadMismatch(event.session_id, event.seq);
  } finally {
    client.release();
  }
}

async function startSession(event) {
  return withSessionLock(event.session_id, async () => {
    const client = await pool.connect();
    let transactionStarted = false;

    try {
      await client.query('BEGIN');
      transactionStarted = true;

      const existing = await sessionRepository.findSession(client, event.session_id, true);

      if (existing) {
        const existingEvent = await eventRepository.findEvent(client, event.session_id, event.seq);
        if (existingEvent && arePayloadsEqual(existingEvent.payload, event)) {
          await client.query('COMMIT');
          transactionStarted = false;
          return {
            status: existingEvent.http_status || 200,
            body: existingEvent.response || buildAckResponse(),
          };
        }
        throw payloadMismatch(event.session_id, event.seq);
      }

      await sessionRepository.createSession(client, event);

      await sessionRepository.createAccounts(
        client,
        event.session_id,
        event.config.accounts
      );

      const compileResult = ruleCompiler.compileRuleset(event.config.rules);

      if (!compileResult.success) {
        await sessionRepository.createRuleset(
          client,
          event.session_id,
          event.config.rules,
          null,
          false,
          false
        );

        const errorBody = {
          error: ERROR_CODES.COMPILATION_FAILED,
        };

        await eventRepository.saveEvent(client, event, errorBody, 422, 'PROCESSED');
        await client.query('COMMIT');
        transactionStarted = false;

        return {
          status: 422,
          body: errorBody,
        };
      }

      const ackResponse = buildAckResponse();

      await sessionRepository.createRuleset(
        client,
        event.session_id,
        event.config.rules,
        compileResult.compiledRules,
        true,
        true
      );

      await eventRepository.saveEvent(client, event, ackResponse, 200, 'PROCESSED');

      await client.query('COMMIT');
      transactionStarted = false;

      return {
        status: 200,
        body: ackResponse,
      };
    } catch (error) {
      if (transactionStarted) {
        await client.query('ROLLBACK');
        transactionStarted = false;
      }

      if (error.code === '23505') {
        return resolveDuplicateSessionStart(event);
      }

      throw error;
    } finally {
      client.release();
    }
  });
}

module.exports = {
  startSession,
};
