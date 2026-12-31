// One place for the database connection, used by the server and the scripts.
require('dotenv').config();
const fs = require('fs');
const { Pool } = require('pg');

function ssl() {
  if (process.env.DB_SSL !== 'true') return false;
  return {
    // Only set DB_SSL_INSECURE=true for a database that cannot give a valid certificate
    rejectUnauthorized: process.env.DB_SSL_INSECURE !== 'true',
    ...(process.env.DB_SSL_CA ? { ca: fs.readFileSync(process.env.DB_SSL_CA, 'utf8') } : {}),
  };
}

function makePool() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: ssl() });
  pool.on('error', (e) => console.error('database pool error:', e.message));   // a dropped idle connection must not crash the server
  return pool;
}

module.exports = { makePool };
