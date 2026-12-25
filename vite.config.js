import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  root: 'web', plugins: [react()], build: { outDir: 'dist', emptyOutDir: true, assetsInlineLimit: 0 },
  server: { port: 4816, proxy: { '/api': { target: 'http://localhost:4815', changeOrigin: true } } },
});
