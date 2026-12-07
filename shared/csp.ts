/**
 * Builds the strict Content-Security-Policy string injected as a `<meta>` tag
 * into production builds (`dist/index.html`) for GitHub Pages hosting.
 *
 * Notes:
 * - Omitted during `vite dev` so React Fast Refresh inline scripts / HMR WS work cleanly.
 * - `frame-ancestors` is intentionally omitted because browsers ignore it in `<meta>` tags.
 * - When `defaultServerUrl` is configured at build time (`VITE_DEFAULT_SERVER_URL`),
 *   `connect-src` pins strictly to that exact Worker origin instead of a wildcard.
 */
export function buildProductionCsp(defaultServerUrl?: string): string {
  const connectSources = ["'self'", 'https://generativelanguage.googleapis.com'];

  const trimmed = (defaultServerUrl ?? '').trim();
  let pinnedOrigin: string | null = null;
  if (trimmed) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        pinnedOrigin = parsed.origin;
      }
    } catch {
      // Ignore malformed URL; fall back below
    }
  }

  if (pinnedOrigin) {
    connectSources.push(pinnedOrigin);
  } else {
    connectSources.push('https://*.workers.dev', 'http://localhost:8787', 'http://127.0.0.1:8787');
  }

  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self'",
    `connect-src ${connectSources.join(' ')}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
}
