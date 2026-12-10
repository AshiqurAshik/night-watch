const request = require('supertest');
const { createMockDb } = require('../helpers/mockDb');

const mockDb = createMockDb();
jest.mock('../../src/config/database', () => mockDb);

const app = require('../../src/app');
const eventSequencer = require('../../src/modules/events/event.sequencer');
const night0 = require('../fixtures/Night_Watch_Night_0.json');

function makeCustomer(overrides = {}) {
  return {
    id: 'C-100',
    segment: 'SALARIED',
    age_band: '26-35',
    account_age_days: 365,
    last_active_days: 1,
    avg_monthly_out: 30000,
    home_geo: 'Dhaka',
    ...overrides,
  };
}

function makeSessionStart(sessionId = 'S-TEST-1', overrides = {}) {
  const { config: configOverrides, ...topOverrides } = overrides;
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
      gap_timeout_ms: 1500,
      accounts: [
        { account_id: 'A-100', customer_id: 'C-100', balance: 100000 },
      ],
      rules: {
        version: 'R-1',
        default: { decision: 'APPROVE', reason: 'NONE' },
        rules: [
          {
            id: 'R-ATO-01',
            priority: 10,
            enabled: true,
            text: "If the customer's SIM was swapped 60 minutes ago or less, and the amount is 50000 Taka or more, then decline it as an account takeover, freeze the account, and don't check any further rules.",
          },
        ],
      },
      ...configOverrides,
    },
    ...topOverrides,
  };
}

function makeTransfer(sessionId, seq, ts, overrides = {}) {
  return {
    session_id: sessionId,
    seq,
    type: 'TRANSFER',
    ts,
    received_at: ts,
    customer: makeCustomer(),
    account_id: 'A-100',
    amount: 5000,
    rail: 'NPSB',
    device_id: 'D-1',
    geo: 'Dhaka',
    counterparty: {
      account_id: 'X-900',
      bank: 'BRAC Bank',
      name: 'Test Payee',
      first_seen: null,
    },
    ...overrides,
  };
}

describe('POST /decide — Part 2 integration suite', () => {
  beforeEach(() => {
    eventSequencer.clearAllTimers();
    mockDb.reset();
  });

  afterAll(() => {
    eventSequencer.clearAllTimers();
  });

  test('1-3. SESSION_START initializes config, accounts, balances, and compiled ruleset', async () => {
    const startEvent = makeSessionStart('S-INIT');
    const res = await request(app).post('/decide').send(startEvent);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      decision: 'ACK',
      reason_codes: ['NONE'],
      matched_rules: [],
      actions: [],
    });

    const state = mockDb.getState();
    expect(state.sessions).toHaveLength(1);
    expect(state.sessions[0]).toMatchObject({
      session_id: 'S-INIT',
      status: 'ACTIVE',
      hold_capacity_per_hour: 5,
      gap_timeout_ms: 1500,
      last_processed_seq: 1,
    });
    expect(state.accounts[0]).toMatchObject({
      session_id: 'S-INIT',
      account_id: 'A-100',
      opening_balance: 100000,
      balance: 100000,
      is_frozen: false,
    });
    expect(state.rulesets[0]).toMatchObject({
      session_id: 'S-INIT',
      version: 'R-1',
      is_active: true,
      compilation_success: true,
    });
    expect(state.rulesets[0].compiled_rules).not.toBeNull();
    expect(state.rulesets[0].compiled_rules.rules[0].decision).toBe('DECLINE');
  });

  test('4. Duplicate SESSION_START with identical payload replays 200 ACK; different payload returns 409 PAYLOAD_MISMATCH', async () => {
    const startEvent = makeSessionStart('S-DUP-START');
    const first = await request(app).post('/decide').send(startEvent);
    expect(first.status).toBe(200);

    // Reorder keys to verify JSON canonical equality
    const identicalReordered = {
      type: 'SESSION_START',
      seq: 1,
      session_id: 'S-DUP-START',
      received_at: startEvent.received_at,
      ts: startEvent.ts,
      config: {
        rules: startEvent.config.rules,
        accounts: startEvent.config.accounts,
        gap_timeout_ms: startEvent.config.gap_timeout_ms,
        hold_capacity_per_hour: startEvent.config.hold_capacity_per_hour,
        night_end: startEvent.config.night_end,
        night_start: startEvent.config.night_start,
      },
    };
    const replay = await request(app).post('/decide').send(identicalReordered);
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual(first.body);

    const modified = makeSessionStart('S-DUP-START', {
      config: { hold_capacity_per_hour: 99 },
    });
    const mismatch = await request(app).post('/decide').send(modified);
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.error).toBe('PAYLOAD_MISMATCH');
  });

  test('5. SESSION_END marks session ENDED and rejects subsequent new events without consuming seq', async () => {
    await request(app).post('/decide').send(makeSessionStart('S-END'));

    const endRes = await request(app).post('/decide').send({
      session_id: 'S-END',
      seq: 2,
      type: 'SESSION_END',
      ts: '2026-12-10T23:30:00+06:00',
      received_at: '2026-12-10T23:30:01+06:00',
    });
    expect(endRes.status).toBe(200);
    expect(endRes.body.decision).toBe('ACK');

    const afterEnd = await request(app).post('/decide').send(
      makeTransfer('S-END', 3, '2026-12-10T23:31:00+06:00')
    );
    expect(afterEnd.status).toBe(409);
    expect(afterEnd.body.error).toBe('SESSION_ENDED');

    const state = mockDb.getState();
    expect(state.sessions[0].status).toBe('ENDED');
    expect(state.sessions[0].last_processed_seq).toBe(2);
    expect(state.events.find((e) => e.seq === 3)).toBeUndefined();
  });

  test('6. Multiple concurrent sessions remain completely isolated', async () => {
    const startA = makeSessionStart('S-A', {
      config: {
        accounts: [{ account_id: 'A-ONLY', customer_id: 'C-A', balance: 50000 }],
      },
    });
    const startB = makeSessionStart('S-B', {
      config: {
        accounts: [{ account_id: 'B-ONLY', customer_id: 'C-B', balance: 75000 }],
      },
    });

    await Promise.all([
      request(app).post('/decide').send(startA),
      request(app).post('/decide').send(startB),
    ]);

    const [txA, txB, crossLeak] = await Promise.all([
      request(app).post('/decide').send(
        makeTransfer('S-A', 2, '2026-12-10T22:45:00+06:00', {
          account_id: 'A-ONLY',
          customer: makeCustomer({ id: 'C-A' }),
          amount: 10000,
        })
      ),
      request(app).post('/decide').send(
        makeTransfer('S-B', 2, '2026-12-10T22:45:00+06:00', {
          account_id: 'B-ONLY',
          customer: makeCustomer({ id: 'C-B' }),
          amount: 25000,
        })
      ),
      request(app).post('/decide').send(
        makeTransfer('S-A', 3, '2026-12-10T22:46:00+06:00', {
          account_id: 'B-ONLY',
          customer: makeCustomer({ id: 'C-A' }),
          amount: 1000,
        })
      ),
    ]);

    expect(txA.status).toBe(200);
    expect(txA.body.balance_after).toBe(40000);
    expect(txB.status).toBe(200);
    expect(txB.body.balance_after).toBe(50000);
    expect(crossLeak.status).toBe(400);
    expect(crossLeak.body.error).toBe('UNKNOWN_ACCOUNT');

    const state = mockDb.getState();
    expect(state.accounts.find((a) => a.session_id === 'S-A').balance).toBe(40000);
    expect(state.accounts.find((a) => a.session_id === 'S-B').balance).toBe(50000);
  });

  test('7-9. Sequential and out-of-order arrivals process strictly in seq order (1, 2, 3, 4)', async () => {
    await request(app).post('/decide').send(makeSessionStart('S-OOO'));

    const seq2 = await request(app).post('/decide').send({
      session_id: 'S-OOO',
      seq: 2,
      type: 'LOGIN',
      ts: '2026-12-10T22:40:00+06:00',
      received_at: '2026-12-10T22:40:01+06:00',
      customer: makeCustomer(),
      device_id: 'D-1',
      geo: 'Dhaka',
      success: true,
    });
    expect(seq2.status).toBe(200);

    // Send seq 4 BEFORE seq 3; seq 4 triggers SIM_SWAP, seq 3 is LOGIN, seq 5 is TRANSFER
    const seq4Promise = request(app).post('/decide').send({
      session_id: 'S-OOO',
      seq: 4,
      type: 'SIM_SWAP',
      ts: '2026-12-10T23:05:00+06:00',
      received_at: '2026-12-10T23:05:02+06:00',
      customer: makeCustomer(),
    });

    await new Promise((r) => setTimeout(r, 50));

    const seq3Promise = request(app).post('/decide').send({
      session_id: 'S-OOO',
      seq: 3,
      type: 'LOGIN',
      ts: '2026-12-10T23:03:00+06:00',
      received_at: '2026-12-10T23:06:10+06:00',
      customer: makeCustomer(),
      device_id: 'D-1',
      geo: 'Dhaka',
      success: false,
    });

    const [res3, res4] = await Promise.all([seq3Promise, seq4Promise]);
    expect(res3.status).toBe(200);
    expect(res4.status).toBe(200);

    const state = mockDb.getState();
    expect(state.sessions[0].last_processed_seq).toBe(4);
    expect(state.events.every((e) => e.processing_status === 'PROCESSED')).toBe(true);
  });

  test('10. Configured gap timeout (1500 ms) skips missing seq and late arrival returns 409 STALE_SEQ', async () => {
    await request(app).post('/decide').send(makeSessionStart('S-GAP'));

    // Send seq 3 while seq 2 never arrives (gap_timeout_ms = 1500 ms)
    const seq3Res = await request(app).post('/decide').send(
      makeTransfer('S-GAP', 3, '2026-12-10T22:50:00+06:00', { amount: 2000 })
    );

    expect(seq3Res.status).toBe(200);
    expect(seq3Res.body.decision).toBe('APPROVE');
    expect(seq3Res.body.balance_after).toBe(98000);

    // Now seq 2 arrives late after gap timed out -> 409 STALE_SEQ
    const lateSeq2 = await request(app).post('/decide').send({
      session_id: 'S-GAP',
      seq: 2,
      type: 'SIM_SWAP',
      ts: '2026-12-10T22:45:00+06:00',
      received_at: '2026-12-10T22:55:00+06:00',
      customer: makeCustomer(),
    });
    expect(lateSeq2.status).toBe(409);
    expect(lateSeq2.body.error).toBe('STALE_SEQ');
  }, 5000);

  test('11-13. Duplicate identical payload replays original response even after state/rules change; mismatch returns 409 PAYLOAD_MISMATCH', async () => {
    await request(app).post('/decide').send(makeSessionStart('S-DUP'));

    const tx2 = makeTransfer('S-DUP', 2, '2026-12-10T22:40:00+06:00', { amount: 10000 });
    const first = await request(app).post('/decide').send(tx2);
    expect(first.status).toBe(200);
    expect(first.body.balance_after).toBe(90000);

    // Mutate state with seq 3 (another transfer + rules update)
    const tx3 = makeTransfer('S-DUP', 3, '2026-12-10T22:45:00+06:00', { amount: 20000 });
    const third = await request(app).post('/decide').send(tx3);
    expect(third.status).toBe(200);
    expect(third.body.balance_after).toBe(70000);

    // Replay seq 2 -> must still return balance_after: 90000 and NOT deduct again
    const replay2 = await request(app).post('/decide').send(tx2);
    expect(replay2.status).toBe(200);
    expect(replay2.body).toEqual(first.body);
    expect(mockDb.getState().accounts[0].balance).toBe(70000);

    // Send seq 2 with different amount -> 409 PAYLOAD_MISMATCH
    const mismatch2 = await request(app).post('/decide').send({
      ...tx2,
      amount: 10001,
    });
    expect(mismatch2.status).toBe(409);
    expect(mismatch2.body.error).toBe('PAYLOAD_MISMATCH');
  });

  test('14-17. Invalid requests (400) do not mutate state, store events, or consume sequence numbers', async () => {
    await request(app).post('/decide').send(makeSessionStart('S-VAL'));

    // Malformed JSON
    const malformed = await request(app)
      .post('/decide')
      .set('Content-Type', 'application/json')
      .send('{"broken":');
    expect(malformed.status).toBe(400);

    // Missing required field at seq 2
    const missingField = await request(app).post('/decide').send({
      session_id: 'S-VAL',
      seq: 2,
      type: 'TRANSFER',
      ts: '2026-12-10T22:40:00+06:00',
      received_at: '2026-12-10T22:40:01+06:00',
    });
    expect(missingField.status).toBe(400);

    // Unknown event type at seq 2
    const unknownType = await request(app).post('/decide').send({
      session_id: 'S-VAL',
      seq: 2,
      type: 'WIRE_FRAUD',
      ts: '2026-12-10T22:40:00+06:00',
      received_at: '2026-12-10T22:40:01+06:00',
    });
    expect(unknownType.status).toBe(400);

    // Unknown session
    const unknownSess = await request(app).post('/decide').send(
      makeTransfer('S-DOES-NOT-EXIST', 2, '2026-12-10T22:40:00+06:00')
    );
    expect(unknownSess.status).toBe(400);
    expect(unknownSess.body.error).toBe('UNKNOWN_SESSION');

    // Seq 2 was NOT consumed by the invalid requests above, so valid seq 2 succeeds!
    const validSeq2 = await request(app).post('/decide').send(
      makeTransfer('S-VAL', 2, '2026-12-10T22:41:00+06:00', { amount: 5000 })
    );
    expect(validSeq2.status).toBe(200);
    expect(validSeq2.body.balance_after).toBe(95000);
  });

  test('Rules compilation failure (422) on RULES_UPDATE consumes seq, keeps active ruleset, and replays 422 on duplicate', async () => {
    await request(app).post('/decide').send(makeSessionStart('S-COMP'));

    const badRulesUpdate = {
      session_id: 'S-COMP',
      seq: 2,
      type: 'RULES_UPDATE',
      ts: '2026-12-10T22:45:00+06:00',
      received_at: '2026-12-10T22:45:00+06:00',
      rules: {
        version: 'R-BAD',
        default: { decision: 'APPROVE', reason: 'NONE' },
        rules: [
          {
            id: 'R-BROKEN',
            priority: 10,
            enabled: true,
            text: 'Unparseable nonsense rule text.',
          },
        ],
      },
    };

    const failRes = await request(app).post('/decide').send(badRulesUpdate);
    expect(failRes.status).toBe(422);
    expect(failRes.body.error).toBe('COMPILATION_FAILED');

    const state = mockDb.getState();
    expect(state.sessions[0].last_processed_seq).toBe(2);
    expect(state.rulesets.find((r) => r.version === 'R-1').is_active).toBe(true);
    expect(state.rulesets.find((r) => r.version === 'R-BAD')).toMatchObject({
      is_active: false,
      compilation_success: false,
      compiled_rules: null,
    });

    // Identical duplicate replays exact 422 response
    const dupFailRes = await request(app).post('/decide').send(badRulesUpdate);
    expect(dupFailRes.status).toBe(422);
    expect(dupFailRes.body).toEqual(failRes.body);

    // Next seq 3 works immediately using R-1
    const seq3 = await request(app).post('/decide').send(
      makeTransfer('S-COMP', 3, '2026-12-10T22:50:00+06:00', { amount: 1000 })
    );
    expect(seq3.status).toBe(200);
    expect(seq3.body.decision).toBe('APPROVE');
  });

  test('Transaction rollback after database error leaves no partial session or event state', async () => {
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockDb.injectQueryError(/^INSERT INTO rulesets/);

    const failedStart = await request(app).post('/decide').send(makeSessionStart('S-ROLLBACK'));
    expect(failedStart.status).toBe(500);

    const state = mockDb.getState();
    expect(state.sessions).toHaveLength(0);
    expect(state.accounts).toHaveLength(0);
    expect(state.events).toHaveLength(0);
    expect(state.rulesets).toHaveLength(0);

    errSpy.mockRestore();
  });

  test('End-to-end Night_Watch_Night_0.json trace including OOO seq 4 before seq 3 and HOLD decision', async () => {
    const deliveries = night0.deliveries;

    // seq 1: SESSION_START
    const r1 = await request(app).post('/decide').send(deliveries[0].event);
    expect(r1.status).toBe(deliveries[0].status);
    expect(r1.body).toEqual(deliveries[0].body);

    // seq 2: LOGIN
    const r2 = await request(app).post('/decide').send(deliveries[1].event);
    expect(r2.status).toBe(deliveries[1].status);
    expect(r2.body).toEqual(deliveries[1].body);

    // OOO wave: seq 4 arrives BEFORE seq 3
    const p4 = request(app).post('/decide').send(deliveries[3].event);
    await new Promise((r) => setTimeout(r, 30));
    const p3 = request(app).post('/decide').send(deliveries[2].event);
    const [r3, r4] = await Promise.all([p3, p4]);
    expect(r3.status).toBe(deliveries[2].status);
    expect(r3.body).toEqual(deliveries[2].body);
    expect(r4.status).toBe(deliveries[3].status);
    expect(r4.body).toEqual(deliveries[3].body);

    // seq 5: RULES_UPDATE
    const r5 = await request(app).post('/decide').send(deliveries[4].event);
    expect(r5.status).toBe(deliveries[4].status);
    expect(r5.body).toEqual(deliveries[4].body);

    // seq 6: TRANSFER -> HOLD by R-ATO-03, balance_after 65000
    const r6 = await request(app).post('/decide').send(deliveries[5].event);
    expect(r6.status).toBe(deliveries[5].status);
    expect(r6.body.decision).toBe(deliveries[5].body.decision);
    expect(r6.body.reason_codes).toEqual(deliveries[5].body.reason_codes);
    expect(r6.body.matched_rules).toEqual(deliveries[5].body.matched_rules);
    expect(r6.body.actions).toEqual(deliveries[5].body.actions);
    expect(r6.body.balance_after).toBe(deliveries[5].body.balance_after);
    expect(r6.body.facts).toEqual(deliveries[5].body.facts);

    // seq 7: SESSION_END
    const r7 = await request(app).post('/decide').send(deliveries[6].event);
    expect(r7.status).toBe(deliveries[6].status);
    expect(r7.body).toEqual(deliveries[6].body);
  });

  test('Part 3: RULES_UPDATE preserves history, excludes duplicates/invalid events, and isolates sessions', async () => {
    await request(app).post('/decide').send(makeSessionStart('S-P3-A'));
    await request(app).post('/decide').send(makeSessionStart('S-P3-B'));

    // Event in session B must not leak into session A history
    await request(app).post('/decide').send({
      session_id: 'S-P3-B',
      seq: 2,
      type: 'BENEFICIARY_ADD',
      ts: '2026-12-10T22:35:00+06:00',
      received_at: '2026-12-10T22:35:00+06:00',
      customer: makeCustomer(),
      beneficiary: { account_id: 'X-900', bank: 'BRAC', name: 'Test Payee' },
    });

    // Session A: seq 2 BENEFICIARY_ADD, seq 3 valid TRANSFER, duplicate seq 3 replay, invalid seq 4
    await request(app).post('/decide').send({
      session_id: 'S-P3-A',
      seq: 2,
      type: 'BENEFICIARY_ADD',
      ts: '2026-12-10T22:40:00+06:00',
      received_at: '2026-12-10T22:40:00+06:00',
      customer: makeCustomer(),
      beneficiary: { account_id: 'X-900', bank: 'BRAC', name: 'Test Payee' },
    });

    const tx3 = makeTransfer('S-P3-A', 3, '2026-12-10T22:45:00+06:00', { amount: 2000 });
    await request(app).post('/decide').send(tx3);
    await request(app).post('/decide').send(tx3); // duplicate replay must not double-count
    await request(app).post('/decide').send({ session_id: 'S-P3-A', seq: 4, type: 'BAD_TYPE' }); // invalid 400

    // seq 4: RULES_UPDATE referencing built-in facts and historical features
    const ruRes = await request(app).post('/decide').send({
      session_id: 'S-P3-A',
      seq: 4,
      type: 'RULES_UPDATE',
      ts: '2026-12-10T22:50:00+06:00',
      received_at: '2026-12-10T22:50:00+06:00',
      rules: {
        version: 'R-P3',
        default: { decision: 'APPROVE', reason: 'NONE' },
        rules: [
          {
            id: 'R-P3-HIST',
            priority: 10,
            enabled: true,
            text: 'If f.out_count_30m >= 1 and counterparty.mins_since_beneficiary_add <= 30 and account.balance >= 50000 and txn.geo_is_home is false, then hold it for the analysts as social engineering scam.',
          },
        ],
      },
    });
    expect(ruRes.status).toBe(200);

    // seq 5: TRANSFER after RULES_UPDATE sees seq 2 BENEFICIARY_ADD and seq 3 TRANSFER (not duplicate)
    const tx5 = makeTransfer('S-P3-A', 5, '2026-12-10T23:00:00+06:00', {
      amount: 3000,
      geo: 'Sylhet',
    });
    const res5 = await request(app).post('/decide').send(tx5);
    expect(res5.status).toBe(200);
    expect(res5.body.decision).toBe('HOLD');
    expect(res5.body.reason_codes).toEqual(['SOCIAL_ENGINEERING_SCAM']);
    expect(res5.body.matched_rules).toEqual(['R-P3-HIST']);
    expect(res5.body.facts).toEqual({
      'f.out_count_30m': 1,
      'counterparty.mins_since_beneficiary_add': 20,
      'account.balance': 98000,
      'txn.geo_is_home': false,
    });
  });
});
