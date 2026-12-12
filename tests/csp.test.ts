import { describe, expect, it } from 'vitest';
import { buildProductionCsp } from '../shared/csp.ts';

describe('production Content-Security-Policy builder', () => {
  it('pins connect-src to the configured Worker origin and disallows inline scripts', () => {
    const csp = buildProductionCsp('https://wordbook-11plus-worker.example.workers.dev/api');
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain("script-src 'self' 'unsafe-inline'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain(
      "connect-src 'self' https://generativelanguage.googleapis.com https://wordbook-11plus-worker.example.workers.dev"
    );
    expect(csp).not.toContain('https://*.workers.dev');
    expect(csp).not.toContain('frame-ancestors');
  });

  it('falls back to *.workers.dev and local wrangler when no default server URL is set', () => {
    const csp = buildProductionCsp('');
    expect(csp).toContain('https://*.workers.dev');
    expect(csp).toContain('http://localhost:8787');
  });
});
