// services/aiQuota.js
// Server-enforced daily limits for Pulse AI chat and Coach.
//
// WHY THIS EXISTS
// ---------------
// The older usage limiter (services/usageLimits.js) identifies people by the
// x-user-id / x-device-id headers the browser sends, so anyone can reset
// their count by changing a header. These limits never read those headers:
//
//   • Signed-in users are counted by the user id inside their VERIFIED
//     Supabase access token (lib/requestAuth.getAuthedUser).
//   • Signed-out guests are counted by the connecting IP address as Express
//     resolves it with `trust proxy` (req.ip), hashed before it is stored.
//     X-Forwarded-For values the browser adds itself are not trusted.
//
// Counts are kept in Supabase (table ai_daily_usage, function
// consume_ai_quota — see docs/sql/ai_daily_usage.sql). The database function
// checks and increments in one atomic statement, so parallel requests can't
// slip past the limit, and counts survive restarts and multiple instances.
// If the function isn't installed yet, an in-process counter is used and a
// warning is logged once: still enforced, but it resets on restart.
//
// The day rolls over at midnight UTC.

const crypto = require("crypto");

const FEATURES = ["pulse_ai", "coach"];

function intFromEnv(name, fallback) {
  const n = parseInt(process.env[name], 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

// Daily limits. Override with env vars without a code change.
function getLimits() {
  return {
    user: {
      pulse_ai: intFromEnv("PULSE_AI_DAILY_LIMIT", 30),
      coach: intFromEnv("COACH_DAILY_LIMIT", 5)
    },
    guest: {
      pulse_ai: intFromEnv("PULSE_AI_GUEST_DAILY_LIMIT", 5),
      coach: intFromEnv("COACH_GUEST_DAILY_LIMIT", 1)
    }
  };
}

// Which bucket a Pulse AI request counts against. Coach is the "coach"
// action on /api/pulse-ai (what the app sends) and the legacy /api/coach.
function featureForAction(action) {
  return String(action || "").toLowerCase() === "coach" ? "coach" : "pulse_ai";
}

function utcDay(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

function hoursUntilReset(now = new Date()) {
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((midnight - now.getTime()) / 3600000));
}

function hashIp(ip) {
  const salt = process.env.AI_QUOTA_SALT || process.env.SUPABASE_URL || "creatorpulse";
  return crypto.createHash("sha256").update(salt + "|" + ip).digest("hex").slice(0, 32);
}

// The identity a request is counted under. Never reads x-user-id,
// x-device-id or any body field.
function subjectFor(req, verifiedUser) {
  if (verifiedUser && verifiedUser.id) return { subject: "user:" + verifiedUser.id, kind: "user" };
  const ip = (req && (req.ip || (req.socket && req.socket.remoteAddress))) || "unknown";
  return { subject: "ip:" + hashIp(String(ip)), kind: "guest" };
}

// ── In-process fallback ─────────────────────────────────────────────────────
const memoryCounts = new Map(); // key "subject|feature|day" -> count
let warnedFallback = false;

function consumeInMemory(subject, feature, limit, day) {
  const key = subject + "|" + feature + "|" + day;
  const used = memoryCounts.get(key) || 0;
  if (used >= limit) return { allowed: false, used };
  memoryCounts.set(key, used + 1);
  if (memoryCounts.size > 20000) {
    // Drop entries from previous days.
    for (const k of memoryCounts.keys()) if (!k.endsWith("|" + day)) memoryCounts.delete(k);
  }
  return { allowed: true, used: used + 1 };
}

function isMissingFunction(error) {
  const msg = String((error && (error.message || error.code)) || "").toLowerCase();
  return (error && (error.code === "PGRST202" || error.code === "42883" || error.code === "42P01")) ||
    msg.includes("could not find the function") || msg.includes("does not exist");
}

// Atomically checks and counts one request. Returns
// { allowed, used, limit, remaining, feature, kind, resetHours }.
async function consume({ supabase, req, user, feature, now = new Date() }) {
  if (!FEATURES.includes(feature)) throw new Error("Unknown AI quota feature: " + feature);
  const { subject, kind } = subjectFor(req, user);
  const limit = getLimits()[kind][feature];
  const day = utcDay(now);
  let result = null;

  if (supabase && typeof supabase.rpc === "function") {
    try {
      const { data, error } = await supabase.rpc("consume_ai_quota", {
        p_subject: subject, p_feature: feature, p_limit: limit
      });
      if (error) {
        if (!isMissingFunction(error)) throw error;
        if (!warnedFallback) {
          warnedFallback = true;
          console.warn("[aiQuota] consume_ai_quota not installed — run docs/sql/ai_daily_usage.sql. Using in-process counts (reset on restart).");
        }
      } else {
        const row = Array.isArray(data) ? data[0] : data;
        if (row && typeof row.allowed === "boolean") result = { allowed: row.allowed, used: Number(row.used) || 0 };
      }
    } catch (e) {
      console.error("[aiQuota] quota check failed, using in-process counts:", e.message || e);
    }
  }
  if (!result) result = consumeInMemory(subject, feature, limit, day);

  return {
    allowed: result.allowed,
    used: Math.min(result.used, limit),
    limit,
    remaining: Math.max(0, limit - result.used),
    feature,
    kind,
    resetHours: hoursUntilReset(now)
  };
}

function limitReachedBody(q) {
  const label = q.feature === "coach" ? "Coach" : "Pulse AI";
  const signIn = q.kind === "guest" ? " Sign in to get more." : "";
  return {
    error: "DAILY_LIMIT_REACHED",
    limitType: q.feature,
    limit: q.limit,
    used: q.used,
    resetHours: q.resetHours,
    message: `You've used all ${q.limit} ${label} request${q.limit === 1 ? "" : "s"} for today. Your limit resets in about ${q.resetHours} hour${q.resetHours === 1 ? "" : "s"}.${signIn}`
  };
}

function setQuotaHeaders(res, q) {
  if (!res || typeof res.setHeader !== "function") return;
  res.setHeader("X-AI-Limit", String(q.limit));
  res.setHeader("X-AI-Remaining", String(q.remaining));
  res.setHeader("X-AI-Reset-Hours", String(q.resetHours));
}

// What the app may show ("3 of 5 left today").
function publicUsage(q) {
  return { feature: q.feature, limit: q.limit, remaining: q.remaining, resetHours: q.resetHours };
}

function _resetForTests() { memoryCounts.clear(); warnedFallback = false; }

module.exports = {
  FEATURES, getLimits, featureForAction, subjectFor, consume,
  limitReachedBody, setQuotaHeaders, publicUsage, hoursUntilReset, utcDay, _resetForTests
};
