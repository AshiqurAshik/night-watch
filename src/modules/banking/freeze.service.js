async function freezeAccount(client, sessionId, accountId) {
  await client.query(
    `UPDATE accounts
     SET is_frozen = TRUE
     WHERE session_id = $1 AND account_id = $2`,
    [sessionId, accountId]
  );
}

async function unfreezeAccount(client, sessionId, accountId) {
  await client.query(
    `UPDATE accounts
     SET is_frozen = FALSE
     WHERE session_id = $1 AND account_id = $2`,
    [sessionId, accountId]
  );
}

module.exports = {
  freezeAccount,
  unfreezeAccount,
};
