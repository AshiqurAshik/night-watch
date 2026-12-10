const { DECISIONS, EVENT_TYPES } = require('../../utils/constants');
const balanceService = require('./balance.service');
const ledgerService = require('./ledger.service');

async function countHoldsInDhakaHour(client, sessionId, eventTs) {
  const result = await client.query(
    `SELECT COUNT(*)::int AS cnt
     FROM holds h
     JOIN events e ON e.session_id = h.session_id AND e.seq = h.ref_seq
     WHERE h.session_id = $1
       AND date_trunc('hour', e.event_ts AT TIME ZONE 'Asia/Dhaka') =
           date_trunc('hour', $2::timestamptz AT TIME ZONE 'Asia/Dhaka')`,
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

async function resolveHold(client, sessionId, refSeq, verdict, resolvedTs, currentSeq = Infinity) {
  if (!Number.isInteger(refSeq) || refSeq < 1 || refSeq >= currentSeq) {
    return null;
  }

  const refResult = await client.query(
    `SELECT seq, event_type, payload, processing_status, http_status, response
     FROM events
     WHERE session_id = $1 AND seq = $2`,
    [sessionId, refSeq]
  );

  const refEvent = refResult.rows[0];
  if (
    !refEvent ||
    refEvent.processing_status !== 'PROCESSED' ||
    (refEvent.http_status !== null && refEvent.http_status !== undefined && refEvent.http_status !== 200)
  ) {
    return null;
  }

  const refPayload = refEvent.payload || {};

  // Whenever a FRAUD verdict refers to a TRANSFER, mark its counterparty as confirmed fraud,
  // regardless of whether that transfer was held or how it was decided.
  if (
    verdict === 'FRAUD' &&
    refPayload.type === EVENT_TYPES.TRANSFER &&
    refPayload.counterparty &&
    refPayload.counterparty.account_id
  ) {
    await client.query(
      `INSERT INTO fraudulent_payees (session_id, payee_account_id, confirmed_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (session_id, payee_account_id) DO NOTHING`,
      [sessionId, refPayload.counterparty.account_id, resolvedTs]
    );
  }

  if (!refEvent.response || refEvent.response.decision !== DECISIONS.HOLD) {
    return null;
  }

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
    if (
      refPayload.type === EVENT_TYPES.TRANSFER &&
      refPayload.rail === 'INTERNAL' &&
      refPayload.counterparty &&
      refPayload.counterparty.account_id
    ) {
      const credited = await balanceService.creditAccount(
        client,
        sessionId,
        refPayload.counterparty.account_id,
        Number(hold.amount),
        refSeq,
        'INTERNAL_CREDIT'
      );
      if (credited === null) {
        await ledgerService.recordEntry(
          client,
          sessionId,
          hold.account_id,
          refSeq,
          'HOLD_CAPTURE',
          Number(hold.amount)
        );
      }
    } else {
      await ledgerService.recordEntry(
        client,
        sessionId,
        hold.account_id,
        refSeq,
        'HOLD_CAPTURE',
        Number(hold.amount)
      );
    }
  } else if (verdict === 'FRAUD') {
    await balanceService.creditAccount(
      client,
      sessionId,
      hold.account_id,
      Number(hold.amount),
      refSeq,
      'HOLD_RELEASE'
    );
  }

  return hold;
}

module.exports = {
  countHoldsInDhakaHour,
  createHold,
  resolveHold,
};
