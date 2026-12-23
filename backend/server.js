require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const cors = require('cors');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { Pool, types } = require('pg');

types.setTypeParser(20, (v) => parseInt(v, 10));   // bigint -> number
types.setTypeParser(1700, (v) => parseFloat(v));   // numeric -> number

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
});
if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is required');

const app = express();
app.use(helmet());
if (process.env.CORS_ORIGINS) app.use(cors({ origin: process.env.CORS_ORIGINS.split(',') }));
app.use(express.json({ limit: '1mb' }));

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RANK = { cashier: 1, manager: 2, admin: 3 };

async function audit(db, sm, userId, action, details = {}) {
  await db.query(
    'insert into audit_log (supermarket_id, user_id, action, details) values ($1,$2,$3,$4)',
    [sm, userId, action, details]
  );
}

// Every request is checked on the server. The shop always comes from the token, never from the request body.
// The user's active flag and role are re-read on every request, so disabling someone works at once.
async function auth(req, res, next) {
  try {
    const token = (req.headers.authorization || '').replace('Bearer ', '');
    const p = jwt.verify(token, process.env.JWT_SECRET);
    const { rows } = await pool.query(
      `select u.active, u.role from users u join supermarkets s on s.id = u.supermarket_id
       where u.id = $1 and s.active`, [p.uid]);
    if (!rows[0] || !rows[0].active) return res.status(401).json({ error: 'unauthorized' });
    req.user = { uid: p.uid, sm: p.sm, role: rows[0].role };
    next();
  } catch {
    res.status(401).json({ error: 'unauthorized' });
  }
}
const need = (role) => (req, res, next) =>
  RANK[req.user.role] >= RANK[role] ? next() : res.status(403).json({ error: 'forbidden' });

const wrap = (fn) => (req, res) =>
  fn(req, res).catch((e) => {
    if (e.code === '23505') return res.status(409).json({ error: 'already_exists' });
    console.error(e.message);
    res.status(500).json({ error: 'server_error' });
  });

// ---------- Login ----------
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30 });
app.post('/auth/login', loginLimiter, wrap(async (req, res) => {
  const { shop, username, password } = req.body || {};
  if (!shop || !username || !password) return res.status(400).json({ error: 'bad_request' });
  const { rows } = await pool.query(
    `select u.*, s.active as shop_active from users u
     join supermarkets s on s.id = u.supermarket_id
     where s.code = $1 and u.username = $2`, [shop, username]);
  const u = rows[0];
  const fail = () => res.status(401).json({ error: 'invalid_login' });
  if (!u || !u.active || !u.shop_active) return fail();
  if (u.locked_until && u.locked_until > new Date()) return res.status(429).json({ error: 'locked' });
  if (!(await bcrypt.compare(password, u.password_hash))) {
    const attempts = u.failed_attempts + 1;
    await pool.query('update users set failed_attempts=$1, locked_until=$2 where id=$3',
      [attempts, attempts >= 5 ? new Date(Date.now() + 15 * 60 * 1000) : null, u.id]);
    await audit(pool, u.supermarket_id, u.id, 'login_failed', { attempts });
    return fail();
  }
  await pool.query('update users set failed_attempts=0, locked_until=null where id=$1', [u.id]);
  const token = jwt.sign({ uid: u.id, sm: u.supermarket_id, role: u.role }, process.env.JWT_SECRET, { expiresIn: '12h' });
  res.json({ token, user: { id: u.id, name: u.name, role: u.role } });
}));

// ---------- Users (admin) ----------
app.post('/users', auth, need('admin'), wrap(async (req, res) => {
  const { username, name, role, password } = req.body || {};
  if (!username || !name || !RANK[role] || !password || password.length < 8)
    return res.status(400).json({ error: 'bad_request' });
  const hash = await bcrypt.hash(password, 12);
  const { rows } = await pool.query(
    'insert into users (supermarket_id, username, name, role, password_hash) values ($1,$2,$3,$4,$5) returning id',
    [req.user.sm, username, name, role, hash]);
  await audit(pool, req.user.sm, req.user.uid, 'user_created', { username, role });
  res.status(201).json({ id: rows[0].id });
}));

// ---------- Products ----------
// The till downloads this list and keeps it locally so scanning works offline.
app.get('/products', auth, wrap(async (req, res) => {
  const { rows } = await pool.query(
    `select id, barcode, name, price_minor, category, sold_by from products
     where supermarket_id=$1 and active order by name`, [req.user.sm]);
  res.json(rows);
}));

app.get('/products/barcode/:code', auth, wrap(async (req, res) => {
  const { rows } = await pool.query(
    `select id, barcode, name, price_minor, sold_by from products
     where supermarket_id=$1 and barcode=$2 and active`, [req.user.sm, req.params.code]);
  rows[0] ? res.json(rows[0]) : res.status(404).json({ error: 'not_found' });
}));

app.post('/products', auth, need('manager'), wrap(async (req, res) => {
  const { barcode, name, price_minor, category, sold_by = 'piece' } = req.body || {};
  if (!name || !Number.isInteger(price_minor) || price_minor < 0 || !['piece', 'weight'].includes(sold_by))
    return res.status(400).json({ error: 'bad_request' });
  const { rows } = await pool.query(
    `insert into products (supermarket_id, barcode, name, price_minor, category, sold_by)
     values ($1,$2,$3,$4,$5,$6) returning id`,
    [req.user.sm, barcode || null, name, price_minor, category || null, sold_by]);
  await audit(pool, req.user.sm, req.user.uid, 'product_created', { id: rows[0].id, name, price_minor });
  res.status(201).json({ id: rows[0].id });
}));

app.patch('/products/:id/price', auth, need('manager'), wrap(async (req, res) => {
  const { price_minor } = req.body || {};
  if (!UUID.test(req.params.id) || !Number.isInteger(price_minor) || price_minor < 0)
    return res.status(400).json({ error: 'bad_request' });
  const old = await pool.query('select price_minor from products where id=$1 and supermarket_id=$2',
    [req.params.id, req.user.sm]);
  if (!old.rows[0]) return res.status(404).json({ error: 'not_found' });
  await pool.query('update products set price_minor=$1 where id=$2 and supermarket_id=$3',
    [price_minor, req.params.id, req.user.sm]);
  await audit(pool, req.user.sm, req.user.uid, 'price_changed',
    { product_id: req.params.id, old: old.rows[0].price_minor, new: price_minor });
  res.json({ ok: true });
}));

// ---------- Sales sync from the tills (safe to retry) ----------
app.post('/sales/sync', auth, wrap(async (req, res) => {
  const sales = req.body && req.body.sales;
  if (!Array.isArray(sales) || sales.length > 200) return res.status(400).json({ error: 'bad_request' });
  const accepted = [], duplicates = [], rejected = [];

  for (const s of sales) {
    const c = await pool.connect();
    try {
      if (!UUID.test(s.id) || !Array.isArray(s.items) || !s.items.length) throw new Error('bad_sale');
      const pay = s.payment_method === undefined ? 'cash' : s.payment_method;
      if (!['cash', 'mobile', 'card'].includes(pay)) throw new Error('bad_payment');
      await c.query('begin');
      const ids = s.items.map((i) => i.product_id);
      if (!ids.every((i) => UUID.test(i))) throw new Error('bad_item');
      const { rows: prods } = await c.query(
        'select id, price_minor from products where supermarket_id=$1 and id = any($2::uuid[])',
        [req.user.sm, ids]);
      const price = new Map(prods.map((p) => [p.id, p.price_minor]));

      let total = 0;
      for (const i of s.items) {
        if (!price.has(i.product_id) || !(i.qty > 0) || !Number.isInteger(i.unit_price)) throw new Error('bad_item');
        total += Math.round(i.qty * i.unit_price);
      }
      let tillId = null;
      if (s.till_id && UUID.test(s.till_id)) {
        const t = await c.query('select id from tills where id=$1 and supermarket_id=$2 and active', [s.till_id, req.user.sm]);
        if (!t.rows[0]) throw new Error('till_blocked');
        tillId = t.rows[0].id;
        await c.query('update tills set last_seen=now() where id=$1', [tillId]);
      }
      const ins = await c.query(
        `insert into sales (id, supermarket_id, till_id, user_id, total_minor, payment_method, sold_at)
         values ($1,$2,$3,$4,$5,$6,$7) on conflict (id) do nothing returning id`,
        [s.id, req.user.sm, tillId, req.user.uid, total, pay, s.sold_at || new Date()]);
      if (!ins.rowCount) { await c.query('rollback'); duplicates.push(s.id); continue; }

      for (const i of s.items) {
        await c.query('insert into sale_items values ($1,$2,$3,$4)', [s.id, i.product_id, i.qty, i.unit_price]);
        await c.query(
          `insert into stock_movements (supermarket_id, product_id, quantity_change, reason, reference_id, user_id, till_id)
           values ($1,$2,$3,'sale',$4,$5,$6)`,
          [req.user.sm, i.product_id, -i.qty, s.id, req.user.uid, tillId]);
        if (i.unit_price !== price.get(i.product_id))
          await audit(c, req.user.sm, req.user.uid, 'price_mismatch',
            { sale_id: s.id, product_id: i.product_id, till_price: i.unit_price, system_price: price.get(i.product_id) });
        const st = await c.query(
          'select coalesce(sum(quantity_change),0) as q from stock_movements where supermarket_id=$1 and product_id=$2',
          [req.user.sm, i.product_id]);
        if (st.rows[0].q < 0)   // never block a sale, just flag it for the manager
          await audit(c, req.user.sm, req.user.uid, 'negative_stock', { product_id: i.product_id, stock: st.rows[0].q });
      }
      await c.query('commit');
      accepted.push(s.id);
    } catch (e) {
      await c.query('rollback').catch(() => {});
      rejected.push({ id: s && s.id, reason: e.message });
    } finally {
      c.release();
    }
  }
  res.json({ accepted, duplicates, rejected });
}));

// ---------- Stock ----------
app.get('/stock', auth, need('manager'), wrap(async (req, res) => {
  const { rows } = await pool.query(
    `select p.id, p.barcode, p.name, coalesce(sum(m.quantity_change),0) as stock
     from products p left join stock_movements m on m.product_id=p.id
     where p.supermarket_id=$1 and p.active group by p.id order by p.name`, [req.user.sm]);
  res.json(rows);
}));

app.post('/stock/receive', auth, need('manager'), wrap(async (req, res) => {
  const items = req.body && req.body.items;
  if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: 'bad_request' });
  const c = await pool.connect();
  try {
    await c.query('begin');
    for (const i of items) {
      if (!UUID.test(i.product_id) || !(i.qty > 0)) throw new Error('bad_item');
      const r = await c.query(
        `insert into stock_movements (supermarket_id, product_id, quantity_change, reason, user_id)
         select $1::uuid,$2::uuid,$3::numeric,'delivery',$4::uuid where exists
         (select 1 from products where id=$2 and supermarket_id=$1)`,
        [req.user.sm, i.product_id, i.qty, req.user.uid]);
      if (!r.rowCount) throw new Error('bad_item');
    }
    await audit(c, req.user.sm, req.user.uid, 'delivery_received', { lines: items.length });
    await c.query('commit');
    res.status(201).json({ ok: true });
  } catch (e) {
    await c.query('rollback').catch(() => {});
    res.status(400).json({ error: e.message });
  } finally { c.release(); }
}));

app.get('/flags', auth, need('manager'), wrap(async (req, res) => {
  const { rows } = await pool.query(
    `select id, action, details, created_at from audit_log
     where supermarket_id=$1 and action in ('negative_stock','price_mismatch')
       and id not in (select audit_id from flag_resolutions)
     order by id desc limit 100`, [req.user.sm]);
  res.json(rows);
}));

require('./extra')({ app, pool, auth, need, wrap, audit, bcrypt, UUID });
app.get('/health', (req, res) => res.json({ ok: true }));
app.listen(process.env.PORT || 3000, () => console.log('API running'));
