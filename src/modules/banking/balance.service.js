const ledgerService = require('./ledger.service');

async function findAccount(client, sessionId, accountId, lock = false) {
  const lockClause = lock ? ' FOR UPDATE' : '';
  const result = await client.query(
    `SELECT session_id, account_id, customer_id, opening_balance, balance, is_frozen
     FROM accounts
     WHERE session_id = $1 AND account_id = $2${lockClause}`,
    [sessionId, accountId]
  );

  if (!result.rows[0]) {
    return null;
  }

  const row = result.rows[0];
  return {
    ...row,
    opening_balance: Number(row.opening_balance),
    balance: Number(row.balance),
  };
}

async function updateBalance(client, sessionId, accountId, newBalance) {
  const result = await client.query(
    `UPDATE accounts
     SET balance = $3
     WHERE session_id = $1 AND account_id = $2
     RETURNING balance`,
    [sessionId, accountId, newBalance]
  );

  return result.rows[0] ? Number(result.rows[0].balance) : null;
}

async function debitAccount(client, sessionId, accountId, amount, refSeq, entryType = 'DEBIT') {
  const account = await findAccount(client, sessionId, accountId, true);
  if (!account) return null;

  const nextBalance = Number((account.balance - Number(amount)).toFixed(2));
  await updateBalance(client, sessionId, accountId, nextBalance);
  await ledgerService.recordEntry(client, sessionId, accountId, refSeq, entryType, amount);
  return nextBalance;
}

async function creditAccount(client, sessionId, accountId, amount, refSeq, entryType = 'CREDIT') {
  const account = await findAccount(client, sessionId, accountId, true);
  if (!account) return null;

  const nextBalance = Number((account.balance + Number(amount)).toFixed(2));
  await updateBalance(client, sessionId, accountId, nextBalance);
  await ledgerService.recordEntry(client, sessionId, accountId, refSeq, entryType, amount);
  return nextBalance;
}

module.exports = {
  findAccount,
  updateBalance,
  debitAccount,
  creditAccount,
};
