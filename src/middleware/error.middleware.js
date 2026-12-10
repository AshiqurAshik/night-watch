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
      error: 'INVALID_REQUEST',
      message: 'Request body contains invalid JSON.',
    });
  }

  console.error(error);

  return res.status(500).json({
    error: 'INTERNAL_SERVER_ERROR',
    message: 'An unexpected error occurred.',
  });
}

module.exports = errorMiddleware;