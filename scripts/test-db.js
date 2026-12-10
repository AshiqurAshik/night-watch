require('dotenv').config();
const { Client } = require('pg');

async function testConnection() {
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
  });

  try {
    await client.connect();

    const result = await client.query(`
      SELECT
        NOW() AS current_time,
        current_database() AS database_name
    `);

    console.log('✅ PostgreSQL connected successfully!');
    console.log('Database:', result.rows[0].database_name);
    console.log('Time:', result.rows[0].current_time);
  } catch (error) {
    console.error('❌ Database connection failed!');
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    await client.end().catch(() => {});
  }
}

testConnection();
