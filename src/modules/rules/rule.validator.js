const { RULE_DECISIONS, RULE_REASON_CODES } = require('../../utils/constants');

const VALID_OPERATORS = new Set([
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'in',
  'not_in',
  'contains_any',
  'is_missing',
]);

const MAX_CONDITION_DEPTH = 5;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateRulesetStructure(rawRules) {
  const errors = [];

  if (!isPlainObject(rawRules)) {
    return ['Ruleset must be a JSON object.'];
  }

  if (typeof rawRules.version !== 'string' || rawRules.version.trim().length === 0) {
    errors.push('Ruleset version must be a non-empty string.');
  }

  if (!isPlainObject(rawRules.default)) {
    errors.push('Ruleset default must be an object.');
  } else {
    if (!RULE_DECISIONS.has(rawRules.default.decision)) {
      errors.push(`Invalid default decision: ${rawRules.default.decision}`);
    }
    if (!RULE_REASON_CODES.has(rawRules.default.reason)) {
      errors.push(`Invalid default reason: ${rawRules.default.reason}`);
    }
  }

  if (!Array.isArray(rawRules.rules)) {
    errors.push('Ruleset rules must be an array.');
    return errors;
  }

  const seenIds = new Set();
  rawRules.rules.forEach((rule, index) => {
    if (!isPlainObject(rule)) {
      errors.push(`Rule at index ${index} must be an object.`);
      return;
    }

    if (typeof rule.id !== 'string' || rule.id.trim().length === 0) {
      errors.push(`Rule at index ${index} must have a non-empty string id.`);
    } else if (seenIds.has(rule.id)) {
      errors.push(`Duplicate rule id: ${rule.id}`);
    } else {
      seenIds.add(rule.id);
    }

    if (typeof rule.priority !== 'number' || !Number.isFinite(rule.priority)) {
      errors.push(`Rule ${rule.id || index} priority must be a finite number.`);
    }

    if (typeof rule.enabled !== 'boolean') {
      errors.push(`Rule ${rule.id || index} enabled must be a boolean.`);
    }

    if (typeof rule.text !== 'string' || rule.text.trim().length === 0) {
      errors.push(`Rule ${rule.id || index} text must be a non-empty string.`);
    }
  });

  return errors;
}

function validateConditionNode(node, ruleId, depth, errors) {
  if (depth > MAX_CONDITION_DEPTH) {
    errors.push(`Rule ${ruleId} exceeds maximum condition nesting depth of ${MAX_CONDITION_DEPTH}.`);
    return;
  }

  if (!isPlainObject(node)) {
    errors.push(`Rule ${ruleId} has invalid condition node.`);
    return;
  }

  if (Object.prototype.hasOwnProperty.call(node, 'all')) {
    if (!Array.isArray(node.all)) {
      errors.push(`Rule ${ruleId} "all" condition must be an array.`);
      return;
    }
    for (const child of node.all) {
      validateConditionNode(child, ruleId, depth + 1, errors);
    }
    return;
  }

  if (Object.prototype.hasOwnProperty.call(node, 'any')) {
    if (!Array.isArray(node.any)) {
      errors.push(`Rule ${ruleId} "any" condition must be an array.`);
      return;
    }
    for (const child of node.any) {
      validateConditionNode(child, ruleId, depth + 1, errors);
    }
    return;
  }

  if (Object.prototype.hasOwnProperty.call(node, 'not')) {
    validateConditionNode(node.not, ruleId, depth + 1, errors);
    return;
  }

  if (typeof node.fact !== 'string' || node.fact.trim().length === 0) {
    errors.push(`Rule ${ruleId} predicate must specify a fact.`);
    return;
  }

  if (!VALID_OPERATORS.has(node.op)) {
    errors.push(`Rule ${ruleId} has unsupported operator: ${node.op}`);
    return;
  }

  if (['gt', 'gte', 'lt', 'lte'].includes(node.op)) {
    if (typeof node.value !== 'number' || !Number.isFinite(node.value)) {
      errors.push(`Rule ${ruleId} operator ${node.op} requires a numeric value.`);
    }
  } else if (['in', 'not_in', 'contains_any'].includes(node.op)) {
    if (!Array.isArray(node.value)) {
      errors.push(`Rule ${ruleId} operator ${node.op} requires an array value.`);
    } else if (node.op === 'contains_any' && node.value.some((v) => typeof v !== 'string')) {
      errors.push(`Rule ${ruleId} operator contains_any requires string elements.`);
    }
  }
}

function validateCompiledRuleAst(ruleAst, ruleId) {
  const errors = [];

  if (!ruleAst || !isPlainObject(ruleAst.then)) {
    errors.push(`Rule ${ruleId} is missing "then" block.`);
    return errors;
  }

  if (!RULE_DECISIONS.has(ruleAst.then.decision)) {
    errors.push(`Rule ${ruleId} has invalid decision: ${ruleAst.then.decision}`);
  }

  if (!RULE_REASON_CODES.has(ruleAst.then.reason)) {
    errors.push(`Rule ${ruleId} has invalid reason: ${ruleAst.then.reason}`);
  }

  if (typeof ruleAst.then.freeze !== 'boolean') {
    errors.push(`Rule ${ruleId} then.freeze must be a boolean.`);
  }

  if (typeof ruleAst.stop !== 'boolean') {
    errors.push(`Rule ${ruleId} stop must be a boolean.`);
  }

  if (!ruleAst.when) {
    errors.push(`Rule ${ruleId} has empty "when" condition.`);
  } else {
    validateConditionNode(ruleAst.when, ruleId, 1, errors);
  }

  return errors;
}

module.exports = {
  VALID_OPERATORS,
  MAX_CONDITION_DEPTH,
  validateRulesetStructure,
  validateConditionNode,
  validateCompiledRuleAst,
};
