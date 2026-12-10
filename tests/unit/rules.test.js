const { compileRuleset } = require('../../src/modules/rules/rule.compiler');
const { evaluateRuleset, evaluateOperator, evaluateCondition } = require('../../src/modules/rules/rule.evaluator');
const { computeFact } = require('../../src/modules/decisions/facts.engine');
const night0 = require('../fixtures/Night_Watch_Night_0.json');

describe('Natural Language Rule Engine', () => {
  test('compiles Night_Watch_Night_0 rules into structured { id, priority, enabled, when, then, stop } format', () => {
    const startRules = night0.deliveries[0].event.config.rules;
    const res1 = compileRuleset(startRules);

    expect(res1.success).toBe(true);
    expect(res1.errors).toEqual([]);
    expect(res1.compiledRules.rules).toHaveLength(1);
    expect(res1.compiledRules.rules[0]).toMatchObject({
      id: 'R-ATO-02',
      priority: 10,
      enabled: true,
      then: {
        decision: 'DECLINE',
        reason: 'ACCOUNT_TAKEOVER',
        freeze: true,
      },
      stop: true,
    });
    expect(res1.compiledRules.rules[0].when).toHaveProperty('all');

    const updateRules = night0.deliveries[4].event.rules;
    const res2 = compileRuleset(updateRules);

    expect(res2.success).toBe(true);
    expect(res2.compiledRules.rules).toHaveLength(2);
    expect(res2.compiledRules.rules[0].id).toBe('R-ATO-02');
    expect(res2.compiledRules.rules[1]).toMatchObject({
      id: 'R-ATO-03',
      then: {
        decision: 'HOLD',
        reason: 'ACCOUNT_TAKEOVER',
        freeze: false,
      },
      stop: false,
    });
  });

  test('fails compilation when rule text cannot be parsed, lacks decision/reason, or exceeds 5 nesting levels', () => {
    const badRuleset = {
      version: 'R-BAD',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [
        {
          id: 'R-999',
          priority: 10,
          enabled: true,
          text: 'Do something completely unrecognized with magic crystals.',
        },
      ],
    };

    const result = compileRuleset(badRuleset);
    expect(result.success).toBe(false);
    expect(result.compiledRules).toBeNull();
    expect(result.errors.length).toBeGreaterThan(0);

    // 6-level nesting via explicit parens/not should fail validation (> 5 levels)
    const deepNested = compileRuleset({
      version: 'R-DEEP',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [
        {
          id: 'R-DEEP-1',
          priority: 10,
          enabled: true,
          text: 'If not (not (not (not (not (event.amount > 100))))), then hold it for the analysts as card testing.',
        },
      ],
    });
    expect(deepNested.success).toBe(false);
    expect(deepNested.errors.some((e) => e.includes('depth'))).toBe(true);
  });

  test('fails compilation for duplicate rule ids or invalid default decision', () => {
    const badDefault = compileRuleset({
      version: 'R-BAD-2',
      default: { decision: 'MAYBE', reason: 'NONE' },
      rules: [],
    });
    expect(badDefault.success).toBe(false);

    const duplicateIds = compileRuleset({
      version: 'R-DUP',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [
        {
          id: 'R-1',
          priority: 10,
          enabled: true,
          text: 'If the amount is 50000 Taka or more, then hold it for the analysts as an account takeover.',
        },
        {
          id: 'R-1',
          priority: 20,
          enabled: true,
          text: 'If the amount is 100000 Taka or more, then decline it as a mule activity.',
        },
      ],
    });
    expect(duplicateIds.success).toBe(false);
  });

  test('supports all 10 operators with strict types, missing/null semantics, and Unicode NFC contains_any', () => {
    // Missing/null returns false for every operator except is_missing (including neq and not_in!)
    expect(evaluateOperator(null, 'is_missing', undefined)).toBe(true);
    expect(evaluateOperator(undefined, 'is_missing', undefined)).toBe(true);
    expect(evaluateOperator(0, 'is_missing', undefined)).toBe(false);

    for (const op of ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'not_in', 'contains_any']) {
      expect(evaluateOperator(null, op, 'x')).toBe(false);
      expect(evaluateOperator(undefined, op, ['x'])).toBe(false);
    }

    // Strict JSON types & case sensitivity
    expect(evaluateOperator('Dhaka', 'eq', 'Dhaka')).toBe(true);
    expect(evaluateOperator('Dhaka', 'eq', 'dhaka')).toBe(false);
    expect(evaluateOperator('100', 'eq', 100)).toBe(false);
    expect(evaluateOperator('100', 'gt', 50)).toBe(false);
    expect(evaluateOperator(100, 'gt', 50)).toBe(true);
    expect(evaluateOperator(100, 'gte', 100)).toBe(true);
    expect(evaluateOperator(99, 'lt', 100)).toBe(true);
    expect(evaluateOperator(100, 'lte', 100)).toBe(true);

    // in / not_in
    expect(evaluateOperator('NPSB', 'in', ['NPSB', 'RTGS'])).toBe(true);
    expect(evaluateOperator('BEFTN', 'not_in', ['NPSB', 'RTGS'])).toBe(true);
    expect(evaluateOperator('NPSB', 'not_in', ['NPSB', 'RTGS'])).toBe(false);

    // contains_any with Unicode NFC normalization and lowercase (NFD Cafe\u0301 matches NFC café)
    expect(evaluateOperator('Urgent Cafe\u0301 transfer', 'contains_any', ['CAFÉ', 'crypto'])).toBe(true);
    expect(evaluateOperator(12345, 'contains_any', ['123'])).toBe(false);

    // Empty all is true; empty any is false
    expect(evaluateCondition({ all: [] }, { event: {} }, {})).toBe(true);
    expect(evaluateCondition({ any: [] }, { event: {} }, {})).toBe(false);
  });

  test('supports event.<path> extraction and treats unknown keywords as missing', () => {
    const ev = {
      type: 'TRANSFER',
      amount: 12000,
      customer: { home_geo: 'Rajshahi', segment: 'SALARIED' },
    };

    expect(computeFact('event.amount', { event: ev, historyEvents: [] })).toBe(12000);
    expect(computeFact('event.customer.home_geo', { event: ev, historyEvents: [] })).toBe('Rajshahi');
    expect(computeFact('event.missing_field', { event: ev, historyEvents: [] })).toBeNull();
    expect(computeFact('f.nonexistent_feature', { event: ev, historyEvents: [] })).toBeNull();
    expect(computeFact('made_up.keyword', { event: ev, historyEvents: [] })).toBeNull();
  });

  test('evaluates enabled rules by priority ascending, then code-point ID ascending, applying stop and freeze rules', () => {
    const compiled = {
      version: 'R-ORD',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [
        {
          id: 'R-2',
          priority: 10,
          enabled: true,
          when: { fact: 'event.amount', op: 'gte', value: 1000 },
          then: { decision: 'HOLD', reason: 'CARD_TESTING', freeze: false },
          stop: false,
        },
        {
          id: 'R-10',
          priority: 10,
          enabled: true,
          when: { fact: 'event.amount', op: 'gte', value: 1000 },
          then: { decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: true },
          stop: false,
        },
        {
          id: 'R-DISABLED',
          priority: 1,
          enabled: false,
          when: { all: [] },
          then: { decision: 'DECLINE', reason: 'MULE_ACTIVITY', freeze: true },
          stop: true,
        },
        {
          id: 'R-AFTER',
          priority: 20,
          enabled: true,
          when: { fact: 'event.amount', op: 'gte', value: 1000 },
          then: { decision: 'HOLD', reason: 'DORMANT_REACTIVATION', freeze: false },
          stop: true,
        },
      ],
    };

    // Code-point order at priority 10: 'R-10' < 'R-2' ('1' is U+0031 < '2' U+0032), then priority 20: 'R-AFTER'
    const res = evaluateRuleset(compiled, {
      event: { type: 'TRANSFER', amount: 5000 },
      historyEvents: [],
    });

    expect(res.matched_rules).toEqual(['R-10', 'R-2', 'R-AFTER']);
    expect(res.decision).toBe('HOLD');
    expect(res.reason_codes).toEqual(['ACCOUNT_TAKEOVER', 'CARD_TESTING', 'DORMANT_REACTIVATION']);
    expect(res.actions).toEqual([]);
  });

  test('stops evaluation when matching rule has stop: true and uses default when nothing matches', () => {
    const compiled = {
      version: 'R-STOP',
      default: { decision: 'HOLD', reason: 'DORMANT_REACTIVATION' },
      rules: [
        {
          id: 'R-A',
          priority: 10,
          enabled: true,
          when: { fact: 'event.amount', op: 'gte', value: 50000 },
          then: { decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: true },
          stop: true,
        },
        {
          id: 'R-B',
          priority: 20,
          enabled: true,
          when: { fact: 'event.amount', op: 'gte', value: 10000 },
          then: { decision: 'APPROVE', reason: 'NONE', freeze: false },
          stop: false,
        },
      ],
    };

    const stopRes = evaluateRuleset(compiled, {
      event: { type: 'TRANSFER', amount: 60000 },
      historyEvents: [],
    });
    expect(stopRes.matched_rules).toEqual(['R-A']);
    expect(stopRes.decision).toBe('DECLINE');
    expect(stopRes.actions).toEqual(['FREEZE']);

    const defaultRes = evaluateRuleset(compiled, {
      event: { type: 'TRANSFER', amount: 500 },
      historyEvents: [],
    });
    expect(defaultRes.matched_rules).toEqual([]);
    expect(defaultRes.decision).toBe('HOLD');
    expect(defaultRes.reason_codes).toEqual(['DORMANT_REACTIVATION']);
    expect(defaultRes.actions).toEqual([]);
  });

  test('evaluates compiled Night_Watch_Night_0 rules against history events using event.ts', () => {
    const updateRules = night0.deliveries[4].event.rules;
    const { compiledRules } = compileRuleset(updateRules);

    const historyEvents = [
      night0.deliveries[1].event,
      night0.deliveries[2].event,
      night0.deliveries[3].event,
    ];
    const transferEvent = night0.deliveries[5].event;

    const evaluation = evaluateRuleset(compiledRules, {
      event: transferEvent,
      historyEvents,
      account: { is_frozen: false },
      session: {},
      fraudulentPayees: new Set(),
    });

    expect(evaluation.decision).toBe('HOLD');
    expect(evaluation.reason_codes).toEqual(['ACCOUNT_TAKEOVER']);
    expect(evaluation.matched_rules).toEqual(['R-ATO-03']);
    expect(evaluation.facts).toEqual({
      'f.mins_since_sim_swap': 15,
      'counterparty.is_new': true,
      'f.out_count_10m': 0,
      'f.failed_logins_45m': 2,
    });
  });

  test('parses 5-level nested conditions and compiles quickly within 8 seconds', () => {
    const start = Date.now();
    const res = compileRuleset({
      version: 'R-5LVL',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [
        {
          id: 'R-NESTED',
          priority: 10,
          enabled: true,
          text: 'If event.type is "TRANSFER" and (event.amount >= 5000 or (txn.geo_is_home is false and not (event.rail in ["INTERNAL"]))), then hold it for the analysts as social engineering scam.',
        },
      ],
    });
    const elapsedMs = Date.now() - start;

    expect(res.success).toBe(true);
    expect(elapsedMs).toBeLessThan(8000);
  });

  test('parses all English phrasing variants (memo lists, neither/nor, When..., segments, dormancy, age, pct, in/not_in/is_missing)', () => {
    const ruleset = {
      version: 'R-VARIANTS',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [
        {
          id: 'R-MEMO',
          priority: 10,
          enabled: true,
          text: 'If memo contains "urgent" or "crypto" and rail is NPSB and entry mode is ONLINE, then hold it for the analysts as social engineering scam.',
        },
        {
          id: 'R-DORMANT',
          priority: 20,
          enabled: true,
          text: "When customer's segment is business and customer has been dormant for 90 days or more and the account age is 30 days or less, decline it as dormant reactivation.",
        },
        {
          id: 'R-PCT',
          priority: 30,
          enabled: true,
          text: 'If the amount is more than 1000 Taka and the amount is less than 50000 Taka and the amount is at least 300% of monthly average, then hold it for the analysts as mule activity.',
        },
        {
          id: 'R-NEITHER',
          priority: 40,
          enabled: true,
          text: 'If neither event.rail is INTERNAL nor counterparty.first_seen is missing and event.merchant.country is not one of ["BD", "SG"], then hold it for the analysts as card testing.',
        },
      ],
    };

    const compiled = compileRuleset(ruleset);
    expect(compiled.success).toBe(true);
    expect(compiled.compiledRules.rules).toHaveLength(4);
    expect(compiled.compiledRules.rules[0].when.all[0]).toEqual({
      fact: 'event.memo',
      op: 'contains_any',
      value: ['urgent', 'crypto'],
    });
    expect(compiled.compiledRules.rules[1].then.reason).toBe('DORMANT_REACTIVATION');
    expect(compiled.compiledRules.rules[3].when.all[0]).toHaveProperty('not');

    // Verify validator rejects bad structures cleanly
    expect(compileRuleset('not-obj').success).toBe(false);
    expect(compileRuleset({ version: '', default: null, rules: 'nope' }).success).toBe(false);
    expect(
      compileRuleset({
        version: 'R-X',
        default: { decision: 'APPROVE', reason: 'NONE' },
        rules: [{ id: '', priority: 'x', enabled: 'yes', text: '' }],
      }).success
    ).toBe(false);
  });
});
