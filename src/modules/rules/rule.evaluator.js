const { DECISIONS, EVENT_TYPES } = require('../../utils/constants');
const { OUTGOING_PAYMENT_TYPES } = require('./keyword.registry');

const DECISION_SEVERITY = {
  [DECISIONS.APPROVE]: 1,
  [DECISIONS.HOLD]: 2,
  [DECISIONS.DECLINE]: 3,
};

function minutesBetween(laterTs, earlierTs) {
  const diffMs = new Date(laterTs).getTime() - new Date(earlierTs).getTime();
  return Math.floor(diffMs / 60000);
}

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

function computeFact(factName, node, context) {
  const { event, historyEvents, fraudulentPayees } = context;
  const eventMs = new Date(event.ts).getTime();
  const customerId = event.customer ? event.customer.id : null;
  const accountId = event.account_id || null;

  if (factName === 'f.mins_since_sim_swap') {
    let latestMs = null;
    for (const prev of historyEvents) {
      if (
        prev.type === EVENT_TYPES.SIM_SWAP &&
        prev.customer &&
        prev.customer.id === customerId
      ) {
        const tsMs = new Date(prev.ts).getTime();
        if (tsMs <= eventMs && (latestMs === null || tsMs > latestMs)) {
          latestMs = tsMs;
        }
      }
    }
    return latestMs === null ? null : Math.floor((eventMs - latestMs) / 60000);
  }

  if (factName === 'f.mins_since_password_reset') {
    let latestMs = null;
    for (const prev of historyEvents) {
      if (
        prev.type === EVENT_TYPES.PASSWORD_RESET &&
        prev.customer &&
        prev.customer.id === customerId
      ) {
        const tsMs = new Date(prev.ts).getTime();
        if (tsMs <= eventMs && (latestMs === null || tsMs > latestMs)) {
          latestMs = tsMs;
        }
      }
    }
    return latestMs === null ? null : Math.floor((eventMs - latestMs) / 60000);
  }

  if (factName === 'f.mins_since_device_change') {
    let latestMs = null;
    for (const prev of historyEvents) {
      if (
        prev.type === EVENT_TYPES.DEVICE_CHANGE &&
        prev.customer &&
        prev.customer.id === customerId
      ) {
        const tsMs = new Date(prev.ts).getTime();
        if (tsMs <= eventMs && (latestMs === null || tsMs > latestMs)) {
          latestMs = tsMs;
        }
      }
    }
    return latestMs === null ? null : Math.floor((eventMs - latestMs) / 60000);
  }

  if (factName.startsWith('f.failed_logins_')) {
    const windowMins = node.window_mins || Number(factName.replace(/^f\.failed_logins_(\d+)m$/, '$1'));
    const minMs = eventMs - windowMins * 60000;
    let count = 0;
    for (const prev of historyEvents) {
      if (
        prev.type === EVENT_TYPES.LOGIN &&
        prev.success === false &&
        prev.customer &&
        prev.customer.id === customerId
      ) {
        const tsMs = new Date(prev.ts).getTime();
        if (tsMs >= minMs && tsMs <= eventMs) {
          count += 1;
        }
      }
    }
    return count;
  }

  if (factName.startsWith('f.out_count_')) {
    const windowMins = node.window_mins || Number(factName.replace(/^f\.out_count_(\d+)m$/, '$1'));
    const allowedTypes = new Set(node.event_types || OUTGOING_PAYMENT_TYPES);
    const minMs = eventMs - windowMins * 60000;
    let count = 0;
    for (const prev of historyEvents) {
      if (
        allowedTypes.has(prev.type) &&
        prev.account_id === accountId &&
        prev.decision !== DECISIONS.DECLINE
      ) {
        const tsMs = new Date(prev.ts).getTime();
        if (tsMs >= minMs && tsMs <= eventMs) {
          count += 1;
        }
      }
    }
    return count;
  }

  if (factName.startsWith('f.out_sum_')) {
    const windowMins = node.window_mins || Number(factName.replace(/^f\.out_sum_(\d+)m$/, '$1'));
    const allowedTypes = new Set(node.event_types || OUTGOING_PAYMENT_TYPES);
    const minMs = eventMs - windowMins * 60000;
    let sum = 0;
    for (const prev of historyEvents) {
      if (
        allowedTypes.has(prev.type) &&
        prev.account_id === accountId &&
        prev.decision !== DECISIONS.DECLINE
      ) {
        const tsMs = new Date(prev.ts).getTime();
        if (tsMs >= minMs && tsMs <= eventMs) {
          sum += Number(prev.amount || 0);
        }
      }
    }
    return sum;
  }

  if (factName.startsWith('f.in_count_')) {
    const windowMins = node.window_mins || Number(factName.replace(/^f\.in_count_(\d+)m$/, '$1'));
    const minMs = eventMs - windowMins * 60000;
    let count = 0;
    for (const prev of historyEvents) {
      if (
        (prev.type === EVENT_TYPES.REMITTANCE_IN || prev.type === EVENT_TYPES.SALARY_CREDIT) &&
        prev.account_id === accountId
      ) {
        const tsMs = new Date(prev.ts).getTime();
        if (tsMs >= minMs && tsMs <= eventMs) {
          count += 1;
        }
      }
    }
    return count;
  }

  if (factName === 'counterparty.is_new') {
    if (!event.counterparty || !event.counterparty.account_id) {
      return false;
    }
    if (event.counterparty.first_seen !== null && event.counterparty.first_seen !== undefined) {
      return false;
    }
    const targetPayee = event.counterparty.account_id;
    for (const prev of historyEvents) {
      if (
        prev.customer &&
        prev.customer.id === customerId &&
        prev.decision !== DECISIONS.DECLINE
      ) {
        if (prev.counterparty && prev.counterparty.account_id === targetPayee) {
          return false;
        }
        if (prev.beneficiary && prev.beneficiary.account_id === targetPayee) {
          return false;
        }
      }
    }
    return true;
  }

  if (factName === 'counterparty.is_fraudulent') {
    if (!event.counterparty || !event.counterparty.account_id) {
      return false;
    }
    return fraudulentPayees.has(event.counterparty.account_id);
  }

  if (factName === 'geo.outside_home') {
    if (!event.geo || !event.customer || !event.customer.home_geo) {
      return false;
    }
    return event.geo !== event.customer.home_geo;
  }

  return null;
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
      const val = computeFact(node.fact, node, context);
      factsOut[node.fact] = val;
      return compareValues(val, node.op, node.value);
    }
    case 'FACT_EQ': {
      const val = computeFact(node.fact, node, context);
      factsOut[node.fact] = val;
      return val === node.value;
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
  minutesBetween,
};
