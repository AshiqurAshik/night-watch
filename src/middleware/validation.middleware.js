const { ERROR_CODES } = require('../utils/constants');

const EVENT_FIELDS = {
  ANALYST_VERDICT: ['ref_seq', 'verdict'],
  BENEFICIARY_ADD: ['customer', 'beneficiary'],
  BILL_PAY: ['customer', 'account_id', 'amount', 'biller_category'],
  CARD_TXN: [
    'customer',
    'account_id',
    'amount',
    'card_id',
    'merchant',
    'entry_mode',
  ],
  DEVICE_CHANGE: ['customer', 'old_device_id', 'new_device_id'],
  LOGIN: ['customer', 'device_id', 'geo', 'success'],
  MFS_CASHOUT: ['customer', 'account_id', 'amount', 'agent_id', 'geo'],
  PASSWORD_RESET: ['customer', 'device_id', 'method'],
  REMITTANCE_IN: ['customer', 'account_id', 'amount', 'source_country'],
  RULES_UPDATE: ['rules'],
  SALARY_CREDIT: ['customer', 'account_id', 'amount', 'source'],
  SESSION_END: [],
  SESSION_START: ['config'],
  SIM_SWAP: ['customer'],
  TRANSFER: [
    'customer',
    'account_id',
    'amount',
    'rail',
    'device_id',
    'geo',
    'counterparty',
  ],
};

const CUSTOMER_SEGMENTS = [
  'STUDENT',
  'SALARIED',
  'BUSINESS',
  'ELDERLY',
  'EXPAT_FAMILY',
  'GENERAL',
];

const AGE_BANDS = ['18-25', '26-35', '36-45', '46-59', '60+'];

const STRING_FIELDS = [
  'biller_category',
  'card_id',
  'old_device_id',
  'new_device_id',
  'device_id',
  'geo',
  'agent_id',
  'method',
  'source_country',
  'source',
];

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isMissing(value) {
  return value === undefined || value === null;
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isTimestamp(value) {
  if (typeof value !== 'string') return false;

  const pattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+06:00$/;
  if (!pattern.test(value)) return false;

  const date = new Date(value);
  return !Number.isNaN(date.getTime());
}

function validateCustomer(customer) {
  if (!isObject(customer)) return ERROR_CODES.INVALID_FIELD;

  const required = [
    'id',
    'segment',
    'age_band',
    'account_age_days',
    'last_active_days',
    'avg_monthly_out',
    'home_geo',
  ];
  for (const key of required) {
    if (isMissing(customer[key])) return ERROR_CODES.MISSING_FIELD;
  }

  if (
    !isNonEmptyString(customer.id) ||
    !CUSTOMER_SEGMENTS.includes(customer.segment) ||
    !AGE_BANDS.includes(customer.age_band) ||
    !Number.isInteger(customer.account_age_days) ||
    customer.account_age_days < 0 ||
    !Number.isInteger(customer.last_active_days) ||
    customer.last_active_days < 0 ||
    !Number.isInteger(customer.avg_monthly_out) ||
    customer.avg_monthly_out < 0 ||
    !isNonEmptyString(customer.home_geo)
  ) {
    return ERROR_CODES.INVALID_FIELD;
  }

  return null;
}

function validateCounterparty(counterparty) {
  if (!isObject(counterparty)) return ERROR_CODES.INVALID_FIELD;

  if (
    isMissing(counterparty.account_id) ||
    isMissing(counterparty.bank) ||
    isMissing(counterparty.name)
  ) {
    return ERROR_CODES.MISSING_FIELD;
  }

  if (
    !isNonEmptyString(counterparty.account_id) ||
    !isNonEmptyString(counterparty.bank) ||
    !isNonEmptyString(counterparty.name)
  ) {
    return ERROR_CODES.INVALID_FIELD;
  }

  if (
    counterparty.first_seen !== undefined &&
    counterparty.first_seen !== null &&
    (typeof counterparty.first_seen !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(counterparty.first_seen) ||
      Number.isNaN(Date.parse(counterparty.first_seen)))
  ) {
    return ERROR_CODES.INVALID_FIELD;
  }

  return null;
}

function validateBeneficiary(beneficiary) {
  if (!isObject(beneficiary)) return ERROR_CODES.INVALID_FIELD;

  if (
    isMissing(beneficiary.account_id) ||
    isMissing(beneficiary.bank) ||
    isMissing(beneficiary.name)
  ) {
    return ERROR_CODES.MISSING_FIELD;
  }

  if (
    !isNonEmptyString(beneficiary.account_id) ||
    !isNonEmptyString(beneficiary.bank) ||
    !isNonEmptyString(beneficiary.name)
  ) {
    return ERROR_CODES.INVALID_FIELD;
  }

  return null;
}

function validateMerchant(merchant) {
  if (!isObject(merchant)) return ERROR_CODES.INVALID_FIELD;

  if (
    isMissing(merchant.id) ||
    isMissing(merchant.category) ||
    isMissing(merchant.country)
  ) {
    return ERROR_CODES.MISSING_FIELD;
  }

  if (
    !isNonEmptyString(merchant.id) ||
    !isNonEmptyString(merchant.category) ||
    !isNonEmptyString(merchant.country)
  ) {
    return ERROR_CODES.INVALID_FIELD;
  }

  return null;
}

function validateConfig(config) {
  if (!isObject(config)) return ERROR_CODES.INVALID_FIELD;

  const requiredConfigFields = [
    'night_start',
    'night_end',
    'hold_capacity_per_hour',
    'gap_timeout_ms',
    'accounts',
    'rules',
  ];
  for (const field of requiredConfigFields) {
    if (isMissing(config[field])) return ERROR_CODES.MISSING_FIELD;
  }

  if (
    !isTimestamp(config.night_start) ||
    !isTimestamp(config.night_end) ||
    new Date(config.night_end) <= new Date(config.night_start) ||
    !Number.isInteger(config.hold_capacity_per_hour) ||
    config.hold_capacity_per_hour < 0 ||
    !Number.isInteger(config.gap_timeout_ms) ||
    config.gap_timeout_ms <= 0 ||
    !Array.isArray(config.accounts) ||
    config.accounts.length === 0 ||
    !isObject(config.rules)
  ) {
    return ERROR_CODES.INVALID_FIELD;
  }

  const seenAccountIds = new Set();
  for (const account of config.accounts) {
    if (!isObject(account)) return ERROR_CODES.INVALID_FIELD;

    if (
      isMissing(account.account_id) ||
      isMissing(account.customer_id) ||
      isMissing(account.balance)
    ) {
      return ERROR_CODES.MISSING_FIELD;
    }

    if (
      !isNonEmptyString(account.account_id) ||
      !isNonEmptyString(account.customer_id) ||
      !Number.isInteger(account.balance) ||
      account.balance < 0 ||
      seenAccountIds.has(account.account_id)
    ) {
      return ERROR_CODES.INVALID_FIELD;
    }
    seenAccountIds.add(account.account_id);
  }

  return null;
}

function validateEventFields(body) {
  const requiredFields = EVENT_FIELDS[body.type];

  if (!requiredFields) {
    return ERROR_CODES.UNKNOWN_TYPE;
  }

  if (body.type === 'SESSION_START' && body.seq !== 1) {
    return ERROR_CODES.INVALID_FIELD;
  }

  for (const field of requiredFields) {
    if (isMissing(body[field])) {
      return ERROR_CODES.MISSING_FIELD;
    }
  }

  for (const field of STRING_FIELDS) {
    if (body[field] !== undefined && !isNonEmptyString(body[field])) {
      return ERROR_CODES.INVALID_FIELD;
    }
  }

  if (
    body.memo !== undefined &&
    body.memo !== null &&
    typeof body.memo !== 'string'
  ) {
    return ERROR_CODES.INVALID_FIELD;
  }

  if (body.customer !== undefined) {
    const err = validateCustomer(body.customer);
    if (err) return err;
  }

  if (body.account_id !== undefined && !isNonEmptyString(body.account_id)) {
    return ERROR_CODES.INVALID_FIELD;
  }

  if (
    body.amount !== undefined &&
    (!Number.isInteger(body.amount) || body.amount <= 0)
  ) {
    return ERROR_CODES.INVALID_FIELD;
  }

  if (body.counterparty !== undefined) {
    const err = validateCounterparty(body.counterparty);
    if (err) return err;
  }

  if (body.beneficiary !== undefined) {
    const err = validateBeneficiary(body.beneficiary);
    if (err) return err;
  }

  if (body.merchant !== undefined) {
    const err = validateMerchant(body.merchant);
    if (err) return err;
  }

  if (
    body.entry_mode !== undefined &&
    !['ONLINE', 'POS'].includes(body.entry_mode)
  ) {
    return ERROR_CODES.INVALID_FIELD;
  }

  if (
    body.rail !== undefined &&
    !['NPSB', 'BEFTN', 'RTGS', 'INTERNAL'].includes(body.rail)
  ) {
    return ERROR_CODES.INVALID_FIELD;
  }

  if (body.success !== undefined && typeof body.success !== 'boolean') {
    return ERROR_CODES.INVALID_FIELD;
  }

  if (
    body.ref_seq !== undefined &&
    (!Number.isInteger(body.ref_seq) || body.ref_seq < 1)
  ) {
    return ERROR_CODES.INVALID_FIELD;
  }

  if (
    body.verdict !== undefined &&
    !['FRAUD', 'LEGIT'].includes(body.verdict)
  ) {
    return ERROR_CODES.INVALID_FIELD;
  }

  if (body.config !== undefined) {
    const err = validateConfig(body.config);
    if (err) return err;
  }

  if (body.type === 'RULES_UPDATE' && !isObject(body.rules)) {
    return ERROR_CODES.INVALID_FIELD;
  }

  return null;
}

function validateRequest(req, res, next) {
  const body = req.body;

  if (!isObject(body)) {
    return res.status(400).json({
      error: ERROR_CODES.MALFORMED_JSON,
    });
  }

  const requiredEnvelope = ['session_id', 'seq', 'type', 'ts', 'received_at'];
  for (const field of requiredEnvelope) {
    if (isMissing(body[field])) {
      return res.status(400).json({
        error: ERROR_CODES.MISSING_FIELD,
      });
    }
  }

  if (!isNonEmptyString(body.session_id)) {
    return res.status(400).json({
      error: ERROR_CODES.INVALID_FIELD,
    });
  }

  if (!Number.isInteger(body.seq) || body.seq < 1) {
    return res.status(400).json({
      error: ERROR_CODES.INVALID_FIELD,
    });
  }

  if (!isNonEmptyString(body.type)) {
    return res.status(400).json({
      error: ERROR_CODES.INVALID_FIELD,
    });
  }

  if (!isTimestamp(body.ts)) {
    return res.status(400).json({
      error: ERROR_CODES.INVALID_FIELD,
    });
  }

  if (!isTimestamp(body.received_at)) {
    return res.status(400).json({
      error: ERROR_CODES.INVALID_FIELD,
    });
  }

  if (new Date(body.received_at) < new Date(body.ts)) {
    return res.status(400).json({
      error: ERROR_CODES.INVALID_FIELD,
    });
  }

  const errorCode = validateEventFields(body);
  if (errorCode) {
    return res.status(400).json({
      error: errorCode,
    });
  }

  next();
}

module.exports = validateRequest;
