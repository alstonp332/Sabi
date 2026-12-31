// Dev helper: makes sure the demo shop's admin exists and is active, and sets a new password.
// The password comes from ADMIN_PASSWORD, or a random one is made and printed once.
// Run from the backend folder: node reset-admin.js
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const { makePool } = require('./db');
(async () => {
  const pool = makePool();
  const where = new URL(process.env.DATABASE_URL);
  console.log('Using database:', where.hostname + where.pathname);

  const sm = (await pool.query("select id from supermarkets where code='demo'")).rows[0];
  if (!sm) {
    console.log('No demo shop in this database. Run: npm run seed');
    await pool.end();
    return;
  }
  const password = process.env.ADMIN_PASSWORD || crypto.randomBytes(9).toString('base64url');
  if (password.length < 8) throw new Error('ADMIN_PASSWORD must be at least 8 characters');
  const hash = await bcrypt.hash(password, 12);
  await pool.query(
    `insert into users (supermarket_id, username, name, role, password_hash)
     values ($1,'admin','Demo Admin','admin',$2)
     on conflict (supermarket_id, username)
     do update set password_hash=$2, role='admin', active=true, failed_attempts=0, locked_until=null,
       token_version=users.token_version+1`,
    [sm.id, hash]);
  await pool.query('update supermarkets set active=true where id=$1', [sm.id]);
  const rows = (await pool.query(
    `select s.code as shop, u.username, u.role, u.active as user_active, s.active as shop_active
     from users u join supermarkets s on s.id=u.supermarket_id where s.code='demo'`)).rows;
  console.log(rows);
  console.log(`Done. Login: shop demo, user admin, password ${password}`);
  await pool.end();
})();
