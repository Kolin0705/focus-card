// In-memory rate limit (per minute) + daily quota per IP / session.
// NOTE: a Map only lives inside one serverless instance (warm start). Production traffic needs a
// shared store (Redis / Upstash / KV / database) with the same check() contract.

export const DEFAULT_PER_MINUTE = 20;
export const DEFAULT_DAILY_QUOTA = 100;
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

function positiveInt(value, fallback) {
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : fallback;
}

export function createRateLimiter(options = {}) {
  const perMinute = positiveInt(options.perMinute, DEFAULT_PER_MINUTE);
  const dailyQuota = positiveInt(options.dailyQuota, DEFAULT_DAILY_QUOTA);
  const nowFn = typeof options.now === "function" ? options.now : () => Date.now();
  /** @type {Map<string, {windowStart:number, count:number}>} */
  const minuteBuckets = new Map();
  /** @type {Map<string, {dayStart:number, count:number}>} */
  const dayBuckets = new Map();

  function pruneMap(map, staleBefore) {
    if (map.size <= 2000) return;
    for (const [key, bucket] of map) {
      const stamp = bucket.windowStart ?? bucket.dayStart;
      if (stamp < staleBefore) map.delete(key);
    }
  }

  /**
   * Check and (when allowed) consume one request for every key.
   * @param {string[]} keys
   * @param {number} [nowMs]
   * @returns {{allowed:true, remainingMinute:number, remainingDaily:number} | {allowed:false, code:"rate_limited"|"daily_quota_exceeded", retryAfterSec:number}}
   */
  function check(keys, nowMs) {
    const now = typeof nowMs === "number" ? nowMs : nowFn();
    const list = Array.from(new Set((keys || []).filter((key) => typeof key === "string" && key.length > 0)));
    if (list.length === 0) list.push("anon");
    const minuteStart = Math.floor(now / MINUTE_MS) * MINUTE_MS;
    const dayStart = Math.floor(now / DAY_MS) * DAY_MS;

    for (const key of list) {
      const minute = minuteBuckets.get(key);
      if (minute && minute.windowStart === minuteStart && minute.count >= perMinute) {
        const retryAfterSec = Math.max(1, Math.ceil((minuteStart + MINUTE_MS - now) / 1000));
        return { allowed: false, code: "rate_limited", retryAfterSec };
      }
    }
    for (const key of list) {
      const day = dayBuckets.get(key);
      if (day && day.dayStart === dayStart && day.count >= dailyQuota) {
        const retryAfterSec = Math.max(1, Math.ceil((dayStart + DAY_MS - now) / 1000));
        return { allowed: false, code: "daily_quota_exceeded", retryAfterSec };
      }
    }

    let remainingMinute = Infinity;
    let remainingDaily = Infinity;
    for (const key of list) {
      const minute = minuteBuckets.get(key);
      const nextMinuteCount = minute && minute.windowStart === minuteStart ? minute.count + 1 : 1;
      minuteBuckets.set(key, { windowStart: minuteStart, count: nextMinuteCount });
      remainingMinute = Math.min(remainingMinute, perMinute - nextMinuteCount);

      const day = dayBuckets.get(key);
      const nextDayCount = day && day.dayStart === dayStart ? day.count + 1 : 1;
      dayBuckets.set(key, { dayStart, count: nextDayCount });
      remainingDaily = Math.min(remainingDaily, dailyQuota - nextDayCount);
    }
    pruneMap(minuteBuckets, minuteStart - 2 * MINUTE_MS);
    pruneMap(dayBuckets, dayStart - 2 * DAY_MS);
    return { allowed: true, remainingMinute, remainingDaily };
  }

  function reset() {
    minuteBuckets.clear();
    dayBuckets.clear();
  }

  return { check, reset, perMinute, dailyQuota };
}

let sharedLimiter = null;

/** One limiter shared by all four endpoints inside a warm process. */
export function getSharedRateLimiter(env = process.env) {
  if (!sharedLimiter) {
    sharedLimiter = createRateLimiter({
      perMinute: positiveInt(env.AI_RATE_LIMIT_PER_MINUTE, DEFAULT_PER_MINUTE),
      dailyQuota: positiveInt(env.AI_DAILY_QUOTA, DEFAULT_DAILY_QUOTA),
    });
  }
  return sharedLimiter;
}

export function resetSharedRateLimiter() {
  sharedLimiter = null;
}
