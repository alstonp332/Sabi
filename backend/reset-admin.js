// Dev helper: makes sure the demo shop's admin exists, is active, and has password Pwmnb123!
// Run from the backend folder: node reset-admin.js
require('dotenv').config();
const bcrypt = require('bcrypt');
const { Pool } = require('pg');
(async () => {
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
  });
  const where = new URL(process.env.DATABASE_URL);
  console.log('Using database:', where.hostname + where.pathname);

  const sm = (await pool.query("select id from supermarkets where code='demo'")).rows[0];
  if (!sm) {
    console.log('No demo shop in this database. Run: npm run seed');
    await pool.end();
    return;
  }
  const hash = await bcrypt.hash('Pwmnb123!', 12);
  await pool.query(
    `insert into users (supermarket_id, username, name, role, password_hash)
     values ($1,'admin','Demo Admin','admin',$2)
     on conflict (supermarket_id, username)
     do update set password_hash=$2, role='admin', active=true, failed_attempts=0, locked_until=null`,
    [sm.id, hash]);
  await pool.query('update supermarkets set active=true where id=$1', [sm.id]);
  const rows = (await pool.query(
    `select s.code as shop, u.username, u.role, u.active as user_active, s.active as shop_active
     from users u join supermarkets s on s.id=u.supermarket_id where s.code='demo'`)).rows;
  console.log(rows);
  console.log('Done. Login: shop demo, user admin, password Pwmnb123!');
  await pool.end();
})();
