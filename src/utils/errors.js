const { ERROR_CODES } = require('./constants');

class AppError extends Error {
  /**
   * @param {number} statusCode
   * @param {string} errorCode
   * @param {string} [message]
   */
  constructor(statusCode, errorCode, message) {
    super(message || errorCode);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.errorCode = errorCode;
  }
}

function malformedJson(message = 'Malformed JSON body') {
  return new AppError(400, ERROR_CODES.MALFORMED_JSON, message);
}

function missingField(field) {
  return new AppError(400, ERROR_CODES.MISSING_FIELD, `Missing required field: ${field}`);
}

function invalidField(field, reason) {
  const detail = reason ? ` (${reason})` : '';
  return new AppError(400, ERROR_CODES.INVALID_FIELD, `Invalid field: ${field}${detail}`);
}

function unknownType(type) {
  return new AppError(400, ERROR_CODES.UNKNOWN_TYPE, `Unknown event type: ${type}`);
}

function unknownSession(sessionId) {
  return new AppError(400, ERROR_CODES.UNKNOWN_SESSION, `Unknown session: ${sessionId}`);
}

function unknownAccount(accountId) {
  return new AppError(400, ERROR_CODES.UNKNOWN_ACCOUNT, `Unknown account: ${accountId}`);
}

function payloadMismatch(sessionId, seq) {
  return new AppError(
    409,
    ERROR_CODES.PAYLOAD_MISMATCH,
    `Payload mismatch for session ${sessionId} seq ${seq}`
  );
}

function staleSeq(sessionId, seq) {
  return new AppError(
    409,
    ERROR_CODES.STALE_SEQ,
    `Stale sequence number ${seq} for session ${sessionId}`
  );
}

function compilationFailed(message = 'Failed to compile ruleset') {
  return new AppError(422, ERROR_CODES.COMPILATION_FAILED, message);
}

module.exports = {
  AppError,
  malformedJson,
  missingField,
  invalidField,
  unknownType,
  unknownSession,
  unknownAccount,
  payloadMismatch,
  staleSeq,
  compilationFailed,
};
