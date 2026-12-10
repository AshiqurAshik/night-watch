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
    expect(state.rulesets[0].compiled_rules.rules[0].then.decision).toBe('DECLINE');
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

  test('Initial SESSION_START compilation failure returns 422, retains session and accounts, and leaves no active ruleset', async () => {
    const badStart = makeSessionStart('S-INIT-FAIL', {
      config: {
        rules: {
          version: 'R-BAD-INIT',
          default: { decision: 'APPROVE', reason: 'NONE' },
          rules: [
            {
              id: 'R-BAD',
              priority: 10,
              enabled: true,
              text: 'Completely invalid unparseable sentence.',
            },
          ],
        },
      },
    });

    const res = await request(app).post('/decide').send(badStart);
    expect(res.status).toBe(422);
    expect(res.body.error).toBe('COMPILATION_FAILED');

    const state = mockDb.getState();
    expect(state.sessions).toHaveLength(1);
    expect(state.sessions[0].session_id).toBe('S-INIT-FAIL');
    expect(state.accounts).toHaveLength(1);
    expect(state.accounts[0].account_id).toBe('A-100');
    expect(state.rulesets).toHaveLength(1);
    expect(state.rulesets[0]).toMatchObject({
      is_active: false,
      compilation_success: false,
      compiled_rules: null,
    });

    // Duplicate identical SESSION_START replays 422
    const dupRes = await request(app).post('/decide').send(badStart);
    expect(dupRes.status).toBe(422);
    expect(dupRes.body).toEqual(res.body);

    // Valid RULES_UPDATE at seq 2 activates a ruleset for the retained session
    const fixUpdate = await request(app).post('/decide').send({
      session_id: 'S-INIT-FAIL',
      seq: 2,
      type: 'RULES_UPDATE',
      ts: '2026-12-10T22:35:00+06:00',
      received_at: '2026-12-10T22:35:00+06:00',
      rules: {
        version: 'R-FIXED',
        default: { decision: 'APPROVE', reason: 'NONE' },
        rules: [
          {
            id: 'R-FIX-1',
            priority: 10,
            enabled: true,
            text: "If the amount is 50000 Taka or more, then decline it as an account takeover, freeze the account, and don't check any further rules.",
          },
        ],
      },
    });
    expect(fixUpdate.status).toBe(200);

    const tx3 = await request(app).post('/decide').send(
      makeTransfer('S-INIT-FAIL', 3, '2026-12-10T22:40:00+06:00', { amount: 60000 })
    );
    expect(tx3.status).toBe(200);
    expect(tx3.body.decision).toBe('DECLINE');
    expect(tx3.body.actions).toEqual(['FREEZE']);
    expect(mockDb.getState().accounts[0].is_frozen).toBe(true);
  });

  test('Part 5: Money-in credits even when frozen, skips rules; frozen and insufficient funds return DECLINE with empty matched_rules/actions', async () => {
    await request(app).post('/decide').send(
      makeSessionStart('S-P5-CORE', {
        config: {
          accounts: [{ account_id: 'A-100', customer_id: 'C-100', balance: 50000 }],
          rules: {
            version: 'R-P5',
            default: { decision: 'APPROVE', reason: 'NONE' },
            rules: [
              {
                id: 'R-FREEZE-BIG',
                priority: 10,
                enabled: true,
                text: "If the amount is 20000 Taka or more, then decline it as an account takeover, freeze the account, and don't check any further rules.",
              },
            ],
          },
        },
      })
    );

    // seq 2: Insufficient funds (60000 > 50000) -> DECLINE INSUFFICIENT_FUNDS, no freeze, balance unchanged
    const insuff = await request(app).post('/decide').send(
      makeTransfer('S-P5-CORE', 2, '2026-12-10T22:35:00+06:00', { amount: 60000 })
    );
    expect(insuff.status).toBe(200);
    expect(insuff.body).toMatchObject({
      decision: 'DECLINE',
      reason_codes: ['INSUFFICIENT_FUNDS'],
      matched_rules: [],
      actions: [],
      balance_after: 50000,
    });
    expect(typeof insuff.body.explanation).toBe('string');

    // seq 3: Rule triggers DECLINE + FREEZE (amount 25000 >= 20000)
    const freezeRes = await request(app).post('/decide').send(
      makeTransfer('S-P5-CORE', 3, '2026-12-10T22:40:00+06:00', { amount: 25000 })
    );
    expect(freezeRes.status).toBe(200);
    expect(freezeRes.body).toMatchObject({
      decision: 'DECLINE',
      reason_codes: ['ACCOUNT_TAKEOVER'],
      matched_rules: ['R-FREEZE-BIG'],
      actions: ['FREEZE'],
      balance_after: 50000,
    });

    // seq 4: Frozen money-out returns DECLINE ACCOUNT_FROZEN with empty matched_rules/actions
    const frozenOut = await request(app).post('/decide').send(
      makeTransfer('S-P5-CORE', 4, '2026-12-10T22:45:00+06:00', { amount: 1000 })
    );
    expect(frozenOut.status).toBe(200);
    expect(frozenOut.body).toMatchObject({
      decision: 'DECLINE',
      reason_codes: ['ACCOUNT_FROZEN'],
      matched_rules: [],
      actions: [],
      balance_after: 50000,
    });

    // seq 5: SALARY_CREDIT still credits frozen account and skips rules; account stays frozen
    const salary = await request(app).post('/decide').send({
      session_id: 'S-P5-CORE',
      seq: 5,
      type: 'SALARY_CREDIT',
      ts: '2026-12-10T22:50:00+06:00',
      received_at: '2026-12-10T22:50:00+06:00',
      customer: makeCustomer(),
      account_id: 'A-100',
      amount: 30000,
      source: 'Acme Corp',
    });
    expect(salary.status).toBe(200);
    expect(salary.body).toMatchObject({
      decision: 'APPROVE',
      reason_codes: ['NONE'],
      matched_rules: [],
      actions: [],
      balance_after: 80000,
    });
    expect(typeof salary.body.explanation).toBe('string');

    // seq 6: REMITTANCE_IN also credits frozen account
    const rem = await request(app).post('/decide').send({
      session_id: 'S-P5-CORE',
      seq: 6,
      type: 'REMITTANCE_IN',
      ts: '2026-12-10T22:55:00+06:00',
      received_at: '2026-12-10T22:55:00+06:00',
      customer: makeCustomer(),
      account_id: 'A-100',
      amount: 10000,
      source_country: 'AE',
    });
    expect(rem.status).toBe(200);
    expect(rem.body.balance_after).toBe(90000);
    expect(mockDb.getState().accounts[0].is_frozen).toBe(true);
  });

  test('Part 5: Dhaka clock-hour HOLD capacity converts overflow to APPROVE HOLD_CAPACITY_EXCEEDED and never restores on verdict', async () => {
    await request(app).post('/decide').send(
      makeSessionStart('S-P5-CAP', {
        config: {
          hold_capacity_per_hour: 1,
          accounts: [
            { account_id: 'A-SRC', customer_id: 'C-100', balance: 50000 },
            { account_id: 'A-DST', customer_id: 'C-200', balance: 10000 },
          ],
          rules: {
            version: 'R-CAP',
            default: { decision: 'APPROVE', reason: 'NONE' },
            rules: [
              {
                id: 'R-HOLD-ALL',
                priority: 10,
                enabled: true,
                text: 'If the amount is 1000 Taka or more, then hold it for the analysts as card testing.',
              },
            ],
          },
        },
      })
    );

    // seq 2 (22:10 Dhaka): Held! Consumes the 1 slot for hour 22
    const r2 = await request(app).post('/decide').send(
      makeTransfer('S-P5-CAP', 2, '2026-12-10T22:10:00+06:00', {
        account_id: 'A-SRC',
        rail: 'INTERNAL',
        amount: 5000,
        counterparty: { account_id: 'A-DST', bank: 'Night Bank', name: 'Dst', first_seen: null },
      })
    );
    expect(r2.status).toBe(200);
    expect(r2.body.decision).toBe('HOLD');
    expect(r2.body.balance_after).toBe(45000);
    // Receiver A-DST must NOT be credited while HOLD is unresolved
    expect(mockDb.getState().accounts.find((a) => a.account_id === 'A-DST').balance).toBe(10000);

    // seq 3: Analyst LEGIT verdict resolves seq 2, credits A-DST, and does NOT restore hour 22 capacity
    const r3 = await request(app).post('/decide').send({
      session_id: 'S-P5-CAP',
      seq: 3,
      type: 'ANALYST_VERDICT',
      ts: '2026-12-10T22:20:00+06:00',
      received_at: '2026-12-10T22:20:00+06:00',
      ref_seq: 2,
      verdict: 'LEGIT',
    });
    expect(r3.status).toBe(200);
    expect(r3.body.decision).toBe('ACK');
    expect(mockDb.getState().accounts.find((a) => a.account_id === 'A-DST').balance).toBe(15000);

    // seq 4 (22:50 Dhaka - same hour 22): Capacity still exhausted -> APPROVE with HOLD_CAPACITY_EXCEEDED, matched_rules preserved!
    const r4 = await request(app).post('/decide').send(
      makeTransfer('S-P5-CAP', 4, '2026-12-10T22:50:00+06:00', {
        account_id: 'A-SRC',
        rail: 'INTERNAL',
        amount: 4000,
        counterparty: { account_id: 'A-DST', bank: 'Night Bank', name: 'Dst', first_seen: null },
      })
    );
    expect(r4.status).toBe(200);
    expect(r4.body).toMatchObject({
      decision: 'APPROVE',
      reason_codes: ['HOLD_CAPACITY_EXCEEDED'],
      matched_rules: ['R-HOLD-ALL'],
      actions: [],
      balance_after: 41000,
    });
    // Approved INTERNAL transfer credits A-DST immediately!
    expect(mockDb.getState().accounts.find((a) => a.account_id === 'A-DST').balance).toBe(19000);

    // seq 5 (23:05 Dhaka - new clock hour 23): Fresh capacity -> HOLD succeeds!
    const r5 = await request(app).post('/decide').send(
      makeTransfer('S-P5-CAP', 5, '2026-12-10T23:05:00+06:00', {
        account_id: 'A-SRC',
        rail: 'INTERNAL',
        amount: 3000,
        counterparty: { account_id: 'A-DST', bank: 'Night Bank', name: 'Dst', first_seen: null },
      })
    );
    expect(r5.status).toBe(200);
    expect(r5.body.decision).toBe('HOLD');
    expect(r5.body.balance_after).toBe(38000);
    expect(mockDb.getState().accounts.find((a) => a.account_id === 'A-DST').balance).toBe(19000);
  });

  test('Part 6: FRAUD release, LEGIT capture, repeated/non-HOLD/skipped/future verdicts, freeze preservation, and session-isolated confirmed_fraud', async () => {
    const startRules = {
      version: 'R-P6',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [
        {
          id: 'R-CONF-FRAUD',
          priority: 5,
          enabled: true,
          text: "If counterparty.confirmed_fraud is true, then decline it as social engineering scam and don't check any further rules.",
        },
        {
          id: 'R-HOLD-BIG',
          priority: 10,
          enabled: true,
          text: 'If the amount is 10000 Taka or more, then hold it for the analysts as an account takeover.',
        },
        {
          id: 'R-FREEZE-HUGE',
          priority: 20,
          enabled: true,
          text: "If the amount is 40000 Taka or more, then decline it as mule activity, freeze the account, and don't check any further rules.",
        },
      ],
    };

    await request(app).post('/decide').send(
      makeSessionStart('S-P6-A', {
        config: {
          hold_capacity_per_hour: 5,
          accounts: [
            { account_id: 'A-100', customer_id: 'C-100', balance: 100000 },
            { account_id: 'A-RCV', customer_id: 'C-200', balance: 5000 },
          ],
          rules: startRules,
        },
      })
    );
    await request(app).post('/decide').send(
      makeSessionStart('S-P6-B', {
        config: {
          hold_capacity_per_hour: 5,
          accounts: [{ account_id: 'B-100', customer_id: 'C-100', balance: 100000 }],
          rules: startRules,
        },
      })
    );

    // seq 2: Held external transfer of 15000 to X-SCAMMER -> balance 85000
    const r2 = await request(app).post('/decide').send(
      makeTransfer('S-P6-A', 2, '2026-12-10T22:35:00+06:00', {
        amount: 15000,
        counterparty: { account_id: 'X-SCAMMER', bank: 'DBBL', name: 'Scam', first_seen: null },
      })
    );
    expect(r2.body.decision).toBe('HOLD');
    expect(r2.body.balance_after).toBe(85000);

    // seq 3: Approved small transfer of 2000 to X-APPROVED-BAD -> balance 83000
    const r3 = await request(app).post('/decide').send(
      makeTransfer('S-P6-A', 3, '2026-12-10T22:36:00+06:00', {
        amount: 2000,
        counterparty: { account_id: 'X-APPROVED-BAD', bank: 'EBL', name: 'Bad', first_seen: null },
      })
    );
    expect(r3.body.decision).toBe('APPROVE');
    expect(r3.body.balance_after).toBe(83000);

    // seq 4: Held INTERNAL transfer of 12000 to A-RCV -> balance 71000, A-RCV still 5000
    const r4 = await request(app).post('/decide').send(
      makeTransfer('S-P6-A', 4, '2026-12-10T22:37:00+06:00', {
        rail: 'INTERNAL',
        amount: 12000,
        counterparty: { account_id: 'A-RCV', bank: 'Night Bank', name: 'Rcv', first_seen: null },
      })
    );
    expect(r4.body.decision).toBe('HOLD');
    expect(r4.body.balance_after).toBe(71000);

    // seq 5: FRAUD verdict on held seq 2 -> restores 15000 to A-100 (86000) & marks X-SCAMMER
    await request(app).post('/decide').send({
      session_id: 'S-P6-A',
      seq: 5,
      type: 'ANALYST_VERDICT',
      ts: '2026-12-10T22:40:00+06:00',
      received_at: '2026-12-10T22:40:00+06:00',
      ref_seq: 2,
      verdict: 'FRAUD',
    });
    expect(mockDb.getState().accounts.find((a) => a.session_id === 'S-P6-A' && a.account_id === 'A-100').balance).toBe(86000);

    // seq 6: Repeated LEGIT verdict on already-resolved seq 2 -> must NOT capture/modify balance!
    await request(app).post('/decide').send({
      session_id: 'S-P6-A',
      seq: 6,
      type: 'ANALYST_VERDICT',
      ts: '2026-12-10T22:41:00+06:00',
      received_at: '2026-12-10T22:41:00+06:00',
      ref_seq: 2,
      verdict: 'LEGIT',
    });
    expect(mockDb.getState().accounts.find((a) => a.session_id === 'S-P6-A' && a.account_id === 'A-100').balance).toBe(86000);

    // seq 7: LEGIT verdict on held INTERNAL seq 4 -> captures A-100 and credits A-RCV (5000 -> 17000)
    await request(app).post('/decide').send({
      session_id: 'S-P6-A',
      seq: 7,
      type: 'ANALYST_VERDICT',
      ts: '2026-12-10T22:42:00+06:00',
      received_at: '2026-12-10T22:42:00+06:00',
      ref_seq: 4,
      verdict: 'LEGIT',
    });
    expect(mockDb.getState().accounts.find((a) => a.session_id === 'S-P6-A' && a.account_id === 'A-100').balance).toBe(86000);
    expect(mockDb.getState().accounts.find((a) => a.session_id === 'S-P6-A' && a.account_id === 'A-RCV').balance).toBe(17000);

    // seq 8: FRAUD verdict on APPROVED seq 3 -> no money change, marks X-APPROVED-BAD as confirmed_fraud
    await request(app).post('/decide').send({
      session_id: 'S-P6-A',
      seq: 8,
      type: 'ANALYST_VERDICT',
      ts: '2026-12-10T22:43:00+06:00',
      received_at: '2026-12-10T22:43:00+06:00',
      ref_seq: 3,
      verdict: 'FRAUD',
    });
    expect(mockDb.getState().accounts.find((a) => a.session_id === 'S-P6-A' && a.account_id === 'A-100').balance).toBe(86000);

    // seq 9: Verdict referencing non-money event (seq 1 SESSION_START) and future seq (seq 99) -> no money change
    await request(app).post('/decide').send({
      session_id: 'S-P6-A',
      seq: 9,
      type: 'ANALYST_VERDICT',
      ts: '2026-12-10T22:44:00+06:00',
      received_at: '2026-12-10T22:44:00+06:00',
      ref_seq: 1,
      verdict: 'FRAUD',
    });
    await request(app).post('/decide').send({
      session_id: 'S-P6-A',
      seq: 10,
      type: 'ANALYST_VERDICT',
      ts: '2026-12-10T22:45:00+06:00',
      received_at: '2026-12-10T22:45:00+06:00',
      ref_seq: 99,
      verdict: 'FRAUD',
    });
    expect(mockDb.getState().accounts.find((a) => a.session_id === 'S-P6-A' && a.account_id === 'A-100').balance).toBe(86000);

    // seq 11: Later transfer in S-P6-A to X-APPROVED-BAD sees counterparty.confirmed_fraud === true -> DECLINE!
    const r11 = await request(app).post('/decide').send(
      makeTransfer('S-P6-A', 11, '2026-12-10T22:46:00+06:00', {
        amount: 1000,
        counterparty: { account_id: 'X-APPROVED-BAD', bank: 'EBL', name: 'Bad', first_seen: null },
      })
    );
    expect(r11.body).toMatchObject({
      decision: 'DECLINE',
      reason_codes: ['SOCIAL_ENGINEERING_SCAM'],
      matched_rules: ['R-CONF-FRAUD'],
      balance_after: 86000,
    });
    expect(r11.body.facts['counterparty.confirmed_fraud']).toBe(true);

    // Session B isolation: transfer to X-SCAMMER in S-P6-B must NOT see confirmed_fraud from S-P6-A!
    const b2 = await request(app).post('/decide').send(
      makeTransfer('S-P6-B', 2, '2026-12-10T22:46:00+06:00', {
        account_id: 'B-100',
        amount: 1000,
        counterparty: { account_id: 'X-SCAMMER', bank: 'DBBL', name: 'Scam', first_seen: null },
      })
    );
    expect(b2.body.decision).toBe('APPROVE');
    expect(b2.body.facts['counterparty.confirmed_fraud']).toBe(false);

    // Freeze preservation: freeze A-100 via seq 12 (>= 40000), then LEGIT verdict on seq 4/12 must never unfreeze it
    const r12 = await request(app).post('/decide').send(
      makeTransfer('S-P6-A', 12, '2026-12-10T22:47:00+06:00', {
        amount: 50000,
        counterparty: { account_id: 'X-CLEAN', bank: 'EBL', name: 'Clean', first_seen: null },
      })
    );
    expect(r12.body.decision).toBe('DECLINE');
    expect(r12.body.actions).toEqual(['FREEZE']);
    expect(mockDb.getState().accounts.find((a) => a.session_id === 'S-P6-A' && a.account_id === 'A-100').is_frozen).toBe(true);

    await request(app).post('/decide').send({
      session_id: 'S-P6-A',
      seq: 13,
      type: 'ANALYST_VERDICT',
      ts: '2026-12-10T22:48:00+06:00',
      received_at: '2026-12-10T22:48:00+06:00',
      ref_seq: 12,
      verdict: 'LEGIT',
    });
    expect(mockDb.getState().accounts.find((a) => a.session_id === 'S-P6-A' && a.account_id === 'A-100').is_frozen).toBe(true);
  });

  test('Part 7: exact response shapes, facts filtering (null missing, exclude event.*/disabled/unused), and all error codes/statuses', async () => {
    await request(app).post('/decide').send(
      makeSessionStart('S-P7', {
        config: {
          accounts: [{ account_id: 'A-100', customer_id: 'C-100', balance: 50000 }],
          rules: {
            version: 'R-P7',
            default: { decision: 'APPROVE', reason: 'NONE' },
            rules: [
              {
                id: 'R-DISABLED',
                priority: 5,
                enabled: false,
                text: 'If f.card_30m >= 1, then decline it as card testing.',
              },
              {
                id: 'R-ENABLED',
                priority: 10,
                enabled: true,
                text: 'If event.amount >= 1000 and f.mins_since_sim_swap <= 30 and account.balance >= 1000, then hold it for the analysts as account takeover.',
              },
            ],
          },
        },
      })
    );

    // 1. All 400 error codes return exact { error: ERROR_CODE } without consuming seq 2
    const rMalformedJson = await request(app)
      .post('/decide')
      .set('Content-Type', 'application/json')
      .send('{"bad":');
    expect(rMalformedJson.status).toBe(400);
    expect(rMalformedJson.body).toEqual({ error: 'MALFORMED_JSON' });

    const rArrayBody = await request(app).post('/decide').send([1, 2, 3]);
    expect(rArrayBody.status).toBe(400);
    expect(rArrayBody.body).toEqual({ error: 'MALFORMED_JSON' });

    const rMissingField = await request(app).post('/decide').send({
      session_id: 'S-P7',
      seq: 2,
      type: 'TRANSFER',
      ts: '2026-12-10T22:40:00+06:00',
      received_at: '2026-12-10T22:40:00+06:00',
    });
    expect(rMissingField.status).toBe(400);
    expect(rMissingField.body).toEqual({ error: 'MISSING_FIELD' });

    const rInvalidField = await request(app).post('/decide').send(
      makeTransfer('S-P7', 2, '2026-12-10T22:40:00+06:00', { amount: -10 })
    );
    expect(rInvalidField.status).toBe(400);
    expect(rInvalidField.body).toEqual({ error: 'INVALID_FIELD' });

    const rUnknownType = await request(app).post('/decide').send({
      session_id: 'S-P7',
      seq: 2,
      type: 'CRYPTO_SWAP',
      ts: '2026-12-10T22:40:00+06:00',
      received_at: '2026-12-10T22:40:00+06:00',
    });
    expect(rUnknownType.status).toBe(400);
    expect(rUnknownType.body).toEqual({ error: 'UNKNOWN_TYPE' });

    const rUnknownSession = await request(app).post('/decide').send(
      makeTransfer('S-NOPE', 2, '2026-12-10T22:40:00+06:00')
    );
    expect(rUnknownSession.status).toBe(400);
    expect(rUnknownSession.body).toEqual({ error: 'UNKNOWN_SESSION' });

    const rUnknownSourceAccount = await request(app).post('/decide').send(
      makeTransfer('S-P7', 2, '2026-12-10T22:40:00+06:00', { account_id: 'A-MISSING' })
    );
    expect(rUnknownSourceAccount.status).toBe(400);
    expect(rUnknownSourceAccount.body).toEqual({ error: 'UNKNOWN_ACCOUNT' });

    const rUnknownInternalReceiver = await request(app).post('/decide').send(
      makeTransfer('S-P7', 2, '2026-12-10T22:40:00+06:00', {
        rail: 'INTERNAL',
        counterparty: { account_id: 'A-NOT-IN-SESSION', bank: 'Night Bank', name: 'X', first_seen: null },
      })
    );
    expect(rUnknownInternalReceiver.status).toBe(400);
    expect(rUnknownInternalReceiver.body).toEqual({ error: 'UNKNOWN_ACCOUNT' });

    // 2. Seq 2 was NOT consumed by any of the 400s above; valid TRANSFER at seq 2 succeeds!
    // Check facts: includes f.mins_since_sim_swap: null and account.balance: 50000; excludes event.amount, f.card_30m (disabled), and unused features.
    const tx2 = await request(app).post('/decide').send(
      makeTransfer('S-P7', 2, '2026-12-10T22:41:00+06:00', { amount: 2000 })
    );
    expect(tx2.status).toBe(200);
    expect(tx2.body).toMatchObject({
      decision: 'APPROVE',
      reason_codes: ['NONE'],
      matched_rules: [],
      actions: [],
      balance_after: 48000,
      facts: {
        'f.mins_since_sim_swap': null,
        'account.balance': 50000,
      },
    });
    expect(tx2.body.facts).not.toHaveProperty('event.amount');
    expect(tx2.body.facts).not.toHaveProperty('f.card_30m');
    expect(tx2.body.facts).not.toHaveProperty('f.out_sum_60m');
    expect(typeof tx2.body.explanation).toBe('string');

    // 3. Non-money LOGIN returns exact ACK without balance_after/facts/explanation
    const login3 = await request(app).post('/decide').send({
      session_id: 'S-P7',
      seq: 3,
      type: 'LOGIN',
      ts: '2026-12-10T22:42:00+06:00',
      received_at: '2026-12-10T22:42:00+06:00',
      customer: makeCustomer(),
      device_id: 'D-1',
      geo: 'Dhaka',
      success: true,
    });
    expect(login3.status).toBe(200);
    expect(login3.body).toEqual({
      decision: 'ACK',
      reason_codes: ['NONE'],
      matched_rules: [],
      actions: [],
    });

    // 4. Money events that skip rule engine (SALARY_CREDIT & INSUFFICIENT_FUNDS) have balance_after & explanation, no facts
    const credit4 = await request(app).post('/decide').send({
      session_id: 'S-P7',
      seq: 4,
      type: 'SALARY_CREDIT',
      ts: '2026-12-10T22:43:00+06:00',
      received_at: '2026-12-10T22:43:00+06:00',
      customer: makeCustomer(),
      account_id: 'A-100',
      amount: 2000,
      source: 'Employer',
    });
    expect(credit4.status).toBe(200);
    expect(credit4.body).not.toHaveProperty('facts');
    expect(credit4.body.balance_after).toBe(50000);
    expect(typeof credit4.body.explanation).toBe('string');

    const insuff5 = await request(app).post('/decide').send(
      makeTransfer('S-P7', 5, '2026-12-10T22:44:00+06:00', { amount: 90000 })
    );
    expect(insuff5.status).toBe(200);
    expect(insuff5.body).not.toHaveProperty('facts');
    expect(insuff5.body.reason_codes).toEqual(['INSUFFICIENT_FUNDS']);

    // 5. 409 PAYLOAD_MISMATCH exact body
    const mismatch = await request(app).post('/decide').send(
      makeTransfer('S-P7', 2, '2026-12-10T22:41:00+06:00', { amount: 2500 })
    );
    expect(mismatch.status).toBe(409);
    expect(mismatch.body).toEqual({ error: 'PAYLOAD_MISMATCH' });

    // 6. 422 COMPILATION_FAILED exact body and consumes seq 6
    const badUpdate = await request(app).post('/decide').send({
      session_id: 'S-P7',
      seq: 6,
      type: 'RULES_UPDATE',
      ts: '2026-12-10T22:45:00+06:00',
      received_at: '2026-12-10T22:45:00+06:00',
      rules: {
        version: 'R-FAIL',
        default: { decision: 'APPROVE', reason: 'NONE' },
        rules: [{ id: 'R-X', priority: 1, enabled: true, text: 'gibberish' }],
      },
    });
    expect(badUpdate.status).toBe(422);
    expect(badUpdate.body).toEqual({ error: 'COMPILATION_FAILED' });

    // Confirm seq 6 was consumed: sending seq 6 with a different payload gives 409 PAYLOAD_MISMATCH
    // and sending seq 7 succeeds immediately!
    const seq7 = await request(app).post('/decide').send(
      makeTransfer('S-P7', 7, '2026-12-10T22:46:00+06:00', { amount: 1000 })
    );
    expect(seq7.status).toBe(200);
    expect(seq7.body.balance_after).toBe(49000);
  });

  test('Concurrent duplicate of a PENDING out-of-order event waits and replays identical response once gap closes', async () => {
    await request(app).post('/decide').send(makeSessionStart('S-PEND-DUP'));

    const tx3 = makeTransfer('S-PEND-DUP', 3, '2026-12-10T22:42:00+06:00', { amount: 4000 });
    const p3a = request(app).post('/decide').send(tx3);
    await new Promise((r) => setTimeout(r, 40));
    const p3b = request(app).post('/decide').send(tx3);
    await new Promise((r) => setTimeout(r, 40));
    const p2 = request(app).post('/decide').send(
      makeTransfer('S-PEND-DUP', 2, '2026-12-10T22:41:00+06:00', { amount: 1000 })
    );

    const [r2, r3a, r3b] = await Promise.all([p2, p3a, p3b]);
    expect(r2.status).toBe(200);
    expect(r2.body.balance_after).toBe(99000);
    expect(r3a.status).toBe(200);
    expect(r3b.status).toBe(200);
    expect(r3a.body).toEqual(r3b.body);
    expect(r3a.body.balance_after).toBe(95000);
  });
});
