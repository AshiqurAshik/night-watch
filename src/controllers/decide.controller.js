const eventService = require('../modules/events/event.service');

async function processDecision(req, res, next) {
  try {
    const event = req.body;
    const result = await eventService.processEvent(event);
    return res.status(result.status).json(result.body);
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  processDecision,
};
