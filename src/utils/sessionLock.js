const sessionLocks = new Map();

function withSessionLock(sessionId, fn) {
  const previous = sessionLocks.get(sessionId) || Promise.resolve();
  const next = previous.then(fn, fn);
  const cleanup = next.then(
    () => {
      if (sessionLocks.get(sessionId) === cleanup) {
        sessionLocks.delete(sessionId);
      }
    },
    () => {
      if (sessionLocks.get(sessionId) === cleanup) {
        sessionLocks.delete(sessionId);
      }
    }
  );
  sessionLocks.set(sessionId, cleanup);
  return next;
}

function clearSessionLocks() {
  sessionLocks.clear();
}

module.exports = {
  withSessionLock,
  clearSessionLocks,
};
