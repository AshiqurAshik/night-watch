const { compileRuleset } = require('../../src/modules/rules/rule.compiler');
const { evaluateRuleset } = require('../../src/modules/rules/rule.evaluator');
const night0 = require('../fixtures/Night_Watch_Night_0.json');

describe('Rule compiler and evaluator', () => {
  test('compiles valid SESSION_START and RULES_UPDATE rules from Night_Watch_Night_0 fixture', () => {
    const startRules = night0.deliveries[0].event.config.rules;
    const res1 = compileRuleset(startRules);

    expect(res1.success).toBe(true);
    expect(res1.errors).toEqual([]);
    expect(res1.compiledRules.rules).toHaveLength(1);
    expect(res1.compiledRules.rules[0].decision).toBe('DECLINE');
    expect(res1.compiledRules.rules[0].reason_code).toBe('ACCOUNT_TAKEOVER');
    expect(res1.compiledRules.rules[0].actions).toEqual(['FREEZE_ACCOUNT']);
    expect(res1.compiledRules.rules[0].stop_on_match).toBe(true);

    const updateRules = night0.deliveries[4].event.rules;
    const res2 = compileRuleset(updateRules);

    expect(res2.success).toBe(true);
    expect(res2.compiledRules.rules).toHaveLength(2);
    expect(res2.compiledRules.rules[0].id).toBe('R-ATO-02');
    expect(res2.compiledRules.rules[1].id).toBe('R-ATO-03');
    expect(res2.compiledRules.rules[1].decision).toBe('HOLD');
    expect(res2.compiledRules.rules[1].stop_on_match).toBe(false);
  });

  test('fails compilation when rule text cannot be parsed or lacks decision/reason', () => {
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

  test('evaluates compiled rules against history events using event.ts (not received_at)', () => {
    const updateRules = night0.deliveries[4].event.rules;
    const { compiledRules } = compileRuleset(updateRules);

    const historyEvents = [
      night0.deliveries[1].event, // LOGIN fail 22:40
      night0.deliveries[2].event, // LOGIN fail 23:03 (received_at 23:06:10, ts 23:03:00)
      night0.deliveries[3].event, // SIM_SWAP 23:05
    ];
    const transferEvent = night0.deliveries[5].event; // TRANSFER 23:20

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
});
