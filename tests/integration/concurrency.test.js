const request = require('supertest');
const { createMockDb } = require('../helpers/mockDb');

const mockDb = createMockDb();
jest.mock('../../src/config/database', () => mockDb);

const app = require('../../src/app');
const eventSequencer = require('../../src/modules/events/event.sequencer');

function makeCustomer(id = 'C-1') {
  return {
    id,
    segment: 'SALARIED',
    age_band: '26-35',
    account_age_days: 400,
    last_active_days: 1,
    avg_monthly_out: 30000,
    home_geo: 'Dhaka',
  };
}

function makeSessionStart(sessionId, accountId, customerId, balance = 100000, gapTimeoutMs = 1500) {
  return {
    session_id: sessionId,
    seq: 1,
    type: 'SESSION_START',
    ts: '2026-12-10T22:30:00+06:00',
    received_at: '2026-12-10T22:30:00+06:00',
    config: {
      night_start: '2026-12-10T22:30:00+06:00',
      night_end: '2026-12-11T04:00:00+06:00',
      hold_capacity_per_hour: 5,
      gap_timeout_ms: gapTimeoutMs,
      accounts: [{ account_id: accountId, customer_id: customerId, balance }],
      rules: {
        version: 'R-1',
        default: { decision: 'APPROVE', reason: 'NONE' },
        rules: [
          {
            id: 'R-HOLD-50K',
            priority: 10,
            enabled: true,
            text: 'If the amount is 50000 Taka or more, then hold it for the analysts as an account takeover.',
          },
        ],
      },
    },
  };
}

describe('Part 8 — Concurrency, burst load, latency, and all event types', () => {
  beforeEach(() => {
    eventSequencer.clearAllTimers();
    mockDb.reset();
  });

  afterAll(() => {
    eventSequencer.clearAllTimers();
  });

  test('Rush-hour burst of 30 simultaneous requests across 3 isolated sessions completes within 8s without balance corruption', async () => {
    const startTime = Date.now();
    await Promise.all([
      request(app).post('/decide').send(makeSessionStart('S-BURST-1', 'A-1', 'C-1', 100000)),
      request(app).post('/decide').send(makeSessionStart('S-BURST-2', 'A-2', 'C-2', 100000)),
      request(app).post('/decide').send(makeSessionStart('S-BURST-3', 'A-3', 'C-3', 100000)),
    ]);

    const burstRequests = [];
    for (let s = 1; s <= 3; s += 1) {
      const sid = `S-BURST-${s}`;
      const aid = `A-${s}`;
      const cid = `C-${s}`;
      for (let seq = 2; seq <= 11; seq += 1) {
        const ts = `2026-12-10T22:${String(30 + seq).padStart(2, '0')}:00+06:00`;
        burstRequests.push(
          request(app).post('/decide').send({
            session_id: sid,
            seq,
            type: 'TRANSFER',
            ts,
            received_at: ts,
            customer: makeCustomer(cid),
            account_id: aid,
            amount: 1000 * s,
            rail: 'NPSB',
            device_id: `D-${s}`,
            geo: 'Dhaka',
            counterparty: {
              account_id: `X-${s}-${seq}`,
              bank: 'BRAC',
              name: 'Payee',
              first_seen: null,
            },
          })
        );
      }
    }

    expect(burstRequests).toHaveLength(30);
    const responses = await Promise.all(burstRequests);
    const elapsedMs = Date.now() - startTime;

    expect(elapsedMs).toBeLessThan(8000);
    for (const res of responses) {
      expect(res.status).toBe(200);
      expect(res.body.decision).toBe('APPROVE');
    }

    const state = mockDb.getState();
    expect(state.accounts.find((a) => a.session_id === 'S-BURST-1').balance).toBe(90000);
    expect(state.accounts.find((a) => a.session_id === 'S-BURST-2').balance).toBe(80000);
    expect(state.accounts.find((a) => a.session_id === 'S-BURST-3').balance).toBe(70000);
  });

  test('Concurrent withdrawals never overspend available balance', async () => {
    await request(app).post('/decide').send(makeSessionStart('S-RACE', 'A-RACE', 'C-RACE', 25000));

    const withdrawals = [];
    for (let seq = 2; seq <= 7; seq += 1) {
      const ts = `2026-12-10T22:${String(30 + seq).padStart(2, '0')}:00+06:00`;
      withdrawals.push(
        request(app).post('/decide').send({
          session_id: 'S-RACE',
          seq,
          type: 'MFS_CASHOUT',
          ts,
          received_at: ts,
          customer: makeCustomer('C-RACE'),
          account_id: 'A-RACE',
          amount: 10000,
          agent_id: 'AG-1',
          geo: 'Dhaka',
        })
      );
    }

    const results = await Promise.all(withdrawals);
    const approved = results.filter((r) => r.body.decision === 'APPROVE');
    const declined = results.filter((r) => r.body.decision === 'DECLINE');

    expect(approved).toHaveLength(2);
    expect(declined).toHaveLength(4);
    for (const d of declined) {
      expect(d.body.reason_codes).toEqual(['INSUFFICIENT_FUNDS']);
    }
    expect(mockDb.getState().accounts[0].balance).toBe(5000);
  });

  test('Concurrent identical SESSION_START and duplicate monetary events replay cleanly without double-debiting', async () => {
    const startPayload = makeSessionStart('S-CONC-DUP', 'A-CD', 'C-CD', 50000);
    const [s1, s2] = await Promise.all([
      request(app).post('/decide').send(startPayload),
      request(app).post('/decide').send(startPayload),
    ]);
    expect(s1.status).toBe(200);
    expect(s2.status).toBe(200);
    expect(s1.body).toEqual(s2.body);

    const tx2 = {
      session_id: 'S-CONC-DUP',
      seq: 2,
      type: 'BILL_PAY',
      ts: '2026-12-10T22:35:00+06:00',
      received_at: '2026-12-10T22:35:00+06:00',
      customer: makeCustomer('C-CD'),
      account_id: 'A-CD',
      amount: 15000,
      biller_category: 'ELECTRICITY',
    };
    const [t1, t2] = await Promise.all([
      request(app).post('/decide').send(tx2),
      request(app).post('/decide').send(tx2),
    ]);
    expect(t1.status).toBe(200);
    expect(t2.status).toBe(200);
    expect(t1.body).toEqual(t2.body);
    expect(mockDb.getState().accounts[0].balance).toBe(35000);
  });

  test('Staggered OOO wave (100ms), 1500ms gap timeout, <8s completion, and late copy after 4s returns 409 STALE_SEQ', async () => {
    await request(app).post('/decide').send(makeSessionStart('S-STAGGER', 'A-ST', 'C-ST', 50000, 1500));

    const tStart = Date.now();
    // seq 4 arrives first, seq 3 arrives 100ms later; seq 2 never arrives
    const p4 = request(app).post('/decide').send({
      session_id: 'S-STAGGER',
      seq: 4,
      type: 'TRANSFER',
      ts: '2026-12-10T22:42:00+06:00',
      received_at: '2026-12-10T22:42:00+06:00',
      customer: makeCustomer('C-ST'),
      account_id: 'A-ST',
      amount: 3000,
      rail: 'NPSB',
      device_id: 'D-1',
      geo: 'Dhaka',
      counterparty: { account_id: 'X-1', bank: 'BRAC', name: 'P', first_seen: null },
    });

    await new Promise((r) => setTimeout(r, 100));

    const p3 = request(app).post('/decide').send({
      session_id: 'S-STAGGER',
      seq: 3,
      type: 'TRANSFER',
      ts: '2026-12-10T22:41:00+06:00',
      received_at: '2026-12-10T22:41:00+06:00',
      customer: makeCustomer('C-ST'),
      account_id: 'A-ST',
      amount: 2000,
      rail: 'NPSB',
      device_id: 'D-1',
      geo: 'Dhaka',
      counterparty: { account_id: 'X-1', bank: 'BRAC', name: 'P', first_seen: null },
    });

    const [r3, r4] = await Promise.all([p3, p4]);
    const waitElapsed = Date.now() - tStart;

    expect(waitElapsed).toBeGreaterThanOrEqual(1400);
    expect(waitElapsed).toBeLessThan(8000);
    expect(r3.status).toBe(200);
    expect(r3.body.balance_after).toBe(48000);
    expect(r4.status).toBe(200);
    expect(r4.body.balance_after).toBe(45000);

    // Wait 4 seconds after missing seq 2 slot was given up, then deliver late copy -> 409 STALE_SEQ
    await new Promise((r) => setTimeout(r, 4000));

    const late2 = await request(app).post('/decide').send({
      session_id: 'S-STAGGER',
      seq: 2,
      type: 'LOGIN',
      ts: '2026-12-10T22:40:00+06:00',
      received_at: '2026-12-10T22:50:00+06:00',
      customer: makeCustomer('C-ST'),
      device_id: 'D-1',
      geo: 'Dhaka',
      success: true,
    });
    expect(late2.status).toBe(409);
    expect(late2.body).toEqual({ error: 'STALE_SEQ' });
  }, 10000);

  test('All 15 official event types process with expected responses and balances', async () => {
    const sid = 'S-ALL-15';
    const cust = makeCustomer('C-15');
    const ts = (m) => `2026-12-10T22:${String(m).padStart(2, '0')}:00+06:00`;

    // 1. SESSION_START
    expect((await request(app).post('/decide').send(makeSessionStart(sid, 'A-15', 'C-15', 100000))).status).toBe(200);
    // 2. LOGIN
    expect((await request(app).post('/decide').send({ session_id: sid, seq: 2, type: 'LOGIN', ts: ts(31), received_at: ts(31), customer: cust, device_id: 'D-1', geo: 'Dhaka', success: true })).body.decision).toBe('ACK');
    // 3. SIM_SWAP
    expect((await request(app).post('/decide').send({ session_id: sid, seq: 3, type: 'SIM_SWAP', ts: ts(32), received_at: ts(32), customer: cust })).body.decision).toBe('ACK');
    // 4. DEVICE_CHANGE
    expect((await request(app).post('/decide').send({ session_id: sid, seq: 4, type: 'DEVICE_CHANGE', ts: ts(33), received_at: ts(33), customer: cust, old_device_id: 'D-1', new_device_id: 'D-2' })).body.decision).toBe('ACK');
    // 5. PASSWORD_RESET
    expect((await request(app).post('/decide').send({ session_id: sid, seq: 5, type: 'PASSWORD_RESET', ts: ts(34), received_at: ts(34), customer: cust, device_id: 'D-2', method: 'OTP_SMS' })).body.decision).toBe('ACK');
    // 6. BENEFICIARY_ADD
    expect((await request(app).post('/decide').send({ session_id: sid, seq: 6, type: 'BENEFICIARY_ADD', ts: ts(35), received_at: ts(35), customer: cust, beneficiary: { account_id: 'X-1', bank: 'EBL', name: 'B' } })).body.decision).toBe('ACK');
    // 7. RULES_UPDATE
    expect((await request(app).post('/decide').send({ session_id: sid, seq: 7, type: 'RULES_UPDATE', ts: ts(36), received_at: ts(36), rules: { version: 'R-2', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [{ id: 'R-HOLD-50K', priority: 10, enabled: true, text: 'If the amount is 50000 Taka or more, then hold it for the analysts as an account takeover.' }] } })).body.decision).toBe('ACK');
    // 8. TRANSFER (held: 50000 >= 50000 -> balance 50000)
    const tr = await request(app).post('/decide').send({ session_id: sid, seq: 8, type: 'TRANSFER', ts: ts(37), received_at: ts(37), customer: cust, account_id: 'A-15', amount: 50000, rail: 'NPSB', device_id: 'D-2', geo: 'Dhaka', counterparty: { account_id: 'X-1', bank: 'EBL', name: 'B', first_seen: null } });
    expect(tr.body).toMatchObject({ decision: 'HOLD', balance_after: 50000 });
    // 9. MFS_CASHOUT (-5000 -> 45000)
    expect((await request(app).post('/decide').send({ session_id: sid, seq: 9, type: 'MFS_CASHOUT', ts: ts(38), received_at: ts(38), customer: cust, account_id: 'A-15', amount: 5000, agent_id: 'AG-1', geo: 'Dhaka' })).body.balance_after).toBe(45000);
    // 10. CARD_TXN (-2000 -> 43000)
    expect((await request(app).post('/decide').send({ session_id: sid, seq: 10, type: 'CARD_TXN', ts: ts(39), received_at: ts(39), customer: cust, account_id: 'A-15', amount: 2000, card_id: 'CARD-1', merchant: { id: 'M-1', category: 'GROCERY', country: 'BD' }, entry_mode: 'POS' })).body.balance_after).toBe(43000);
    // 11. BILL_PAY (-1000 -> 42000)
    expect((await request(app).post('/decide').send({ session_id: sid, seq: 11, type: 'BILL_PAY', ts: ts(40), received_at: ts(40), customer: cust, account_id: 'A-15', amount: 1000, biller_category: 'GAS' })).body.balance_after).toBe(42000);
    // 12. REMITTANCE_IN (+8000 -> 50000)
    expect((await request(app).post('/decide').send({ session_id: sid, seq: 12, type: 'REMITTANCE_IN', ts: ts(41), received_at: ts(41), customer: cust, account_id: 'A-15', amount: 8000, source_country: 'SG' })).body.balance_after).toBe(50000);
    // 13. SALARY_CREDIT (+10000 -> 60000)
    expect((await request(app).post('/decide').send({ session_id: sid, seq: 13, type: 'SALARY_CREDIT', ts: ts(42), received_at: ts(42), customer: cust, account_id: 'A-15', amount: 10000, source: 'Corp' })).body.balance_after).toBe(60000);
    // 14. ANALYST_VERDICT (FRAUD on seq 8 -> refunds 50000 -> 110000)
    expect((await request(app).post('/decide').send({ session_id: sid, seq: 14, type: 'ANALYST_VERDICT', ts: ts(43), received_at: ts(43), ref_seq: 8, verdict: 'FRAUD' })).body.decision).toBe('ACK');
    expect(mockDb.getState().accounts[0].balance).toBe(110000);
    // 15. SESSION_END
    expect((await request(app).post('/decide').send({ session_id: sid, seq: 15, type: 'SESSION_END', ts: ts(44), received_at: ts(44) })).body.decision).toBe('ACK');
  });
});
