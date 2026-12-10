const { AppError } = require('../utils/errors');
const { ERROR_CODES } = require('../utils/constants');

function errorMiddleware(error, req, res, next) {
  if (res.headersSent) {
    return next(error);
  }

  // Malformed JSON from express.json()
  if (
    error instanceof SyntaxError &&
    error.status === 400 &&
    'body' in error
  ) {
    return res.status(400).json({
      error: ERROR_CODES.MALFORMED_JSON,
    });
  }

  if (error instanceof AppError) {
    return res.status(error.statusCode).json({
      error: error.errorCode,
    });
  }

  console.error(error);

  return res.status(500).json({
    error: 'INTERNAL_SERVER_ERROR',
  });
}

module.exports = errorMiddleware;
