// Checks the main backend flows. Start the server first, then run: npm run smoke
// Needs the demo shop from `npm run seed`. If you changed the admin password: set ADMIN_PASSWORD=yourpassword
const BASE = process.env.API || 'http://localhost:3000';
const { randomUUID } = require('crypto');
let pass = 0, fail = 0;
const check = (name, ok, extra = '') => {
  ok ? pass++ : fail++;
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '   ' + extra));
};
async function call(method, path, body, token) {
  const r = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await r.json(); } catch {}
  return { status: r.status, data };
}

(async () => {
  const login = await call('POST', '/auth/login',
    { shop: 'demo', username: 'admin', password: process.env.ADMIN_PASSWORD || 'Pwmnb123!' });
  check('admin can log in', login.status === 200, JSON.stringify(login.data));
  if (login.status !== 200) { process.exitCode = 1; return; }
  const t = login.data.token;

  check('wrong password is rejected', (await call('POST', '/auth/login',
    { shop: 'demo', username: 'admin', password: 'wrong-password' })).status === 401);
  check('no token is rejected', (await call('GET', '/products')).status === 401);

  const prods = await call('GET', '/products', null, t);
  const rice = prods.data.find((p) => p.barcode === '6001234567890');
  check('product list loads', prods.status === 200 && !!rice);
  const byCode = await call('GET', '/products/barcode/6001234567890', null, t);
  check('barcode lookup works', byCode.status === 200 && byCode.data.name === 'Rice 1kg');

  const stockOf = async () => (await call('GET', '/stock', null, t)).data.find((p) => p.id === rice.id).stock;
  const start = await stockOf();

  check('delivery is received',
    (await call('POST', '/stock/receive', { items: [{ product_id: rice.id, qty: 10 }] }, t)).status === 201);

  const saleId = randomUUID();
  const sale = { id: saleId, payment_method: 'cash', items: [{ product_id: rice.id, qty: 2, unit_price: rice.price_minor }] };
  const s1 = await call('POST', '/sales/sync', { sales: [sale] }, t);
  check('sale is accepted', s1.data && s1.data.accepted.includes(saleId), JSON.stringify(s1.data));
  const s2 = await call('POST', '/sales/sync', { sales: [sale] }, t);
  check('same sale sent twice is not counted twice', s2.data && s2.data.duplicates.includes(saleId), JSON.stringify(s2.data));
  check('stock = start + 10 received - 2 sold', (await stockOf()) === start + 8, 'got ' + (await stockOf()));

  const bigId = randomUUID();
  const big = { id: bigId, items: [{ product_id: rice.id, qty: 100000, unit_price: rice.price_minor }] };
  const s3 = await call('POST', '/sales/sync', { sales: [big] }, t);
  check('selling more than stock is not blocked', s3.data && s3.data.accepted.includes(bigId));
  const flags = await call('GET', '/flags', null, t);
  check('negative stock is flagged', flags.data.some((f) => f.action === 'negative_stock'));
  const v = await call('POST', `/sales/${bigId}/void`, { reason: 'smoke test' }, t);
  check('manager can void the sale', v.status === 200, JSON.stringify(v.data));
  check('void puts the stock back', (await stockOf()) === start + 8);
  check('voiding twice is refused', (await call('POST', `/sales/${bigId}/void`, { reason: 'again' }, t)).status === 404);

  // Cashier permissions and disabling
  const uname = 'cashier_' + Date.now();
  const mk = await call('POST', '/users', { username: uname, name: 'Test Cashier', role: 'cashier', password: 'Cashier-Pass-1' }, t);
  check('admin can create a cashier', mk.status === 201, JSON.stringify(mk.data));
  const cl = await call('POST', '/auth/login', { shop: 'demo', username: uname, password: 'Cashier-Pass-1' });
  const ct = cl.data && cl.data.token;
  check('cashier can log in', cl.status === 200);
  check('cashier can read products', (await call('GET', '/products', null, ct)).status === 200);
  check('cashier cannot add products', (await call('POST', '/products', { name: 'x', price_minor: 1 }, ct)).status === 403);
  check('cashier cannot see stock', (await call('GET', '/stock', null, ct)).status === 403);
  check('cashier cannot create users', (await call('POST', '/users', {}, ct)).status === 403);
  await call('PATCH', `/users/${mk.data.id}`, { active: false }, t);
  check('disabled cashier is locked out at once', (await call('GET', '/products', null, ct)).status === 401);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
})();
