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

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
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
  if (!isObject(customer)) return false;

  return (
    isNonEmptyString(customer.id) &&
    CUSTOMER_SEGMENTS.includes(customer.segment) &&
    AGE_BANDS.includes(customer.age_band) &&
    Number.isInteger(customer.account_age_days) &&
    customer.account_age_days >= 0 &&
    Number.isInteger(customer.last_active_days) &&
    customer.last_active_days >= 0 &&
    Number.isInteger(customer.avg_monthly_out) &&
    customer.avg_monthly_out >= 0 &&
    isNonEmptyString(customer.home_geo)
  );
}

function validateCounterparty(counterparty) {
  return (
    isObject(counterparty) &&
    isNonEmptyString(counterparty.account_id) &&
    isNonEmptyString(counterparty.bank) &&
    isNonEmptyString(counterparty.name) &&
    (counterparty.first_seen === null ||
      (typeof counterparty.first_seen === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(counterparty.first_seen) &&
        !Number.isNaN(Date.parse(counterparty.first_seen))))
  );
}

function validateBeneficiary(beneficiary) {
  return (
    isObject(beneficiary) &&
    isNonEmptyString(beneficiary.account_id) &&
    isNonEmptyString(beneficiary.bank) &&
    isNonEmptyString(beneficiary.name)
  );
}

function validateMerchant(merchant) {
  return (
    isObject(merchant) &&
    isNonEmptyString(merchant.id) &&
    isNonEmptyString(merchant.category) &&
    isNonEmptyString(merchant.country)
  );
}

function validateConfig(config) {
  if (!isObject(config)) return false;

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
    return false;
  }

  const seenAccountIds = new Set();
  return config.accounts.every((account) => {
    if (
      !isObject(account) ||
      !isNonEmptyString(account.account_id) ||
      !isNonEmptyString(account.customer_id) ||
      !Number.isInteger(account.balance) ||
      account.balance < 0
    ) {
      return false;
    }

    if (seenAccountIds.has(account.account_id)) {
      return false;
    }
    seenAccountIds.add(account.account_id);
    return true;
  });
}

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

function validateEventFields(body) {
  const requiredFields = EVENT_FIELDS[body.type];

  if (!requiredFields) {
    return 'Unsupported event type.';
  }

  if (body.type === 'SESSION_START' && body.seq !== 1) {
    return 'SESSION_START must have seq 1.';
  }

  for (const field of requiredFields) {
    if (body[field] === undefined || body[field] === null) {
      return `Missing required field: ${field}`;
    }
  }

  for (const field of STRING_FIELDS) {
    if (body[field] !== undefined && !isNonEmptyString(body[field])) {
      return `${field} must be a non-empty string.`;
    }
  }

  if (
    body.memo !== undefined &&
    body.memo !== null &&
    typeof body.memo !== 'string'
  ) {
    return 'memo must be a string or null.';
  }

  if (body.customer !== undefined && !validateCustomer(body.customer)) {
    return 'Invalid customer block.';
  }

  if (body.account_id !== undefined && !isNonEmptyString(body.account_id)) {
    return 'account_id must be a non-empty string.';
  }

  if (
    body.amount !== undefined &&
    (!Number.isInteger(body.amount) || body.amount <= 0)
  ) {
    return 'amount must be a positive integer.';
  }

  if (
    body.counterparty !== undefined &&
    !validateCounterparty(body.counterparty)
  ) {
    return 'Invalid counterparty block.';
  }

  if (
    body.beneficiary !== undefined &&
    !validateBeneficiary(body.beneficiary)
  ) {
    return 'Invalid beneficiary block.';
  }

  if (body.merchant !== undefined && !validateMerchant(body.merchant)) {
    return 'Invalid merchant block.';
  }

  if (
    body.entry_mode !== undefined &&
    !['ONLINE', 'POS'].includes(body.entry_mode)
  ) {
    return 'entry_mode must be ONLINE or POS.';
  }

  if (
    body.rail !== undefined &&
    !['NPSB', 'BEFTN', 'RTGS', 'INTERNAL'].includes(body.rail)
  ) {
    return 'Invalid transfer rail.';
  }

  if (body.success !== undefined && typeof body.success !== 'boolean') {
    return 'success must be a boolean.';
  }

  if (
    body.ref_seq !== undefined &&
    (!Number.isInteger(body.ref_seq) || body.ref_seq < 1)
  ) {
    return 'ref_seq must be a positive integer.';
  }

  if (
    body.verdict !== undefined &&
    !['FRAUD', 'LEGIT'].includes(body.verdict)
  ) {
    return 'verdict must be FRAUD or LEGIT.';
  }

  if (body.config !== undefined && !validateConfig(body.config)) {
    return 'Invalid SESSION_START config.';
  }

  if (body.type === 'RULES_UPDATE' && !isObject(body.rules)) {
    return 'rules must be a JSON object.';
  }

  return null;
}

function validateRequest(req, res, next) {
  const body = req.body;

  if (!isObject(body)) {
    return res.status(400).json({
      error: 'INVALID_REQUEST',
      message: 'Request body must be a JSON object.',
    });
  }

  if (!isNonEmptyString(body.session_id)) {
    return res.status(400).json({
      error: 'INVALID_REQUEST',
      message: 'session_id must be a non-empty string.',
    });
  }

  if (!Number.isInteger(body.seq) || body.seq < 1) {
    return res.status(400).json({
      error: 'INVALID_REQUEST',
      message: 'seq must be a positive integer.',
    });
  }

  if (!isNonEmptyString(body.type)) {
    return res.status(400).json({
      error: 'INVALID_REQUEST',
      message: 'type must be a non-empty string.',
    });
  }

  if (!isTimestamp(body.ts)) {
    return res.status(400).json({
      error: 'INVALID_REQUEST',
      message: 'ts must be a valid Bangladesh timestamp (+06:00).',
    });
  }

  if (!isTimestamp(body.received_at)) {
    return res.status(400).json({
      error: 'INVALID_REQUEST',
      message: 'received_at must be a valid Bangladesh timestamp (+06:00).',
    });
  }

  if (new Date(body.received_at) < new Date(body.ts)) {
    return res.status(400).json({
      error: 'INVALID_REQUEST',
      message: 'received_at cannot be earlier than ts.',
    });
  }

  const error = validateEventFields(body);

  if (error) {
    return res.status(400).json({
      error: 'INVALID_REQUEST',
      message: error,
    });
  }

  next();
}

module.exports = validateRequest;
