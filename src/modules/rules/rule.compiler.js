const { parseRuleText } = require('./rule.parser');
const { validateRulesetStructure, validateCompiledRuleAst } = require('./rule.validator');

function compareCodePointAsc(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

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
      when: parsed.ast.when,
      then: {
        decision: parsed.ast.then.decision,
        reason: parsed.ast.then.reason,
        freeze: parsed.ast.then.freeze,
      },
      stop: parsed.ast.stop,
      text: rule.text,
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
    return compareCodePointAsc(a.id, b.id);
  });

  return {
    success: true,
    compiledRules: {
      version: rawRules.version,
      default: {
        decision: rawRules.default.decision,
        reason: rawRules.default.reason,
      },
      rules: compiled,
    },
    errors: [],
  };
}

module.exports = {
  compileRuleset,
  compareCodePointAsc,
};
