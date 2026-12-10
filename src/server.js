const app = require('./app');
const env = require('./config/env');
const pool = require('./config/database');
const eventSequencer = require('./modules/events/event.sequencer');

const server = app.listen(env.PORT, () => {
  console.log(`Night Watch server running on port ${env.PORT}`);
});

// Keep-alive timeouts tuned above cloud reverse-proxy defaults (60s) for 48h stability
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

async function shutdown(signal) {
  console.log(`${signal} received. Shutting down...`);
  eventSequencer.clearAllTimers();

  server.close(async () => {
    try {
      await pool.end();
      console.log('Database connection pool closed.');
      process.exit(0);
    } catch (error) {
      console.error('Shutdown error:', error);
      process.exit(1);
    }
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
