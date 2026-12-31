require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const cors = require('cors');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { types } = require('pg');
const { makePool } = require('./db');

types.setTypeParser(20, (v) => parseInt(v, 10));   // bigint -> number
types.setTypeParser(1700, (v) => parseFloat(v));   // numeric -> number

const pool = makePool();
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');

const app = express();
// Behind a proxy or load balancer, set TRUST_PROXY (usually 1) so rate limits see the real client address
if (process.env.TRUST_PROXY) {
  const tp = process.env.TRUST_PROXY;
  app.set('trust proxy', /^\d+$/.test(tp) ? Number(tp) : tp === 'true' ? true : tp);
}
app.use(helmet());
if (process.env.CORS_ORIGINS) app.use(cors({ origin: process.env.CORS_ORIGINS.split(',') }));
app.use(express.json({ limit: '1mb' }));

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RANK = { cashier: 1, manager: 2, admin: 3 };
const MAX_QTY = 100000;
const sha = (v) => crypto.createHash('sha256').update(v).digest('hex');
const str = (v, max = 200) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const optStr = (v, max = 200) => v === undefined || v === null || (typeof v === 'string' && v.length <= max);
// bcrypt only uses the first 72 bytes of a password
const goodPassword = (v) => typeof v === 'string' && v.length >= 8 && Buffer.byteLength(v) <= 72;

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
    const p = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
    const { rows } = await pool.query(
      `select u.active, u.role, u.token_version from users u join supermarkets s on s.id = u.supermarket_id
       where u.id = $1 and u.supermarket_id = $2 and s.active`, [p.uid, p.sm]);
    // token_version changes on password reset, role change or disable, so older tokens stop working
    if (!rows[0] || !rows[0].active || rows[0].token_version !== (p.tv ?? 0))
      return res.status(401).json({ error: 'unauthorized' });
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
// Two limits: per address, and per address + account. Wrong passwords only slow down the address
// that sent them, so a stranger cannot lock a real user out of their own account.
const LOGIN_WINDOW = 15 * 60 * 1000;
const tooMany = (req, res) => res.status(429).json({ error: 'locked' });
const loginLimiter = rateLimit({ windowMs: LOGIN_WINDOW, max: 30, handler: tooMany });
const accountLimiter = rateLimit({
  windowMs: LOGIN_WINDOW, max: 5, skipSuccessfulRequests: true, handler: tooMany,
  keyGenerator: (req) => {
    const b = req.body || {};
    return [req.ip, String(b.shop || '').toLowerCase(), String(b.username || '').toLowerCase()].join('|');
  },
});
// Compared against when the user does not exist, so the answer takes the same time either way
const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 12);

app.post('/auth/login', loginLimiter, accountLimiter, wrap(async (req, res) => {
  const { shop, username, password } = req.body || {};
  if (!str(shop) || !str(username) || typeof password !== 'string' || !password || password.length > 200)
    return res.status(400).json({ error: 'bad_request' });
  const { rows } = await pool.query(
    `select u.*, s.active as shop_active from users u
     join supermarkets s on s.id = u.supermarket_id
     where s.code = $1 and u.username = $2`, [shop, username]);
  const u = rows[0];
  const ok = await bcrypt.compare(password, u ? u.password_hash : DUMMY_HASH);
  if (!u || !ok || !u.active || !u.shop_active) {
    if (u && !ok) {
      const r = await pool.query(
        'update users set failed_attempts=failed_attempts+1 where id=$1 returning failed_attempts', [u.id]);
      await audit(pool, u.supermarket_id, u.id, 'login_failed', { attempts: r.rows[0].failed_attempts, ip: req.ip });
    }
    return res.status(401).json({ error: 'invalid_login' });
  }
  await pool.query('update users set failed_attempts=0, locked_until=null where id=$1', [u.id]);
  const token = jwt.sign({ uid: u.id, sm: u.supermarket_id, tv: u.token_version }, process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '12h' });
  res.json({ token, user: { id: u.id, name: u.name, role: u.role } });
}));

// ---------- Users (admin) ----------
app.post('/users', auth, need('admin'), wrap(async (req, res) => {
  const { username, name, role, password } = req.body || {};
  if (!str(username, 50) || !str(name) || !RANK[role] || !goodPassword(password))
    return res.status(400).json({ error: 'bad_request' });
  const hash = await bcrypt.hash(password, 12);
  const { rows } = await pool.query(
    'insert into users (supermarket_id, username, name, role, password_hash) values ($1,$2,$3,$4,$5) returning id',
    [req.user.sm, username.trim(), name.trim(), role, hash]);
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
  if (!str(name) || !optStr(barcode, 64) || !optStr(category) ||
      !Number.isInteger(price_minor) || price_minor < 0 || !['piece', 'weight'].includes(sold_by))
    return res.status(400).json({ error: 'bad_request' });
  const { rows } = await pool.query(
    `insert into products (supermarket_id, barcode, name, price_minor, category, sold_by)
     values ($1,$2,$3,$4,$5,$6) returning id`,
    [req.user.sm, barcode ? barcode.trim() : null, name.trim(), price_minor, category || null, sold_by]);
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
// The total always comes from the prices on the server. If the till used a different price,
// the sale still goes through and the difference is flagged for the manager.
const SALE_ERRORS = new Set(['bad_sale', 'bad_payment', 'bad_item', 'bad_date', 'till_blocked', 'till_key']);
const SALE_MAX_AGE = 30 * 864e5;
const SALE_MAX_AHEAD = 10 * 60 * 1000;
const fail = (code) => { throw new Error(code); };

app.post('/sales/sync', auth, wrap(async (req, res) => {
  const sales = req.body && req.body.sales;
  if (!Array.isArray(sales) || sales.length > 200) return res.status(400).json({ error: 'bad_request' });
  const accepted = [], duplicates = [], rejected = [];

  for (const s of sales) {
    const c = await pool.connect();
    try {
      if (!s || typeof s !== 'object' || !UUID.test(s.id) || !Array.isArray(s.items) || !s.items.length || s.items.length > 500)
        fail('bad_sale');
      const pay = s.payment_method === undefined ? 'cash' : s.payment_method;
      if (!['cash', 'mobile', 'card'].includes(pay)) fail('bad_payment');
      if (s.sold_at !== undefined && typeof s.sold_at !== 'string') fail('bad_date');
      const soldAt = s.sold_at === undefined ? new Date() : new Date(s.sold_at);
      if (isNaN(soldAt) || soldAt > Date.now() + SALE_MAX_AHEAD || soldAt < Date.now() - SALE_MAX_AGE) fail('bad_date');

      // The same product on two lines is added together
      const lines = new Map();
      for (const i of s.items) {
        if (!i || !UUID.test(i.product_id) || typeof i.qty !== 'number' || !(i.qty > 0) || i.qty > MAX_QTY ||
            !Number.isInteger(i.unit_price)) fail('bad_item');
        const id = i.product_id.toLowerCase();
        const l = lines.get(id);
        if (l && l.till_price !== i.unit_price) fail('bad_item');
        if (l) l.qty += i.qty; else lines.set(id, { qty: i.qty, till_price: i.unit_price });
      }

      await c.query('begin');
      const { rows: prods } = await c.query(
        'select id, price_minor, sold_by from products where supermarket_id=$1 and id = any($2::uuid[])',
        [req.user.sm, [...lines.keys()]]);
      const product = new Map(prods.map((p) => [p.id, p]));

      let total = 0;
      for (const [id, l] of lines) {
        const p = product.get(id);
        l.qty = Math.round(l.qty * 1000) / 1000;
        if (!p || !(l.qty > 0) || l.qty > MAX_QTY || (p.sold_by === 'piece' && !Number.isInteger(l.qty))) fail('bad_item');
        l.price = p.price_minor;
        total += Math.round(l.qty * p.price_minor);
      }

      let tillId = null;
      if (s.till_id !== undefined && s.till_id !== null) {
        if (!UUID.test(s.till_id)) fail('bad_sale');
        const t = (await c.query('select id, device_key_hash from tills where id=$1 and supermarket_id=$2 and active',
          [s.till_id, req.user.sm])).rows[0];
        if (!t) fail('till_blocked');
        const key = req.headers['x-till-key'];
        if (!t.device_key_hash || typeof key !== 'string' || sha(key) !== t.device_key_hash) fail('till_key');
        tillId = t.id;
        await c.query('update tills set last_seen=now() where id=$1', [tillId]);
      }
      const ins = await c.query(
        `insert into sales (id, supermarket_id, till_id, user_id, total_minor, payment_method, sold_at)
         values ($1,$2,$3,$4,$5,$6,$7) on conflict (id) do nothing returning id`,
        [s.id, req.user.sm, tillId, req.user.uid, total, pay, soldAt]);
      if (!ins.rowCount) {
        const prev = (await c.query('select supermarket_id from sales where id=$1', [s.id])).rows[0];
        await c.query('rollback');
        if (prev && prev.supermarket_id === req.user.sm) duplicates.push(s.id);
        else rejected.push({ id: s.id, reason: 'bad_sale' });
        continue;
      }

      for (const [id, l] of lines) {
        await c.query('insert into sale_items values ($1,$2,$3,$4)', [s.id, id, l.qty, l.price]);
        await c.query(
          `insert into stock_movements (supermarket_id, product_id, quantity_change, reason, reference_id, user_id, till_id)
           values ($1,$2,$3,'sale',$4,$5,$6)`,
          [req.user.sm, id, -l.qty, s.id, req.user.uid, tillId]);
        if (l.till_price !== l.price)
          await audit(c, req.user.sm, req.user.uid, 'price_mismatch',
            { sale_id: s.id, product_id: id, qty: l.qty, till_price: l.till_price, system_price: l.price });
        const st = await c.query(
          'select coalesce(sum(quantity_change),0) as q from stock_movements where supermarket_id=$1 and product_id=$2',
          [req.user.sm, id]);
        if (st.rows[0].q < 0)   // never block a sale, just flag it for the manager
          await audit(c, req.user.sm, req.user.uid, 'negative_stock', { product_id: id, stock: st.rows[0].q });
      }
      await c.query('commit');
      accepted.push(s.id);
    } catch (e) {
      await c.query('rollback').catch(() => {});
      if (!SALE_ERRORS.has(e.message)) console.error(e.message);
      rejected.push({ id: s && UUID.test(s.id) ? s.id : null, reason: SALE_ERRORS.has(e.message) ? e.message : 'server_error' });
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
  if (!Array.isArray(items) || !items.length || items.length > 500) return res.status(400).json({ error: 'bad_request' });
  const c = await pool.connect();
  try {
    await c.query('begin');
    for (const i of items) {
      if (!i || !UUID.test(i.product_id) || typeof i.qty !== 'number' || !(i.qty > 0) || i.qty > MAX_QTY)
        throw new Error('bad_item');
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
    if (e.message !== 'bad_item') throw e;
    res.status(400).json({ error: 'bad_item' });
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

require('./extra')({ app, pool, auth, need, wrap, audit, bcrypt, UUID, MAX_QTY, sha, str, optStr, goodPassword });
app.get('/health', (req, res) => res.json({ ok: true }));
app.listen(process.env.PORT || 3000, () => console.log('API running'));
