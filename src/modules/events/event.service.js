const { EVENT_TYPES } = require('../../utils/constants');
const sessionService = require('../sessions/session.service');
const eventSequencer = require('./event.sequencer');

async function processEvent(event) {
  if (event.type === EVENT_TYPES.SESSION_START) {
    return sessionService.startSession(event);
  }

  return eventSequencer.handleEvent(event);
}

module.exports = {
  processEvent,
};
