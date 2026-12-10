const { createMockDb } = require('../helpers/mockDb');
const balanceService = require('../../src/modules/banking/balance.service');
const freezeService = require('../../src/modules/banking/freeze.service');
const holdService = require('../../src/modules/banking/hold.service');
const ledgerService = require('../../src/modules/banking/ledger.service');

describe('Banking balance, freeze, hold, and ledger services', () => {
  let db;

  beforeEach(async () => {
    db = createMockDb();
    const client = await db.connect();
    await client.query('BEGIN');
    await client.query(
      "INSERT INTO sessions (session_id, status, night_start, night_end, hold_capacity_per_hour, gap_timeout_ms, last_processed_seq) VALUES ($1, 'ACTIVE', $2, $3, $4, $5, 1)",
      [
        'S-BAL',
        '2026-12-10T22:30:00+06:00',
        '2026-12-11T04:00:00+06:00',
        5,
        1500,
      ]
    );
    await client.query(
      'INSERT INTO accounts (session_id, account_id, customer_id, opening_balance, balance) VALUES ($1, $2, $3, $4, $4)',
      ['S-BAL', 'A-1', 'C-1', 50000]
    );
    await client.query(
      'INSERT INTO accounts (session_id, account_id, customer_id, opening_balance, balance) VALUES ($1, $2, $3, $4, $4)',
      ['S-BAL', 'A-2', 'C-2', 20000]
    );
    await client.query(
      'INSERT INTO events (session_id, seq, event_type, event_ts, received_at, payload, processing_status, http_status, response) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [
        'S-BAL',
        2,
        'TRANSFER',
        '2026-12-10T23:10:00+06:00',
        '2026-12-10T23:10:01+06:00',
        JSON.stringify({
          type: 'TRANSFER',
          rail: 'INTERNAL',
          account_id: 'A-1',
          counterparty: { account_id: 'A-2' },
        }),
        'PROCESSED',
        200,
        JSON.stringify({ decision: 'HOLD' }),
      ]
    );
    await client.query(
      'INSERT INTO events (session_id, seq, event_type, event_ts, received_at, payload, processing_status, http_status, response) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [
        'S-BAL',
        3,
        'TRANSFER',
        '2026-12-10T23:45:00+06:00',
        '2026-12-10T23:45:01+06:00',
        JSON.stringify({
          type: 'TRANSFER',
          rail: 'NPSB',
          account_id: 'A-1',
          counterparty: { account_id: 'X-FRAUD' },
        }),
        'PROCESSED',
        200,
        JSON.stringify({ decision: 'HOLD' }),
      ]
    );
    await client.query('COMMIT');
    client.release();
  });

  test('debits, credits, freezes, and records ledger entries cleanly', async () => {
    const client = await db.connect();
    await client.query('BEGIN');

    const afterDebit = await balanceService.debitAccount(client, 'S-BAL', 'A-1', 12000, 2, 'DEBIT');
    expect(afterDebit).toBe(38000);

    const afterCredit = await balanceService.creditAccount(client, 'S-BAL', 'A-1', 2000, 3, 'CREDIT');
    expect(afterCredit).toBe(40000);

    await freezeService.freezeAccount(client, 'S-BAL', 'A-1');
    let acc = await balanceService.findAccount(client, 'S-BAL', 'A-1');
    expect(acc.is_frozen).toBe(true);

    await freezeService.unfreezeAccount(client, 'S-BAL', 'A-1');
    acc = await balanceService.findAccount(client, 'S-BAL', 'A-1');
    expect(acc.is_frozen).toBe(false);

    const entries = await ledgerService.getAccountLedger(client, 'S-BAL', 'A-1');
    expect(entries).toHaveLength(2);
    expect(entries[0].entry_type).toBe('DEBIT');
    expect(entries[1].entry_type).toBe('CREDIT');

    await client.query('COMMIT');
    client.release();
  });

  test('counts holds per Dhaka clock hour and never restores capacity on resolution', async () => {
    const client = await db.connect();
    await client.query('BEGIN');

    await balanceService.debitAccount(client, 'S-BAL', 'A-1', 10000, 2, 'HOLD');
    await holdService.createHold(client, 'S-BAL', 2, 'A-1', 10000, '2026-12-10T23:10:00+06:00');

    expect(await holdService.countHoldsInDhakaHour(client, 'S-BAL', '2026-12-10T23:55:00+06:00')).toBe(1);
    expect(await holdService.countHoldsInDhakaHour(client, 'S-BAL', '2026-12-11T00:05:00+06:00')).toBe(0);

    // LEGIT verdict on INTERNAL transfer credits receiver A-2 and does NOT restore capacity
    await holdService.resolveHold(client, 'S-BAL', 2, 'LEGIT', '2026-12-10T23:20:00+06:00');
    const sender = await balanceService.findAccount(client, 'S-BAL', 'A-1');
    const receiver = await balanceService.findAccount(client, 'S-BAL', 'A-2');
    expect(sender.balance).toBe(40000);
    expect(receiver.balance).toBe(30000);
    expect(await holdService.countHoldsInDhakaHour(client, 'S-BAL', '2026-12-10T23:55:00+06:00')).toBe(1);

    // FRAUD verdict refunds source A-1, records fraudulent payee, and still does NOT restore capacity
    await balanceService.debitAccount(client, 'S-BAL', 'A-1', 5000, 3, 'HOLD');
    await holdService.createHold(client, 'S-BAL', 3, 'A-1', 5000, '2026-12-10T23:45:00+06:00');
    await holdService.resolveHold(client, 'S-BAL', 3, 'FRAUD', '2026-12-10T23:50:00+06:00');
    const afterFraud = await balanceService.findAccount(client, 'S-BAL', 'A-1');
    expect(afterFraud.balance).toBe(40000);
    expect(await holdService.countHoldsInDhakaHour(client, 'S-BAL', '2026-12-10T23:55:00+06:00')).toBe(2);

    // Repeated verdict on seq 2 (already RELEASED) and seq 3 (already CONFIRMED_FRAUD) makes no balance changes
    await holdService.resolveHold(client, 'S-BAL', 2, 'FRAUD', '2026-12-10T23:52:00+06:00', 4);
    await holdService.resolveHold(client, 'S-BAL', 3, 'LEGIT', '2026-12-10T23:53:00+06:00', 5);
    expect((await balanceService.findAccount(client, 'S-BAL', 'A-1')).balance).toBe(40000);
    expect((await balanceService.findAccount(client, 'S-BAL', 'A-2')).balance).toBe(30000);

    await client.query('COMMIT');
    client.release();
  });

  test('ignores non-HOLD, non-money, future, and unknown ref_seq verdicts while still marking approved TRANSFER FRAUD payees', async () => {
    const client = await db.connect();
    await client.query('BEGIN');

    await client.query(
      'INSERT INTO events (session_id, seq, event_type, event_ts, received_at, payload, processing_status, http_status, response) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [
        'S-BAL',
        4,
        'TRANSFER',
        '2026-12-10T23:50:00+06:00',
        '2026-12-10T23:50:01+06:00',
        JSON.stringify({
          type: 'TRANSFER',
          rail: 'NPSB',
          account_id: 'A-1',
          counterparty: { account_id: 'X-APPROVED-FRAUD' },
        }),
        'PROCESSED',
        200,
        JSON.stringify({ decision: 'APPROVE' }),
      ]
    );

    // Future ref_seq (99 >= currentSeq 5) and nonexistent ref_seq -> no-op
    expect(await holdService.resolveHold(client, 'S-BAL', 99, 'FRAUD', '2026-12-10T23:51:00+06:00', 5)).toBeNull();

    // FRAUD verdict on APPROVED TRANSFER seq 4 -> marks X-APPROVED-FRAUD without modifying balance
    await holdService.resolveHold(client, 'S-BAL', 4, 'FRAUD', '2026-12-10T23:51:00+06:00', 5);
    const fraudRes = await client.query(
      'SELECT payee_account_id FROM fraudulent_payees WHERE session_id = $1',
      ['S-BAL']
    );
    expect(fraudRes.rows.map((r) => r.payee_account_id)).toContain('X-APPROVED-FRAUD');
    expect((await balanceService.findAccount(client, 'S-BAL', 'A-1')).balance).toBe(50000);

    await client.query('COMMIT');
    client.release();
  });
});
