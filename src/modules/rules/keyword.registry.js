const { DECISIONS, REASON_CODES, EVENT_TYPES } = require('../../utils/constants');
const { HISTORICAL_FEATURE_DEFS } = require('../decisions/facts.engine');

const DECISION_PATTERNS = [
  { pattern: /\b(decline|reject|block)\b/i, decision: DECISIONS.DECLINE },
  { pattern: /\b(hold|flag\s+for\s+(?:the\s+)?analysts?|hold\s+it\s+for\s+(?:the\s+)?analysts?)\b/i, decision: DECISIONS.HOLD },
  { pattern: /\b(approve|allow)\b/i, decision: DECISIONS.APPROVE },
];

const REASON_PATTERNS = [
  { pattern: /\baccount\s+takeover\b/i, reason: REASON_CODES.ACCOUNT_TAKEOVER },
  { pattern: /\bmule(?:\s+activity)?\b/i, reason: REASON_CODES.MULE_ACTIVITY },
  { pattern: /\bsocial\s+engineering(?:\s+scam)?\b|\bscam\b/i, reason: REASON_CODES.SOCIAL_ENGINEERING_SCAM },
  { pattern: /\bcard\s+testing\b/i, reason: REASON_CODES.CARD_TESTING },
  { pattern: /\bdormant(?:\s+reactivation|\s+account)?\b/i, reason: REASON_CODES.DORMANT_REACTIVATION },
  { pattern: /\bno\s+reason\b|\bnone\b/i, reason: REASON_CODES.NONE },
];

const ACTION_PATTERNS = [
  { pattern: /\bunfreeze\s+(?:the\s+)?account\b/i, action: 'UNFREEZE_ACCOUNT' },
  { pattern: /\bfreeze\s+(?:the\s+)?account\b/i, action: 'FREEZE_ACCOUNT' },
];

const STOP_PATTERNS = [
  /don'?t\s+check\s+(?:any\s+)?further\s+rules/i,
  /do\s+not\s+check\s+(?:any\s+)?further\s+rules/i,
  /stop\s+checking/i,
  /stop\s+evaluating/i,
];

const CONTINUE_PATTERNS = [
  /keep\s+checking(?:\s+the\s+rest)?/i,
  /continue\s+checking/i,
  /keep\s+evaluating/i,
];

const EVENT_NOUN_MAP = {
  transfer: EVENT_TYPES.TRANSFER,
  transfers: EVENT_TYPES.TRANSFER,
  'mfs cash-out': EVENT_TYPES.MFS_CASHOUT,
  'mfs cash-outs': EVENT_TYPES.MFS_CASHOUT,
  'mfs cashout': EVENT_TYPES.MFS_CASHOUT,
  'mfs cashouts': EVENT_TYPES.MFS_CASHOUT,
  'card payment': EVENT_TYPES.CARD_TXN,
  'card payments': EVENT_TYPES.CARD_TXN,
  'card transaction': EVENT_TYPES.CARD_TXN,
  'card transactions': EVENT_TYPES.CARD_TXN,
  'bill payment': EVENT_TYPES.BILL_PAY,
  'bill payments': EVENT_TYPES.BILL_PAY,
  remittance: EVENT_TYPES.REMITTANCE_IN,
  'incoming remittance': EVENT_TYPES.REMITTANCE_IN,
  'salary credit': EVENT_TYPES.SALARY_CREDIT,
  login: EVENT_TYPES.LOGIN,
  'sim swap': EVENT_TYPES.SIM_SWAP,
  'device change': EVENT_TYPES.DEVICE_CHANGE,
  'password reset': EVENT_TYPES.PASSWORD_RESET,
  'beneficiary add': EVENT_TYPES.BENEFICIARY_ADD,
};

const SEGMENT_MAP = {
  student: 'STUDENT',
  salaried: 'SALARIED',
  business: 'BUSINESS',
  elderly: 'ELDERLY',
  'expat family': 'EXPAT_FAMILY',
  expat_family: 'EXPAT_FAMILY',
  general: 'GENERAL',
};

const OUTGOING_PAYMENT_TYPES = [
  EVENT_TYPES.TRANSFER,
  EVENT_TYPES.MFS_CASHOUT,
  EVENT_TYPES.CARD_TXN,
  EVENT_TYPES.BILL_PAY,
];

const BUILT_IN_FACT_KEYS = Object.freeze([
  'account.balance',
  'txn.hour',
  'txn.geo_is_home',
  'txn.amount_pct_of_monthly_avg',
  'counterparty.is_new',
  'counterparty.first_seen_days',
  'counterparty.confirmed_fraud',
  'counterparty.mins_since_beneficiary_add',
]);

const HISTORICAL_FEATURE_KEYS = Object.freeze(Object.keys(HISTORICAL_FEATURE_DEFS));

const EVENT_FIELD_PATHS = Object.freeze([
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

const ALL_KNOWN_KEYWORDS = new Set([
  ...BUILT_IN_FACT_KEYS,
  ...HISTORICAL_FEATURE_KEYS,
  ...EVENT_FIELD_PATHS,
]);

function isKnownKeyword(keyword) {
  if (typeof keyword !== 'string' || !keyword) return false;
  if (ALL_KNOWN_KEYWORDS.has(keyword)) return true;
  if (keyword.startsWith('event.') && keyword.length > 'event.'.length) {
    return /^[a-zA-Z_][a-zA-Z0-9_.]*$/.test(keyword.slice('event.'.length));
  }
  return false;
}

function parseEventTypeList(text) {
  if (!text) return [...OUTGOING_PAYMENT_TYPES];
  const normalized = text.toLowerCase();
  const types = new Set();

  for (const [noun, eventType] of Object.entries(EVENT_NOUN_MAP)) {
    if (normalized.includes(noun)) {
      types.add(eventType);
    }
  }

  return types.size > 0 ? Array.from(types) : [...OUTGOING_PAYMENT_TYPES];
}

module.exports = {
  DECISION_PATTERNS,
  REASON_PATTERNS,
  ACTION_PATTERNS,
  STOP_PATTERNS,
  CONTINUE_PATTERNS,
  EVENT_NOUN_MAP,
  SEGMENT_MAP,
  OUTGOING_PAYMENT_TYPES,
  BUILT_IN_FACT_KEYS,
  HISTORICAL_FEATURE_KEYS,
  EVENT_FIELD_PATHS,
  ALL_KNOWN_KEYWORDS,
  isKnownKeyword,
  parseEventTypeList,
};
