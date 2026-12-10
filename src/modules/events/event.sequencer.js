const pool = require('../../config/database');
const sessionRepository = require('../sessions/session.repository');
const eventRepository = require('./event.repository');
const eventProcessor = require('./event.processor');
const balanceService = require('../banking/balance.service');
const { arePayloadsEqual } = require('../../utils/json');
const {
  AppError,
  unknownSession,
  unknownAccount,
  payloadMismatch,
  staleSeq,
} = require('../../utils/errors');

// Per-session isolation state: lock chains, gap timers, and out-of-order waiters
const sessionLocks = new Map();
const sessionTimers = new Map();
const sessionWaiters = new Map();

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

function registerWaiter(sessionId, seq) {
  let seqMap = sessionWaiters.get(sessionId);
  if (!seqMap) {
    seqMap = new Map();
    sessionWaiters.set(sessionId, seqMap);
  }

  let list = seqMap.get(seq);
  if (!list) {
    list = [];
    seqMap.set(seq, list);
  }

  return new Promise((resolve, reject) => {
    list.push({ resolve, reject });
  });
}

function resolveWaiters(sessionId, seq, result) {
  const seqMap = sessionWaiters.get(sessionId);
  if (!seqMap) return;

  const list = seqMap.get(seq);
  if (!list) return;

  seqMap.delete(seq);
  if (seqMap.size === 0) {
    sessionWaiters.delete(sessionId);
  }

  for (const waiter of list) {
    waiter.resolve(result);
  }
}

function rejectWaiters(sessionId, seq, error) {
  const seqMap = sessionWaiters.get(sessionId);
  if (!seqMap) return;

  const list = seqMap.get(seq);
  if (!list) return;

  seqMap.delete(seq);
  if (seqMap.size === 0) {
    sessionWaiters.delete(sessionId);
  }

  for (const waiter of list) {
    waiter.reject(error);
  }
}

function clearGapTimer(sessionId) {
  const entry = sessionTimers.get(sessionId);
  if (entry) {
    clearTimeout(entry.timer);
    sessionTimers.delete(sessionId);
  }
}

function scheduleGapTimer(sessionId, targetMissingSeq, timeoutMs) {
  const existing = sessionTimers.get(sessionId);
  if (existing && existing.targetSeq === targetMissingSeq) {
    return;
  }

  clearGapTimer(sessionId);

  const timer = setTimeout(() => {
    sessionTimers.delete(sessionId);
    handleGapTimeout(sessionId).catch((err) => {
      console.error(`Gap timeout error for session ${sessionId}:`, err);
    });
  }, timeoutMs);

  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  sessionTimers.set(sessionId, {
    timer,
    targetSeq: targetMissingSeq,
  });
}

async function drainConsecutivePending(client, session) {
  const completed = [];

  while (true) {
    const nextSeq = session.last_processed_seq + 1;
    const pendingRow = await eventRepository.findNextPendingEvent(
      client,
      session.session_id,
      nextSeq
    );

    if (!pendingRow) {
      break;
    }

    if (session.status === 'ENDED') {
      const endedResponse = {
        error: 'SESSION_ENDED',
        message: 'Session has already ended.',
      };
      await eventRepository.markEventProcessed(
        client,
        session.session_id,
        nextSeq,
        endedResponse,
        409
      );
      await sessionRepository.updateLastProcessedSeq(client, session.session_id, nextSeq);
      session.last_processed_seq = nextSeq;
      completed.push({
        seq: nextSeq,
        result: { status: 409, body: endedResponse },
      });
      continue;
    }

    const result = await eventProcessor.processSingleEvent(
      client,
      session,
      pendingRow.payload,
      { alreadyPending: true }
    );

    completed.push({ seq: nextSeq, result });
  }

  return completed;
}

async function handleGapTimeout(sessionId) {
  return withSessionLock(sessionId, async () => {
    const client = await pool.connect();
    let transactionStarted = false;
    const completed = [];
    let nextGapSeq = null;
    let gapTimeoutMs = null;

    try {
      await client.query('BEGIN');
      transactionStarted = true;

      const session = await sessionRepository.findSession(client, sessionId, true);
      if (!session) {
        await client.query('COMMIT');
        transactionStarted = false;
        return;
      }

      gapTimeoutMs = session.gap_timeout_ms;

      const minPendingSeq = await eventRepository.findLowestPendingSeqAbove(
        client,
        sessionId,
        session.last_processed_seq
      );

      if (minPendingSeq === null) {
        await client.query('COMMIT');
        transactionStarted = false;
        return;
      }

      // Mark missing gap sequences up to minPendingSeq - 1 as SKIPPED
      for (let s = session.last_processed_seq + 1; s < minPendingSeq; s += 1) {
        const staleErr = staleSeq(sessionId, s);
        await eventRepository.saveSkippedGapEvent(
          client,
          sessionId,
          s,
          { error: staleErr.errorCode, message: staleErr.message },
          staleErr.statusCode
        );
        await sessionRepository.updateLastProcessedSeq(client, sessionId, s);
        session.last_processed_seq = s;
        rejectWaiters(sessionId, s, staleErr);
      }

      const drained = await drainConsecutivePending(client, session);
      completed.push(...drained);

      const remainingPendingSeq = await eventRepository.findLowestPendingSeqAbove(
        client,
        sessionId,
        session.last_processed_seq
      );

      if (remainingPendingSeq !== null && remainingPendingSeq > session.last_processed_seq + 1) {
        nextGapSeq = session.last_processed_seq + 1;
      }

      await client.query('COMMIT');
      transactionStarted = false;
    } catch (error) {
      if (transactionStarted) {
        await client.query('ROLLBACK');
      }
      throw error;
    } finally {
      client.release();
    }

    for (const item of completed) {
      resolveWaiters(sessionId, item.seq, item.result);
    }

    if (nextGapSeq !== null && gapTimeoutMs !== null) {
      scheduleGapTimer(sessionId, nextGapSeq, gapTimeoutMs);
    }
  });
}

async function handleEvent(event) {
  const sessionId = event.session_id;
  let waitPromise = null;
  let postCommit = null;

  const immediateResult = await withSessionLock(sessionId, async () => {
    const client = await pool.connect();
    let transactionStarted = false;

    try {
      await client.query('BEGIN');
      transactionStarted = true;

      const session = await sessionRepository.findSession(client, sessionId, true);
      if (!session) {
        throw unknownSession(sessionId);
      }

      if (event.account_id) {
        const account = await balanceService.findAccount(client, sessionId, event.account_id);
        if (!account) {
          throw unknownAccount(event.account_id);
        }
      }

      const existing = await eventRepository.findEvent(client, sessionId, event.seq);
      if (existing) {
        if (existing.processing_status === 'SKIPPED') {
          throw staleSeq(sessionId, event.seq);
        }

        if (!arePayloadsEqual(existing.payload, event)) {
          throw payloadMismatch(sessionId, event.seq);
        }

        if (existing.processing_status === 'PROCESSED') {
          await client.query('COMMIT');
          transactionStarted = false;
          return {
            status: existing.http_status,
            body: existing.response,
          };
        }

        waitPromise = registerWaiter(sessionId, event.seq);
        await client.query('COMMIT');
        transactionStarted = false;
        return null;
      }

      if (event.seq <= session.last_processed_seq) {
        throw staleSeq(sessionId, event.seq);
      }

      if (session.status === 'ENDED') {
        throw new AppError(409, 'SESSION_ENDED', 'Session has already ended.');
      }

      if (event.seq === session.last_processed_seq + 1) {
        const currentResult = await eventProcessor.processSingleEvent(
          client,
          session,
          event,
          { alreadyPending: false }
        );

        const drained = await drainConsecutivePending(client, session);

        const remainingPendingSeq = await eventRepository.findLowestPendingSeqAbove(
          client,
          sessionId,
          session.last_processed_seq
        );

        await client.query('COMMIT');
        transactionStarted = false;

        postCommit = {
          drained,
          nextGapSeq:
            remainingPendingSeq !== null && remainingPendingSeq > session.last_processed_seq + 1
              ? session.last_processed_seq + 1
              : null,
          clearTimer: remainingPendingSeq === null,
          gapTimeoutMs: session.gap_timeout_ms,
        };

        return currentResult;
      }

      await eventRepository.savePendingEvent(client, event);
      waitPromise = registerWaiter(sessionId, event.seq);

      await client.query('COMMIT');
      transactionStarted = false;

      postCommit = {
        drained: [],
        nextGapSeq: session.last_processed_seq + 1,
        clearTimer: false,
        gapTimeoutMs: session.gap_timeout_ms,
      };

      return null;
    } catch (error) {
      if (transactionStarted) {
        await client.query('ROLLBACK');
      }
      throw error;
    } finally {
      client.release();
    }
  });

  if (postCommit) {
    if (postCommit.clearTimer) {
      clearGapTimer(sessionId);
    } else if (postCommit.nextGapSeq !== null) {
      scheduleGapTimer(sessionId, postCommit.nextGapSeq, postCommit.gapTimeoutMs);
    }

    for (const item of postCommit.drained) {
      resolveWaiters(sessionId, item.seq, item.result);
    }
  }

  if (immediateResult !== null) {
    return immediateResult;
  }

  return waitPromise;
}

function clearAllTimers() {
  for (const [sessionId, entry] of sessionTimers.entries()) {
    clearTimeout(entry.timer);
    sessionTimers.delete(sessionId);
  }
  sessionWaiters.clear();
  sessionLocks.clear();
}

module.exports = {
  handleEvent,
  handleGapTimeout,
  clearGapTimer,
  clearAllTimers,
};
