async function saveEvent(client, event, response, status = 200) {
  await client.query(
    `INSERT INTO events (
      session_id, seq, event_type, event_ts,
      received_at, payload, processing_status,
      http_status, response
    )
    VALUES ($1, $2, $3, $4, $5, $6, 'PROCESSED', $7, $8)`,
    [
      event.session_id,
      event.seq,
      event.type,
      event.ts,
      event.received_at,
      JSON.stringify(event),
      status,
      JSON.stringify(response),
    ],
  );
}

async function findEvent(client, sessionId, seq) {
  const result = await client.query(
    `SELECT payload, http_status, response
     FROM events
     WHERE session_id = $1 AND seq = $2`,
    [sessionId, seq],
  );

  return result.rows[0] || null;
}

module.exports = {
  saveEvent,
  findEvent,
};
