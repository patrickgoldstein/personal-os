import { defineConfig } from 'vite';

const apiPort = process.env.E2E_API_PORT || '8000';
const webPort = Number(process.env.E2E_WEB_PORT || '3000');

export default defineConfig({
  preview: { host: '127.0.0.1', port: webPort, strictPort: true, proxy: { '/api': `http://127.0.0.1:${apiPort}` } },
  server: {
    host: '127.0.0.1',
    port: webPort,
    strictPort: true,
    allowedHosts: ['localhost', '127.0.0.1', '.ts.net'],
    proxy: { '/api': `http://127.0.0.1:${apiPort}` },
  },
});
