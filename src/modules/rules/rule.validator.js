const { RULE_DECISIONS, RULE_REASON_CODES } = require('../../utils/constants');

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

function validateCompiledRuleAst(ruleAst, ruleId) {
  const errors = [];

  if (!RULE_DECISIONS.has(ruleAst.decision)) {
    errors.push(`Rule ${ruleId} has invalid decision: ${ruleAst.decision}`);
  }

  if (!RULE_REASON_CODES.has(ruleAst.reason_code)) {
    errors.push(`Rule ${ruleId} has invalid reason_code: ${ruleAst.reason_code}`);
  }

  if (!ruleAst.condition) {
    errors.push(`Rule ${ruleId} has empty condition.`);
  }

  return errors;
}

module.exports = {
  validateRulesetStructure,
  validateCompiledRuleAst,
};
