const { DECISIONS, REASON_CODES } = require('../../utils/constants');
const { computeFact } = require('../decisions/facts.engine');
const { BUILT_IN_FACT_KEYS, HISTORICAL_FEATURE_KEYS } = require('./keyword.registry');

const TRACKED_FACT_KEYS = new Set([...BUILT_IN_FACT_KEYS, ...HISTORICAL_FEATURE_KEYS]);

function compareCodePointAsc(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isMissingValue(val) {
  return val === null || val === undefined;
}

function isFiniteNumber(val) {
  return typeof val === 'number' && Number.isFinite(val);
}

function normalizeNfcLower(str) {
  return str.normalize('NFC').toLowerCase();
}

function evaluateOperator(actual, op, expected) {
  if (op === 'is_missing') {
    return isMissingValue(actual);
  }

  // Missing/null facts return false for every operator except is_missing (including neq & not_in)
  if (isMissingValue(actual)) {
    return false;
  }

  switch (op) {
    case 'eq':
      return actual === expected;

    case 'neq':
      return actual !== expected;

    case 'gt':
      return isFiniteNumber(actual) && isFiniteNumber(expected) && actual > expected;

    case 'gte':
      return isFiniteNumber(actual) && isFiniteNumber(expected) && actual >= expected;

    case 'lt':
      return isFiniteNumber(actual) && isFiniteNumber(expected) && actual < expected;

    case 'lte':
      return isFiniteNumber(actual) && isFiniteNumber(expected) && actual <= expected;

    case 'in':
      return Array.isArray(expected) && expected.some((item) => actual === item);

    case 'not_in':
      return Array.isArray(expected) && !expected.some((item) => actual === item);

    case 'contains_any': {
      if (typeof actual !== 'string' || !Array.isArray(expected)) {
        return false;
      }
      const haystack = normalizeNfcLower(actual);
      return expected.some(
        (needle) => typeof needle === 'string' && haystack.includes(normalizeNfcLower(needle))
      );
    }

    default:
      return false;
  }
}

function evaluateCondition(node, context, factsOut) {
  if (!node || typeof node !== 'object') return false;

  if (Object.prototype.hasOwnProperty.call(node, 'all')) {
    const items = Array.isArray(node.all) ? node.all : [];
    if (items.length === 0) return true;
    let allTrue = true;
    for (const child of items) {
      if (!evaluateCondition(child, context, factsOut)) {
        allTrue = false;
      }
    }
    return allTrue;
  }

  if (Object.prototype.hasOwnProperty.call(node, 'any')) {
    const items = Array.isArray(node.any) ? node.any : [];
    if (items.length === 0) return false;
    let anyTrue = false;
    for (const child of items) {
      if (evaluateCondition(child, context, factsOut)) {
        anyTrue = true;
      }
    }
    return anyTrue;
  }

  if (Object.prototype.hasOwnProperty.call(node, 'not')) {
    return !evaluateCondition(node.not, context, factsOut);
  }

  const val = computeFact(node.fact, context);
  if (typeof node.fact === 'string' && TRACKED_FACT_KEYS.has(node.fact)) {
    factsOut[node.fact] = val;
  }

  return evaluateOperator(val, node.op, node.value);
}

function evaluateRuleset(compiledRules, context) {
  const facts = {};
  const matchedRules = [];
  const reasonCodes = [];
  let chosenDecision = null;
  let shouldFreeze = false;

  const rawRules = (compiledRules && compiledRules.rules) || [];
  const rules = [...rawRules].sort((a, b) => {
    if (a.priority !== b.priority) {
      return a.priority - b.priority;
    }
    return compareCodePointAsc(a.id, b.id);
  });

  for (const rule of rules) {
    if (!rule.enabled) continue;

    const matched = evaluateCondition(rule.when, context, facts);
    if (matched) {
      matchedRules.push(rule.id);

      const outcome = rule.then || {};
      chosenDecision = outcome.decision;

      if (outcome.reason && !reasonCodes.includes(outcome.reason)) {
        reasonCodes.push(outcome.reason);
      }

      if (outcome.decision === DECISIONS.DECLINE && outcome.freeze === true) {
        shouldFreeze = true;
      }

      if (rule.stop === true) {
        break;
      }
    }
  }

  if (matchedRules.length === 0) {
    const def = (compiledRules && compiledRules.default) || {
      decision: DECISIONS.APPROVE,
      reason: REASON_CODES.NONE,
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

  const actions = chosenDecision === DECISIONS.DECLINE && shouldFreeze ? ['FREEZE'] : [];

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
  evaluateOperator,
  evaluateCondition,
  evaluateRuleset,
  compareCodePointAsc,
};
