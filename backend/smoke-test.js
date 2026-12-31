// Checks the main backend flows. Start the server first, then run: npm run smoke
// Needs the demo shop from `npm run seed` and the second shop from `npm run seed:test`.
// Set ADMIN_PASSWORD to the demo admin password printed by the seed.
// Logins are rate limited, so restart the server if you run this more than twice in 15 minutes.
const BASE = process.env.API || 'http://localhost:3000';
const { randomUUID } = require('crypto');
let pass = 0, fail = 0;
const check = (name, ok, extra = '') => {
  ok ? pass++ : fail++;
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '   ' + extra));
};
async function call(method, path, body, token, headers = {}) {
  const r = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await r.json(); } catch {}
  return { status: r.status, data };
}

(async () => {
  if (!process.env.ADMIN_PASSWORD) { console.log('Set ADMIN_PASSWORD first'); process.exitCode = 1; return; }
  const login = await call('POST', '/auth/login',
    { shop: 'demo', username: 'admin', password: process.env.ADMIN_PASSWORD });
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


  // Prices and quantities are checked on the server
  const sync = async (sale, token = t, headers) =>
    (await call('POST', '/sales/sync', { sales: [{ id: randomUUID(), ...sale }] }, token, headers)).data;
  const line = (qty, unit_price = rice.price_minor, product_id = rice.id) => ({ product_id, qty, unit_price });
  const todayTotal = async () => (await call('GET', '/reports/sales', null, t)).data.reduce((s, d) => s + d.total_minor, 0);
  const before = await todayTotal();
  const cheap = await sync({ items: [line(1, 0)] });
  check('a sale at a made-up price is accepted', cheap.accepted.length === 1, JSON.stringify(cheap));
  check('the total uses the server price, not the till price', (await todayTotal()) - before === rice.price_minor);
  check('the price difference is flagged', (await call('GET', '/flags', null, t)).data
    .some((f) => f.action === 'price_mismatch' && f.details.sale_id === cheap.accepted[0]));
  const s0 = await stockOf();
  check('the same item on two lines is added together', (await sync({ items: [line(1), line(1)] })).accepted.length === 1);
  check('stock goes down by both lines', (await stockOf()) === s0 - 2);
  check('part of a piece item is refused', (await sync({ items: [line(0.5)] })).rejected[0]?.reason === 'bad_item');
  check('a sale dated years ago is refused',
    (await sync({ sold_at: '2001-01-01T00:00:00Z', items: [line(1)] })).rejected[0]?.reason === 'bad_date');
  check('a sale dated in the future is refused',
    (await sync({ sold_at: new Date(Date.now() + 864e5).toISOString(), items: [line(1)] })).rejected[0]?.reason === 'bad_date');

  // Another shop's data cannot be seen or changed (needs `npm run seed:test`)
  const OTHER = '00000000-0000-4000-8000-000000000001';
  check('other shop: barcode lookup finds nothing', (await call('GET', '/products/barcode/0000000000001', null, t)).status === 404);
  check('other shop: price cannot be changed', (await call('PATCH', `/products/${OTHER}/price`, { price_minor: 1 }, t)).status === 404);
  check('other shop: stock cannot be received', (await call('POST', '/stock/receive', { items: [{ product_id: OTHER, qty: 1 }] }, t)).status === 400);
  check('other shop: its products cannot be sold', (await sync({ items: [line(1, 500, OTHER)] })).rejected[0]?.reason === 'bad_item');

  // Tills: a sale naming a till needs that till's key from pairing
  const till = await call('POST', '/tills', { name: 'Smoke till ' + Date.now() }, t);
  const code = (await call('POST', `/tills/${till.data.id}/pairing-code`, null, t)).data.code;
  const paired = await call('POST', '/tills/pair', { shop: 'demo', code });
  check('a tablet can pair with a code', paired.status === 200 && !!paired.data.till_key, JSON.stringify(paired.data));
  check('a sale naming a till without its key is refused',
    (await sync({ till_id: till.data.id, items: [line(1)] })).rejected[0]?.reason === 'till_key');
  check('a sale from the paired tablet is accepted',
    (await sync({ till_id: till.data.id, items: [line(1)] }, t, { 'X-Till-Key': paired.data.till_key })).accepted.length === 1);
  check('a pairing code works only once', (await call('POST', '/tills/pair', { shop: 'demo', code })).status === 400);

  // Sign-in safety
  const u2 = 'cashier2_' + Date.now();
  const mk2 = await call('POST', '/users', { username: u2, name: 'Test Cashier 2', role: 'cashier', password: 'Cashier-Pass-1' }, t);
  const old = (await call('POST', '/auth/login', { shop: 'demo', username: u2, password: 'Cashier-Pass-1' })).data.token;
  await call('PATCH', `/users/${mk2.data.id}`, { password: 'Cashier-Pass-2' }, t);
  check('old sign-in stops working after a password reset', (await call('GET', '/products', null, old)).status === 401);
  for (let i = 0; i < 5; i++) await call('POST', '/auth/login', { shop: 'demo', username: u2, password: 'wrong-password' });
  check('5 wrong passwords slow down that address for that account',
    (await call('POST', '/auth/login', { shop: 'demo', username: u2, password: 'Cashier-Pass-2' })).status === 429);
  check('other accounts can still sign in', (await call('POST', '/auth/login',
    { shop: 'demo', username: 'admin', password: process.env.ADMIN_PASSWORD })).status === 200);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
})();
