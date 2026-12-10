async function recordEntry(client, sessionId, accountId, refSeq, entryType, amount) {
  const result = await client.query(
    `INSERT INTO ledger_entries (session_id, account_id, ref_seq, entry_type, amount)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING *`,
    [sessionId, accountId, refSeq, entryType, amount]
  );
  return result.rows[0];
}

async function getAccountLedger(client, sessionId, accountId) {
  const result = await client.query(
    `SELECT * FROM ledger_entries
     WHERE session_id = $1 AND account_id = $2
     ORDER BY id ASC`,
    [sessionId, accountId]
  );
  return result.rows;
}

module.exports = {
  recordEntry,
  getAccountLedger,
};
