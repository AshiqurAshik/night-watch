const validateRequest = require('../../src/middleware/validation.middleware');

describe('Request validation', () => {
  function runValidation(body) {
    const req = { body };

    const res = {
      statusCode: null,
      response: null,

      status(code) {
        this.statusCode = code;
        return this;
      },

      json(data) {
        this.response = data;
        return this;
      },
    };

    const next = jest.fn();

    validateRequest(req, res, next);

    return { res, next, req };
  }

  function baseEnvelope(overrides = {}) {
    return {
      session_id: 'S-001',
      seq: 2,
      type: 'SESSION_END',
      ts: '2026-12-10T23:00:00+06:00',
      received_at: '2026-12-10T23:00:01+06:00',
      ...overrides,
    };
  }

  function validCustomer(overrides = {}) {
    return {
      id: 'C-101',
      segment: 'SALARIED',
      age_band: '26-35',
      account_age_days: 365,
      last_active_days: 1,
      avg_monthly_out: 25000,
      home_geo: 'Dhaka',
      ...overrides,
    };
  }

  test('rejects non-object bodies with 400 MALFORMED_JSON and empty object with 400 MISSING_FIELD', () => {
    const nonObject = runValidation([]);
    expect(nonObject.res.statusCode).toBe(400);
    expect(nonObject.res.response).toEqual({ error: 'MALFORMED_JSON' });
    expect(nonObject.next).not.toHaveBeenCalled();

    const empty = runValidation({});
    expect(empty.res.statusCode).toBe(400);
    expect(empty.res.response).toEqual({ error: 'MISSING_FIELD' });
    expect(empty.next).not.toHaveBeenCalled();
  });

  test('rejects an unsupported event type with 400 UNKNOWN_TYPE', () => {
    const { res, next } = runValidation({
      session_id: 'S-001',
      seq: 1,
      type: 'UNKNOWN',
      ts: '2026-12-10T23:00:00+06:00',
      received_at: '2026-12-10T23:00:01+06:00',
    });

    expect(res.statusCode).toBe(400);
    expect(res.response).toEqual({ error: 'UNKNOWN_TYPE' });
    expect(next).not.toHaveBeenCalled();
  });

  test('accepts a valid SESSION_END envelope', () => {
    const { res, next } = runValidation(baseEnvelope());

    expect(res.statusCode).toBeNull();
    expect(next).toHaveBeenCalledTimes(1);
  });

  test('rejects invalid envelope fields with exact error codes', () => {
    expect(runValidation(null).res.response).toEqual({ error: 'MALFORMED_JSON' });
    expect(runValidation(baseEnvelope({ session_id: null })).res.response).toEqual({ error: 'MISSING_FIELD' });
    expect(runValidation(baseEnvelope({ session_id: '' })).res.response).toEqual({ error: 'INVALID_FIELD' });
    expect(runValidation(baseEnvelope({ seq: 0 })).res.response).toEqual({ error: 'INVALID_FIELD' });
    expect(runValidation(baseEnvelope({ seq: '2' })).res.response).toEqual({ error: 'INVALID_FIELD' });
    expect(runValidation(baseEnvelope({ ts: '2026-12-10T23:00:00Z' })).res.response).toEqual({ error: 'INVALID_FIELD' });
    expect(
      runValidation(
        baseEnvelope({
          ts: '2026-12-10T23:05:00+06:00',
          received_at: '2026-12-10T23:00:00+06:00',
        })
      ).res.response
    ).toEqual({ error: 'INVALID_FIELD' });
  });

  test('rejects SESSION_START when seq !== 1 or config is invalid', () => {
    const badSeq = runValidation(
      baseEnvelope({
        seq: 2,
        type: 'SESSION_START',
        config: {
          night_start: '2026-12-10T22:30:00+06:00',
          night_end: '2026-12-11T04:00:00+06:00',
          hold_capacity_per_hour: 5,
          gap_timeout_ms: 1500,
          accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 1000 }],
          rules: { version: 'R-1', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [] },
        },
      })
    );
    expect(badSeq.res.statusCode).toBe(400);
    expect(badSeq.res.response).toEqual({ error: 'INVALID_FIELD' });

    const badWindow = runValidation(
      baseEnvelope({
        seq: 1,
        type: 'SESSION_START',
        config: {
          night_start: '2026-12-11T04:00:00+06:00',
          night_end: '2026-12-10T22:30:00+06:00',
          hold_capacity_per_hour: 5,
          gap_timeout_ms: 1500,
          accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 1000 }],
          rules: { version: 'R-1', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [] },
        },
      })
    );
    expect(badWindow.res.statusCode).toBe(400);
    expect(badWindow.res.response).toEqual({ error: 'INVALID_FIELD' });
  });

  test('rejects missing required fields and invalid field types for TRANSFER, BILL_PAY, and LOGIN', () => {
    const missingTransferField = runValidation(
      baseEnvelope({
        type: 'TRANSFER',
        customer: validCustomer(),
        account_id: 'A-1',
        amount: 500,
      })
    );
    expect(missingTransferField.res.statusCode).toBe(400);
    expect(missingTransferField.res.response).toEqual({ error: 'MISSING_FIELD' });

    const badAmount = runValidation(
      baseEnvelope({
        type: 'BILL_PAY',
        customer: validCustomer(),
        account_id: 'A-1',
        amount: -100,
        biller_category: 'UTILITY',
      })
    );
    expect(badAmount.res.statusCode).toBe(400);
    expect(badAmount.res.response).toEqual({ error: 'INVALID_FIELD' });

    const badLogin = runValidation(
      baseEnvelope({
        type: 'LOGIN',
        customer: validCustomer(),
        device_id: '',
        geo: 'Dhaka',
        success: 'yes',
      })
    );
    expect(badLogin.res.statusCode).toBe(400);
    expect(badLogin.res.response).toEqual({ error: 'INVALID_FIELD' });
  });

  test('preserves unknown additional fields on valid events', () => {
    const { res, next, req } = runValidation(
      baseEnvelope({
        type: 'SIM_SWAP',
        customer: validCustomer(),
        extra_metadata: { carrier: 'GP', tower_id: 42 },
      })
    );

    expect(res.statusCode).toBeNull();
    expect(next).toHaveBeenCalledTimes(1);
    expect(req.body.extra_metadata).toEqual({ carrier: 'GP', tower_id: 42 });
  });

  test('validates all nested blocks and event-specific fields across all 15 event types', () => {
    // Customer nested errors
    expect(runValidation(baseEnvelope({ type: 'SIM_SWAP', customer: 'bad' })).res.response).toEqual({ error: 'INVALID_FIELD' });
    expect(runValidation(baseEnvelope({ type: 'SIM_SWAP', customer: validCustomer({ segment: null }) })).res.response).toEqual({ error: 'MISSING_FIELD' });
    expect(runValidation(baseEnvelope({ type: 'SIM_SWAP', customer: validCustomer({ segment: 'VIP' }) })).res.response).toEqual({ error: 'INVALID_FIELD' });
    expect(runValidation(baseEnvelope({ type: 'SIM_SWAP', customer: validCustomer({ age_band: '99+' }) })).res.response).toEqual({ error: 'INVALID_FIELD' });

    // Counterparty, Beneficiary, Merchant nested errors
    expect(
      runValidation(
        baseEnvelope({
          type: 'TRANSFER',
          customer: validCustomer(),
          account_id: 'A-1',
          amount: 100,
          rail: 'NPSB',
          device_id: 'D-1',
          geo: 'Dhaka',
          counterparty: { account_id: 'X-1', bank: null, name: 'N' },
        })
      ).res.response
    ).toEqual({ error: 'MISSING_FIELD' });
    expect(
      runValidation(
        baseEnvelope({
          type: 'TRANSFER',
          customer: validCustomer(),
          account_id: 'A-1',
          amount: 100,
          rail: 'INVALID_RAIL',
          device_id: 'D-1',
          geo: 'Dhaka',
          counterparty: { account_id: 'X-1', bank: 'B', name: 'N', first_seen: null },
        })
      ).res.response
    ).toEqual({ error: 'INVALID_FIELD' });
    expect(
      runValidation(
        baseEnvelope({
          type: 'TRANSFER',
          customer: validCustomer(),
          account_id: 'A-1',
          amount: 100,
          rail: 'NPSB',
          device_id: 'D-1',
          geo: 'Dhaka',
          memo: 123,
          counterparty: { account_id: 'X-1', bank: 'B', name: 'N', first_seen: 'bad-date' },
        })
      ).res.response
    ).toEqual({ error: 'INVALID_FIELD' });

    expect(
      runValidation(
        baseEnvelope({
          type: 'BENEFICIARY_ADD',
          customer: validCustomer(),
          beneficiary: { account_id: 'X-1', bank: 'B', name: null },
        })
      ).res.response
    ).toEqual({ error: 'MISSING_FIELD' });

    expect(
      runValidation(
        baseEnvelope({
          type: 'CARD_TXN',
          customer: validCustomer(),
          account_id: 'A-1',
          amount: 100,
          card_id: 'C-1',
          merchant: { id: 'M-1', category: 'FOOD', country: null },
          entry_mode: 'POS',
        })
      ).res.response
    ).toEqual({ error: 'MISSING_FIELD' });
    expect(
      runValidation(
        baseEnvelope({
          type: 'CARD_TXN',
          customer: validCustomer(),
          account_id: 'A-1',
          amount: 100,
          card_id: 'C-1',
          merchant: { id: 'M-1', category: 'FOOD', country: 'BD' },
          entry_mode: 'CHIP',
        })
      ).res.response
    ).toEqual({ error: 'INVALID_FIELD' });

    // ANALYST_VERDICT & RULES_UPDATE & SESSION_START config edge cases
    expect(runValidation(baseEnvelope({ type: 'ANALYST_VERDICT', ref_seq: 0, verdict: 'FRAUD' })).res.response).toEqual({ error: 'INVALID_FIELD' });
    expect(runValidation(baseEnvelope({ type: 'ANALYST_VERDICT', ref_seq: 2, verdict: 'UNKNOWN' })).res.response).toEqual({ error: 'INVALID_FIELD' });
    expect(runValidation(baseEnvelope({ type: 'RULES_UPDATE', rules: 'not-object' })).res.response).toEqual({ error: 'INVALID_FIELD' });

    expect(
      runValidation(
        baseEnvelope({
          seq: 1,
          type: 'SESSION_START',
          config: {
            night_start: '2026-12-10T22:30:00+06:00',
            night_end: '2026-12-11T04:00:00+06:00',
            hold_capacity_per_hour: 5,
            gap_timeout_ms: 1500,
            accounts: [
              { account_id: 'A-1', customer_id: 'C-1', balance: 100 },
              { account_id: 'A-1', customer_id: 'C-2', balance: 200 },
            ],
            rules: { version: 'R-1', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [] },
          },
        })
      ).res.response
    ).toEqual({ error: 'INVALID_FIELD' });
  });
});
