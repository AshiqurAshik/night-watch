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

    return { res, next };
  }

  test('rejects an empty request', () => {
    const { res, next } = runValidation({});

    expect(res.statusCode).toBe(400);
    expect(res.response.error).toBe('INVALID_REQUEST');
    expect(next).not.toHaveBeenCalled();
  });

  test('rejects an unsupported event type', () => {
    const { res, next } = runValidation({
      session_id: 'S-001',
      seq: 1,
      type: 'UNKNOWN',
      ts: '2026-12-10T23:00:00+06:00',
      received_at: '2026-12-10T23:00:01+06:00',
    });

    expect(res.statusCode).toBe(400);
    expect(res.response.message).toBe('Unsupported event type.');
    expect(next).not.toHaveBeenCalled();
  });

  test('accepts a valid SESSION_END envelope', () => {
    const { res, next } = runValidation({
      session_id: 'S-001',
      seq: 2,
      type: 'SESSION_END',
      ts: '2026-12-10T23:00:00+06:00',
      received_at: '2026-12-10T23:00:01+06:00',
    });

    expect(res.statusCode).toBeNull();
    expect(next).toHaveBeenCalledTimes(1);
  });
});
