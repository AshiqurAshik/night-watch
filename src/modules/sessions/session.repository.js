async function createSession(client, event) {
  const { session_id, config } = event;

  const result = await client.query(
    `INSERT INTO sessions (
      session_id,
      status,
      night_start,
      night_end,
      hold_capacity_per_hour,
      gap_timeout_ms,
      last_processed_seq
    )
    VALUES ($1, 'ACTIVE', $2, $3, $4, $5, 1)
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
        session_id,
        account_id,
        customer_id,
        opening_balance,
        balance
      )
      VALUES ($1, $2, $3, $4, $4)`,
      [
        sessionId,
        account.account_id,
        account.customer_id,
        account.balance,
      ]
    );
  }
}

async function deactivateRulesets(client, sessionId) {
  await client.query(
    `UPDATE rulesets
     SET is_active = FALSE
     WHERE session_id = $1 AND is_active = TRUE`,
    [sessionId]
  );
}

async function createRuleset(
  client,
  sessionId,
  ruleset,
  compiledRules = null,
  compilationSuccess = false,
  isActive = false
) {
  const serializedCompiled = compiledRules ? JSON.stringify(compiledRules) : null;

  if (compilationSuccess) {
    const result = await client.query(
      `INSERT INTO rulesets (
        session_id,
        version,
        raw_rules,
        compiled_rules,
        is_active,
        compilation_success
      )
      VALUES ($1, $2, $3, $4, $5, TRUE)
      ON CONFLICT (session_id, version) DO UPDATE SET
        raw_rules = EXCLUDED.raw_rules,
        compiled_rules = EXCLUDED.compiled_rules,
        is_active = EXCLUDED.is_active,
        compilation_success = TRUE
      RETURNING *`,
      [
        sessionId,
        ruleset.version,
        JSON.stringify(ruleset),
        serializedCompiled,
        Boolean(isActive),
      ]
    );
    return result.rows[0];
  }

  const result = await client.query(
    `INSERT INTO rulesets (
      session_id,
      version,
      raw_rules,
      compiled_rules,
      is_active,
      compilation_success
    )
    VALUES ($1, $2, $3, NULL, FALSE, FALSE)
    ON CONFLICT (session_id, version) DO NOTHING
    RETURNING *`,
    [
      sessionId,
      ruleset.version,
      JSON.stringify(ruleset),
    ]
  );

  return result.rows[0] || null;
}

async function findActiveRuleset(client, sessionId) {
  const result = await client.query(
    `SELECT * FROM rulesets
     WHERE session_id = $1 AND is_active = TRUE
     ORDER BY id DESC
     LIMIT 1`,
    [sessionId]
  );

  return result.rows[0] || null;
}

async function findSession(client, sessionId, lock = false) {
  const lockClause = lock ? ' FOR UPDATE' : '';
  const result = await client.query(
    `SELECT * FROM sessions WHERE session_id = $1${lockClause}`,
    [sessionId]
  );

  return result.rows[0] || null;
}

async function updateLastProcessedSeq(client, sessionId, seq) {
  const result = await client.query(
    `UPDATE sessions
     SET last_processed_seq = $2
     WHERE session_id = $1
     RETURNING *`,
    [sessionId, seq]
  );

  return result.rows[0] || null;
}

async function endSession(client, sessionId) {
  const result = await client.query(
    `UPDATE sessions
     SET status = 'ENDED'
     WHERE session_id = $1
     RETURNING *`,
    [sessionId]
  );

  return result.rows[0] || null;
}

module.exports = {
  createSession,
  createAccounts,
  deactivateRulesets,
  createRuleset,
  findActiveRuleset,
  findSession,
  updateLastProcessedSeq,
  endSession,
};
