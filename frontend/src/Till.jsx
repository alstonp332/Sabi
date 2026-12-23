import { useEffect, useMemo, useRef, useState } from 'react';
import { api, money, toMinor, uuid } from './lib.js';

export default function Till({ user, onSignOut }) {
  const [products, setProducts] = useState([]);
  const [cart, setCart] = useState([]);
  const [text, setText] = useState('');
  const [msg, setMsg] = useState('');
  const [paying, setPaying] = useState(false);
  const [pay, setPay] = useState('cash');
  const [received, setReceived] = useState('');
  const [busy, setBusy] = useState(false);
  const scan = useRef(null);

  useEffect(() => {
    api('GET', '/products').then((r) => (r.ok ? setProducts(r.data) : setMsg('Could not load products')));
  }, []);
  useEffect(() => { if (!paying) scan.current?.focus(); }, [paying, cart]);

  const total = cart.reduce((s, l) => s + Math.round(l.qty * l.p.price_minor), 0);
  const change = toMinor(received) - total;
  const t = text.trim().toLowerCase();
  const matches = useMemo(
    () => (t.length >= 2 && !/^\d+$/.test(t)
      ? products.filter((p) => p.name.toLowerCase().includes(t)).slice(0, 6) : []),
    [t, products]);
  const quick = products.filter((p) => !p.barcode);

  const add = (p) => {
    setCart((c) => (c.some((l) => l.p.id === p.id)
      ? c.map((l) => (l.p.id === p.id ? { ...l, qty: l.qty + 1 } : l))
      : [...c, { p, qty: 1 }]));
    setText('');
    setMsg('');
  };
  const step = (id, d) =>
    setCart((c) => c.map((l) => (l.p.id === id ? { ...l, qty: l.qty + d } : l)).filter((l) => l.qty > 0));

  // The scanner types the barcode and presses Enter
  const onEnter = () => {
    const raw = text.trim();
    if (!raw) return;
    const hit = products.find((p) => p.barcode === raw);
    if (hit) return add(hit);
    if (matches.length === 1) return add(matches[0]);
    if (matches.length > 1) return setMsg('Pick the item from the list');
    setMsg(`Item not found: ${raw}`);
    setText('');
  };

  const complete = async () => {
    setBusy(true);
    const sale = {
      id: uuid(),
      payment_method: pay,
      sold_at: new Date().toISOString(),
      items: cart.map((l) => ({ product_id: l.p.id, qty: l.qty, unit_price: l.p.price_minor })),
    };
    const r = await api('POST', '/sales/sync', { sales: [sale] });
    setBusy(false);
    const ok = r.ok && (r.data.accepted.includes(sale.id) || r.data.duplicates.includes(sale.id));
    if (ok) {
      setMsg(`Sale complete${pay === 'cash' && change > 0 ? `. Change: ${money(change)}` : ''}`);
      setCart([]); setPaying(false); setReceived(''); setPay('cash');
    } else {
      setMsg(r.status === 0 ? 'No connection. Sale not saved.'
        : 'Sale failed: ' + (r.data?.rejected?.[0]?.reason || r.data?.error || r.status));
    }
  };

  const canComplete = !busy && cart.length > 0 && (pay !== 'cash' || change >= 0);

  return (
    <div className="till">
      <header>
        <b>Till</b>
        <span>{user.name} ({user.role})</span>
        <button className="ghost" onClick={onSignOut}>Sign out</button>
      </header>

      <div className="scanbar">
        <input ref={scan} value={text} placeholder="Scan barcode or type item name" autoComplete="off"
          onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && onEnter()} />
      </div>
      {matches.length > 0 && (
        <div className="matches">
          {matches.map((p) => <button key={p.id} onClick={() => add(p)}>{p.name} · {money(p.price_minor)}</button>)}
        </div>
      )}
      {msg && <div className="msg">{msg}</div>}

      <main>
        <section className="cart">
          {cart.length === 0 ? <p className="empty">Scan an item to start</p> : (
            <table>
              <thead><tr><th>Item</th><th>Qty</th><th>Price</th><th /></tr></thead>
              <tbody>
                {cart.map((l) => (
                  <tr key={l.p.id}>
                    <td>{l.p.name}</td>
                    <td className="qty">
                      <button onClick={() => step(l.p.id, -1)}>-</button>{l.qty}<button onClick={() => step(l.p.id, 1)}>+</button>
                    </td>
                    <td>{money(Math.round(l.qty * l.p.price_minor))}</td>
                    <td><button className="ghost" onClick={() => step(l.p.id, -l.qty)}>Remove</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
        <aside>
          <h3>Quick pick</h3>
          {quick.length === 0 && <p className="empty">No items without barcodes</p>}
          <div className="grid">{quick.map((p) => <button key={p.id} onClick={() => add(p)}>{p.name}</button>)}</div>
        </aside>
      </main>

      <footer>
        <div className="total">Total <b>{money(total)}</b></div>
        <button className="ghost" disabled={!cart.length} onClick={() => setCart([])}>Cancel sale</button>
        <button className="primary" disabled={!cart.length} onClick={() => setPaying(true)}>Finish sale</button>
      </footer>

      {paying && (
        <div className="overlay">
          <div className="panel">
            <h2>Total {money(total)}</h2>
            <div className="seg">
              {['cash', 'mobile', 'card'].map((m) => (
                <button key={m} className={pay === m ? 'on' : ''} onClick={() => setPay(m)}>{m}</button>
              ))}
            </div>
            {pay === 'cash' && (
              <>
                <label>Cash received
                  <input inputMode="decimal" value={received} onChange={(e) => setReceived(e.target.value)} autoFocus />
                </label>
                <button className="ghost" onClick={() => setReceived(String(total))}>Exact amount</button>
                <p className="change">Change: {change >= 0 ? money(change) : '-'}</p>
              </>
            )}
            {msg.startsWith('Sale failed') || msg.startsWith('No connection') ? <div className="msg err">{msg}</div> : null}
            <div className="row">
              <button className="ghost" onClick={() => setPaying(false)}>Back</button>
              <button className="primary" disabled={!canComplete} onClick={complete}>{busy ? 'Saving...' : 'Complete sale'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
