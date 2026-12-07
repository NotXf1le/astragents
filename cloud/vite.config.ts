import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const cloudRoot = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(cloudRoot, '..');

export default defineConfig({
  root: path.join(cloudRoot, 'frontend'),
  publicDir: path.join(repositoryRoot, 'web-frontend', 'public'),
  plugins: [react()],
  base: '/',
  resolve: {
    dedupe: ['react', 'react-dom'],
  },
  server: {
    fs: { allow: [repositoryRoot] },
    proxy: {
      '/api': 'http://127.0.0.1:8787',
      '/healthz': 'http://127.0.0.1:8787',
      '/readyz': 'http://127.0.0.1:8787',
      '/signin-with-chatgpt': 'http://127.0.0.1:8787',
      '/signout-with-chatgpt': 'http://127.0.0.1:8787',
    },
  },
  build: {
    outDir: path.join(cloudRoot, 'dist-web'),
    emptyOutDir: true,
  },
});
