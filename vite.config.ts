import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { buildProductionCsp } from './shared/csp.ts';

function productionCspPlugin(): Plugin {
  return {
    name: 'wordbook-production-csp',
    apply: 'build',
    transformIndexHtml(html) {
      const csp = buildProductionCsp(process.env.VITE_DEFAULT_SERVER_URL).replace(/"/g, '&quot;');
      const metaTag = `<meta http-equiv="Content-Security-Policy" content="${csp}" />`;
      return html.replace(
        '<meta charset="UTF-8" />',
        `<meta charset="UTF-8" />\n    ${metaTag}`
      );
    },
  };
}

// Relative base (`./`) ensures the built app works on both GitHub Pages subpaths
// (e.g. https://user.github.io/spelling/) and root URLs.
export default defineConfig({
  base: './',
  plugins: [react(), productionCspPlugin()],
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
