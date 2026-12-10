async function saveEvent(client, event, response, status = 200, processingStatus = 'PROCESSED') {
  await client.query(
    `INSERT INTO events (
      session_id, seq, event_type, event_ts,
      received_at, payload, processing_status,
      http_status, response
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      event.session_id,
      event.seq,
      event.type,
      event.ts,
      event.received_at,
      JSON.stringify(event),
      processingStatus,
      status,
      JSON.stringify(response),
    ]
  );
}

async function savePendingEvent(client, event) {
  await client.query(
    `INSERT INTO events (
      session_id, seq, event_type, event_ts,
      received_at, payload, processing_status
    )
    VALUES ($1, $2, $3, $4, $5, $6, 'PENDING')
    ON CONFLICT (session_id, seq) DO NOTHING`,
    [
      event.session_id,
      event.seq,
      event.type,
      event.ts,
      event.received_at,
      JSON.stringify(event),
    ]
  );
}

async function markEventProcessed(client, sessionId, seq, response, httpStatus = 200) {
  await client.query(
    `UPDATE events
     SET processing_status = 'PROCESSED',
         http_status = $3,
         response = $4
     WHERE session_id = $1 AND seq = $2`,
    [sessionId, seq, httpStatus, JSON.stringify(response)]
  );
}

async function saveSkippedGapEvent(client, sessionId, seq, response, httpStatus = 409) {
  await client.query(
    `INSERT INTO events (
      session_id, seq, event_type, payload,
      processing_status, http_status, response
    )
    VALUES ($1, $2, 'GAP_TIMEOUT', '{}'::jsonb, 'SKIPPED', $3, $4)
    ON CONFLICT (session_id, seq) DO NOTHING`,
    [sessionId, seq, httpStatus, JSON.stringify(response)]
  );
}

async function findEvent(client, sessionId, seq) {
  const result = await client.query(
    `SELECT seq, event_type, payload, processing_status, http_status, response
     FROM events
     WHERE session_id = $1 AND seq = $2`,
    [sessionId, seq]
  );

  return result.rows[0] || null;
}

async function findNextPendingEvent(client, sessionId, seq) {
  const result = await client.query(
    `SELECT seq, event_type, payload, processing_status
     FROM events
     WHERE session_id = $1 AND seq = $2 AND processing_status = 'PENDING'`,
    [sessionId, seq]
  );

  return result.rows[0] || null;
}

async function findLowestPendingSeqAbove(client, sessionId, seq) {
  const result = await client.query(
    `SELECT MIN(seq) AS min_seq
     FROM events
     WHERE session_id = $1 AND seq > $2 AND processing_status = 'PENDING'`,
    [sessionId, seq]
  );

  const minSeq = result.rows[0] ? result.rows[0].min_seq : null;
  return minSeq === null ? null : Number(minSeq);
}

module.exports = {
  saveEvent,
  savePendingEvent,
  markEventProcessed,
  saveSkippedGapEvent,
  findEvent,
  findNextPendingEvent,
  findLowestPendingSeqAbove,
};
