// Creates a demo supermarket with an admin and a few products. Run once: npm run seed
require('dotenv').config();
const { Pool } = require('pg');
const bcrypt = require('bcrypt');
(async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false });
  const sm = (await pool.query("insert into supermarkets (code, name) values ('demo','Demo Supermarket') returning id")).rows[0].id;
  const hash = await bcrypt.hash('Pwmnb123!', 12);
  await pool.query("insert into users (supermarket_id, username, name, role, password_hash) values ($1,'admin','Demo Admin','admin',$2)", [sm, hash]);
  await pool.query("insert into tills (supermarket_id, name) values ($1,'Till 1')", [sm]);
  const items = [['6001234567890','Rice 1kg',20000],['6009876543210','Cooking oil 1L',35000],['6005555555555','Bread loaf',12000]];
  for (const [b, n, p] of items)
    await pool.query('insert into products (supermarket_id, barcode, name, price_minor) values ($1,$2,$3,$4)', [sm, b, n, p]);
  console.log('Seeded. Shop code: demo, user: admin, password: Pwmnb123! (change it)');
  await pool.end();
})();
