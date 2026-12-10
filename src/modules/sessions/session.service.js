
const pool = require('../../config/database');
const sessionRepository = require('./session.repository');
const eventRepository = require('../events/event.repository');

const SESSION_START_ACK = {
  decision: 'ACK',
  reason_codes: ['NONE'],
  matched_rules: [],
  actions: [],
};

async function startSession(event) {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const existing = await sessionRepository.findSession(event.session_id);

    if (existing) {
      throw Object.assign(new Error('SESSION_ALREADY_EXISTS'), {
        code: 'SESSION_ALREADY_EXISTS',
      });
    }

    await sessionRepository.createSession(client, event);

    await sessionRepository.createAccounts(
      client,
      event.session_id,
      event.config.accounts
    );

    // Temporary: preserve the original ruleset.
    // The actual English compiler will replace this in the next stage.
    await sessionRepository.createRuleset(
      client,
      event.session_id,
      event.config.rules,
      null
    );

    await eventRepository.saveEvent(
      client,
      event,
      SESSION_START_ACK
    );

    await client.query(
      `UPDATE sessions
       SET last_processed_seq = $2
       WHERE session_id = $1`,
      [event.session_id, event.seq]
    );

    await client.query('COMMIT');

    return SESSION_START_ACK;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

module.exports = {
  startSession,
};
