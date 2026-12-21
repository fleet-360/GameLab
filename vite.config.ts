// The React app (Hebrew, right to left). In development Vite serves it on 127.0.0.1 and passes
// /api to the local API (scripts/dev-api.ts), so the browser talks to one origin, as on Vercel.
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const apiPort = process.env.API_PORT ?? '3001';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  server: {
    host: '127.0.0.1',
    port: Number(process.env.WEB_PORT ?? '5173'),
    strictPort: true,
    proxy: { '/api': { target: `http://127.0.0.1:${apiPort}`, changeOrigin: false } },
  },
  preview: { host: '127.0.0.1', port: Number(process.env.WEB_PORT ?? '4173'), strictPort: true },
  build: { outDir: 'dist', sourcemap: true },
});
