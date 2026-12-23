import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In development the till app talks to the backend through /api, so no CORS setup is needed.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/api': { target: 'http://localhost:3000', rewrite: (p) => p.replace(/^\/api/, '') } },
  },
});
