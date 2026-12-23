import { useEffect, useState } from 'react';
import { hasToken, setToken } from './lib.js';
import Login from './Login.jsx';
import Till from './Till.jsx';

export default function App() {
  const [user, setUser] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem('user')); } catch { return null; }
  });
  useEffect(() => {
    const out = () => setUser(null);
    window.addEventListener('signed-out', out);
    return () => window.removeEventListener('signed-out', out);
  }, []);

  const signIn = (token, u) => {
    setToken(token);
    sessionStorage.setItem('user', JSON.stringify(u));
    setUser(u);
  };
  const signOut = () => {
    setToken(null);
    sessionStorage.removeItem('user');
    setUser(null);
  };
  return user && hasToken() ? <Till user={user} onSignOut={signOut} /> : <Login onSignIn={signIn} />;
}
