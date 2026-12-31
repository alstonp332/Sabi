// Users, tills and device pairing, voids, stock counts, reports and flags.
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');

module.exports = function ({ app, pool, auth, need, wrap, audit, bcrypt, UUID, MAX_QTY, sha, str, optStr, goodPassword }) {
  const bad = (res) => res.status(400).json({ error: 'bad_request' });
  const nf = (res) => res.status(404).json({ error: 'not_found' });
  const DATE = /^\d{4}-\d{2}-\d{2}$/;
  const range = (q) => [
    DATE.test(q.from) ? q.from : new Date(Date.now() - 6 * 864e5).toISOString().slice(0, 10),
    DATE.test(q.to) ? q.to : new Date().toISOString().slice(0, 10),
  ];
  const IN_RANGE = 's.sold_at >= $2::date and s.sold_at < $3::date + 1';

  // ---------- Users (admin) ----------
  app.get('/users', auth, need('admin'), wrap(async (req, res) => {
    const { rows } = await pool.query(
      'select id, username, name, role, active from users where supermarket_id=$1 order by name', [req.user.sm]);
    res.json(rows);
  }));

  app.patch('/users/:id', auth, need('admin'), wrap(async (req, res) => {
    const { name, role, active, password } = req.body || {};
    if (!UUID.test(req.params.id)) return bad(res);
    if (role !== undefined && !['cashier', 'manager', 'admin'].includes(role)) return bad(res);
    if (password !== undefined && !goodPassword(password)) return bad(res);
    if (name !== undefined && !str(name)) return bad(res);
    if (req.params.id === req.user.uid && (active === false || (role && role !== req.user.role)))
      return res.status(400).json({ error: 'cannot_change_self' });
    const hash = password ? await bcrypt.hash(password, 12) : null;
    const r = await pool.query(
      `update users set name=coalesce($3,name), role=coalesce($4,role), active=coalesce($5,active),
       password_hash=coalesce($6,password_hash), failed_attempts=0, locked_until=null,
       token_version=token_version + $7::int
       where id=$1 and supermarket_id=$2`,
      [req.params.id, req.user.sm, name ?? null, role ?? null, typeof active === 'boolean' ? active : null, hash,
       hash || role !== undefined || active === false ? 1 : 0]);
    if (!r.rowCount) return nf(res);
    await audit(pool, req.user.sm, req.user.uid, 'user_updated',
      { id: req.params.id, role, active, password_reset: !!password });
    res.json({ ok: true });
  }));

  // ---------- Tills and devices ----------
  app.get('/tills', auth, need('manager'), wrap(async (req, res) => {
    const { rows } = await pool.query(
      'select id, name, active, paired_at, last_seen from tills where supermarket_id=$1 order by name', [req.user.sm]);
    res.json(rows);
  }));

  app.post('/tills', auth, need('admin'), wrap(async (req, res) => {
    const name = (req.body || {}).name;
    if (!str(name)) return bad(res);
    const { rows } = await pool.query('insert into tills (supermarket_id, name) values ($1,$2) returning id', [req.user.sm, name.trim()]);
    await audit(pool, req.user.sm, req.user.uid, 'till_created', { id: rows[0].id, name });
    res.status(201).json({ id: rows[0].id });
  }));

  app.patch('/tills/:id', auth, need('admin'), wrap(async (req, res) => {
    const { name, active } = req.body || {};
    if (!UUID.test(req.params.id) || (name !== undefined && !str(name))) return bad(res);
    const r = await pool.query(
      'update tills set name=coalesce($3,name), active=coalesce($4,active) where id=$1 and supermarket_id=$2',
      [req.params.id, req.user.sm, name ?? null, typeof active === 'boolean' ? active : null]);
    if (!r.rowCount) return nf(res);
    await audit(pool, req.user.sm, req.user.uid, 'till_updated', { id: req.params.id, name, active });
    res.json({ ok: true });
  }));

  // Admin makes a one-time code, valid 10 minutes. The tablet enters it to become that till.
  app.post('/tills/:id/pairing-code', auth, need('admin'), wrap(async (req, res) => {
    if (!UUID.test(req.params.id)) return bad(res);
    const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 8; i++) code += A[crypto.randomInt(A.length)];
    const r = await pool.query(
      `update tills set pairing_hash=$3, pairing_expires=now() + interval '10 minutes'
       where id=$1 and supermarket_id=$2 and active`, [req.params.id, req.user.sm, sha(code)]);
    if (!r.rowCount) return nf(res);
    await audit(pool, req.user.sm, req.user.uid, 'pairing_code_created', { till_id: req.params.id });
    res.json({ code, expires_in_minutes: 10 });
  }));

  // The tablet gets a secret key back. It must send it as X-Till-Key with every sale that names this till.
  // Pairing again gives a new key and the old tablet stops working.
  app.post('/tills/pair', rateLimit({ windowMs: 15 * 60 * 1000, max: 20 }), wrap(async (req, res) => {
    const { shop, code } = req.body || {};
    if (typeof shop !== 'string' || typeof code !== 'string' || code.length > 20) return bad(res);
    const key = crypto.randomBytes(32).toString('base64url');
    const { rows } = await pool.query(
      `update tills t set pairing_hash=null, pairing_expires=null, paired_at=now(), device_key_hash=$3
       from supermarkets s
       where s.id=t.supermarket_id and s.code=$1 and s.active and t.active
         and t.pairing_hash=$2 and t.pairing_expires > now()
       returning t.id, t.name, t.supermarket_id`, [shop, sha(code.trim().toUpperCase()), sha(key)]);
    if (!rows[0]) return res.status(400).json({ error: 'invalid_code' });
    await audit(pool, rows[0].supermarket_id, null, 'till_paired', { till_id: rows[0].id });
    res.json({ till_id: rows[0].id, name: rows[0].name, till_key: key });
  }));

  // ---------- Products ----------
  app.patch('/products/:id', auth, need('manager'), wrap(async (req, res) => {
    const { name, barcode, category, sold_by, reorder_level, active } = req.body || {};
    if (!UUID.test(req.params.id)) return bad(res);
    if (sold_by !== undefined && !['piece', 'weight'].includes(sold_by)) return bad(res);
    if (reorder_level !== undefined && (typeof reorder_level !== 'number' || !(reorder_level >= 0) || reorder_level > MAX_QTY))
      return bad(res);
    if ((name !== undefined && !str(name)) || !optStr(barcode, 64) || !optStr(category)) return bad(res);
    const r = await pool.query(
      `update products set name=coalesce($3,name), barcode=coalesce($4,barcode), category=coalesce($5,category),
       sold_by=coalesce($6,sold_by), reorder_level=coalesce($7,reorder_level), active=coalesce($8,active)
       where id=$1 and supermarket_id=$2`,
      [req.params.id, req.user.sm, name ?? null, barcode ?? null, category ?? null, sold_by ?? null,
       reorder_level ?? null, typeof active === 'boolean' ? active : null]);
    if (!r.rowCount) return nf(res);
    await audit(pool, req.user.sm, req.user.uid, 'product_updated',
      { id: req.params.id, name, barcode, category, sold_by, reorder_level, active });
    res.json({ ok: true });
  }));

  // ---------- Voids (manager) ----------
  app.post('/sales/:id/void', auth, need('manager'), wrap(async (req, res) => {
    const reason = (req.body || {}).reason;
    if (!UUID.test(req.params.id) || typeof reason !== 'string' || reason.trim().length < 3 || reason.length > 500)
      return bad(res);
    const c = await pool.connect();
    try {
      await c.query('begin');
      const s = (await c.query(
        'select id, total_minor, user_id, till_id from sales where id=$1 and supermarket_id=$2 and voided_at is null for update',
        [req.params.id, req.user.sm])).rows[0];
      if (!s) { await c.query('rollback'); return nf(res); }
      await c.query('update sales set voided_at=now(), voided_by=$2, void_reason=$3 where id=$1',
        [s.id, req.user.uid, reason.trim()]);
      await c.query(
        `insert into stock_movements (supermarket_id, product_id, quantity_change, reason, reference_id, user_id, till_id, note)
         select $2::uuid, product_id, quantity, 'return', $1::uuid, $3::uuid, $4::uuid, $5::text
         from sale_items where sale_id=$1`,
        [s.id, req.user.sm, req.user.uid, s.till_id, 'void: ' + reason.trim()]);
      await audit(c, req.user.sm, req.user.uid, 'sale_voided',
        { sale_id: s.id, total_minor: s.total_minor, cashier: s.user_id, reason: reason.trim() });
      await c.query('commit');
      res.json({ ok: true });
    } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
  }));

  app.get('/sales/voids', auth, need('manager'), wrap(async (req, res) => {
    const [from, to] = range(req.query);
    const { rows } = await pool.query(
      `select s.id, s.total_minor, s.void_reason, s.voided_at, u.name as cashier
       from sales s join users u on u.id=s.user_id
       where s.supermarket_id=$1 and s.voided_at is not null and ${IN_RANGE} order by s.voided_at desc`,
      [req.user.sm, from, to]);
    res.json(rows);
  }));

  // ---------- Stock ----------
  app.post('/stock/adjust', auth, need('manager'), wrap(async (req, res) => {
    const { product_id, qty_change, note } = req.body || {};
    if (!UUID.test(product_id) || typeof qty_change !== 'number' || !qty_change || Math.abs(qty_change) > MAX_QTY ||
        typeof note !== 'string' || note.trim().length < 3 || note.length > 500) return bad(res);
    const r = await pool.query(
      `insert into stock_movements (supermarket_id, product_id, quantity_change, reason, user_id, note)
       select $1::uuid, id, $3::numeric, 'adjustment', $4::uuid, $5::text
       from products where id=$2 and supermarket_id=$1`,
      [req.user.sm, product_id, qty_change, req.user.uid, note.trim()]);
    if (!r.rowCount) return nf(res);
    await audit(pool, req.user.sm, req.user.uid, 'stock_adjusted', { product_id, qty_change, note: note.trim() });
    res.status(201).json({ ok: true });
  }));

  app.post('/stock/count', auth, need('manager'), wrap(async (req, res) => {
    const items = (req.body || {}).items;
    if (!Array.isArray(items) || !items.length || items.length > 500) return bad(res);
    const c = await pool.connect();
    const differences = [];
    try {
      await c.query('begin');
      for (const i of items) {
        if (!i || !UUID.test(i.product_id) || typeof i.counted !== 'number' || !(i.counted >= 0) || i.counted > MAX_QTY)
          throw new Error('bad_item');
        const cur = (await c.query(
          `select coalesce(sum(m.quantity_change),0) as q from products p
           left join stock_movements m on m.product_id=p.id
           where p.id=$1 and p.supermarket_id=$2 group by p.id`, [i.product_id, req.user.sm])).rows[0];
        if (!cur) throw new Error('bad_item');
        const diff = Math.round((i.counted - cur.q) * 1000) / 1000;
        if (diff !== 0) {
          await c.query(
            `insert into stock_movements (supermarket_id, product_id, quantity_change, reason, user_id, note)
             values ($1,$2,$3,'count',$4,'stock count')`, [req.user.sm, i.product_id, diff, req.user.uid]);
          differences.push({ product_id: i.product_id, system: cur.q, counted: i.counted, difference: diff });
        }
      }
      await audit(c, req.user.sm, req.user.uid, 'stock_counted', { lines: items.length, differences });
      await c.query('commit');
      res.status(201).json({ differences });
    } catch (e) {
      await c.query('rollback').catch(() => {});
      if (e.message !== 'bad_item') throw e;
      res.status(400).json({ error: 'bad_item' });
    }
    finally { c.release(); }
  }));

  app.get('/stock/low', auth, need('manager'), wrap(async (req, res) => {
    const { rows } = await pool.query(
      `select p.id, p.barcode, p.name, p.reorder_level, coalesce(sum(m.quantity_change),0) as stock
       from products p left join stock_movements m on m.product_id=p.id
       where p.supermarket_id=$1 and p.active and p.reorder_level > 0
       group by p.id having coalesce(sum(m.quantity_change),0) <= p.reorder_level order by p.name`, [req.user.sm]);
    res.json(rows);
  }));

  // ---------- Flags ----------
  app.post('/flags/:id/resolve', auth, need('manager'), wrap(async (req, res) => {
    const note = (req.body || {}).note;
    if (!/^\d{1,18}$/.test(req.params.id) || !optStr(note, 500)) return bad(res);
    const r = await pool.query(
      `insert into flag_resolutions (audit_id, supermarket_id, user_id, note)
       select id, supermarket_id, $3::uuid, $4::text from audit_log
       where id=$1 and supermarket_id=$2 and action in ('negative_stock','price_mismatch')
       on conflict do nothing`, [req.params.id, req.user.sm, req.user.uid, note || null]);
    if (!r.rowCount) return nf(res);
    res.json({ ok: true });
  }));

  // ---------- Reports (manager) ----------
  app.get('/reports/sales', auth, need('manager'), wrap(async (req, res) => {
    const [from, to] = range(req.query);
    const { rows } = await pool.query(
      `select s.sold_at::date as day, count(*)::int as sales, sum(s.total_minor) as total_minor
       from sales s where s.supermarket_id=$1 and s.voided_at is null and ${IN_RANGE}
       group by 1 order by 1`, [req.user.sm, from, to]);
    res.json(rows);
  }));

  app.get('/reports/cashiers', auth, need('manager'), wrap(async (req, res) => {
    const [from, to] = range(req.query);
    const { rows } = await pool.query(
      `select u.id, u.name,
         count(*) filter (where s.voided_at is null)::int as sales,
         coalesce(sum(s.total_minor) filter (where s.voided_at is null), 0) as total_minor,
         count(*) filter (where s.voided_at is not null)::int as voided
       from sales s join users u on u.id=s.user_id
       where s.supermarket_id=$1 and ${IN_RANGE} group by u.id, u.name order by total_minor desc`,
      [req.user.sm, from, to]);
    res.json(rows);
  }));

  app.get('/reports/top-items', auth, need('manager'), wrap(async (req, res) => {
    const [from, to] = range(req.query);
    const { rows } = await pool.query(
      `select p.id, p.name, sum(i.quantity) as quantity, sum(round(i.quantity * i.unit_price_minor)) as revenue_minor
       from sale_items i join sales s on s.id=i.sale_id join products p on p.id=i.product_id
       where s.supermarket_id=$1 and s.voided_at is null and ${IN_RANGE}
       group by p.id, p.name order by quantity desc limit 10`, [req.user.sm, from, to]);
    res.json(rows);
  }));

  // ---------- Audit log viewer (admin, read only) ----------
  app.get('/audit', auth, need('admin'), wrap(async (req, res) => {
    const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);
    const before = /^\d+$/.test(req.query.before || '') ? req.query.before : null;
    const { rows } = await pool.query(
      `select a.id, a.action, a.details, a.created_at, u.name as user_name
       from audit_log a left join users u on u.id=a.user_id
       where a.supermarket_id=$1 and ($2::bigint is null or a.id < $2::bigint)
       order by a.id desc limit $3`, [req.user.sm, before, limit]);
    res.json(rows);
  }));
};
