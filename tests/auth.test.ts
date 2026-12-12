import { describe, expect, it } from 'vitest';
import {
  AUTH_THROTTLE,
  getInviteThrottleBuckets,
  getLoginThrottleBuckets,
  hashPin,
  isAuthAttemptThrottled,
  isReservedUsername,
  isTokenVersionValid,
  signSessionToken,
  validateFiveDigitPin,
  validateUsername,
  verifyPin,
  verifySessionToken,
} from '../shared/auth.ts';

describe('multi-user auth, PIN hashing & session tokens', () => {
  it('validates usernames, reserved names, and 5-digit PINs strictly', () => {
    expect(validateUsername('maya_11').ok).toBe(true);
    expect(validateUsername('ab').ok).toBe(false);
    expect(validateUsername('bad name!').ok).toBe(false);
    expect(isReservedUsername('Admin', 'parent')).toBe(true);
    expect(isReservedUsername('parent', 'parent')).toBe(true);
    expect(isReservedUsername('maya', 'parent')).toBe(false);

    expect(validateFiveDigitPin('48291')).toEqual({ ok: true, value: '48291' });
    expect(validateFiveDigitPin('1234').ok).toBe(false);
    expect(validateFiveDigitPin('1234a').ok).toBe(false);
  });

  it('hashes and verifies 5-digit PINs with salted PBKDF2-SHA256', async () => {
    const { saltHex, hashHex } = await hashPin('48291');
    expect(saltHex.length).toBe(32);
    expect(hashHex.length).toBe(64);
    expect(await verifyPin('48291', saltHex, hashHex)).toBe(true);
    expect(await verifyPin('48292', saltHex, hashHex)).toBe(false);
  });

  it('signs and verifies HMAC session tokens and rejects tampered or expired tokens', async () => {
    const secret = 'test-session-secret-0123456789abcdef';
    const nowSec = Math.floor(Date.now() / 1000);
    const token = await signSessionToken(
      {
        sub: 'u_1234',
        username: 'maya',
        role: 'admin_preview',
        readOnly: true,
        adminUsername: 'admin',
        exp: nowSec + 3600,
      },
      secret
    );
    const verified = await verifySessionToken(token, secret, nowSec);
    expect(verified?.sub).toBe('u_1234');
    expect(verified?.role).toBe('admin_preview');
    expect(verified?.readOnly).toBe(true);

    // Tampered token must fail
    const tampered = token.slice(0, -1) + (token.endsWith('a') ? 'b' : 'a');
    expect(await verifySessionToken(tampered, secret, nowSec)).toBeNull();

    // Expired token must fail
    expect(await verifySessionToken(token, secret, nowSec + 4000)).toBeNull();
  });

  it('preserves token_version (tv) and revokes older user tokens after PIN reset', async () => {
    const secret = 'test-session-secret-0123456789abcdef';
    const nowSec = Math.floor(Date.now() / 1000);

    const v1Token = await signSessionToken(
      { sub: 'u_1234', username: 'maya', role: 'user', readOnly: false, tv: 1, exp: nowSec + 3600 },
      secret
    );
    const v1Payload = await verifySessionToken(v1Token, secret, nowSec);
    expect(v1Payload?.tv).toBe(1);

    // Malformed tv values must be rejected
    const badTvToken = await signSessionToken(
      { sub: 'u_1234', username: 'maya', role: 'user', readOnly: false, tv: 0, exp: nowSec + 3600 },
      secret
    );
    expect(await verifySessionToken(badTvToken, secret, nowSec)).toBeNull();

    // Legacy token without tv (treated as version 1)
    const legacyToken = await signSessionToken(
      { sub: 'u_1234', username: 'maya', role: 'user', readOnly: false, exp: nowSec + 3600 },
      secret
    );
    const legacyPayload = await verifySessionToken(legacyToken, secret, nowSec);
    expect(legacyPayload?.tv).toBeUndefined();

    // Both v1 and legacy tokens pass when DB token_version is 1
    expect(isTokenVersionValid(v1Payload?.tv, 1)).toBe(true);
    expect(isTokenVersionValid(legacyPayload?.tv, 1)).toBe(true);

    // After Admin PIN reset increments token_version -> 2, both are revoked
    expect(isTokenVersionValid(v1Payload?.tv, 2)).toBe(false);
    expect(isTokenVersionValid(legacyPayload?.tv, 2)).toBe(false);

    // Newly minted tv=2 token succeeds
    const v2Token = await signSessionToken(
      { sub: 'u_1234', username: 'maya', role: 'user', readOnly: false, tv: 2, exp: nowSec + 3600 },
      secret
    );
    const v2Payload = await verifySessionToken(v2Token, secret, nowSec);
    expect(isTokenVersionValid(v2Payload?.tv, 2)).toBe(true);
  });

  it('builds per-user global, per-user-IP, and invite throttle buckets and enforces 15-min windows', () => {
    const loginBuckets = getLoginThrottleBuckets('  Maya  ', '203.0.113.10');
    expect(loginBuckets).toEqual({
      userIpBucket: 'login:maya:203.0.113.10',
      globalUserBucket: 'login_user:maya',
      ipBucket: 'login_ip:203.0.113.10',
    });

    // Different IP still shares globalUserBucket for the same username
    const otherIpBuckets = getLoginThrottleBuckets('MAYA', '198.51.100.7');
    expect(otherIpBuckets.globalUserBucket).toBe(loginBuckets.globalUserBucket);
    expect(otherIpBuckets.userIpBucket).not.toBe(loginBuckets.userIpBucket);

    const inviteBuckets = getInviteThrottleBuckets('203.0.113.10');
    expect(inviteBuckets).toEqual({
      ipBucket: 'register_invite:203.0.113.10',
      globalBucket: 'register_invite_global',
    });

    const now = 1_700_000_000_000;
    expect(isAuthAttemptThrottled(null, AUTH_THROTTLE.loginPerUserIpMax, now)).toBe(false);
    expect(
      isAuthAttemptThrottled({ failures: 4, window_start: now - 1000 }, AUTH_THROTTLE.loginPerUserIpMax, now)
    ).toBe(false);
    expect(
      isAuthAttemptThrottled({ failures: 5, window_start: now - 1000 }, AUTH_THROTTLE.loginPerUserIpMax, now)
    ).toBe(true);
    // Expired 15-minute window clears the lockout
    expect(
      isAuthAttemptThrottled(
        { failures: 50, window_start: now - AUTH_THROTTLE.windowMs },
        AUTH_THROTTLE.loginPerUserGlobalMax,
        now
      )
    ).toBe(false);
  });
});
