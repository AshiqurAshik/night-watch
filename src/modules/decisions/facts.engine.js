const { EVENT_TYPES, DECISIONS } = require('../../utils/constants');

const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;
const MS_PER_MINUTE = 60 * 1000;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

const MONEY_OUT_TYPES = new Set([
  EVENT_TYPES.TRANSFER,
  EVENT_TYPES.MFS_CASHOUT,
  EVENT_TYPES.CARD_TXN,
  EVENT_TYPES.BILL_PAY,
]);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Extract a field from an event using a dotted path (e.g. "customer.home_geo").
 * Returns null if the path cannot be resolved.
 */
function extractEventField(event, dottedPath) {
  if (!isPlainObject(event) || typeof dottedPath !== 'string' || !dottedPath) {
    return null;
  }

  const segments = dottedPath.split('.');
  let current = event;

  for (const segment of segments) {
    if (!isPlainObject(current) || !Object.prototype.hasOwnProperty.call(current, segment)) {
      return null;
    }
    current = current[segment];
    if (current === undefined) {
      return null;
    }
  }

  return current === undefined ? null : current;
}

function toMs(ts) {
  if (!ts) return null;
  const ms = new Date(ts).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function getDhakaShiftedDate(ts) {
  const ms = toMs(ts);
  if (ms === null) return null;
  return new Date(ms + DHAKA_OFFSET_MS);
}

function getDhakaHour(ts) {
  const shifted = getDhakaShiftedDate(ts);
  return shifted ? shifted.getUTCHours() : null;
}

function parseYmdToUtcDayMs(ymdString) {
  if (typeof ymdString !== 'string') return null;
  const match = ymdString.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

function getDhakaDayMs(ts) {
  const shifted = getDhakaShiftedDate(ts);
  if (!shifted) return null;
  return Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate());
}

function calendarDaysBetweenDhaka(laterTs, earlierYmdOrTs) {
  const laterDayMs = getDhakaDayMs(laterTs);
  if (laterDayMs === null) return null;

  let earlierDayMs = parseYmdToUtcDayMs(earlierYmdOrTs);
  if (earlierDayMs === null) {
    earlierDayMs = getDhakaDayMs(earlierYmdOrTs);
  }
  if (earlierDayMs === null) return null;

  return Math.floor((laterDayMs - earlierDayMs) / MS_PER_DAY);
}

function getEarlierHistory(event, historyEvents) {
  const currentSeq = event.seq;
  return historyEvents.filter((prev) => prev && prev.seq < currentSeq);
}

function isWithinWindow(prevTs, eventTs, windowMins) {
  const prevMs = toMs(prevTs);
  const eventMs = toMs(eventTs);
  if (prevMs === null || eventMs === null) return false;
  return prevMs >= eventMs - windowMins * MS_PER_MINUTE && prevMs <= eventMs;
}

function findLatestMatching(candidates, eventTs, predicate) {
  const eventMs = toMs(eventTs);
  if (eventMs === null) return null;

  let best = null;
  let bestMs = -Infinity;

  for (const item of candidates) {
    const itemMs = toMs(item.ts);
    if (itemMs === null || itemMs > eventMs) continue;
    if (!predicate(item)) continue;

    if (itemMs > bestMs || (itemMs === bestMs && (!best || item.seq > best.seq))) {
      best = item;
      bestMs = itemMs;
    }
  }

  return best;
}

function computeBuiltInFact(keyword, context) {
  const { event, historyEvents = [], account = null, fraudulentPayees = new Set() } = context;
  const isMoneyOut = MONEY_OUT_TYPES.has(event.type);
  const isTransfer = event.type === EVENT_TYPES.TRANSFER;

  switch (keyword) {
    case 'account.balance':
      if (!isMoneyOut || !account || account.balance === undefined || account.balance === null) {
        return null;
      }
      return Number(account.balance);

    case 'txn.hour':
      if (!isMoneyOut) return null;
      return getDhakaHour(event.ts);

    case 'txn.geo_is_home': {
      if (!isMoneyOut) return null;
      if (typeof event.geo !== 'string' || !event.customer || typeof event.customer.home_geo !== 'string') {
        return null;
      }
      return event.geo === event.customer.home_geo;
    }

    case 'txn.amount_pct_of_monthly_avg': {
      if (!isMoneyOut || typeof event.amount !== 'number' || !event.customer) {
        return null;
      }
      const avg = typeof event.customer.avg_monthly_out === 'number' ? event.customer.avg_monthly_out : 0;
      return Math.floor((event.amount * 100) / Math.max(1, avg));
    }

    case 'counterparty.is_new': {
      if (!isTransfer || !event.counterparty || !event.counterparty.account_id) {
        return null;
      }
      if (event.counterparty.first_seen !== null && event.counterparty.first_seen !== undefined) {
        return false;
      }
      const customerId = event.customer ? event.customer.id : null;
      const targetPayee = event.counterparty.account_id;
      const earlier = getEarlierHistory(event, historyEvents);
      for (const prev of earlier) {
        if (
          prev.type === EVENT_TYPES.TRANSFER &&
          prev.customer &&
          prev.customer.id === customerId &&
          prev.counterparty &&
          prev.counterparty.account_id === targetPayee &&
          prev.decision !== DECISIONS.DECLINE
        ) {
          return false;
        }
      }
      return true;
    }

    case 'counterparty.first_seen_days': {
      if (!isTransfer || !event.counterparty || event.counterparty.first_seen === null || event.counterparty.first_seen === undefined) {
        return null;
      }
      return calendarDaysBetweenDhaka(event.ts, event.counterparty.first_seen);
    }

    case 'counterparty.confirmed_fraud': {
      if (!isTransfer || !event.counterparty || !event.counterparty.account_id) {
        return null;
      }
      if (fraudulentPayees.has(event.counterparty.account_id)) {
        return true;
      }
      const targetPayee = event.counterparty.account_id;
      const earlier = getEarlierHistory(event, historyEvents);
      const bySeq = new Map(earlier.map((e) => [e.seq, e]));
      for (const prev of earlier) {
        if (prev.type === EVENT_TYPES.ANALYST_VERDICT && prev.verdict === 'FRAUD' && prev.ref_seq < prev.seq) {
          const ref = bySeq.get(prev.ref_seq);
          if (
            ref &&
            ref.type === EVENT_TYPES.TRANSFER &&
            ref.counterparty &&
            ref.counterparty.account_id === targetPayee
          ) {
            return true;
          }
        }
      }
      return false;
    }

    case 'counterparty.mins_since_beneficiary_add': {
      const customerId = event.customer ? event.customer.id : null;
      const targetPayee = event.counterparty ? event.counterparty.account_id : null;
      if (!isTransfer || !customerId || !targetPayee) {
        return null;
      }
      const earlier = getEarlierHistory(event, historyEvents);
      const latest = findLatestMatching(
        earlier,
        event.ts,
        (prev) =>
          prev.type === EVENT_TYPES.BENEFICIARY_ADD &&
          prev.customer &&
          prev.customer.id === customerId &&
          prev.beneficiary &&
          prev.beneficiary.account_id === targetPayee
      );
      if (!latest) return null;
      return Math.floor((toMs(event.ts) - toMs(latest.ts)) / MS_PER_MINUTE);
    }

    default:
      return undefined;
  }
}

function getPool(event, historyEvents, includeCurrent) {
  const earlier = getEarlierHistory(event, historyEvents);
  return includeCurrent ? [...earlier, event] : earlier;
}

function matchKey(event, prev, keyType) {
  switch (keyType) {
    case 'account':
      return Boolean(event.account_id && prev.account_id === event.account_id);
    case 'customer':
      return Boolean(event.customer && event.customer.id && prev.customer && prev.customer.id === event.customer.id);
    case 'card':
      return Boolean(event.card_id && prev.card_id === event.card_id);
    case 'device':
      return Boolean(event.device_id && prev.device_id === event.device_id);
    case 'counterparty':
      return Boolean(
        event.counterparty &&
          event.counterparty.account_id &&
          prev.counterparty &&
          prev.counterparty.account_id === event.counterparty.account_id
      );
    default:
      return false;
  }
}

const HISTORICAL_FEATURE_DEFS = {
  // A. Counts and card features
  'f.agents_90m': {
    kind: 'distinct_count',
    types: [EVENT_TYPES.MFS_CASHOUT],
    matchBy: 'account',
    windowMins: 90,
    includeCurrent: true,
    distinctField: 'agent_id',
    defaultValue: 0,
  },
  'f.bills_20m': {
    kind: 'count',
    types: [EVENT_TYPES.BILL_PAY],
    matchBy: 'account',
    windowMins: 20,
    includeCurrent: false,
    defaultValue: 0,
  },
  'f.card_30m': {
    kind: 'count',
    types: [EVENT_TYPES.CARD_TXN],
    matchBy: 'card',
    windowMins: 30,
    includeCurrent: false,
    defaultValue: 0,
  },
  'f.card_cnt_5m': {
    kind: 'count',
    types: [EVENT_TYPES.CARD_TXN],
    matchBy: 'card',
    windowMins: 5,
    includeCurrent: false,
    defaultValue: 0,
  },
  'f.card_count_10m': {
    kind: 'count',
    types: [EVENT_TYPES.CARD_TXN],
    matchBy: 'card',
    windowMins: 10,
    includeCurrent: false,
    defaultValue: 0,
  },
  'f.card_max_120m': {
    kind: 'max_amount',
    types: [EVENT_TYPES.CARD_TXN],
    matchBy: 'card',
    windowMins: 120,
    includeCurrent: true,
    defaultValue: null,
  },
  'f.card_max_30m': {
    kind: 'max_amount',
    types: [EVENT_TYPES.CARD_TXN],
    matchBy: 'card',
    windowMins: 30,
    includeCurrent: false,
    defaultValue: null,
  },
  'f.card_txn_15m': {
    kind: 'count',
    types: [EVENT_TYPES.CARD_TXN],
    matchBy: 'card',
    windowMins: 15,
    includeCurrent: false,
    defaultValue: 0,
  },
  'f.small_card_10m': {
    kind: 'count',
    types: [EVENT_TYPES.CARD_TXN],
    matchBy: 'card',
    windowMins: 10,
    includeCurrent: false,
    extraFilter: (prev) => typeof prev.amount === 'number' && prev.amount <= 100,
    defaultValue: 0,
  },

  // B. Cash, transfer, device and customer features
  'f.cash_count_60m': {
    kind: 'count',
    types: [EVENT_TYPES.MFS_CASHOUT],
    matchBy: 'customer',
    windowMins: 60,
    includeCurrent: false,
    defaultValue: 0,
  },
  'f.cash_max_45m': {
    kind: 'max_amount',
    types: [EVENT_TYPES.MFS_CASHOUT],
    matchBy: 'account',
    windowMins: 45,
    includeCurrent: false,
    defaultValue: null,
  },
  'f.cashouts_10m': {
    kind: 'count',
    types: [EVENT_TYPES.MFS_CASHOUT],
    matchBy: 'account',
    windowMins: 10,
    includeCurrent: false,
    defaultValue: 0,
  },
  'f.cp_senders_30m': {
    kind: 'distinct_count',
    types: [EVENT_TYPES.TRANSFER],
    matchBy: 'counterparty',
    windowMins: 30,
    includeCurrent: true,
    distinctField: 'account_id',
    defaultValue: 0,
  },
  'f.cust_amt_60m': {
    kind: 'sum_amount',
    types: [EVENT_TYPES.TRANSFER, EVENT_TYPES.LOGIN],
    matchBy: 'customer',
    windowMins: 60,
    includeCurrent: false,
    defaultValue: 0,
  },
  'f.dev_big_60m': {
    kind: 'count',
    types: [EVENT_TYPES.TRANSFER, EVENT_TYPES.MFS_CASHOUT],
    matchBy: 'device',
    windowMins: 60,
    includeCurrent: false,
    extraFilter: (prev) => typeof prev.amount === 'number' && prev.amount >= 10000,
    defaultValue: 0,
  },
  'f.dev_fail_30m': {
    kind: 'count',
    types: [EVENT_TYPES.LOGIN],
    matchBy: 'device',
    windowMins: 30,
    includeCurrent: false,
    extraFilter: (prev) => prev.success === false,
    defaultValue: 0,
  },
  'f.dev_people_60m': {
    kind: 'distinct_count',
    types: [EVENT_TYPES.LOGIN, EVENT_TYPES.TRANSFER],
    matchBy: 'device',
    windowMins: 60,
    includeCurrent: false,
    distinctField: 'customer.id',
    defaultValue: 0,
  },
  'f.devices_60m': {
    kind: 'distinct_count',
    types: [EVENT_TYPES.LOGIN],
    matchBy: 'customer',
    windowMins: 60,
    includeCurrent: false,
    distinctField: 'device_id',
    defaultValue: 0,
  },
  'f.failed_25m': {
    kind: 'count',
    types: [EVENT_TYPES.LOGIN],
    matchBy: 'customer',
    windowMins: 25,
    includeCurrent: false,
    extraFilter: (prev) => prev.success === false,
    defaultValue: 0,
  },
  'f.failed_logins_20m': {
    kind: 'count',
    types: [EVENT_TYPES.LOGIN],
    matchBy: 'customer',
    windowMins: 20,
    includeCurrent: false,
    extraFilter: (prev) => prev.success === false,
    defaultValue: 0,
  },
  'f.failed_logins_30m': {
    kind: 'count',
    types: [EVENT_TYPES.LOGIN],
    matchBy: 'customer',
    windowMins: 30,
    includeCurrent: false,
    extraFilter: (prev) => prev.success === false,
    defaultValue: 0,
  },
  'f.failed_logins_45m': {
    kind: 'count',
    types: [EVENT_TYPES.LOGIN],
    matchBy: 'customer',
    windowMins: 45,
    includeCurrent: false,
    extraFilter: (prev) => prev.success === false,
    defaultValue: 0,
  },
  'f.failed_logins_60m': {
    kind: 'count',
    types: [EVENT_TYPES.LOGIN],
    matchBy: 'customer',
    windowMins: 60,
    includeCurrent: false,
    extraFilter: (prev) => prev.success === false,
    defaultValue: 0,
  },

  // C. Latest-event and time-since features
  'f.last_memo': {
    kind: 'latest_field',
    types: [EVENT_TYPES.TRANSFER],
    matchBy: 'account',
    field: 'memo',
    defaultValue: null,
  },
  'f.last_out_memo': {
    kind: 'latest_field',
    types: [EVENT_TYPES.TRANSFER, EVENT_TYPES.MFS_CASHOUT],
    matchBy: 'account',
    field: 'memo',
    defaultValue: null,
  },
  'f.last_reset_method': {
    kind: 'latest_field',
    types: [EVENT_TYPES.PASSWORD_RESET],
    matchBy: 'customer',
    field: 'method',
    defaultValue: null,
  },
  'f.mins_since_device_change': {
    kind: 'mins_since',
    types: [EVENT_TYPES.DEVICE_CHANGE],
    matchBy: 'customer',
    defaultValue: null,
  },
  'f.mins_since_fail': {
    kind: 'mins_since',
    types: [EVENT_TYPES.LOGIN],
    matchBy: 'customer',
    extraFilter: (prev) => prev.success === false,
    defaultValue: null,
  },
  'f.mins_since_login': {
    kind: 'mins_since',
    types: [EVENT_TYPES.LOGIN],
    matchBy: 'customer',
    extraFilter: (prev) => prev.success === true,
    defaultValue: null,
  },
  'f.mins_since_out': {
    kind: 'mins_since',
    types: Array.from(MONEY_OUT_TYPES),
    matchBy: 'account',
    defaultValue: null,
  },
  'f.mins_since_reset': {
    kind: 'mins_since',
    types: [EVENT_TYPES.PASSWORD_RESET],
    matchBy: 'customer',
    defaultValue: null,
  },
  'f.mins_since_sim_swap': {
    kind: 'mins_since',
    types: [EVENT_TYPES.SIM_SWAP],
    matchBy: 'customer',
    defaultValue: null,
  },
  'f.new_device': {
    kind: 'latest_field',
    types: [EVENT_TYPES.DEVICE_CHANGE],
    matchBy: 'customer',
    field: 'new_device_id',
    defaultValue: null,
  },

  // D. Outgoing transaction features
  'f.out_cnt_60m': {
    kind: 'count',
    types: Array.from(MONEY_OUT_TYPES),
    matchBy: 'account',
    windowMins: 60,
    includeCurrent: false,
    defaultValue: 0,
  },
  'f.out_count_10m': {
    kind: 'count',
    types: Array.from(MONEY_OUT_TYPES),
    matchBy: 'account',
    windowMins: 10,
    includeCurrent: false,
    defaultValue: 0,
  },
  'f.out_count_15m': {
    kind: 'count',
    types: Array.from(MONEY_OUT_TYPES),
    matchBy: 'account',
    windowMins: 15,
    includeCurrent: false,
    defaultValue: 0,
  },
  'f.out_count_20m': {
    kind: 'count',
    types: Array.from(MONEY_OUT_TYPES),
    matchBy: 'account',
    windowMins: 20,
    includeCurrent: false,
    defaultValue: 0,
  },
  'f.out_count_25m': {
    kind: 'count',
    types: Array.from(MONEY_OUT_TYPES),
    matchBy: 'account',
    windowMins: 25,
    includeCurrent: false,
    defaultValue: 0,
  },
  'f.out_count_30m': {
    kind: 'count',
    types: Array.from(MONEY_OUT_TYPES),
    matchBy: 'account',
    windowMins: 30,
    includeCurrent: false,
    defaultValue: 0,
  },
  'f.out_new_sum_90m': {
    kind: 'sum_amount',
    types: [EVENT_TYPES.TRANSFER],
    matchBy: 'account',
    windowMins: 90,
    includeCurrent: false,
    extraFilter: (prev) =>
      prev.counterparty &&
      (prev.counterparty.first_seen === null || prev.counterparty.first_seen === undefined),
    defaultValue: 0,
  },
  'f.out_sum_30m_inc': {
    kind: 'sum_amount',
    types: Array.from(MONEY_OUT_TYPES),
    matchBy: 'account',
    windowMins: 30,
    includeCurrent: true,
    defaultValue: 0,
  },
  'f.out_sum_15m': {
    kind: 'sum_amount',
    types: Array.from(MONEY_OUT_TYPES),
    matchBy: 'account',
    windowMins: 15,
    includeCurrent: false,
    defaultValue: 0,
  },
  'f.out_sum_30m': {
    kind: 'sum_amount',
    types: Array.from(MONEY_OUT_TYPES),
    matchBy: 'account',
    windowMins: 30,
    includeCurrent: false,
    defaultValue: 0,
  },
  'f.out_sum_60m': {
    kind: 'sum_amount',
    types: Array.from(MONEY_OUT_TYPES),
    matchBy: 'account',
    windowMins: 60,
    includeCurrent: false,
    defaultValue: 0,
  },
  'f.out_sum_90m': {
    kind: 'sum_amount',
    types: Array.from(MONEY_OUT_TYPES),
    matchBy: 'account',
    windowMins: 90,
    includeCurrent: false,
    defaultValue: 0,
  },
  'f.payers_60m': {
    kind: 'distinct_count',
    types: [EVENT_TYPES.TRANSFER],
    matchBy: 'counterparty',
    windowMins: 60,
    includeCurrent: false,
    distinctField: 'account_id',
    defaultValue: 0,
  },
  'f.senders_15m': {
    kind: 'distinct_count',
    types: [EVENT_TYPES.TRANSFER],
    matchBy: 'counterparty',
    windowMins: 15,
    includeCurrent: true,
    distinctField: 'account_id',
    defaultValue: 0,
  },
  'f.senders_to_cp_60m': {
    kind: 'distinct_count',
    types: [EVENT_TYPES.TRANSFER],
    matchBy: 'counterparty',
    windowMins: 60,
    includeCurrent: true,
    distinctField: 'account_id',
    defaultValue: 0,
  },
  'f.tr_max_60m': {
    kind: 'max_amount',
    types: [EVENT_TYPES.TRANSFER],
    matchBy: 'account',
    windowMins: 60,
    includeCurrent: false,
    defaultValue: null,
  },
};

function computeHistoricalFeature(keyword, context) {
  const def = HISTORICAL_FEATURE_DEFS[keyword];
  if (!def) return undefined;

  const { event, historyEvents = [] } = context;
  const typeSet = new Set(def.types);

  if (def.kind === 'latest_field' || def.kind === 'mins_since') {
    const earlier = getEarlierHistory(event, historyEvents);
    const latest = findLatestMatching(
      earlier,
      event.ts,
      (prev) =>
        typeSet.has(prev.type) &&
        matchKey(event, prev, def.matchBy) &&
        (!def.extraFilter || def.extraFilter(prev))
    );

    if (!latest) return def.defaultValue;

    if (def.kind === 'mins_since') {
      return Math.floor((toMs(event.ts) - toMs(latest.ts)) / MS_PER_MINUTE);
    }

    const val = extractEventField(latest, def.field);
    return val === null || val === undefined ? def.defaultValue : val;
  }

  const pool = getPool(event, historyEvents, def.includeCurrent);
  const matching = pool.filter(
    (item) =>
      item &&
      typeSet.has(item.type) &&
      matchKey(event, item, def.matchBy) &&
      isWithinWindow(item.ts, event.ts, def.windowMins) &&
      (!def.extraFilter || def.extraFilter(item))
  );

  if (def.kind === 'count') {
    return matching.length;
  }

  if (def.kind === 'distinct_count') {
    const distinct = new Set();
    for (const item of matching) {
      const val = extractEventField(item, def.distinctField);
      if (val !== null && val !== undefined) {
        distinct.add(val);
      }
    }
    return distinct.size;
  }

  if (def.kind === 'sum_amount') {
    let sum = 0;
    for (const item of matching) {
      if (typeof item.amount === 'number' && Number.isFinite(item.amount)) {
        sum += item.amount;
      }
    }
    return sum;
  }

  if (def.kind === 'max_amount') {
    let max = null;
    for (const item of matching) {
      if (typeof item.amount === 'number' && Number.isFinite(item.amount)) {
        if (max === null || item.amount > max) {
          max = item.amount;
        }
      }
    }
    return max;
  }

  return def.defaultValue;
}

const OFFICIAL_EVENT_FIELDS = new Set([
  'session_id',
  'seq',
  'type',
  'ts',
  'received_at',
  'account_id',
  'amount',
  'rail',
  'device_id',
  'old_device_id',
  'new_device_id',
  'geo',
  'memo',
  'card_id',
  'entry_mode',
  'agent_id',
  'biller_category',
  'method',
  'source_country',
  'source',
  'success',
  'ref_seq',
  'verdict',
  'customer.id',
  'customer.segment',
  'customer.age_band',
  'customer.account_age_days',
  'customer.last_active_days',
  'customer.avg_monthly_out',
  'customer.home_geo',
  'counterparty.account_id',
  'counterparty.bank',
  'counterparty.name',
  'counterparty.first_seen',
  'beneficiary.account_id',
  'beneficiary.bank',
  'beneficiary.name',
  'merchant.id',
  'merchant.category',
  'merchant.country',
]);

function computeFact(keyword, context) {
  if (typeof keyword !== 'string' || !keyword) {
    return null;
  }

  const builtIn = computeBuiltInFact(keyword, context);
  if (builtIn !== undefined) {
    return builtIn;
  }

  const historical = computeHistoricalFeature(keyword, context);
  if (historical !== undefined) {
    return historical;
  }

  if (keyword.startsWith('event.')) {
    return extractEventField(context.event, keyword.slice('event.'.length));
  }

  if (OFFICIAL_EVENT_FIELDS.has(keyword)) {
    return extractEventField(context.event, keyword);
  }

  return null;
}

module.exports = {
  MONEY_OUT_TYPES,
  HISTORICAL_FEATURE_DEFS,
  extractEventField,
  getDhakaHour,
  calendarDaysBetweenDhaka,
  computeBuiltInFact,
  computeHistoricalFeature,
  computeFact,
};
