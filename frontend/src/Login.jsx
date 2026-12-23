import { useState } from 'react';
import { api } from './lib.js';

export default function Login({ onSignIn }) {
  const [shop, setShop] = useState(localStorage.getItem('shop') || '');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    const r = await api('POST', '/auth/login', { shop: shop.trim(), username: username.trim(), password });
    setBusy(false);
    if (r.ok) {
      localStorage.setItem('shop', shop.trim());
      onSignIn(r.data.token, r.data.user);
    } else {
      setError(r.status === 0 ? 'Cannot reach the server.'
        : r.status === 429 ? 'Too many attempts. Wait a few minutes.'
        : 'Wrong shop code, username or password.');
    }
  };

  return (
    <div className="login">
      <form onSubmit={submit}>
        <h1>Sign in</h1>
        <label>Shop code<input value={shop} onChange={(e) => setShop(e.target.value)} autoCapitalize="none" required /></label>
        <label>Username<input value={username} onChange={(e) => setUsername(e.target.value)} autoCapitalize="none" required /></label>
        <label>Password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
        {error && <div className="msg err">{error}</div>}
        <button className="primary" disabled={busy}>{busy ? 'Signing in...' : 'Sign in'}</button>
      </form>
    </div>
  );
}
