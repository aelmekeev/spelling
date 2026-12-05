import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Relative base (`./`) ensures the built app works on both GitHub Pages subpaths
// (e.g. https://user.github.io/spelling/) and root local-network URLs.
export default defineConfig({
  base: './',
  plugins: [react()],
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:8787',
        changeOrigin: true,
      },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
});
