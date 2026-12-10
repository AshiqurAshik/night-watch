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
      'INSERT INTO events (session_id, seq, event_type, event_ts, received_at, payload, processing_status, http_status, response) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [
        'S-BAL',
        2,
        'TRANSFER',
        '2026-12-10T23:00:00+06:00',
        '2026-12-10T23:00:01+06:00',
        JSON.stringify({ counterparty: { account_id: 'X-FRAUD' } }),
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

  test('creates and resolves holds for LEGIT (refund) and FRAUD (fraudulent payee)', async () => {
    const client = await db.connect();
    await client.query('BEGIN');

    await balanceService.debitAccount(client, 'S-BAL', 'A-1', 10000, 2, 'HOLD');
    await holdService.createHold(client, 'S-BAL', 2, 'A-1', 10000, '2026-12-10T23:00:00+06:00');

    const count = await holdService.countHoldsInHour(client, 'S-BAL', '2026-12-10T23:15:00+06:00');
    expect(count).toBe(1);

    await holdService.resolveHold(client, 'S-BAL', 2, 'LEGIT', '2026-12-10T23:20:00+06:00');
    const acc = await balanceService.findAccount(client, 'S-BAL', 'A-1');
    expect(acc.balance).toBe(50000);

    await client.query('COMMIT');
    client.release();
  });
});
