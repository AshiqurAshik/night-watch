
const sessionService = require('../modules/sessions/session.service');

async function processDecision(req, res, next) {
  try {
    const event = req.body;

    if (event.type === 'SESSION_START') {
      const response = await sessionService.startSession(event);
      return res.status(200).json(response);
    }

    return res.status(400).json({
      error: 'UNKNOWN_SESSION',
    });
  } catch (error) {
    if (error.code === 'SESSION_ALREADY_EXISTS') {
      return res.status(409).json({
        error: 'PAYLOAD_MISMATCH',
      });
    }

    return next(error);
  }
}

module.exports = {
  processDecision,
};
