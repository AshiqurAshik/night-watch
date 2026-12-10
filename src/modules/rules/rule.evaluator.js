const { DECISIONS } = require('../../utils/constants');
const { computeFact } = require('../decisions/facts.engine');

const DECISION_SEVERITY = {
  [DECISIONS.APPROVE]: 1,
  [DECISIONS.HOLD]: 2,
  [DECISIONS.DECLINE]: 3,
};

function compareValues(actual, op, expected) {
  if (actual === null || actual === undefined) return false;
  switch (op) {
    case '<=':
      return actual <= expected;
    case '<':
      return actual < expected;
    case '>=':
      return actual >= expected;
    case '>':
      return actual > expected;
    case '==':
      return actual === expected;
    default:
      return false;
  }
}

function evaluateNode(node, context, factsOut) {
  if (!node) return false;

  if (node.op === 'AND') {
    let allTrue = true;
    for (const child of node.children) {
      const childResult = evaluateNode(child, context, factsOut);
      if (!childResult) allTrue = false;
    }
    return allTrue;
  }

  if (node.op === 'OR') {
    let anyTrue = false;
    for (const child of node.children) {
      const childResult = evaluateNode(child, context, factsOut);
      if (childResult) anyTrue = true;
    }
    return anyTrue;
  }

  if (node.op === 'NOT') {
    return !evaluateNode(node.child, context, factsOut);
  }

  switch (node.type) {
    case 'FACT_COMPARE': {
      const val = computeFact(node.fact, context);
      factsOut[node.fact] = val;
      return compareValues(val, node.op, node.value);
    }
    case 'FACT_EQ': {
      const val = computeFact(node.fact, context);
      factsOut[node.fact] = val;
      return val === node.value;
    }
    case 'FACT_CONTAINS': {
      const val = computeFact(node.fact, context);
      factsOut[node.fact] = val;
      return typeof val === 'string' && val.toLowerCase().includes(node.value);
    }
    case 'EVENT_TYPE':
      return context.event.type === node.value;
    case 'AMOUNT_COMPARE':
      return compareValues(context.event.amount, node.op, node.value);
    case 'CUSTOMER_EQ':
      return Boolean(context.event.customer && context.event.customer[node.field] === node.value);
    case 'CUSTOMER_COMPARE':
      return Boolean(
        context.event.customer &&
          compareValues(context.event.customer[node.field], node.op, node.value)
      );
    case 'EVENT_FIELD_EQ':
      return context.event[node.field] === node.value;
    case 'MEMO_CONTAINS':
      return (
        typeof context.event.memo === 'string' &&
        context.event.memo.toLowerCase().includes(node.value)
      );
    case 'ACCOUNT_FROZEN':
      return Boolean(context.account && context.account.is_frozen) === node.value;
    default:
      return false;
  }
}

function evaluateRuleset(compiledRules, context) {
  const facts = {};
  const matchedRules = [];
  const reasonCodes = [];
  const actions = [];
  let chosenDecision = null;

  const rules = (compiledRules && compiledRules.rules) || [];
  for (const rule of rules) {
    if (!rule.enabled) continue;

    const matched = evaluateNode(rule.condition, context, facts);
    if (matched) {
      matchedRules.push(rule.id);
      if (rule.reason_code && !reasonCodes.includes(rule.reason_code)) {
        reasonCodes.push(rule.reason_code);
      }
      for (const action of rule.actions || []) {
        if (!actions.includes(action)) {
          actions.push(action);
        }
      }

      if (
        chosenDecision === null ||
        (DECISION_SEVERITY[rule.decision] || 0) > (DECISION_SEVERITY[chosenDecision] || 0)
      ) {
        chosenDecision = rule.decision;
      }

      if (rule.stop_on_match) {
        break;
      }
    }
  }

  if (matchedRules.length === 0) {
    const def = (compiledRules && compiledRules.default) || {
      decision: DECISIONS.APPROVE,
      reason: 'NONE',
    };
    return {
      decision: def.decision,
      reason_codes: [def.reason],
      matched_rules: [],
      actions: [],
      facts,
      explanation: `${def.decision} by default (${def.reason}).`,
    };
  }

  const factSummary = Object.entries(facts)
    .map(([k, v]) => `${k}=${v}`)
    .join(', ');

  return {
    decision: chosenDecision,
    reason_codes: reasonCodes,
    matched_rules: matchedRules,
    actions,
    facts,
    explanation: `${chosenDecision} by ${matchedRules.join(', ')} (${reasonCodes.join(', ')}); facts: ${factSummary}.`,
  };
}

module.exports = {
  evaluateRuleset,
};
