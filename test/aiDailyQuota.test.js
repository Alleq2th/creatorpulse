// Daily Pulse AI / Coach limits: enforced on the server, keyed to the
// verified account (or connecting IP), never to browser-sent headers.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const SERVER = fs.readFileSync(path.join(__dirname, "../server.js"), "utf8");
const QUOTA_SRC = fs.readFileSync(path.join(__dirname, "../services/aiQuota.js"), "utf8");
const SQL = fs.readFileSync(path.join(__dirname, "../docs/sql/ai_daily_usage.sql"), "utf8");
const PLUS_INDEX = fs.readFileSync(path.join(__dirname, "../public/plus-ai/index.js"), "utf8");
const aiQuota = require("../services/aiQuota");

const fakeReq = (headers = {}, ip = "203.0.113.7") => ({ headers, ip, body: {} });

test.beforeEach(() => aiQuota._resetForTests());

test("signed-in users are counted by verified user id", () => {
  const s = aiQuota.subjectFor(fakeReq(), { id: "u-123" });
  assert.deepEqual(s, { subject: "user:u-123", kind: "user" });
});

test("spoofed x-user-id / x-device-id / x-forwarded-for headers don't change the identity", () => {
  const plain = aiQuota.subjectFor(fakeReq(), null);
  const spoofed = aiQuota.subjectFor(fakeReq({
    "x-user-id": "someone-else", "x-device-id": "fresh-device", "x-forwarded-for": "1.2.3.4"
  }), null);
  assert.equal(spoofed.subject, plain.subject);
  assert.equal(plain.kind, "guest");
  assert.ok(!plain.subject.includes("203.0.113.7"), "guest IPs are hashed, not stored raw");
  assert.doesNotMatch(QUOTA_SRC, /headers\[["']x-(user|device)-id["']\]/);
});

test("in-process fallback blocks after the daily limit, even with new headers", async () => {
  const limit = aiQuota.getLimits().user.coach;
  const user = { id: "u-coach" };
  for (let i = 0; i < limit; i++) {
    const q = await aiQuota.consume({ supabase: null, req: fakeReq({ "x-device-id": "d" + i }), user, feature: "coach" });
    assert.equal(q.allowed, true);
  }
  const blocked = await aiQuota.consume({ supabase: null, req: fakeReq({ "x-device-id": "new" }), user, feature: "coach" });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.remaining, 0);
  // A different feature has its own bucket.
  const chat = await aiQuota.consume({ supabase: null, req: fakeReq(), user, feature: "pulse_ai" });
  assert.equal(chat.allowed, true);
});

test("counts reset on the next UTC day", async () => {
  const user = { id: "u-day" };
  const day1 = new Date("2026-12-04T23:00:00Z");
  const day2 = new Date("2026-12-05T00:01:00Z");
  const limit = aiQuota.getLimits().user.coach;
  for (let i = 0; i < limit; i++) await aiQuota.consume({ supabase: null, req: fakeReq(), user, feature: "coach", now: day1 });
  assert.equal((await aiQuota.consume({ supabase: null, req: fakeReq(), user, feature: "coach", now: day1 })).allowed, false);
  assert.equal((await aiQuota.consume({ supabase: null, req: fakeReq(), user, feature: "coach", now: day2 })).allowed, true);
});

test("guests get the smaller guest limit", async () => {
  const limit = aiQuota.getLimits().guest.pulse_ai;
  let last;
  for (let i = 0; i <= limit; i++) last = await aiQuota.consume({ supabase: null, req: fakeReq(), user: null, feature: "pulse_ai" });
  assert.equal(last.allowed, false);
  assert.equal(last.kind, "guest");
  assert.match(aiQuota.limitReachedBody(last).message, /Sign in/);
});

test("uses the atomic database function when it's installed", async () => {
  const calls = [];
  const supabase = { rpc: async (name, args) => { calls.push({ name, args }); return { data: [{ allowed: false, used: 30 }], error: null }; } };
  const q = await aiQuota.consume({ supabase, req: fakeReq(), user: { id: "u-db" }, feature: "pulse_ai" });
  assert.equal(calls[0].name, "consume_ai_quota");
  assert.deepEqual(calls[0].args, { p_subject: "user:u-db", p_feature: "pulse_ai", p_limit: aiQuota.getLimits().user.pulse_ai });
  assert.equal(q.allowed, false);
});

test("falls back to in-process counts when the function is missing", async () => {
  const supabase = { rpc: async () => ({ data: null, error: { code: "PGRST202", message: "Could not find the function" } }) };
  const q = await aiQuota.consume({ supabase, req: fakeReq(), user: { id: "u-nofn" }, feature: "coach" });
  assert.equal(q.allowed, true);
  assert.equal(q.used, 1);
});

test("Coach action maps to the coach bucket, everything else to pulse_ai", () => {
  assert.equal(aiQuota.featureForAction("coach"), "coach");
  assert.equal(aiQuota.featureForAction("chat"), "pulse_ai");
  assert.equal(aiQuota.featureForAction(undefined), "pulse_ai");
});

test("Pulse AI handler checks the quota before any AI work and returns 429", () => {
  const start = SERVER.indexOf("async function handlePulseAi");
  const body = SERVER.slice(start, SERVER.indexOf("\n}\n", start));
  const quotaAt = body.indexOf("aiQuota.consume(");
  assert.ok(quotaAt > -1);
  assert.ok(quotaAt > body.indexOf("getAuthedUser(supabase, req)"), "quota uses the verified user");
  assert.ok(quotaAt < body.indexOf("fetchLivePulseData"), "quota runs before live data / model calls");
  assert.match(body, /status\(429\)/);
});

test("/api/coach goes through the same limited handler and keeps the body token", () => {
  const start = SERVER.indexOf('app.post("/api/coach"');
  const body = SERVER.slice(start, SERVER.indexOf("\n});", start));
  assert.match(body, /handlePulseAi\(req, res\)/);
  assert.match(body, /token,/);
});

test("SQL migration is atomic, UTC-dated and server-only", () => {
  assert.match(SQL, /count < p_limit/);
  assert.match(SQL, /now\(\) at time zone 'utc'/);
  assert.match(SQL, /enable row level security/);
  assert.match(SQL, /revoke all on function public\.consume_ai_quota[^;]*anon, authenticated/);
});

test("the app shows the daily-limit message instead of a generic error", () => {
  assert.match(PLUS_INDEX, /DAILY_LIMIT_REACHED/);
  assert.match(PLUS_INDEX, /err\.status === 429/);
});
