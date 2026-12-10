require('dotenv').config();

const { Client } = require('pg');
const fs = require('fs');
const path = require('path');

async function setupDatabase() {
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
  });

  try {
    await client.connect();
    console.log('Connected to Neon PostgreSQL.');

    const schemaPath = path.join(__dirname, '../src/database/schema.sql');

    const schema = fs.readFileSync(schemaPath, 'utf8');

    await client.query(schema);

    console.log('Database schema executed successfully!');

    const result = await client.query(`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
      AND table_type = 'BASE TABLE'
      ORDER BY table_name;
    `);

    console.log('\nTables found:');

    result.rows.forEach((row, index) => {
      console.log(`${index + 1}. ${row.table_name}`);
    });

    console.log(`\nTotal tables: ${result.rowCount}`);
  } catch (error) {
    console.error('Database setup failed:', error.message);
    process.exitCode = 1;
  } finally {
    await client.end().catch(() => {});
  }
}

setupDatabase();
