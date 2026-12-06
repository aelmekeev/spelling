import crypto from 'node:crypto';

const RESERVED_USERNAMES = new Set([
  'admin',
  'administrator',
  'root',
  'system',
  'guest',
  'moderator',
  'support',
  'wordbook',
]);

const PBKDF2_ITERATIONS = 100_000;

export function validateUsername(raw) {
  if (typeof raw !== 'string') return { ok: false, error: 'Please enter a username.' };
  const trimmed = raw.trim();
  if (trimmed.length < 3 || trimmed.length > 24) {
    return { ok: false, error: 'Username must be between 3 and 24 characters.' };
  }
  if (!/^[a-zA-Z0-9_-]+$/.test(trimmed)) {
    return { ok: false, error: 'Username can only use letters, numbers, underscores, and hyphens.' };
  }
  return { ok: true, value: trimmed };
}

export function isReservedUsername(username, adminUsername = '') {
  const lower = String(username || '').trim().toLowerCase();
  if (RESERVED_USERNAMES.has(lower)) return true;
  if (adminUsername && lower === adminUsername.trim().toLowerCase()) return true;
  return false;
}

export function validateFiveDigitPin(raw) {
  if (typeof raw !== 'string' || !/^\d{5}$/.test(raw.trim())) {
    return { ok: false, error: 'PIN must be exactly 5 digits (0–9).' };
  }
  return { ok: true, value: raw.trim() };
}

export function timingSafeMatch(a, b) {
  const hashA = crypto.createHash('sha256').update(String(a)).digest();
  const hashB = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function hashPin(pin, existingSaltHex) {
  const salt = existingSaltHex ? Buffer.from(existingSaltHex, 'hex') : crypto.randomBytes(16);
  const derived = crypto.pbkdf2Sync(String(pin), salt, PBKDF2_ITERATIONS, 32, 'sha256');
  return {
    saltHex: salt.toString('hex'),
    hashHex: derived.toString('hex'),
  };
}

export function verifyPin(pin, saltHex, expectedHashHex) {
  const { hashHex } = hashPin(pin, saltHex);
  return timingSafeMatch(hashHex, expectedHashHex);
}

export function signSessionToken(payload, secret) {
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
  return `wb1.${payloadB64}.${sigB64}`;
}

export function verifySessionToken(token, secret, nowSec = Math.floor(Date.now() / 1000)) {
  if (!token || !secret) return null;
  const parts = String(token).split('.');
  if (parts.length !== 3 || parts[0] !== 'wb1') return null;
  const [, payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  try {
    const expectedSig = crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
    if (!timingSafeMatch(sigB64, expectedSig)) return null;
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (
      !parsed ||
      typeof parsed.sub !== 'string' ||
      typeof parsed.username !== 'string' ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= nowSec
    ) {
      return null;
    }
    if (!['user', 'admin', 'admin_preview'].includes(parsed.role)) return null;
    return {
      sub: parsed.sub,
      username: parsed.username,
      role: parsed.role,
      readOnly: Boolean(parsed.readOnly) || parsed.role === 'admin_preview',
      adminUsername: parsed.adminUsername,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}
