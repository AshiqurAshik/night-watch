const {
  extractEventField,
  computeFact,
  computeBuiltInFact,
  computeHistoricalFeature,
} = require('../../src/modules/decisions/facts.engine');
const {
  BUILT_IN_FACT_KEYS,
  HISTORICAL_FEATURE_KEYS,
  isKnownKeyword,
} = require('../../src/modules/rules/keyword.registry');
const { compileRuleset } = require('../../src/modules/rules/rule.compiler');

function customer(id = 'C-1', overrides = {}) {
  return {
    id,
    segment: 'SALARIED',
    age_band: '26-35',
    account_age_days: 500,
    last_active_days: 2,
    avg_monthly_out: 20000,
    home_geo: 'Dhaka',
    ...overrides,
  };
}

function makeEvent(seq, type, ts, extra = {}) {
  return {
    session_id: 'S-FACTS',
    seq,
    type,
    ts,
    received_at: ts,
    customer: customer('C-1'),
    ...extra,
  };
}

describe('Facts & Feature Engine', () => {
  test('keyword registry contains all 8 built-in facts and all 49 historical features', () => {
    expect(BUILT_IN_FACT_KEYS).toHaveLength(8);
    expect(HISTORICAL_FEATURE_KEYS).toHaveLength(49);

    for (const k of [...BUILT_IN_FACT_KEYS, ...HISTORICAL_FEATURE_KEYS]) {
      expect(isKnownKeyword(k)).toBe(true);
    }
  });

  test('dotted-path extraction resolves nested fields and returns null when missing', () => {
    const ev = makeEvent(2, 'TRANSFER', '2026-12-10T23:00:00+06:00', {
      account_id: 'A-1',
      amount: 5000,
      counterparty: { account_id: 'X-1', bank: 'BRAC', name: 'Payee', first_seen: null },
    });

    expect(extractEventField(ev, 'amount')).toBe(5000);
    expect(extractEventField(ev, 'customer.home_geo')).toBe('Dhaka');
    expect(extractEventField(ev, 'counterparty.bank')).toBe('BRAC');
    expect(extractEventField(ev, 'counterparty.first_seen')).toBeNull();
    expect(extractEventField(ev, 'counterparty.missing.deep')).toBeNull();
    expect(extractEventField(ev, 'toString')).toBeNull();
  });

  test('built-in facts compute accurately and enforce money-out / transfer / missing rules', () => {
    const historyEvents = [
      makeEvent(2, 'BENEFICIARY_ADD', '2026-12-10T22:45:00+06:00', {
        beneficiary: { account_id: 'X-FRAUD', bank: 'DBBL', name: 'Bad Guy' },
      }),
      makeEvent(3, 'TRANSFER', '2026-12-10T22:50:00+06:00', {
        account_id: 'A-1',
        amount: 1000,
        geo: 'Dhaka',
        counterparty: { account_id: 'X-FRAUD', bank: 'DBBL', name: 'Bad Guy', first_seen: null },
        decision: 'HOLD',
      }),
      makeEvent(4, 'ANALYST_VERDICT', '2026-12-10T22:55:00+06:00', {
        ref_seq: 3,
        verdict: 'FRAUD',
      }),
    ];

    // Midnight Dhaka check: 2026-12-11T00:15:00+06:00 -> hour 0; first_seen '2026-12-09' -> 2 days
    const transfer = makeEvent(5, 'TRANSFER', '2026-12-11T00:15:00+06:00', {
      account_id: 'A-1',
      amount: 5500,
      geo: 'Chattogram',
      customer: customer('C-1', { avg_monthly_out: 0 }),
      counterparty: { account_id: 'X-FRAUD', bank: 'DBBL', name: 'Bad Guy', first_seen: '2026-12-09' },
    });

    const ctx = {
      event: transfer,
      historyEvents,
      account: { balance: 42000 },
      fraudulentPayees: new Set(['X-FRAUD']),
    };

    expect(computeBuiltInFact('account.balance', ctx)).toBe(42000);
    expect(computeBuiltInFact('txn.hour', ctx)).toBe(0);
    expect(computeBuiltInFact('txn.geo_is_home', ctx)).toBe(false);
    expect(computeBuiltInFact('txn.amount_pct_of_monthly_avg', ctx)).toBe(550000); // floor(5500*100/max(1,0))
    expect(computeBuiltInFact('counterparty.is_new', ctx)).toBe(false);
    expect(computeBuiltInFact('counterparty.first_seen_days', ctx)).toBe(2);
    expect(computeBuiltInFact('counterparty.confirmed_fraud', ctx)).toBe(true);
    expect(computeBuiltInFact('counterparty.mins_since_beneficiary_add', ctx)).toBe(90);

    // BILL_PAY has no geo and is not a transfer
    const billPay = makeEvent(6, 'BILL_PAY', '2026-12-10T23:30:00+06:00', {
      account_id: 'A-1',
      amount: 1500,
      biller_category: 'UTILITY',
    });
    const billCtx = { event: billPay, historyEvents: [], account: { balance: 10000 }, fraudulentPayees: new Set() };
    expect(computeBuiltInFact('account.balance', billCtx)).toBe(10000);
    expect(computeBuiltInFact('txn.hour', billCtx)).toBe(23);
    expect(computeBuiltInFact('txn.geo_is_home', billCtx)).toBeNull();
    expect(computeBuiltInFact('txn.amount_pct_of_monthly_avg', billCtx)).toBe(7); // floor(1500*100/20000)
    expect(computeBuiltInFact('counterparty.is_new', billCtx)).toBeNull();
    expect(computeBuiltInFact('counterparty.first_seen_days', billCtx)).toBeNull();
    expect(computeBuiltInFact('counterparty.confirmed_fraud', billCtx)).toBeNull();
    expect(computeBuiltInFact('counterparty.mins_since_beneficiary_add', billCtx)).toBeNull();

    // Non-money-out event (REMITTANCE_IN) returns null for money-out facts
    const rem = makeEvent(7, 'REMITTANCE_IN', '2026-12-10T23:30:00+06:00', {
      account_id: 'A-1',
      amount: 5000,
      source_country: 'AE',
    });
    const remCtx = { event: rem, historyEvents: [], account: { balance: 10000 }, fraudulentPayees: new Set() };
    expect(computeBuiltInFact('account.balance', remCtx)).toBeNull();
    expect(computeBuiltInFact('txn.hour', remCtx)).toBeNull();
    expect(computeBuiltInFact('txn.geo_is_home', remCtx)).toBeNull();
    expect(computeBuiltInFact('txn.amount_pct_of_monthly_avg', remCtx)).toBeNull();

    // New payee with null first_seen and never added as beneficiary
    const newPayeeTransfer = makeEvent(8, 'TRANSFER', '2026-12-10T23:40:00+06:00', {
      account_id: 'A-1',
      amount: 1000,
      geo: 'Dhaka',
      counterparty: { account_id: 'X-FRESH', bank: 'EBL', name: 'Fresh', first_seen: null },
    });
    const freshCtx = {
      event: newPayeeTransfer,
      historyEvents,
      account: { balance: 10000 },
      fraudulentPayees: new Set(['X-FRAUD']),
    };
    expect(computeBuiltInFact('counterparty.is_new', freshCtx)).toBe(true);
    expect(computeBuiltInFact('counterparty.first_seen_days', freshCtx)).toBeNull();
    expect(computeBuiltInFact('counterparty.confirmed_fraud', freshCtx)).toBe(false);
    expect(computeBuiltInFact('counterparty.mins_since_beneficiary_add', freshCtx)).toBeNull();
    expect(computeBuiltInFact('txn.geo_is_home', freshCtx)).toBe(true);
  });

  test('Section A: all counts and card features respect windows, bounds, inclusion, and defaults', () => {
    const historyEvents = [
      // MFS cashouts on A-1 within 90m (seq 2 at exact 90m boundary, seq 3 out of 90m by 1s)
      makeEvent(2, 'MFS_CASHOUT', '2026-12-10T22:00:00+06:00', { account_id: 'A-1', agent_id: 'AG-1', amount: 1000 }),
      makeEvent(3, 'MFS_CASHOUT', '2026-12-10T21:59:59+06:00', { account_id: 'A-1', agent_id: 'AG-OLD', amount: 1000 }),
      // BILL_PAY on A-1 within 20m (23:10 -> included)
      makeEvent(4, 'BILL_PAY', '2026-12-10T23:10:00+06:00', { account_id: 'A-1', amount: 500 }),
      // CARD_TXN on CARD-1 at 23:00 (30m boundary), 23:25 (5m boundary, amt 80), 23:20 (10m boundary, amt 100)
      makeEvent(5, 'CARD_TXN', '2026-12-10T23:00:00+06:00', { account_id: 'A-1', card_id: 'CARD-1', amount: 400 }),
      makeEvent(6, 'CARD_TXN', '2026-12-10T23:20:00+06:00', { account_id: 'A-1', card_id: 'CARD-1', amount: 100 }),
      makeEvent(7, 'CARD_TXN', '2026-12-10T23:25:00+06:00', { account_id: 'A-1', card_id: 'CARD-1', amount: 80 }),
      // Different card CARD-2 must not count for CARD-1
      makeEvent(8, 'CARD_TXN', '2026-12-10T23:26:00+06:00', { account_id: 'A-1', card_id: 'CARD-2', amount: 9999 }),
    ];

    const currentMfs = makeEvent(9, 'MFS_CASHOUT', '2026-12-10T23:30:00+06:00', {
      account_id: 'A-1',
      agent_id: 'AG-2',
      amount: 2000,
    });
    expect(computeHistoricalFeature('f.agents_90m', { event: currentMfs, historyEvents })).toBe(2); // AG-1 + AG-2

    const currentCard = makeEvent(9, 'CARD_TXN', '2026-12-10T23:30:00+06:00', {
      account_id: 'A-1',
      card_id: 'CARD-1',
      amount: 1200,
    });
    const cardCtx = { event: currentCard, historyEvents };
    expect(computeHistoricalFeature('f.bills_20m', cardCtx)).toBe(1);
    expect(computeHistoricalFeature('f.card_30m', cardCtx)).toBe(3); // 23:00, 23:20, 23:25 (current excluded)
    expect(computeHistoricalFeature('f.card_cnt_5m', cardCtx)).toBe(1); // 23:25
    expect(computeHistoricalFeature('f.card_count_10m', cardCtx)).toBe(2); // 23:20, 23:25
    expect(computeHistoricalFeature('f.card_max_120m', cardCtx)).toBe(1200); // current included
    expect(computeHistoricalFeature('f.card_max_30m', cardCtx)).toBe(400); // current excluded
    expect(computeHistoricalFeature('f.card_txn_15m', cardCtx)).toBe(2); // 23:20, 23:25
    expect(computeHistoricalFeature('f.small_card_10m', cardCtx)).toBe(2); // 100 and 80

    // Missing/default checks when no matching card/cashout history
    const emptyCard = makeEvent(2, 'CARD_TXN', '2026-12-10T23:30:00+06:00', {
      account_id: 'A-1',
      card_id: 'CARD-NEW',
    });
    expect(computeHistoricalFeature('f.card_max_30m', { event: emptyCard, historyEvents: [] })).toBeNull();
    expect(computeHistoricalFeature('f.card_max_120m', { event: emptyCard, historyEvents: [] })).toBeNull();
    expect(computeHistoricalFeature('f.card_30m', { event: emptyCard, historyEvents: [] })).toBe(0);
  });

  test('Section B: all cash, transfer, device, and customer features', () => {
    const historyEvents = [
      makeEvent(2, 'MFS_CASHOUT', '2026-12-10T22:45:00+06:00', { account_id: 'A-1', amount: 3000, device_id: 'D-1' }),
      makeEvent(3, 'MFS_CASHOUT', '2026-12-10T23:20:00+06:00', { account_id: 'A-1', amount: 12000, device_id: 'D-1' }),
      makeEvent(4, 'TRANSFER', '2026-12-10T23:10:00+06:00', {
        account_id: 'A-2',
        amount: 15000,
        device_id: 'D-1',
        counterparty: { account_id: 'X-CP', bank: 'EBL', name: 'CP', first_seen: null },
      }),
      makeEvent(5, 'LOGIN', '2026-12-10T22:50:00+06:00', { device_id: 'D-1', success: false }),
      makeEvent(6, 'LOGIN', '2026-12-10T23:05:00+06:00', {
        customer: customer('C-2'),
        device_id: 'D-1',
        success: false,
      }),
      makeEvent(7, 'LOGIN', '2026-12-10T23:15:00+06:00', { device_id: 'D-2', success: false }),
      // Out of 25m window (23:30 - 25m = 23:05, so 22:50 is out for 25m, in for 45m & 60m)
    ];

    const curr = makeEvent(8, 'TRANSFER', '2026-12-10T23:30:00+06:00', {
      account_id: 'A-1',
      device_id: 'D-1',
      amount: 5000,
      counterparty: { account_id: 'X-CP', bank: 'EBL', name: 'CP', first_seen: null },
    });
    const ctx = { event: curr, historyEvents };

    expect(computeHistoricalFeature('f.cash_count_60m', ctx)).toBe(2);
    expect(computeHistoricalFeature('f.cash_max_45m', ctx)).toBe(12000);
    expect(computeHistoricalFeature('f.cashouts_10m', ctx)).toBe(1);
    expect(computeHistoricalFeature('f.cp_senders_30m', ctx)).toBe(2); // A-2 + current A-1
    expect(computeHistoricalFeature('f.cust_amt_60m', ctx)).toBe(15000); // seq 4 TRANSFER (LOGINs lack amount, skipped)
    expect(computeHistoricalFeature('f.dev_big_60m', ctx)).toBe(2); // seq 3 (12000) + seq 4 (15000)
    expect(computeHistoricalFeature('f.dev_fail_30m', ctx)).toBe(1); // seq 6 on D-1 at 23:05
    expect(computeHistoricalFeature('f.dev_people_60m', ctx)).toBe(2); // C-1 and C-2 on D-1
    expect(computeHistoricalFeature('f.devices_60m', ctx)).toBe(2); // D-1 and D-2 for C-1
    expect(computeHistoricalFeature('f.failed_25m', ctx)).toBe(1); // seq 7 at 23:15
    expect(computeHistoricalFeature('f.failed_logins_20m', ctx)).toBe(1); // seq 7
    expect(computeHistoricalFeature('f.failed_logins_30m', ctx)).toBe(1); // seq 7
    expect(computeHistoricalFeature('f.failed_logins_45m', ctx)).toBe(2); // seq 5 + seq 7
    expect(computeHistoricalFeature('f.failed_logins_60m', ctx)).toBe(2); // seq 5 + seq 7

    expect(computeHistoricalFeature('f.cash_max_45m', { event: curr, historyEvents: [] })).toBeNull();
  });

  test('Section C: latest-event and time-since features (floor whole minutes, ts not received_at)', () => {
    const historyEvents = [
      {
        ...makeEvent(2, 'LOGIN', '2026-12-10T22:50:00+06:00', { device_id: 'D-1', success: true }),
        received_at: '2026-12-10T23:29:00+06:00', // deliberately late received_at
      },
      makeEvent(3, 'LOGIN', '2026-12-10T23:00:30+06:00', { device_id: 'D-1', success: false }),
      makeEvent(4, 'SIM_SWAP', '2026-12-10T23:10:20+06:00'),
      makeEvent(5, 'DEVICE_CHANGE', '2026-12-10T23:12:00+06:00', { old_device_id: 'D-1', new_device_id: 'D-NEW' }),
      makeEvent(6, 'PASSWORD_RESET', '2026-12-10T23:15:00+06:00', { device_id: 'D-NEW', method: 'OTP_SMS' }),
      makeEvent(7, 'TRANSFER', '2026-12-10T23:18:00+06:00', { account_id: 'A-1', amount: 1000, memo: 'rent' }),
      makeEvent(8, 'MFS_CASHOUT', '2026-12-10T23:20:00+06:00', { account_id: 'A-1', amount: 500, memo: 'cash agent' }),
    ];

    const curr = makeEvent(9, 'TRANSFER', '2026-12-10T23:30:00+06:00', { account_id: 'A-1', amount: 2000 });
    const ctx = { event: curr, historyEvents };

    expect(computeHistoricalFeature('f.last_memo', ctx)).toBe('rent');
    expect(computeHistoricalFeature('f.last_out_memo', ctx)).toBe('cash agent');
    expect(computeHistoricalFeature('f.last_reset_method', ctx)).toBe('OTP_SMS');
    expect(computeHistoricalFeature('f.mins_since_device_change', ctx)).toBe(18);
    expect(computeHistoricalFeature('f.mins_since_fail', ctx)).toBe(29); // floor(29.5 mins) = 29
    expect(computeHistoricalFeature('f.mins_since_login', ctx)).toBe(40); // uses ts 22:50, not received_at 23:29
    expect(computeHistoricalFeature('f.mins_since_out', ctx)).toBe(10); // latest seq 8 at 23:20
    expect(computeHistoricalFeature('f.mins_since_reset', ctx)).toBe(15);
    expect(computeHistoricalFeature('f.mins_since_sim_swap', ctx)).toBe(19); // floor(19m40s) = 19
    expect(computeHistoricalFeature('f.new_device', ctx)).toBe('D-NEW');

    // Empty history -> all Section C return null
    const emptyCtx = { event: curr, historyEvents: [] };
    for (const k of [
      'f.last_memo',
      'f.last_out_memo',
      'f.last_reset_method',
      'f.mins_since_device_change',
      'f.mins_since_fail',
      'f.mins_since_login',
      'f.mins_since_out',
      'f.mins_since_reset',
      'f.mins_since_sim_swap',
      'f.new_device',
    ]) {
      expect(computeHistoricalFeature(k, emptyCtx)).toBeNull();
    }
  });

  test('Section D: all outgoing transaction features, sums, senders, and max', () => {
    const historyEvents = [
      makeEvent(2, 'TRANSFER', '2026-12-10T22:00:00+06:00', {
        account_id: 'A-1',
        amount: 4000,
        counterparty: { account_id: 'X-TARGET', bank: 'EBL', name: 'T', first_seen: null },
      }),
      makeEvent(3, 'CARD_TXN', '2026-12-10T22:30:00+06:00', { account_id: 'A-1', card_id: 'C-1', amount: 1000 }),
      makeEvent(4, 'BILL_PAY', '2026-12-10T23:00:00+06:00', { account_id: 'A-1', amount: 2000 }),
      makeEvent(5, 'MFS_CASHOUT', '2026-12-10T23:10:00+06:00', { account_id: 'A-1', amount: 3000 }),
      makeEvent(6, 'TRANSFER', '2026-12-10T23:15:00+06:00', {
        account_id: 'A-1',
        amount: 7000,
        counterparty: { account_id: 'X-TARGET', bank: 'EBL', name: 'T', first_seen: '2026-12-01' },
      }),
      makeEvent(7, 'TRANSFER', '2026-12-10T23:20:00+06:00', {
        account_id: 'A-2',
        amount: 500,
        counterparty: { account_id: 'X-TARGET', bank: 'EBL', name: 'T', first_seen: null },
      }),
    ];

    const curr = makeEvent(8, 'TRANSFER', '2026-12-10T23:30:00+06:00', {
      account_id: 'A-1',
      amount: 5000,
      counterparty: { account_id: 'X-TARGET', bank: 'EBL', name: 'T', first_seen: null },
    });
    const ctx = { event: curr, historyEvents };

    expect(computeHistoricalFeature('f.out_cnt_60m', ctx)).toBe(4); // seq 3(22:30), 4(23:00), 5(23:10), 6(23:15)
    expect(computeHistoricalFeature('f.out_count_10m', ctx)).toBe(0); // seq 6 is 15m ago
    expect(computeHistoricalFeature('f.out_count_15m', ctx)).toBe(1); // seq 6 at 23:15 (inclusive)
    expect(computeHistoricalFeature('f.out_count_20m', ctx)).toBe(2); // seq 5 + seq 6
    expect(computeHistoricalFeature('f.out_count_25m', ctx)).toBe(2);
    expect(computeHistoricalFeature('f.out_count_30m', ctx)).toBe(3); // seq 4 + seq 5 + seq 6
    expect(computeHistoricalFeature('f.out_new_sum_90m', ctx)).toBe(4000); // seq 2 (first_seen: null)
    expect(computeHistoricalFeature('f.out_sum_30m_inc', ctx)).toBe(17000); // 2000 + 3000 + 7000 + current 5000
    expect(computeHistoricalFeature('f.out_sum_15m', ctx)).toBe(7000);
    expect(computeHistoricalFeature('f.out_sum_30m', ctx)).toBe(12000);
    expect(computeHistoricalFeature('f.out_sum_60m', ctx)).toBe(13000); // 1000 + 2000 + 3000 + 7000
    expect(computeHistoricalFeature('f.out_sum_90m', ctx)).toBe(17000); // + seq 2 (4000)
    expect(computeHistoricalFeature('f.payers_60m', ctx)).toBe(2); // A-1 (seq 6) and A-2 (seq 7), current excluded
    expect(computeHistoricalFeature('f.senders_15m', ctx)).toBe(2); // A-1 (seq 6 at 15m + current) and A-2 (seq 7 at 10m)
    expect(computeHistoricalFeature('f.senders_to_cp_60m', ctx)).toBe(2); // A-1 and A-2
    expect(computeHistoricalFeature('f.tr_max_60m', ctx)).toBe(7000);

    expect(computeHistoricalFeature('f.tr_max_60m', { event: curr, historyEvents: [] })).toBeNull();
  });

  test('rule compiler supports direct dotted-path fact and feature keywords', () => {
    const res = compileRuleset({
      version: 'R-KW',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [
        {
          id: 'R-CARD-TEST',
          priority: 10,
          enabled: true,
          text: 'If f.small_card_10m >= 3 and txn.geo_is_home is false, then decline it as card testing.',
        },
      ],
    });
    expect(res.success).toBe(true);
    expect(res.compiledRules.rules[0].then.decision).toBe('DECLINE');
    expect(res.compiledRules.rules[0].then.reason).toBe('CARD_TESTING');
  });

  test('computeFact falls back to dotted-path extraction for event fields', () => {
    const ev = makeEvent(2, 'TRANSFER', '2026-12-10T23:00:00+06:00', {
      account_id: 'A-1',
      rail: 'RTGS',
      counterparty: { account_id: 'X-1', bank: 'BRAC', name: 'N', first_seen: null },
    });
    expect(computeFact('rail', { event: ev, historyEvents: [] })).toBe('RTGS');
    expect(computeFact('customer.segment', { event: ev, historyEvents: [] })).toBe('SALARIED');
  });
});
