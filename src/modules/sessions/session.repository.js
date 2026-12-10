
async function createSession(client, event) {
  const { session_id, config } = event;

  const result = await client.query(
    `INSERT INTO sessions (
      session_id, status, night_start, night_end,
      hold_capacity_per_hour, gap_timeout_ms
    )
    VALUES ($1, 'ACTIVE', $2, $3, $4, $5)
    RETURNING *`,
    [
      session_id,
      config.night_start,
      config.night_end,
      config.hold_capacity_per_hour,
      config.gap_timeout_ms,
    ]
  );

  return result.rows[0];
}

async function createAccounts(client, sessionId, accounts) {
  for (const account of accounts) {
    await client.query(
      `INSERT INTO accounts (
        session_id, account_id, customer_id,
        opening_balance, balance
      ) VALUES ($1, $2, $3, $4, $4)`,
      [
        sessionId,
        account.account_id,
        account.customer_id,
        account.balance,
      ]
    );
  }
}

async function createRuleset(client, sessionId, ruleset, compiledRules) {
  await client.query(
    `INSERT INTO rulesets (
      session_id, version, raw_rules, compiled_rules,
      is_active, compilation_success
    ) VALUES ($1, $2, $3, $4, TRUE, $5)`,
    [
      sessionId,
      ruleset.version,
      JSON.stringify(ruleset),
      compiledRules === null ? null : JSON.stringify(compiledRules),
      compiledRules !== null,
    ]
  );
}

async function findSession(sessionId) {
  const result = await require('../../config/database').query(
    'SELECT * FROM sessions WHERE session_id = $1',
    [sessionId]
  );

  return result.rows[0] || null;
}

module.exports = {
  createSession,
  createAccounts,
  createRuleset,
  findSession,
};
