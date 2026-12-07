import type { ValidationResult } from './validation.ts';

export type SessionRole = 'user' | 'admin' | 'admin_preview';

export interface SessionPayload {
  sub: string; // userId for user, 'admin' for admin, targetUserId for admin_preview
  username: string;
  role: SessionRole;
  readOnly: boolean;
  adminUsername?: string;
  /** Monotonic per-user token version; incremented on PIN reset to revoke prior sessions */
  tv?: number;
  exp: number; // unix seconds
}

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

export function validateUsername(raw: unknown): ValidationResult<string> {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Please enter a username.' };
  }
  const trimmed = raw.trim();
  if (trimmed.length < 3 || trimmed.length > 24) {
    return { ok: false, error: 'Username must be between 3 and 24 characters.' };
  }
  if (!/^[a-zA-Z0-9_-]+$/.test(trimmed)) {
    return { ok: false, error: 'Username can only use letters, numbers, underscores, and hyphens.' };
  }
  return { ok: true, value: trimmed };
}

export function isReservedUsername(username: string, adminUsername = ''): boolean {
  const lower = username.trim().toLowerCase();
  if (RESERVED_USERNAMES.has(lower)) return true;
  if (adminUsername && lower === adminUsername.trim().toLowerCase()) return true;
  return false;
}

export function validateFiveDigitPin(raw: unknown): ValidationResult<string> {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'PIN must be exactly 5 digits.' };
  }
  const trimmed = raw.trim();
  if (!/^\d{5}$/.test(trimmed)) {
    return { ok: false, error: 'PIN must be exactly 5 digits (0–9).' };
  }
  return { ok: true, value: trimmed };
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  if (clean.length % 2 !== 0) return new Uint8Array(0);
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecode(str: string): Uint8Array {
  const pad = str.length % 4 === 0 ? '' : '='.repeat(4 - (str.length % 4));
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + pad;
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function timingSafeEqualStrings(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const key = (await crypto.subtle.generateKey(
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )) as CryptoKey;
  const [sigA, sigB] = await Promise.all([
    crypto.subtle.sign('HMAC', key, enc.encode(a)),
    crypto.subtle.sign('HMAC', key, enc.encode(b)),
  ]);
  const bytesA = new Uint8Array(sigA);
  const bytesB = new Uint8Array(sigB);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i += 1) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  return diff === 0;
}

const PBKDF2_ITERATIONS = 100_000;

export async function hashPin(pin: string, existingSaltHex?: string): Promise<{
  saltHex: string;
  hashHex: string;
}> {
  const salt = existingSaltHex
    ? hexToBytes(existingSaltHex)
    : crypto.getRandomValues(new Uint8Array(16));
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(pin),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: salt.buffer as ArrayBuffer,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    baseKey,
    256
  );
  return {
    saltHex: bytesToHex(salt),
    hashHex: bytesToHex(new Uint8Array(bits)),
  };
}

export async function verifyPin(
  pin: string,
  saltHex: string,
  expectedHashHex: string
): Promise<boolean> {
  const { hashHex } = await hashPin(pin, saltHex);
  return timingSafeEqualStrings(hashHex, expectedHashHex);
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  const enc = new TextEncoder();
  return (await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  )) as CryptoKey;
}

export async function signSessionToken(
  payload: SessionPayload,
  secret: string
): Promise<string> {
  const enc = new TextEncoder();
  const payloadB64 = base64UrlEncode(enc.encode(JSON.stringify(payload)));
  const key = await importHmacKey(secret);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(payloadB64));
  const sigB64 = base64UrlEncode(new Uint8Array(sig));
  return `wb1.${payloadB64}.${sigB64}`;
}

export const AUTH_THROTTLE = {
  windowMs: 15 * 60 * 1000,
  loginPerUserIpMax: 5,
  loginPerUserGlobalMax: 15,
  loginPerIpMax: 15,
  registerInvitePerIpMax: 10,
  registerInviteGlobalMax: 30,
} as const;

export interface AuthAttemptRow {
  failures: number;
  window_start: number;
}

export function isAuthAttemptThrottled(
  row: AuthAttemptRow | null | undefined,
  maxFailures: number,
  nowMs = Date.now(),
  windowMs = AUTH_THROTTLE.windowMs
): boolean {
  if (!row || nowMs - row.window_start >= windowMs) return false;
  return row.failures >= maxFailures;
}

export function getLoginThrottleBuckets(username: string, ip: string) {
  const safeUser = username.trim().toLowerCase().slice(0, 64);
  const safeIp = ip.trim().slice(0, 64) || 'unknown';
  return {
    userIpBucket: `login:${safeUser}:${safeIp}`,
    globalUserBucket: `login_user:${safeUser}`,
    ipBucket: `login_ip:${safeIp}`,
  };
}

export function getInviteThrottleBuckets(ip: string) {
  const safeIp = ip.trim().slice(0, 64) || 'unknown';
  return {
    ipBucket: `register_invite:${safeIp}`,
    globalBucket: 'register_invite_global',
  };
}

export function isTokenVersionValid(
  tokenTv: number | undefined,
  currentDbVersion: number | null | undefined
): boolean {
  const expected = Number(currentDbVersion ?? 1);
  const actual = tokenTv ?? 1;
  return Number.isInteger(expected) && expected >= 1 && actual === expected;
}

export async function verifySessionToken(
  token: string,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000)
): Promise<SessionPayload | null> {
  if (!token || !secret) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'wb1') return null;
  const [, payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  try {
    const enc = new TextEncoder();
    const key = await importHmacKey(secret);
    const expectedSig = await crypto.subtle.sign('HMAC', key, enc.encode(payloadB64));
    const expectedB64 = base64UrlEncode(new Uint8Array(expectedSig));
    const match = await timingSafeEqualStrings(sigB64, expectedB64);
    if (!match) return null;

    const jsonStr = new TextDecoder().decode(base64UrlDecode(payloadB64));
    const parsed = JSON.parse(jsonStr) as SessionPayload;
    if (
      !parsed ||
      typeof parsed.sub !== 'string' ||
      typeof parsed.username !== 'string' ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= nowSec
    ) {
      return null;
    }
    if (parsed.role !== 'user' && parsed.role !== 'admin' && parsed.role !== 'admin_preview') {
      return null;
    }
    if (
      parsed.tv !== undefined &&
      (typeof parsed.tv !== 'number' || !Number.isInteger(parsed.tv) || parsed.tv < 1)
    ) {
      return null;
    }
    return {
      sub: parsed.sub,
      username: parsed.username,
      role: parsed.role,
      readOnly: Boolean(parsed.readOnly) || parsed.role === 'admin_preview',
      adminUsername: parsed.adminUsername,
      tv: parsed.tv,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}
