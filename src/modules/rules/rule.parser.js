const {
  DECISION_PATTERNS,
  REASON_PATTERNS,
  ACTION_PATTERNS,
  STOP_PATTERNS,
  CONTINUE_PATTERNS,
  EVENT_NOUN_MAP,
  SEGMENT_MAP,
  isKnownKeyword,
  parseEventTypeList,
} = require('./keyword.registry');
const { EVENT_TYPES } = require('../../utils/constants');

function stripParentheticalGroups(text) {
  const groups = [];
  const stripped = text.replace(/\(([^()]*)\)/g, (_, inner) => {
    const idx = groups.length;
    groups.push(inner.trim());
    return `__PAREN_${idx}__`;
  });
  return { stripped, groups };
}

function restoreParentheticalGroups(text, groups) {
  return text.replace(/__PAREN_(\d+)__/g, (_, idx) => `(${groups[Number(idx)]})`);
}

function splitTopLevelLogical(text, keyword) {
  const { stripped, groups } = stripParentheticalGroups(text);
  const regex =
    keyword === 'AND'
      ? /(?:,\s*(?:and\s+on\s+top\s+of\s+(?:both|all)\s+of\s+those\s+|and\s+also\s+|and\s+)?|\s+and\s+on\s+top\s+of\s+(?:both|all)\s+of\s+those\s+|\s+and\s+also\s+|\s+and\s+)/i
      : /\s+or\s+/i;

  const parts = [];
  let cursor = 0;
  let remaining = stripped;

  if (keyword === 'AND') {
    const rawParts = stripped.split(regex);
    return rawParts
      .map((p) => restoreParentheticalGroups(p, groups).trim())
      .filter(Boolean);
  }

  // For OR, ignore "N or more", "N or less", "or more", "or less"
  const orRegex = /\s+or\s+/gi;
  let match;
  while ((match = orRegex.exec(remaining)) !== null) {
    const before = remaining.slice(cursor, match.index);
    const after = remaining.slice(match.index + match[0].length);
    if (/^(?:more|less|fewer|earlier|older|newer|below|above|under|over)\b/i.test(after.trim())) {
      continue;
    }
    if (before.trim()) {
      parts.push(restoreParentheticalGroups(before, groups).trim());
    }
    cursor = match.index + match[0].length;
  }

  const tail = remaining.slice(cursor);
  if (tail.trim()) {
    parts.push(restoreParentheticalGroups(tail, groups).trim());
  }

  return parts.length > 0 ? parts : [restoreParentheticalGroups(text, groups).trim()];
}

function extractOutcome(clause) {
  let decision = null;
  for (const entry of DECISION_PATTERNS) {
    if (entry.pattern.test(clause)) {
      decision = entry.decision;
      break;
    }
  }

  let reasonCode = null;
  for (const entry of REASON_PATTERNS) {
    if (entry.pattern.test(clause)) {
      reasonCode = entry.reason;
      break;
    }
  }

  const actions = [];
  for (const entry of ACTION_PATTERNS) {
    if (entry.pattern.test(clause)) {
      actions.push(entry.action);
    }
  }

  let stopOnMatch = false;
  if (STOP_PATTERNS.some((p) => p.test(clause))) {
    stopOnMatch = true;
  } else if (CONTINUE_PATTERNS.some((p) => p.test(clause))) {
    stopOnMatch = false;
  }

  return {
    decision,
    reason_code: reasonCode,
    actions,
    stop_on_match: stopOnMatch,
  };
}

function parseAtomicPredicate(rawClause) {
  const clause = rawClause.trim().replace(/^[,;:\s]+|[,;.:\s]+$/g, '');
  if (!clause) return null;

  // 1. SIM swap within N minutes
  let m = clause.match(
    /(?:sim(?:\s+card)?\s+(?:was\s+)?swapped|latest\s+sim\s+swap\s+was)\s+(\d+)\s+minutes?\s+ago\s+or\s+less/i
  );
  if (m) {
    return {
      type: 'FACT_COMPARE',
      fact: 'f.mins_since_sim_swap',
      op: '<=',
      value: Number(m[1]),
    };
  }
  m = clause.match(
    /(?:sim(?:\s+card)?\s+(?:was\s+)?swapped|latest\s+sim\s+swap\s+was)\s+(?:within\s+(?:the\s+(?:last|past)\s+)?)?(\d+)\s+minutes?/i
  );
  if (m) {
    return {
      type: 'FACT_COMPARE',
      fact: 'f.mins_since_sim_swap',
      op: '<=',
      value: Number(m[1]),
    };
  }

  // 2. Password reset within N minutes
  m = clause.match(
    /(?:password\s+(?:was\s+)?reset|latest\s+password\s+reset\s+was)\s+(?:(\d+)\s+minutes?\s+ago\s+or\s+less|within\s+(?:the\s+(?:last|past)\s+)?(\d+)\s+minutes?)/i
  );
  if (m) {
    return {
      type: 'FACT_COMPARE',
      fact: 'f.mins_since_reset',
      op: '<=',
      value: Number(m[1] || m[2]),
    };
  }

  // 3. Device change within N minutes
  m = clause.match(
    /(?:device\s+(?:was\s+)?changed|latest\s+device\s+change\s+was)\s+(?:(\d+)\s+minutes?\s+ago\s+or\s+less|within\s+(?:the\s+(?:last|past)\s+)?(\d+)\s+minutes?)/i
  );
  if (m) {
    return {
      type: 'FACT_COMPARE',
      fact: 'f.mins_since_device_change',
      op: '<=',
      value: Number(m[1] || m[2]),
    };
  }

  // 4. Failed logins in N minutes
  m = clause.match(
    /failed\s+to\s+log\s+in\s+(?:at\s+least\s+)?(\d+)(?:\s+or\s+more)?\s+times?\s+in\s+(?:the\s+)?(\d+)\s+minutes?\s+before\s+(?:this|the)\s+(?:event|one)/i
  );
  if (m) {
    const windowMins = Number(m[2]);
    return {
      type: 'FACT_COMPARE',
      fact: windowMins === 25 ? 'f.failed_25m' : `f.failed_logins_${windowMins}m`,
      op: '>=',
      value: Number(m[1]),
      window_mins: windowMins,
    };
  }
  m = clause.match(
    /(?:at\s+least\s+)?(\d+)(?:\s+or\s+more)?\s+failed\s+logins?\s+in\s+(?:the\s+)?(?:last|past)?\s*(\d+)\s+minutes?/i
  );
  if (m) {
    const windowMins = Number(m[2]);
    return {
      type: 'FACT_COMPARE',
      fact: windowMins === 25 ? 'f.failed_25m' : `f.failed_logins_${windowMins}m`,
      op: '>=',
      value: Number(m[1]),
      window_mins: windowMins,
    };
  }

  // 5. Outgoing payments count in window
  m = clause.match(
    /(?:already\s+(?:sent|made)|sent|made)\s+(?:at\s+least\s+)?(\d+)(?:\s+or\s+more)?\s+outgoing\s+payments?(?:\s*\(([^)]*)\))?\s+in\s+(?:the\s+)?(\d+)\s+minutes?\s+before\s+(?:this|the)\s+(?:one|event)/i
  );
  if (m) {
    const windowMins = Number(m[3]);
    return {
      type: 'FACT_COMPARE',
      fact: windowMins === 60 ? 'f.out_cnt_60m' : `f.out_count_${windowMins}m`,
      op: '>=',
      value: Number(m[1]),
      window_mins: windowMins,
      event_types: parseEventTypeList(m[2]),
    };
  }

  // 6. Outgoing amount sum in window
  m = clause.match(
    /(?:outgoing\s+(?:amount|total|volume)|total\s+outgoing(?:\s+amount)?)\s+in\s+(?:the\s+)?(\d+)\s+minutes?\s+(?:before\s+(?:this|the)\s+(?:one|event)\s+)?(?:is\s+)?(?:at\s+least\s+)?(\d+(?:\.\d+)?)\s*(?:taka|bdt)?(?:\s+or\s+more)?/i
  );
  if (m) {
    const windowMins = Number(m[1]);
    return {
      type: 'FACT_COMPARE',
      fact: `f.out_sum_${windowMins}m`,
      op: '>=',
      value: Number(m[2]),
      window_mins: windowMins,
    };
  }

  // 7. Incoming count / amount in window
  m = clause.match(
    /(?:received|had)\s+(?:at\s+least\s+)?(\d+)(?:\s+or\s+more)?\s+incoming\s+(?:transfers?|remittances?|credits?|payments?)\s+in\s+(?:the\s+)?(\d+)\s+minutes?/i
  );
  if (m) {
    const windowMins = Number(m[2]);
    return {
      type: 'FACT_COMPARE',
      fact: `f.in_count_${windowMins}m`,
      op: '>=',
      value: Number(m[1]),
      window_mins: windowMins,
    };
  }

  // 8. Transfer to a payee never paid before
  if (
    /transfer\s+to\s+(?:a\s+)?payee\s+(?:they|the\s+customer|this\s+customer)\s+(?:have|has)\s+never\s+paid\s+before/i.test(
      clause
    )
  ) {
    return {
      op: 'AND',
      children: [
        { type: 'EVENT_TYPE', value: EVENT_TYPES.TRANSFER },
        { type: 'FACT_EQ', fact: 'counterparty.is_new', value: true },
      ],
    };
  }

  // 9. New payee / counterparty
  if (/\b(?:new\s+payee|new\s+counterparty|never\s+paid\s+before)\b/i.test(clause)) {
    return { type: 'FACT_EQ', fact: 'counterparty.is_new', value: true };
  }

  // 10. Fraudulent payee
  if (/\bfraudulent\s+(?:payee|counterparty|account)\b/i.test(clause)) {
    return { type: 'FACT_EQ', fact: 'counterparty.confirmed_fraud', value: true };
  }

  // 10b. Direct keyword comparison (e.g., "f.card_30m >= 3", "txn.geo_is_home is false", "account.balance < 1000")
  m = clause.match(
    /^([a-z][a-z0-9_.]*)\s*(<=|>=|==|!=|<|>|\bis\s+not\b|\bis\b|\bcontains\b)\s*(.+)$/i
  );
  if (m && isKnownKeyword(m[1])) {
    const fact = m[1];
    const rawOp = m[2].toLowerCase().replace(/\s+/g, ' ');
    let rawVal = m[3].trim().replace(/^["']|["']$/g, '');

    if (rawOp === 'contains') {
      return { type: 'FACT_CONTAINS', fact, value: rawVal.toLowerCase() };
    }

    let parsedVal = rawVal;
    if (rawVal === 'true') parsedVal = true;
    else if (rawVal === 'false') parsedVal = false;
    else if (rawVal === 'null') parsedVal = null;
    else if (/^-?\d+(?:\.\d+)?$/.test(rawVal)) parsedVal = Number(rawVal);

    if (rawOp === 'is' || rawOp === '==') {
      return { type: 'FACT_EQ', fact, value: parsedVal };
    }
    if (rawOp === 'is not' || rawOp === '!=') {
      return { op: 'NOT', child: { type: 'FACT_EQ', fact, value: parsedVal } };
    }
    return { type: 'FACT_COMPARE', fact, op: rawOp, value: parsedVal };
  }

  // 11. Event type check ("it's a transfer", "it's a card payment", etc.)
  for (const [noun, evType] of Object.entries(EVENT_NOUN_MAP)) {
    const escaped = noun.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
    if (new RegExp(`^(?:it'?s|it\\s+is|the\\s+event\\s+is)\\s+(?:an?\\s+)?${escaped}$`, 'i').test(clause)) {
      return { type: 'EVENT_TYPE', value: evType };
    }
  }

  // 12. Amount comparisons
  m = clause.match(
    /(?:the\s+)?amount\s+is\s+(?:at\s+least\s+)?(\d+(?:\.\d+)?)\s*(?:taka|bdt)?\s+or\s+more/i
  );
  if (m) {
    return { type: 'AMOUNT_COMPARE', op: '>=', value: Number(m[1]) };
  }
  m = clause.match(
    /(?:the\s+)?amount\s+is\s+(?:at\s+least|>=)\s*(\d+(?:\.\d+)?)\s*(?:taka|bdt)?/i
  );
  if (m) {
    return { type: 'AMOUNT_COMPARE', op: '>=', value: Number(m[1]) };
  }
  m = clause.match(
    /(?:the\s+)?amount\s+is\s+(?:more\s+than|greater\s+than|above|over|>)\s*(\d+(?:\.\d+)?)\s*(?:taka|bdt)?/i
  );
  if (m) {
    return { type: 'AMOUNT_COMPARE', op: '>', value: Number(m[1]) };
  }
  m = clause.match(
    /(?:the\s+)?amount\s+is\s+(?:at\s+most|<=)\s*(\d+(?:\.\d+)?)\s*(?:taka|bdt)?/i
  );
  if (m) {
    return { type: 'AMOUNT_COMPARE', op: '<=', value: Number(m[1]) };
  }
  m = clause.match(
    /(?:the\s+)?amount\s+is\s+(\d+(?:\.\d+)?)\s*(?:taka|bdt)?\s+or\s+less/i
  );
  if (m) {
    return { type: 'AMOUNT_COMPARE', op: '<=', value: Number(m[1]) };
  }
  m = clause.match(
    /(?:the\s+)?amount\s+is\s+(?:less\s+than|under|below|<)\s*(\d+(?:\.\d+)?)\s*(?:taka|bdt)?/i
  );
  if (m) {
    return { type: 'AMOUNT_COMPARE', op: '<', value: Number(m[1]) };
  }

  // 13. Customer segment
  m = clause.match(
    /(?:the\s+)?customer(?:'s)?\s+segment\s+is\s+([a-z_\s]+)/i
  );
  if (m) {
    const seg = SEGMENT_MAP[m[1].trim().toLowerCase()];
    if (seg) {
      return { type: 'CUSTOMER_EQ', field: 'segment', value: seg };
    }
  }

  // 14. Customer dormancy / last_active_days
  m = clause.match(
    /(?:customer\s+has\s+been\s+(?:inactive|dormant)|last\s+active)\s+(?:for\s+)?(?:at\s+least\s+)?(\d+)\s+days?(?:\s+or\s+more|\s+ago\s+or\s+more)?/i
  );
  if (m) {
    return { type: 'CUSTOMER_COMPARE', field: 'last_active_days', op: '>=', value: Number(m[1]) };
  }

  // 15. Account age
  m = clause.match(
    /(?:the\s+)?account\s+age\s+is\s+(\d+)\s+days?\s+or\s+less/i
  );
  if (m) {
    return { type: 'CUSTOMER_COMPARE', field: 'account_age_days', op: '<=', value: Number(m[1]) };
  }

  // 16. Foreign / outside home geo
  if (/\b(?:outside\s+(?:the\s+)?home\s+geo|not\s+(?:in\s+)?(?:their|the\s+customer'?s)\s+home\s+geo|different\s+geo)\b/i.test(clause)) {
    return { type: 'FACT_EQ', fact: 'txn.geo_is_home', value: false };
  }

  // 17. Entry mode / rail / memo
  m = clause.match(/\bentry\s+mode\s+is\s+(online|pos)\b/i);
  if (m) {
    return { type: 'EVENT_FIELD_EQ', field: 'entry_mode', value: m[1].toUpperCase() };
  }
  m = clause.match(/\brail\s+is\s+(npsb|beftn|rtgs|internal)\b/i);
  if (m) {
    return { type: 'EVENT_FIELD_EQ', field: 'rail', value: m[1].toUpperCase() };
  }
  m = clause.match(/\bmemo\s+(?:contains|includes|mentions)\s+["']([^"']+)["']/i);
  if (m) {
    return { type: 'MEMO_CONTAINS', value: m[1].toLowerCase() };
  }

  // 18. Account is frozen
  if (/\baccount\s+is\s+frozen\b/i.test(clause)) {
    return { type: 'ACCOUNT_FROZEN', value: true };
  }

  return null;
}

function parseConditionExpression(conditionText) {
  const trimmed = conditionText.trim().replace(/^[.,;:\s]+|[.,;:\s]+$/g, '');
  if (!trimmed) {
    return { ok: false, error: 'Empty condition expression.' };
  }

  const andParts = splitTopLevelLogical(trimmed, 'AND');
  const andNodes = [];

  for (let part of andParts) {
    part = part.trim();
    if (!part) continue;

    // Strip leading "either " for explicit "either A or B"
    const hadEither = /^either\s+/i.test(part);
    const body = hadEither ? part.replace(/^either\s+/i, '').trim() : part;

    const orParts = splitTopLevelLogical(body, 'OR');
    if (orParts.length > 1) {
      const orNodes = [];
      for (const orPart of orParts) {
        const pred = parseAtomicPredicate(orPart);
        if (!pred) {
          return { ok: false, error: `Unrecognized condition clause: "${orPart}"` };
        }
        orNodes.push(pred);
      }
      andNodes.push({ op: 'OR', children: orNodes });
    } else {
      const pred = parseAtomicPredicate(body);
      if (!pred) {
        return { ok: false, error: `Unrecognized condition clause: "${part}"` };
      }
      andNodes.push(pred);
    }
  }

  if (andNodes.length === 0) {
    return { ok: false, error: 'No conditions parsed from rule text.' };
  }

  if (andNodes.length === 1) {
    return { ok: true, condition: andNodes[0] };
  }

  return { ok: true, condition: { op: 'AND', children: andNodes } };
}

function parseRuleText(text) {
  if (typeof text !== 'string' || text.trim().length === 0) {
    return { ok: false, error: 'Rule text must be a non-empty string.' };
  }

  const normalized = text.trim().replace(/\s+/g, ' ');
  let conditionText = '';
  let outcomeText = '';

  // Form A: "If <cond>, [then] <outcome>."
  const ifMatch = normalized.match(/^if\s+(.+?),\s*(?:then\s+)?((?:decline|reject|block|hold|approve|allow)\b.+)$/i);
  if (ifMatch) {
    conditionText = ifMatch[1];
    outcomeText = ifMatch[2];
  } else {
    // Form B: "<outcome> when [N things come together:] <cond>. [Once that matches, <flow>.]"
    const whenColonMatch = normalized.match(
      /^(.+?)\s+when\s+(?:[a-z]+\s+things?\s+come\s+together:\s*)?(.+?)(?:\.\s*(once\s+that\s+matches,\s*.+))?\.?$/i
    );
    if (whenColonMatch) {
      outcomeText = [whenColonMatch[1], whenColonMatch[3] || ''].filter(Boolean).join('. ');
      conditionText = whenColonMatch[2];
    } else {
      // Form C: "When <cond>, [then] <outcome>."
      const whenFrontMatch = normalized.match(/^when\s+(.+?),\s*(?:then\s+)?((?:decline|reject|block|hold|approve|allow)\b.+)$/i);
      if (whenFrontMatch) {
        conditionText = whenFrontMatch[1];
        outcomeText = whenFrontMatch[2];
      } else {
        return { ok: false, error: `Unsupported rule sentence structure: "${normalized}"` };
      }
    }
  }

  const outcome = extractOutcome(outcomeText);
  if (!outcome.decision) {
    return { ok: false, error: `Missing or unsupported rule decision in: "${outcomeText}"` };
  }

  if (!outcome.reason_code) {
    return { ok: false, error: `Missing or unsupported reason code in: "${outcomeText}"` };
  }

  const parsedCondition = parseConditionExpression(conditionText);
  if (!parsedCondition.ok) {
    return { ok: false, error: parsedCondition.error };
  }

  return {
    ok: true,
    ast: {
      decision: outcome.decision,
      reason_code: outcome.reason_code,
      actions: outcome.actions,
      stop_on_match: outcome.stop_on_match,
      condition: parsedCondition.condition,
    },
  };
}

module.exports = {
  parseRuleText,
  parseConditionExpression,
  parseAtomicPredicate,
};
