
const pool = require('../../config/database');

async function createSession(client, session) {
  const query = `
    INSERT INTO sessions (
      session_id,
      status,
      night_start,
      night_end,
      hold_capacity_per_hour,
      gap_timeout_ms
    )
    VALUES ($1, 'ACTIVE', $2, $3, $4, $5)
    RETURNING *;
  `;

  const values = [
    session.session_id,
    session.night_start,
    session.night_end,
    session.hold_capacity_per_hour,
    session.gap_timeout_ms,
  ];

  const result = await client.query(query, values);
  return result.rows[0];
}

async function createAccounts(client, sessionId, accounts) {
  const query = `
    INSERT INTO accounts (
      session_id,
      account_id,
      customer_id,
      opening_balance,
      balance
    )
    VALUES ($1, $2, $3, $4, $4);
  `;

  for (const account of accounts) {
    await client.query(query, [
      sessionId,
      account.account_id,
      account.customer_id,
      account.balance,
    ]);
  }
}

async function findSession(sessionId) {
  const result = await pool.query(
    'SELECT * FROM sessions WHERE session_id = $1',
    [sessionId]
  );

  return result.rows[0] || null;
}

module.exports = {
  createSession,
  createAccounts,
  findSession,
};
