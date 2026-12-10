const {
  DECISION_PATTERNS,
  REASON_PATTERNS,
  ACTION_PATTERNS,
  STOP_PATTERNS,
  CONTINUE_PATTERNS,
  EVENT_NOUN_MAP,
  SEGMENT_MAP,
  isKnownKeyword,
} = require('./keyword.registry');
const { DECISIONS, REASON_CODES, EVENT_TYPES } = require('../../utils/constants');

const FAILED_LOGIN_WINDOWS = new Map([
  [20, 'f.failed_logins_20m'],
  [25, 'f.failed_25m'],
  [30, 'f.failed_logins_30m'],
  [45, 'f.failed_logins_45m'],
  [60, 'f.failed_logins_60m'],
]);

const OUT_COUNT_WINDOWS = new Map([
  [10, 'f.out_count_10m'],
  [15, 'f.out_count_15m'],
  [20, 'f.out_count_20m'],
  [25, 'f.out_count_25m'],
  [30, 'f.out_count_30m'],
  [60, 'f.out_cnt_60m'],
]);

const OUT_SUM_WINDOWS = new Map([
  [15, 'f.out_sum_15m'],
  [30, 'f.out_sum_30m'],
  [60, 'f.out_sum_60m'],
  [90, 'f.out_sum_90m'],
]);

const CARD_COUNT_WINDOWS = new Map([
  [5, 'f.card_cnt_5m'],
  [10, 'f.card_count_10m'],
  [15, 'f.card_txn_15m'],
  [30, 'f.card_30m'],
]);

function stripBalancedParensAndQuotes(text) {
  const placeholders = [];
  let result = '';
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    if (ch === '[' || ((ch === '"' || ch === "'") && (i === 0 || !/[a-zA-Z0-9]/.test(text[i - 1])))) {
      const closeCh = ch === '[' ? ']' : ch;
      let j = i + 1;
      let foundClose = false;
      while (j < text.length) {
        if (text[j] === '\\' && j + 1 < text.length) {
          j += 2;
          continue;
        }
        if (text[j] === closeCh) {
          foundClose = true;
          j += 1;
          break;
        }
        j += 1;
      }
      if (foundClose) {
        const idx = placeholders.length;
        placeholders.push(text.slice(i, j));
        result += `__TOK_${idx}__`;
        i = j;
        continue;
      }
    }

    if (ch === '(') {
      let depth = 1;
      let j = i + 1;
      while (j < text.length && depth > 0) {
        if (text[j] === '(') depth += 1;
        else if (text[j] === ')') depth -= 1;
        j += 1;
      }
      const idx = placeholders.length;
      placeholders.push(text.slice(i, j));
      result += `__TOK_${idx}__`;
      i = j;
      continue;
    }

    result += ch;
    i += 1;
  }

  return { masked: result, placeholders };
}

function restoreTokens(text, placeholders) {
  let out = text;
  let prev;
  do {
    prev = out;
    out = out.replace(/__TOK_(\d+)__/g, (_, idx) => placeholders[Number(idx)]);
  } while (out !== prev);
  return out;
}

function splitTopLevelLogical(text, keyword) {
  const { masked, placeholders } = stripBalancedParensAndQuotes(text);

  if (keyword === 'AND') {
    const andRegex =
      /(?:,\s*(?:and\s+on\s+top\s+of\s+(?:both|all)\s+of\s+those\s+|and\s+also\s+|and\s+)?|\s+and\s+on\s+top\s+of\s+(?:both|all)\s+of\s+those\s+|\s+and\s+also\s+|\s+and\s+)/i;
    const rawParts = masked.split(andRegex);
    return rawParts
      .map((p) => restoreTokens(p, placeholders).trim())
      .filter(Boolean);
  }

  // OR: ignore "N or more", "N or less", "or more", "or less"
  const parts = [];
  let cursor = 0;
  const orRegex = /\s+or\s+/gi;
  let match;

  while ((match = orRegex.exec(masked)) !== null) {
    const before = masked.slice(cursor, match.index);
    const after = masked.slice(match.index + match[0].length);
    if (/^(?:more|less|fewer|earlier|older|newer|below|above|under|over)\b/i.test(after.trim())) {
      continue;
    }
    if (before.trim()) {
      parts.push(restoreTokens(before, placeholders).trim());
    }
    cursor = match.index + match[0].length;
  }

  const tail = masked.slice(cursor);
  if (tail.trim()) {
    parts.push(restoreTokens(tail, placeholders).trim());
  }

  return parts.length > 0 ? parts : [text.trim()];
}

function parseScalarValue(raw) {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'null') return null;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  return trimmed;
}

function parseValueList(raw) {
  let body = raw.trim();
  if (body.startsWith('[') && body.endsWith(']')) {
    body = body.slice(1, -1).trim();
  } else if (body.startsWith('(') && body.endsWith(')')) {
    body = body.slice(1, -1).trim();
  }

  if (!body) return [];

  // Split by comma or " or " outside quotes
  const { masked, placeholders } = stripBalancedParensAndQuotes(body);
  const items = masked
    .split(/\s*(?:,\s*(?:or\s+)?|\s+or\s+)\s*/i)
    .map((part) => restoreTokens(part, placeholders).trim())
    .filter(Boolean)
    .map(parseScalarValue);

  return items;
}

function extractOutcome(clause) {
  let decision = null;
  for (const entry of DECISION_PATTERNS) {
    if (entry.pattern.test(clause)) {
      decision = entry.decision;
      break;
    }
  }

  let reason = null;
  for (const entry of REASON_PATTERNS) {
    if (entry.pattern.test(clause)) {
      reason = entry.reason;
      break;
    }
  }

  if (!reason && decision === DECISIONS.APPROVE) {
    reason = REASON_CODES.NONE;
  }

  const actions = [];
  for (const entry of ACTION_PATTERNS) {
    if (entry.pattern.test(clause)) {
      actions.push(entry.action);
    }
  }

  const hasFreeze = actions.includes('FREEZE_ACCOUNT');
  const freeze = decision === DECISIONS.DECLINE && hasFreeze;

  let stop = false;
  if (STOP_PATTERNS.some((p) => p.test(clause))) {
    stop = true;
  } else if (CONTINUE_PATTERNS.some((p) => p.test(clause))) {
    stop = false;
  }

  return {
    then: {
      decision,
      reason,
      freeze,
    },
    stop,
  };
}

function parseAtomicPredicate(rawClause) {
  const clause = rawClause.trim().replace(/^[,;:\s]+|[,;.:\s]+$/g, '');
  if (!clause) return null;

  // 1. SIM swap within N minutes
  let m = clause.match(
    /(?:sim(?:\s+card)?\s+(?:was\s+)?swapped|latest\s+sim\s+swap\s+was)\s+(?:(\d+)\s+minutes?\s+ago\s+or\s+less|within\s+(?:the\s+(?:last|past)\s+)?(\d+)\s+minutes?)/i
  );
  if (m) {
    return {
      fact: 'f.mins_since_sim_swap',
      op: 'lte',
      value: Number(m[1] || m[2]),
    };
  }

  // 2. Password reset within N minutes
  m = clause.match(
    /(?:password\s+(?:was\s+)?reset|latest\s+password\s+reset\s+was)\s+(?:(\d+)\s+minutes?\s+ago\s+or\s+less|within\s+(?:the\s+(?:last|past)\s+)?(\d+)\s+minutes?)/i
  );
  if (m) {
    return {
      fact: 'f.mins_since_reset',
      op: 'lte',
      value: Number(m[1] || m[2]),
    };
  }

  // 3. Device change within N minutes
  m = clause.match(
    /(?:device\s+(?:was\s+)?changed|latest\s+device\s+change\s+was)\s+(?:(\d+)\s+minutes?\s+ago\s+or\s+less|within\s+(?:the\s+(?:last|past)\s+)?(\d+)\s+minutes?)/i
  );
  if (m) {
    return {
      fact: 'f.mins_since_device_change',
      op: 'lte',
      value: Number(m[1] || m[2]),
    };
  }

  // 4. Failed logins in N minutes
  m = clause.match(
    /(?:failed\s+to\s+log\s+in\s+(?:at\s+least\s+)?(\d+)(?:\s+or\s+more)?\s+times?\s+in\s+(?:the\s+)?(\d+)\s+minutes?\s+before\s+(?:this|the)\s+(?:event|one)|(?:at\s+least\s+)?(\d+)(?:\s+or\s+more)?\s+failed\s+logins?\s+in\s+(?:the\s+)?(?:last|past)?\s*(\d+)\s+minutes?)/i
  );
  if (m) {
    const count = Number(m[1] || m[3]);
    const windowMins = Number(m[2] || m[4]);
    const fact = FAILED_LOGIN_WINDOWS.get(windowMins);
    if (!fact) return null;
    return { fact, op: 'gte', value: count };
  }

  // 5. Outgoing payments count in window
  m = clause.match(
    /(?:already\s+(?:sent|made)|sent|made)\s+(?:at\s+least\s+)?(\d+)(?:\s+or\s+more)?\s+outgoing\s+payments?(?:\s*\([^)]*\))?\s+in\s+(?:the\s+)?(\d+)\s+minutes?\s+before\s+(?:this|the)\s+(?:one|event)/i
  );
  if (m) {
    const count = Number(m[1]);
    const windowMins = Number(m[2]);
    const fact = OUT_COUNT_WINDOWS.get(windowMins);
    if (!fact) return null;
    return { fact, op: 'gte', value: count };
  }

  // 6. Card txn count in window
  m = clause.match(
    /(?:at\s+least\s+)?(\d+)(?:\s+or\s+more)?\s+card\s+(?:payments?|transactions?)\s+in\s+(?:the\s+)?(?:last|past)?\s*(\d+)\s+minutes?/i
  );
  if (m) {
    const count = Number(m[1]);
    const windowMins = Number(m[2]);
    const fact = CARD_COUNT_WINDOWS.get(windowMins);
    if (!fact) return null;
    return { fact, op: 'gte', value: count };
  }

  // 7. Outgoing amount sum in window
  m = clause.match(
    /(?:outgoing\s+(?:amount|total|volume)|total\s+outgoing(?:\s+amount)?)\s+in\s+(?:the\s+)?(\d+)\s+minutes?(?:\s+before\s+(?:this|the)\s+(?:one|event))?(?:\s+including\s+this(?:\s+one)?)?\s*(?:is\s+)?(?:at\s+least\s+)?(\d+(?:\.\d+)?)\s*(?:taka|bdt)?(?:\s+or\s+more)?/i
  );
  if (m) {
    const windowMins = Number(m[1]);
    const sumVal = Number(m[2]);
    const inclusive = /including\s+this/i.test(clause);
    const fact = inclusive && windowMins === 30 ? 'f.out_sum_30m_inc' : OUT_SUM_WINDOWS.get(windowMins);
    if (!fact) return null;
    return { fact, op: 'gte', value: sumVal };
  }

  // 8. Transfer to a payee never paid before
  if (
    /transfer\s+to\s+(?:a\s+)?payee\s+(?:they|the\s+customer|this\s+customer)\s+(?:have|has)\s+never\s+paid\s+before/i.test(
      clause
    )
  ) {
    return {
      all: [
        { fact: 'event.type', op: 'eq', value: EVENT_TYPES.TRANSFER },
        { fact: 'counterparty.is_new', op: 'eq', value: true },
      ],
    };
  }

  // 9. New payee / counterparty
  if (/\b(?:new\s+payee|new\s+counterparty|never\s+paid\s+before)\b/i.test(clause)) {
    return { fact: 'counterparty.is_new', op: 'eq', value: true };
  }

  // 10. Confirmed fraud / fraudulent payee
  if (/\b(?:confirmed\s+fraud|fraudulent\s+(?:payee|counterparty|account)|confirmed\s+as\s+fraudulent)\b/i.test(clause)) {
    return { fact: 'counterparty.confirmed_fraud', op: 'eq', value: true };
  }

  // 11. Beneficiary add recency
  m = clause.match(
    /beneficiary\s+(?:was\s+)?added\s+(?:(\d+)\s+minutes?\s+ago\s+or\s+less|within\s+(?:the\s+(?:last|past)\s+)?(\d+)\s+minutes?)/i
  );
  if (m) {
    return {
      fact: 'counterparty.mins_since_beneficiary_add',
      op: 'lte',
      value: Number(m[1] || m[2]),
    };
  }

  const normalizeKeyword = (name) => {
    if (
      name.startsWith('event.') ||
      name.startsWith('f.') ||
      name.startsWith('account.') ||
      name.startsWith('txn.') ||
      name.startsWith('counterparty.')
    ) {
      return name;
    }
    return `event.${name}`;
  };

  // 12. Direct keyword expressions (all 10 operators)
  m = clause.match(
    /^([a-z][a-z0-9_.]*)\s+(is\s+missing|is\s+null|is\s+absent|is_missing)$/i
  );
  if (m && isKnownKeyword(m[1])) {
    return { fact: normalizeKeyword(m[1]), op: 'is_missing' };
  }

  m = clause.match(
    /^([a-z][a-z0-9_.]*)\s+(contains_any|contains\s+any\s+of|contains|mentions|includes)\s+(.+)$/i
  );
  if (m && isKnownKeyword(m[1])) {
    const items = parseValueList(m[3]).map((v) => String(v));
    if (items.length === 0) return null;
    return { fact: normalizeKeyword(m[1]), op: 'contains_any', value: items };
  }

  m = clause.match(
    /^([a-z][a-z0-9_.]*)\s+(not_in|is\s+not\s+one\s+of|is\s+not\s+in|not\s+in|in|is\s+one\s+of|is\s+in)\s+(.+)$/i
  );
  if (m && isKnownKeyword(m[1])) {
    const op = /not/i.test(m[2]) ? 'not_in' : 'in';
    const items = parseValueList(m[3]);
    if (items.length === 0) return null;
    return { fact: normalizeKeyword(m[1]), op, value: items };
  }

  m = clause.match(
    /^([a-z][a-z0-9_.]*)\s*(<=|>=|!=|<>|==|=|<|>|\bgte\b|\blte\b|\bgt\b|\blt\b|\bneq\b|\beq\b|\bis\s+at\s+least\b|\bis\s+at\s+most\b|\bis\s+more\s+than\b|\bis\s+greater\s+than\b|\bis\s+less\s+than\b|\bis\s+not\b|\bis\b)\s+(.+)$/i
  );
  if (m && isKnownKeyword(m[1])) {
    const fact = normalizeKeyword(m[1]);
    const rawOp = m[2].toLowerCase().replace(/\s+/g, ' ');
    const val = parseScalarValue(m[3]);

    const opMap = {
      '=': 'eq',
      '==': 'eq',
      eq: 'eq',
      is: 'eq',
      '!=': 'neq',
      '<>': 'neq',
      neq: 'neq',
      'is not': 'neq',
      '>': 'gt',
      gt: 'gt',
      'is more than': 'gt',
      'is greater than': 'gt',
      '>=': 'gte',
      gte: 'gte',
      'is at least': 'gte',
      '<': 'lt',
      lt: 'lt',
      'is less than': 'lt',
      '<=': 'lte',
      lte: 'lte',
      'is at most': 'lte',
    };

    const op = opMap[rawOp];
    if (!op) return null;
    return { fact, op, value: val };
  }

  // 13. Event type check ("it's a transfer", "it's a card payment", etc.)
  for (const [noun, evType] of Object.entries(EVENT_NOUN_MAP)) {
    const escaped = noun.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
    if (new RegExp(`^(?:it'?s|it\\s+is|the\\s+event\\s+is)\\s+(?:an?\\s+)?${escaped}$`, 'i').test(clause)) {
      return { fact: 'event.type', op: 'eq', value: evType };
    }
  }

  // 14. Amount comparisons
  m = clause.match(/(?:the\s+)?amount\s+is\s+(?:at\s+least\s+)?(\d+(?:\.\d+)?)\s*(?:taka|bdt)?\s+or\s+more/i);
  if (m) return { fact: 'event.amount', op: 'gte', value: Number(m[1]) };

  m = clause.match(/(?:the\s+)?amount\s+is\s+(?:at\s+least|>=)\s*(\d+(?:\.\d+)?)\s*(?:taka|bdt)?/i);
  if (m) return { fact: 'event.amount', op: 'gte', value: Number(m[1]) };

  m = clause.match(/(?:the\s+)?amount\s+is\s+(?:more\s+than|greater\s+than|above|over|>)\s*(\d+(?:\.\d+)?)\s*(?:taka|bdt)?/i);
  if (m) return { fact: 'event.amount', op: 'gt', value: Number(m[1]) };

  m = clause.match(/(?:the\s+)?amount\s+is\s+(?:at\s+most|<=)\s*(\d+(?:\.\d+)?)\s*(?:taka|bdt)?/i);
  if (m) return { fact: 'event.amount', op: 'lte', value: Number(m[1]) };

  m = clause.match(/(?:the\s+)?amount\s+is\s+(\d+(?:\.\d+)?)\s*(?:taka|bdt)?\s+or\s+less/i);
  if (m) return { fact: 'event.amount', op: 'lte', value: Number(m[1]) };

  m = clause.match(/(?:the\s+)?amount\s+is\s+(?:less\s+than|under|below|<)\s*(\d+(?:\.\d+)?)\s*(?:taka|bdt)?/i);
  if (m) return { fact: 'event.amount', op: 'lt', value: Number(m[1]) };

  // 15. Percentage of monthly average
  m = clause.match(
    /(?:the\s+)?amount\s+is\s+(?:at\s+least\s+)?(\d+(?:\.\d+)?)\s*(?:%|percent)\s+(?:or\s+more\s+)?of\s+(?:their|the\s+customer'?s|monthly)?\s*average/i
  );
  if (m) {
    return { fact: 'txn.amount_pct_of_monthly_avg', op: 'gte', value: Number(m[1]) };
  }

  // 16. Customer segment & dormancy & account age
  m = clause.match(/(?:the\s+)?customer(?:'s)?\s+segment\s+is\s+([a-z_\s]+)/i);
  if (m) {
    const seg = SEGMENT_MAP[m[1].trim().toLowerCase()];
    if (seg) return { fact: 'event.customer.segment', op: 'eq', value: seg };
  }

  m = clause.match(
    /(?:customer\s+has\s+been\s+(?:inactive|dormant)|last\s+active)\s+(?:for\s+)?(?:at\s+least\s+)?(\d+)\s+days?(?:\s+or\s+more|\s+ago\s+or\s+more)?/i
  );
  if (m) {
    return { fact: 'event.customer.last_active_days', op: 'gte', value: Number(m[1]) };
  }

  m = clause.match(/(?:the\s+)?account\s+age\s+is\s+(\d+)\s+days?\s+or\s+less/i);
  if (m) {
    return { fact: 'event.customer.account_age_days', op: 'lte', value: Number(m[1]) };
  }

  // 17. Foreign / home geo
  if (/\b(?:outside\s+(?:the\s+)?home\s+geo|not\s+(?:in\s+)?(?:their|the\s+customer'?s)\s+home\s+geo|different\s+geo)\b/i.test(clause)) {
    return { fact: 'txn.geo_is_home', op: 'eq', value: false };
  }
  if (/\b(?:in\s+(?:their|the\s+customer'?s)\s+home\s+geo|matches\s+home\s+geo)\b/i.test(clause)) {
    return { fact: 'txn.geo_is_home', op: 'eq', value: true };
  }

  // 18. Entry mode / rail / memo
  m = clause.match(/\bentry\s+mode\s+is\s+(online|pos)\b/i);
  if (m) return { fact: 'event.entry_mode', op: 'eq', value: m[1].toUpperCase() };

  m = clause.match(/\brail\s+is\s+(npsb|beftn|rtgs|internal)\b/i);
  if (m) return { fact: 'event.rail', op: 'eq', value: m[1].toUpperCase() };

  m = clause.match(/\bmemo\s+(?:contains\s+any\s+of|contains|includes|mentions)\s+(.+)$/i);
  if (m) {
    const items = parseValueList(m[1]).map((v) => String(v));
    if (items.length === 0) return null;
    return { fact: 'event.memo', op: 'contains_any', value: items };
  }

  return null;
}

function unwrapOuterParens(text) {
  let s = text.trim();
  while (s.startsWith('(') && s.endsWith(')')) {
    let depth = 0;
    let balancedOuter = true;
    for (let i = 0; i < s.length; i += 1) {
      if (s[i] === '(') depth += 1;
      else if (s[i] === ')') depth -= 1;
      if (depth === 0 && i < s.length - 1) {
        balancedOuter = false;
        break;
      }
    }
    if (!balancedOuter || depth !== 0) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

function parseConditionExpression(conditionText) {
  let trimmed = unwrapOuterParens(
    conditionText.trim().replace(/^[.,;:\s]+|[.,;:\s]+$/g, '')
  );
  if (!trimmed) {
    return { ok: false, error: 'Empty condition expression.' };
  }

  const andParts = splitTopLevelLogical(trimmed, 'AND');
  if (andParts.length > 1) {
    const children = [];
    for (let part of andParts) {
      part = part.replace(/^both\s+/i, '').trim();
      const parsed = parseConditionExpression(part);
      if (!parsed.ok) return parsed;
      children.push(parsed.condition);
    }
    return { ok: true, condition: { all: children } };
  }

  // Handle "not (...)" or "it is not the case that ..."
  const notPrefixMatch = trimmed.match(/^(?:it\s+is\s+not\s+the\s+case\s+that|not)\s+(.+)$/i);
  if (notPrefixMatch) {
    const inner = parseConditionExpression(notPrefixMatch[1]);
    if (!inner.ok) return inner;
    return { ok: true, condition: { not: inner.condition } };
  }

  // Handle "neither A nor B"
  const neitherMatch = trimmed.match(/^neither\s+(.+?)\s+nor\s+(.+)$/i);
  if (neitherMatch) {
    const left = parseConditionExpression(neitherMatch[1]);
    if (!left.ok) return left;
    const right = parseConditionExpression(neitherMatch[2]);
    if (!right.ok) return right;
    return { ok: true, condition: { not: { any: [left.condition, right.condition] } } };
  }

  const withoutEither = /^either\s+/i.test(trimmed)
    ? trimmed.replace(/^either\s+/i, '').trim()
    : trimmed;

  const orParts = splitTopLevelLogical(withoutEither, 'OR');
  if (orParts.length > 1) {
    const children = [];
    let allParsed = true;
    for (const part of orParts) {
      const parsed = parseConditionExpression(part);
      if (!parsed.ok) {
        allParsed = false;
        break;
      }
      children.push(parsed.condition);
    }
    if (allParsed) {
      return { ok: true, condition: { any: children } };
    }
  }

  const pred = parseAtomicPredicate(withoutEither);
  if (!pred) {
    return { ok: false, error: `Unrecognized condition clause: "${trimmed}"` };
  }

  return { ok: true, condition: pred };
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
  if (!outcome.then.decision) {
    return { ok: false, error: `Missing or unsupported rule decision in: "${outcomeText}"` };
  }

  if (!outcome.then.reason) {
    return { ok: false, error: `Missing or unsupported reason code in: "${outcomeText}"` };
  }

  const parsedCondition = parseConditionExpression(conditionText);
  if (!parsedCondition.ok) {
    return { ok: false, error: parsedCondition.error };
  }

  return {
    ok: true,
    ast: {
      when: parsedCondition.condition,
      then: outcome.then,
      stop: outcome.stop,
    },
  };
}

module.exports = {
  parseRuleText,
  parseConditionExpression,
  parseAtomicPredicate,
};
