import { getRedis } from './redis';

/**
 * Per-account brute-force protection for /auth/login.
 * The IP rate limit alone does not stop an attacker who rotates IPs against one account,
 * so failed attempts are also counted per email. After MAX_FAILURES failures inside the
 * window the account is locked for LOCK_SECONDS, whatever IP the next attempt comes from.
 * Uses Redis when available (shared across processes), otherwise an in-process map.
 */
const MAX_FAILURES = Number.parseInt(process.env.LOGIN_MAX_FAILURES ?? '', 10) || 8;
const WINDOW_SECONDS = Number.parseInt(process.env.LOGIN_FAILURE_WINDOW_SEC ?? '', 10) || 15 * 60;
const LOCK_SECONDS = Number.parseInt(process.env.LOGIN_LOCK_SEC ?? '', 10) || 15 * 60;

const memoryFailures = new Map<string, { count: number; resetAt: number }>();
const memoryLocks = new Map<string, number>();

const failKey = (email: string) => `auth:login:fail:${email}`;
const lockKey = (email: string) => `auth:login:lock:${email}`;

/** Returns the seconds remaining on a lock, or 0 if the account is not locked. */
export async function getLoginLockSeconds(email: string): Promise<number> {
  const redis = getRedis();
  if (redis) {
    try {
      const ttl = await redis.ttl(lockKey(email));
      return ttl > 0 ? ttl : 0;
    } catch {
      // fall through to the in-memory store
    }
  }
  const until = memoryLocks.get(email);
  if (!until) return 0;
  const remaining = Math.ceil((until - Date.now()) / 1000);
  if (remaining <= 0) {
    memoryLocks.delete(email);
    return 0;
  }
  return remaining;
}

export async function recordLoginFailure(email: string): Promise<void> {
  const redis = getRedis();
  if (redis) {
    try {
      const count = await redis.incr(failKey(email));
      if (count === 1) await redis.expire(failKey(email), WINDOW_SECONDS);
      if (count >= MAX_FAILURES) {
        await redis.set(lockKey(email), '1', 'EX', LOCK_SECONDS);
        await redis.del(failKey(email));
      }
      return;
    } catch {
      // fall through to the in-memory store
    }
  }
  const now = Date.now();
  const entry = memoryFailures.get(email);
  const next =
    !entry || entry.resetAt <= now
      ? { count: 1, resetAt: now + WINDOW_SECONDS * 1000 }
      : { count: entry.count + 1, resetAt: entry.resetAt };
  if (next.count >= MAX_FAILURES) {
    memoryLocks.set(email, now + LOCK_SECONDS * 1000);
    memoryFailures.delete(email);
  } else {
    memoryFailures.set(email, next);
  }
}

export async function clearLoginFailures(email: string): Promise<void> {
  memoryFailures.delete(email);
  const redis = getRedis();
  if (!redis) return;
  try {
    await redis.del(failKey(email));
  } catch {
    // ignore
  }
}
