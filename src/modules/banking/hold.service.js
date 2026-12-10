const balanceService = require('./balance.service');
const ledgerService = require('./ledger.service');

async function countHoldsInHour(client, sessionId, eventTs) {
  const result = await client.query(
    `SELECT COUNT(*)::int AS cnt
     FROM holds h
     JOIN events e ON e.session_id = h.session_id AND e.seq = h.ref_seq
     WHERE h.session_id = $1
       AND e.event_ts >= ($2::timestamptz - INTERVAL '1 hour')
       AND e.event_ts <= $2::timestamptz`,
    [sessionId, eventTs]
  );
  return result.rows[0] ? Number(result.rows[0].cnt) : 0;
}

async function createHold(client, sessionId, refSeq, accountId, amount, eventTs) {
  await client.query(
    `INSERT INTO holds (session_id, ref_seq, account_id, amount, status, created_at)
     VALUES ($1, $2, $3, $4, 'OPEN', $5)`,
    [sessionId, refSeq, accountId, amount, eventTs]
  );
}

async function resolveHold(client, sessionId, refSeq, verdict, resolvedTs) {
  const holdResult = await client.query(
    `SELECT * FROM holds
     WHERE session_id = $1 AND ref_seq = $2
     FOR UPDATE`,
    [sessionId, refSeq]
  );

  const hold = holdResult.rows[0];
  if (!hold || hold.status !== 'OPEN') {
    return null;
  }

  const nextStatus = verdict === 'FRAUD' ? 'CONFIRMED_FRAUD' : 'RELEASED';
  await client.query(
    `UPDATE holds
     SET status = $3, resolved_at = $4
     WHERE session_id = $1 AND ref_seq = $2`,
    [sessionId, refSeq, nextStatus, resolvedTs]
  );

  if (verdict === 'LEGIT') {
    await balanceService.creditAccount(
      client,
      sessionId,
      hold.account_id,
      Number(hold.amount),
      refSeq,
      'HOLD_RELEASE'
    );
  } else if (verdict === 'FRAUD') {
    await ledgerService.recordEntry(
      client,
      sessionId,
      hold.account_id,
      refSeq,
      'HOLD_FORFEIT',
      Number(hold.amount)
    );

    const refEvent = await client.query(
      `SELECT payload FROM events WHERE session_id = $1 AND seq = $2`,
      [sessionId, refSeq]
    );
    const counterparty = refEvent.rows[0] && refEvent.rows[0].payload && refEvent.rows[0].payload.counterparty;
    if (counterparty && counterparty.account_id) {
      await client.query(
        `INSERT INTO fraudulent_payees (session_id, payee_account_id, confirmed_at)
         VALUES ($1, $2, $3)
         ON CONFLICT (session_id, payee_account_id) DO NOTHING`,
        [sessionId, counterparty.account_id, resolvedTs]
      );
    }
  }

  return hold;
}

module.exports = {
  countHoldsInHour,
  createHold,
  resolveHold,
};
