// Regression tests for: account export/reset authorisation, the image proxy's
// private-address guard, and per-user Pulse AI memory.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const SERVER = fs.readFileSync(path.join(__dirname, "../server.js"), "utf8");
const APP = fs.readFileSync(path.join(__dirname, "../public/app.js"), "utf8");
const PLUS_API = fs.readFileSync(path.join(__dirname, "../public/plus-ai/api.js"), "utf8");
const { getAuthedUser } = require("../lib/requestAuth");
const { assertPublicUrl, isPrivateIP } = require("../lib/safeImageFetch");
const { createPulseMemoryStore } = require("../services/pulseMemory");

function routeBody(name) {
  const start = SERVER.indexOf(`app.post("${name}"`);
  assert.ok(start > -1, `${name} must exist`);
  return SERVER.slice(start, SERVER.indexOf("\napp.", start + 10));
}

// ── 1. Account export / reset ────────────────────────────────────────────────
for (const route of ["/api/account/export", "/api/account/reset"]) {
  test(`${route} derives the user from the verified token, never the body`, () => {
    const body = routeBody(route);
    assert.match(body, /getAuthedUser\(supabase, req\)/);
    assert.match(body, /status\(401\)/);
    assert.doesNotMatch(body, /req\.body[^;]*userId/, "must not read userId from the request body");
  });
}

test("the browser sends the session token for export and reset", () => {
  assert.match(APP, /Authorization = "Bearer " \+ t/);
  assert.doesNotMatch(APP, /account\/(export|reset)[^\n]*userId: uid\(\)/);
});

test("getAuthedUser ignores requests without a token and returns the verified user", async () => {
  const calls = [];
  const fake = { auth: { getUser: async (t) => { calls.push(t); return t === "good" ? { data: { user: { id: "u1" } }, error: null } : { data: {}, error: { message: "bad" } }; } } };
  assert.equal(await getAuthedUser(fake, { headers: {}, body: { userId: "victim" } }), null);
  assert.equal(calls.length, 0, "no token means no lookup");
  assert.equal(await getAuthedUser(fake, { headers: { authorization: "Bearer bad" }, body: {} }), null);
  assert.deepEqual(await getAuthedUser(fake, { headers: { authorization: "Bearer good" }, body: { userId: "victim" } }), { id: "u1" });
  assert.deepEqual(await getAuthedUser(fake, { headers: {}, body: { token: "good" } }), { id: "u1" });
});

// ── 2. Image proxy ───────────────────────────────────────────────────────────
test("image proxy uses the guarded fetcher", () => {
  const start = SERVER.indexOf('app.get("/api/image-proxy"');
  const body = SERVER.slice(start, SERVER.indexOf("\napp.", start + 10));
  assert.match(body, /safeFetchImage\(url\)/);
  assert.doesNotMatch(body, /await fetch\(url/);
});

test("private, loopback, link-local and metadata addresses are refused", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1"]) {
    assert.equal(isPrivateIP(ip), true, ip);
  }
  for (const ip of ["8.8.8.8", "151.101.1.69", "2606:4700::1111"]) assert.equal(isPrivateIP(ip), false, ip);
});

test("non-http schemes, odd ports, credentials and internal hosts are refused", async () => {
  for (const url of ["file:///etc/passwd", "ftp://example.com/a.png", "http://127.0.0.1/a.png", "http://169.254.169.254/latest/meta-data/",
    "http://localhost/a.png", "http://example.com:8080/a.png", "http://user:pass@example.com/a.png", "http://[::1]/a.png", "not a url"]) {
    await assert.rejects(assertPublicUrl(url), (e) => e.status === 400 || e.status === 502, url);
  }
});

// ── 3. Per-user Pulse AI memory ──────────────────────────────────────────────
test("the shared memory file is gone and memory endpoints require sign-in", () => {
  assert.doesNotMatch(SERVER, /PULSE_MEMORY_FILE/);
  assert.doesNotMatch(SERVER, /getPulseAiMemory|savePulseAiMemory/);
  for (const m of ["get", "post", "delete"]) {
    const start = SERVER.indexOf(`app.${m}("/api/pulse-ai/memory"`);
    assert.ok(start > -1);
    assert.match(SERVER.slice(start, start + 300), /requirePulseUser\(req, res\)/);
  }
  assert.match(PLUS_API, /authHeaders\(/);
});

test("memory is isolated per user and the defaults are never mutated", async () => {
  const defaults = { likes: ["a"], dislikes: [], keyTopics: [], customRules: [], characterTraits: [] };
  const store = createPulseMemoryStore(null, defaults); // no DB: in-process per-user fallback
  const a = await store.get("user-a");
  a.likes.push("only for A");
  await store.save("user-a", a);
  assert.deepEqual((await store.get("user-a")).likes, ["a", "only for A"]);
  assert.deepEqual((await store.get("user-b")).likes, ["a"], "user B must not see user A's memory");
  assert.deepEqual(defaults.likes, ["a"], "defaults must not be mutated");
  await store.reset("user-a");
  assert.deepEqual((await store.get("user-a")).likes, ["a"]);
});

test("memory lists are de-duplicated, trimmed and capped", async () => {
  const store = createPulseMemoryStore(null, {});
  const many = Array.from({ length: 40 }, (_, i) => `rule ${i}`).concat(["rule 1", "x".repeat(500)]);
  const saved = await store.save("u", { customRules: many });
  assert.ok(saved.customRules.length <= 25);
  assert.ok(saved.customRules.every(r => r.length <= 240));
  assert.equal(new Set(saved.customRules.map(r => r.toLowerCase())).size, saved.customRules.length);
});

test("memory store uses the pulse_ai_memory table scoped to the user", async () => {
  const ops = [];
  const fake = { from: (t) => ({
    select: () => ({ eq: (c, v) => ({ maybeSingle: async () => { ops.push(["select", t, c, v]); return { data: null, error: null }; } }) }),
    upsert: async (row, o) => { ops.push(["upsert", t, row.user_id, o.onConflict]); return { error: null }; },
    delete: () => ({ eq: async (c, v) => { ops.push(["delete", t, c, v]); return { error: null }; } })
  }) };
  const store = createPulseMemoryStore(fake, { likes: [] });
  await store.get("u1"); await store.save("u1", { likes: ["x"] }); await store.reset("u1");
  assert.deepEqual(ops, [["select", "pulse_ai_memory", "user_id", "u1"], ["upsert", "pulse_ai_memory", "u1", "user_id"], ["delete", "pulse_ai_memory", "user_id", "u1"]]);
});
