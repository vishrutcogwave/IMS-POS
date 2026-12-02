import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const apiTarget = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.API_PROXY_TARGET || 'http://localhost:8080';

export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': { target: apiTarget, changeOrigin: false } } },
});
