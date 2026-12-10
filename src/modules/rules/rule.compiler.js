const { parseRuleText } = require('./rule.parser');
const { validateRulesetStructure, validateCompiledRuleAst } = require('./rule.validator');

function compileRuleset(rawRules) {
  const structureErrors = validateRulesetStructure(rawRules);
  if (structureErrors.length > 0) {
    return {
      success: false,
      compiledRules: null,
      errors: structureErrors,
    };
  }

  const compiled = [];
  const errors = [];

  for (let i = 0; i < rawRules.rules.length; i += 1) {
    const rule = rawRules.rules[i];
    const parsed = parseRuleText(rule.text);

    if (!parsed.ok) {
      errors.push(`Rule ${rule.id}: ${parsed.error}`);
      continue;
    }

    const astErrors = validateCompiledRuleAst(parsed.ast, rule.id);
    if (astErrors.length > 0) {
      errors.push(...astErrors);
      continue;
    }

    compiled.push({
      id: rule.id,
      priority: rule.priority,
      enabled: rule.enabled,
      text: rule.text,
      decision: parsed.ast.decision,
      reason_code: parsed.ast.reason_code,
      actions: parsed.ast.actions,
      stop_on_match: parsed.ast.stop_on_match,
      condition: parsed.ast.condition,
      _order: i,
    });
  }

  if (errors.length > 0) {
    return {
      success: false,
      compiledRules: null,
      errors,
    };
  }

  compiled.sort((a, b) => {
    if (a.priority !== b.priority) {
      return a.priority - b.priority;
    }
    return a._order - b._order;
  });

  const cleanRules = compiled.map(({ _order, ...rest }) => rest);

  return {
    success: true,
    compiledRules: {
      version: rawRules.version,
      default: {
        decision: rawRules.default.decision,
        reason: rawRules.default.reason,
      },
      rules: cleanRules,
    },
    errors: [],
  };
}

module.exports = {
  compileRuleset,
};
