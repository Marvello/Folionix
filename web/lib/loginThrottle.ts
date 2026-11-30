// In-memory login throttle: after MAX failures inside WINDOW, a key (email or IP)
// is locked for LOCK. ponytail: per-process memory — fine for the single web
// replica; move to a Postgres table if the web tier ever scales out.
const MAX_FAILURES = 5;
const WINDOW_MS = 15 * 60_000;
const LOCK_MS = 15 * 60_000;

type Entry = { failures: number; first: number; lockedUntil: number };
const entries = new Map<string, Entry>();

export function isLocked(key: string, now = Date.now()): boolean {
  return (entries.get(key)?.lockedUntil ?? 0) > now;
}

export function recordFailure(key: string, now = Date.now()): void {
  const e = entries.get(key);
  const fresh = !e || now - e.first > WINDOW_MS;
  const next = fresh ? { failures: 1, first: now, lockedUntil: 0 } : { ...e, failures: e.failures + 1 };
  if (next.failures >= MAX_FAILURES) next.lockedUntil = now + LOCK_MS;
  entries.set(key, next);
  if (entries.size > 10_000) entries.delete(entries.keys().next().value!); // bound memory
}

/**
 * Check every key and, if none is locked, count this attempt as a failure up
 * front. Synchronous on purpose: concurrent logins can't all slip past the
 * check while the first ones are still awaiting bcrypt. Success clears it.
 */
export function tryAttempt(keys: string[], now = Date.now()): boolean {
  if (keys.some((k) => isLocked(k, now))) return false;
  keys.forEach((k) => recordFailure(k, now));
  return true;
}

export function clearFailures(key: string): void {
  entries.delete(key);
}

/**
 * Throttle keys for one login attempt. The IP key is only used when the IP is
 * actually known (Cloudflare's cf-connecting-ip): without it every request would
 * share one bucket, and five bad guesses would lock every user out.
 */
export function loginKeys(email: string, ip: string | null): string[] {
  return ip ? [`email:${email}`, `ip:${ip}`] : [`email:${email}`];
}
