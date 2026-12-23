// Change these two if your currency has no whole-number prices.
export const CURRENCY = 'Le';
export const MINOR_PER_UNIT = 1; // backend stores whole numbers in the smallest unit

export const money = (minor) => `${CURRENCY} ${(minor / MINOR_PER_UNIT).toLocaleString()}`;
export const toMinor = (v) => Math.round(Number(v || 0) * MINOR_PER_UNIT);

// randomUUID only exists on https or localhost, so a tablet on plain http needs the fallback
export const uuid = () =>
  crypto.randomUUID
    ? crypto.randomUUID()
    : ([1e7] + -1e3 + -4e3 + -8e3 + -1e11).replace(/[018]/g, (c) =>
        (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16));

const BASE = import.meta.env.VITE_API || '/api';
let token = sessionStorage.getItem('token');
export const setToken = (t) => {
  token = t;
  t ? sessionStorage.setItem('token', t) : sessionStorage.removeItem('token');
};
export const hasToken = () => !!token;

export async function api(method, path, body) {
  try {
    const r = await fetch(BASE + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = null;
    try { data = await r.json(); } catch {}
    if (r.status === 401 && path !== '/auth/login') {
      setToken(null);
      window.dispatchEvent(new Event('signed-out'));
    }
    return { ok: r.ok, status: r.status, data };
  } catch {
    return { ok: false, status: 0, data: null }; // no connection
  }
}
