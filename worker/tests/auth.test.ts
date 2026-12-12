import { afterEach, describe, expect, it } from 'vitest';
import {
  createWorkerHarness,
  DEFAULT_ADMIN_PIN,
  DEFAULT_ADMIN_USERNAME,
  DEFAULT_INVITE_CODE,
} from './helpers/testEnv.ts';

describe('Worker auth, CORS & brute-force protection routes', () => {
  const harnesses: Array<ReturnType<typeof createWorkerHarness>> = [];
  const makeHarness = (overrides?: Parameters<typeof createWorkerHarness>[0]) => {
    const h = createWorkerHarness(overrides);
    harnesses.push(h);
    return h;
  };

  afterEach(() => {
    while (harnesses.length > 0) harnesses.pop()?.close();
  });

  it('enforces ALLOWED_ORIGINS on requests and handles OPTIONS preflight', async () => {
    const h = makeHarness();

    const blocked = await h.request('/api/health', { origin: 'https://evil.example' });
    expect(blocked.status).toBe(403);

    const preflight = await h.request('/api/health', { method: 'OPTIONS' });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe('https://wordbook.example');

    const health = await h.json<{ ok: boolean; inviteRequired: boolean; adminConfigured: boolean }>(
      '/api/health'
    );
    expect(health.status).toBe(200);
    expect(health.data.ok).toBe(true);
    expect(health.data.inviteRequired).toBe(true);
    expect(health.data.adminConfigured).toBe(true);
  });

  it('registers students with invite code, blocks reserved/duplicate names, and enforces 3-signups/day cap', async () => {
    const h = makeHarness();

    const badInvite = await h.registerUser('maya', '12345', { inviteCode: 'WRONG' });
    expect(badInvite.status).toBe(403);

    const reserved = await h.registerUser('Admin', '12345');
    expect(reserved.status).toBe(400);

    const u1 = await h.registerUser('maya', '12345');
    expect(u1.status).toBe(201);
    expect(u1.data.user?.username).toBe('maya');
    expect(u1.data.token).toBeTruthy();

    // Duplicate username (case-insensitive)
    const dup = await h.registerUser('MAYA', '54321');
    expect(dup.status).toBe(409);

    // 2nd and 3rd signups succeed
    expect((await h.registerUser('liam', '23456')).status).toBe(201);
    expect((await h.registerUser('zara', '34567')).status).toBe(201);

    // Auth config shows 0 remaining signups today
    const cfg = await h.json<{ remainingSignupsToday: number; maxNewUsersPerDay: number }>(
      '/api/auth/config'
    );
    expect(cfg.status).toBe(200);
    expect(cfg.data.maxNewUsersPerDay).toBe(3);
    expect(cfg.data.remainingSignupsToday).toBe(0);

    // 4th signup on the same UTC day is capped with 429
    const fourth = await h.registerUser('noah', '45678');
    expect(fourth.status).toBe(429);
  });

  it('throttles repeated invalid family invite code attempts with 429', async () => {
    const h = makeHarness();

    // 10 bad invite attempts from same IP should lock out the 11th
    for (let i = 0; i < 10; i++) {
      const res = await h.registerUser(`user_${i}`, '12345', {
        inviteCode: `BAD-${i}`,
        ip: '198.51.100.20',
      });
      expect(res.status).toBe(403);
    }

    const locked = await h.registerUser('legit_user', '12345', {
      inviteCode: DEFAULT_INVITE_CODE,
      ip: '198.51.100.20',
    });
    expect(locked.status).toBe(429);

    // A different IP is not blocked by the per-IP invite bucket
    const otherIp = await h.registerUser('legit_user', '12345', {
      inviteCode: DEFAULT_INVITE_CODE,
      ip: '198.51.100.99',
    });
    expect(otherIp.status).toBe(201);
  });

  it('enforces per-user-IP lockout (5 fails) and global per-username lockout across rotating IPs (15 fails)', async () => {
    const h = makeHarness();
    const reg = await h.registerUser('maya', '48291');
    expect(reg.status).toBe(201);

    // 5 failed logins from a single IP lock out that IP+user
    for (let i = 0; i < 5; i++) {
      const res = await h.login('maya', '00000', { ip: '192.0.2.1' });
      expect(res.status).toBe(401);
    }
    const ipLocked = await h.login('maya', '48291', { ip: '192.0.2.1' });
    expect(ipLocked.status).toBe(429);

    // Rotate IPs for 10 more failures (total 15 failures on username "maya")
    for (let i = 0; i < 10; i++) {
      const res = await h.login('maya', '00000', { ip: `192.0.2.${10 + i}` });
      expect(res.status).toBe(401);
    }

    // Now even a brand-new IP is locked out by the global per-username bucket
    const globalLocked = await h.login('maya', '48291', { ip: '198.51.100.250' });
    expect(globalLocked.status).toBe(429);
  });

  it('authenticates Admin and Student sessions via /api/auth/me and rejects unauthenticated calls', async () => {
    const h = makeHarness();

    const unauth = await h.json('/api/auth/me');
    expect(unauth.status).toBe(401);

    const adminLogin = await h.login(DEFAULT_ADMIN_USERNAME, DEFAULT_ADMIN_PIN);
    expect(adminLogin.status).toBe(200);
    expect(adminLogin.data.user?.role).toBe('admin');

    const adminMe = await h.json<{ user: { role: string; username: string } }>('/api/auth/me', {
      token: adminLogin.data.token,
    });
    expect(adminMe.status).toBe(200);
    expect(adminMe.data.user.role).toBe('admin');

    const student = await h.registerUser('maya', '48291');
    const studentMe = await h.json<{ user: { role: string; username: string; readOnly: boolean } }>(
      '/api/auth/me',
      { token: student.data.token }
    );
    expect(studentMe.status).toBe(200);
    expect(studentMe.data.user).toMatchObject({
      username: 'maya',
      role: 'user',
      readOnly: false,
    });
  });
});
