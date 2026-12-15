// 30-Day Creator Beta Programme: application -> admin approval -> invitation
// code -> registration -> activation, run end to end over HTTP against an
// in-memory Supabase stand-in, plus the rules each step enforces.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const { createFakeSupabase } = require("./helpers/fakeSupabase");
const createBetaRouter = require("../routes/beta");
const beta = require("../services/betaProgramme");

const DAY = 24 * 60 * 60 * 1000;
const ADMIN_KEY = "test-admin-key-0123456789";

const APPLICATION = {
  fullName: "Ada Lovelace",
  email: "Ada@Example.com",
  country: "United Kingdom",
  tiktokUsername: "@ada.makes",
  otherSocial: "Instagram @ada",
  niche: "Technology",
  contentType: "Short-form video",
  postingFrequency: "Daily",
  motivation: "I post daily tech explainers and want faster scripting and better hooks.",
};

async function startApp({ env, clock } = {}) {
  const db = createFakeSupabase();
  const t = { now: Date.parse("2026-12-14T12:00:00Z") };
  const app = express();
  app.use(express.json());
  app.use("/api", createBetaRouter({
    getDb: () => db,
    getAuthDb: () => db,
    now: () => (clock ? clock() : t.now),
    env: env || { ADMIN_KEY, ADMIN_EMAILS: "boss@creatorpulse.app" },
    applyLimit: 1000,
    codeLimit: 1000,
  }));
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function call(method, p, body, headers) {
    const res = await fetch(base + p, { method, headers: { "Content-Type": "application/json", ...(headers || {}) }, body: body ? JSON.stringify(body) : undefined });
    let data = {};
    try { data = await res.json(); } catch (_) {}
    return { status: res.status, data };
  }
  const admin = { "x-admin-key": ADMIN_KEY };
  return { db, t, call, admin, close: () => new Promise((r) => server.close(r)) };
}

test("full flow: apply -> approve -> code -> register -> activate", async () => {
  const h = await startApp();
  try {
    // 1. Apply
    const applied = await h.call("POST", "/api/beta/apply", APPLICATION);
    assert.equal(applied.status, 201, JSON.stringify(applied.data));
    assert.equal(applied.data.application.status, "pending");
    const row = h.db._tables.beta_applications[0];
    assert.equal(row.email, "ada@example.com", "email is stored lower-case");
    assert.equal(row.tiktok_username, "ada.makes", "leading @ is dropped");
    assert.equal(row.user_id, undefined, "no account yet");

    // 2. Admin sees it and approves; a code comes back once
    const list = await h.call("GET", "/api/admin/beta/applications?status=pending", null, h.admin);
    assert.equal(list.status, 200);
    assert.equal(list.data.applications.length, 1);
    assert.equal(list.data.counts.pending, 1);
    assert.equal(list.data.applications[0].invite_code_hash, undefined, "hash never leaves the server");
    const id = list.data.applications[0].id;

    const note = await h.call("POST", `/api/admin/beta/applications/${id}/notes`, { text: "Strong tech niche, approve." }, h.admin);
    assert.equal(note.status, 200);
    assert.equal(note.data.application.notes.length, 1);
    assert.equal(note.data.application.notes[0].by, "admin key");

    const approved = await h.call("POST", `/api/admin/beta/applications/${id}/status`, { status: "approved" }, h.admin);
    assert.equal(approved.status, 200, JSON.stringify(approved.data));
    const code = approved.data.inviteCode;
    assert.match(code, /^CPB-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.equal(approved.data.application.status, "approved");
    assert.equal(approved.data.application.invite_code_hint, code.slice(-4));
    assert.notEqual(h.db._tables.beta_applications[0].invite_code_hash, code, "only a hash is stored");

    // 3. Creator validates the code (typed sloppily)
    const typed = code.toLowerCase().replace(/-/g, " ");
    const valid = await h.call("POST", "/api/beta/invite/validate", { code: typed });
    assert.equal(valid.status, 200, JSON.stringify(valid.data));
    assert.equal(valid.data.email, "ada@example.com");
    assert.equal(valid.data.fullName, "Ada Lovelace");

    // 4. Register: account created for the application's email and linked
    const reg = await h.call("POST", "/api/beta/register", { code, password: "correct horse", name: "Ada L.", email: "attacker@evil.test" });
    assert.equal(reg.status, 201, JSON.stringify(reg.data));
    assert.ok(reg.data.token, "comes back signed in");
    assert.equal(reg.data.user.email, "ada@example.com", "email comes from the application, not the request");
    assert.equal(reg.data.user.name, "Ada L.");
    assert.equal(reg.data.beta.status, "registered");
    assert.equal(reg.data.beta.activatedAt, null, "30 days have NOT started at registration");
    const stored = h.db._tables.beta_applications[0];
    assert.equal(stored.status, "registered");
    assert.ok(stored.user_id);
    assert.equal(stored.invite_code_hash, null, "code is single use");
    assert.equal(h.db._users.get(stored.user_id).email, "ada@example.com");
    assert.equal(h.db._users.size, 1, "one auth user, no duplicate user table");

    // Code can't be reused
    const again = await h.call("POST", "/api/beta/register", { code, password: "another pass" });
    assert.equal(again.status, 404);

    const auth = { Authorization: `Bearer ${reg.data.token}` };
    const me1 = await h.call("GET", "/api/beta/me", null, auth);
    assert.equal(me1.data.beta.status, "registered");
    assert.equal(me1.data.beta.remainingDays, 30);

    // 5. Activate a few days later: the 30 days start now
    h.t.now += 3 * DAY;
    const activateAt = h.t.now;
    const act = await h.call("POST", "/api/beta/activate", null, auth);
    assert.equal(act.status, 200, JSON.stringify(act.data));
    assert.equal(act.data.beta.status, "active");
    assert.equal(act.data.beta.betaStatus, "active");
    assert.equal(Date.parse(act.data.beta.activatedAt), activateAt);
    assert.equal(Date.parse(act.data.beta.expiresAt), activateAt + 30 * DAY);
    assert.equal(act.data.beta.remainingDays, 30);

    // Activating twice changes nothing
    h.t.now += DAY;
    const act2 = await h.call("POST", "/api/beta/activate", null, auth);
    assert.equal(Date.parse(act2.data.beta.activatedAt), activateAt);

    // Remaining days count down, then it expires
    h.t.now = activateAt + 10 * DAY + 1000;
    assert.equal((await h.call("GET", "/api/beta/me", null, auth)).data.beta.remainingDays, 20);
    h.t.now = activateAt + 30 * DAY + 1;
    const ended = (await h.call("GET", "/api/beta/me", null, auth)).data.beta;
    assert.equal(ended.betaStatus, "expired");
    assert.equal(ended.remainingDays, 0);

    // Admin sees the final state: the programme was closed automatically as
    // expired (no testing days completed), and nothing was deleted.
    const after = await h.call("GET", `/api/admin/beta/applications/${id}`, null, h.admin);
    assert.equal(after.data.application.status, "expired");
    assert.ok(after.data.application.completed_at);
    assert.ok(after.data.application.user_id, "account link kept");
    assert.equal(after.data.application.beta.betaStatus, "expired");
    assert.deepEqual(after.data.application.allowedTransitions, [], "past review, can't be flipped back");
  } finally { await h.close(); }
});

test("application validation, niche list and duplicates", async () => {
  const h = await startApp();
  try {
    const bad = await h.call("POST", "/api/beta/apply", { ...APPLICATION, email: "nope", niche: "Cooking", motivation: "short" });
    assert.equal(bad.status, 400);
    assert.ok(bad.data.fields.email && bad.data.fields.niche && bad.data.fields.motivation);

    const other = await h.call("POST", "/api/beta/apply", { ...APPLICATION, niche: "Other" });
    assert.equal(other.status, 400);
    assert.ok(other.data.fields.nicheOther, "Other needs a description");

    assert.equal((await h.call("POST", "/api/beta/apply", APPLICATION)).status, 201);
    const dup = await h.call("POST", "/api/beta/apply", { ...APPLICATION, email: "ADA@example.com" });
    assert.equal(dup.status, 409, "one open application per email");

    const optional = await h.call("POST", "/api/beta/apply", { ...APPLICATION, email: "b@example.com", otherSocial: "" });
    assert.equal(optional.status, 201, "other social is optional");

    const opts = await h.call("GET", "/api/beta/options");
    assert.deepEqual(opts.data.niches, ["News", "Sports", "Finance", "Business", "Technology", "AI", "Education", "Health", "Entertainment", "Politics", "Science", "Gaming", "History", "Other"]);

    // Honeypot: silently accepted, nothing stored
    const before = h.db._tables.beta_applications.length;
    const bot = await h.call("POST", "/api/beta/apply", { ...APPLICATION, email: "bot@example.com", website: "http://spam" });
    assert.equal(bot.status, 200);
    assert.equal(h.db._tables.beta_applications.length, before);
  } finally { await h.close(); }
});

test("admin endpoints are protected", async () => {
  const h = await startApp();
  try {
    assert.equal((await h.call("GET", "/api/admin/beta/applications")).status, 401);
    assert.equal((await h.call("GET", "/api/admin/beta/applications", null, { "x-admin-key": "wrong" })).status, 401);
    assert.equal((await h.call("GET", "/api/admin/beta/applications?key=" + ADMIN_KEY)).status, 401, "key in the URL is not accepted");

    // A signed-in regular user is not an admin
    h.db._addUser("someone@example.com", "pw123456");
    const { data } = await h.db.auth.signInWithPassword({ email: "someone@example.com", password: "pw123456" });
    assert.equal((await h.call("GET", "/api/admin/beta/applications", null, { Authorization: `Bearer ${data.session.access_token}` })).status, 401);

    // A signed-in user listed in ADMIN_EMAILS is
    h.db._addUser("boss@creatorpulse.app", "pw123456");
    const boss = await h.db.auth.signInWithPassword({ email: "boss@creatorpulse.app", password: "pw123456" });
    const ok = await h.call("GET", "/api/admin/beta/session", null, { Authorization: `Bearer ${boss.data.session.access_token}` });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.admin, "boss@creatorpulse.app");
  } finally { await h.close(); }
  const off = await startApp({ env: {} });
  try {
    assert.equal((await off.call("GET", "/api/admin/beta/applications", null, { "x-admin-key": "" })).status, 503, "no admin configured -> closed, not open");
  } finally { await off.close(); }
});

test("rejecting, reopening and regenerating codes", async () => {
  const h = await startApp();
  try {
    await h.call("POST", "/api/beta/apply", APPLICATION);
    const id = h.db._tables.beta_applications[0].id;

    const rej = await h.call("POST", `/api/admin/beta/applications/${id}/status`, { status: "rejected" }, h.admin);
    assert.equal(rej.data.application.status, "rejected");
    assert.equal(rej.data.inviteCode, null);
    // A rejected creator may apply again
    assert.equal((await h.call("POST", "/api/beta/apply", APPLICATION)).status, 201);
    // ...but the old one can't be reopened while the new one is open
    const reopen = await h.call("POST", `/api/admin/beta/applications/${id}/status`, { status: "pending" }, h.admin);
    assert.equal(reopen.status, 409);

    const id2 = h.db._tables.beta_applications[1].id;
    const a = await h.call("POST", `/api/admin/beta/applications/${id2}/status`, { status: "approved" }, h.admin);
    const first = a.data.inviteCode;
    const regen = await h.call("POST", `/api/admin/beta/applications/${id2}/invite`, null, h.admin);
    assert.notEqual(regen.data.inviteCode, first);
    assert.equal((await h.call("POST", "/api/beta/invite/validate", { code: first })).status, 404, "old code stops working");
    assert.equal((await h.call("POST", "/api/beta/invite/validate", { code: regen.data.inviteCode })).status, 200);

    // Withdrawing approval kills the code
    await h.call("POST", `/api/admin/beta/applications/${id2}/status`, { status: "rejected" }, h.admin);
    assert.equal((await h.call("POST", "/api/beta/invite/validate", { code: regen.data.inviteCode })).status, 404);

    // Can't jump straight to registered/active, or issue codes for pending
    assert.equal((await h.call("POST", `/api/admin/beta/applications/${id2}/status`, { status: "active" }, h.admin)).status, 409);
    await h.call("POST", `/api/admin/beta/applications/${id2}/status`, { status: "pending" }, h.admin);
    assert.equal((await h.call("POST", `/api/admin/beta/applications/${id2}/invite`, null, h.admin)).status, 409);
    assert.equal((await h.call("GET", "/api/admin/beta/applications/not-a-uuid", null, h.admin)).status, 404);
  } finally { await h.close(); }
});

test("invitation codes expire and are checked before anything is created", async () => {
  const h = await startApp();
  try {
    await h.call("POST", "/api/beta/apply", APPLICATION);
    const id = h.db._tables.beta_applications[0].id;
    const { data } = await h.call("POST", `/api/admin/beta/applications/${id}/status`, { status: "approved" }, h.admin);
    assert.equal((await h.call("POST", "/api/beta/invite/validate", { code: "hello" })).status, 400);
    assert.equal((await h.call("POST", "/api/beta/invite/validate", { code: "CPB-AAAA-AAAA-AAAA" })).status, 404);
    assert.equal((await h.call("POST", "/api/beta/register", { code: data.inviteCode, password: "short" })).status, 400);
    assert.equal(h.db._users.size, 0, "weak password -> no account created");
    h.t.now += (beta.INVITE_VALID_DAYS * DAY) + 1;
    const expired = await h.call("POST", "/api/beta/register", { code: data.inviteCode, password: "long enough pw" });
    assert.equal(expired.status, 410);
    assert.equal(h.db._users.size, 0);
  } finally { await h.close(); }
});

test("an existing regular account can join with its own password, not someone else's", async () => {
  const h = await startApp();
  try {
    h.db._addUser("ada@example.com", "my-old-password", { name: "Ada", niches: ["Tech"] });
    await h.call("POST", "/api/beta/apply", APPLICATION);
    const id = h.db._tables.beta_applications[0].id;
    const { data } = await h.call("POST", `/api/admin/beta/applications/${id}/status`, { status: "approved" }, h.admin);

    const wrong = await h.call("POST", "/api/beta/register", { code: data.inviteCode, password: "guessing-123" });
    assert.equal(wrong.status, 409);
    assert.equal(wrong.data.code, "ACCOUNT_EXISTS");
    assert.equal(h.db._tables.beta_applications[0].status, "approved", "nothing linked");

    const right = await h.call("POST", "/api/beta/register", { code: data.inviteCode, password: "my-old-password" });
    assert.equal(right.status, 201, JSON.stringify(right.data));
    assert.deepEqual(right.data.user.niches, ["Tech"], "their existing profile is kept");
    assert.equal(h.db._users.size, 1, "no second account");
  } finally { await h.close(); }
});

test("two registrations racing for one code: only one wins, the loser's account is removed", async () => {
  const db = createFakeSupabase();
  const svc = beta.createBetaService({ db, authDb: db });
  await svc.submitApplication(APPLICATION);
  const id = db._tables.beta_applications[0].id;
  const { inviteCode } = await svc.setStatus(id, "approved", "t");
  // Simulate the other request winning between our check and our claim.
  const realFrom = db.from;
  let raced = false;
  db.from = (t) => {
    const b = realFrom(t);
    const realUpdate = b.update;
    b.update = (patch) => {
      if (patch.status === "registered" && !raced) {
        raced = true;
        db._tables.beta_applications[0].status = "registered";
        db._tables.beta_applications[0].user_id = "someone-else";
      }
      return realUpdate(patch);
    };
    return b;
  };
  await assert.rejects(svc.register({ code: inviteCode, password: "long enough pw" }), (e) => e.status === 409 && e.code === "CODE_USED");
  assert.equal(db._users.size, 0, "account created for the losing request is deleted");
});

test("unit: code format, normalising and hashing", () => {
  const seen = new Set();
  for (let i = 0; i < 500; i++) {
    const c = beta.generateInviteCode();
    assert.match(c, /^CPB-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}(-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}){2}$/);
    seen.add(c);
  }
  assert.equal(seen.size, 500);
  assert.equal(beta.normalizeInviteCode(" cpb abcd efgh jkmn "), "CPB-ABCD-EFGH-JKMN");
  assert.equal(beta.normalizeInviteCode("ABCDEFGHJKMN"), "CPB-ABCD-EFGH-JKMN");
  assert.equal(beta.normalizeInviteCode("CPB-ABCD-EFGH-JKM0"), null, "0 is not in the alphabet");
  assert.equal(beta.hashInviteCode("CPB-ABCD-EFGH-JKMN"), beta.hashInviteCode("CPB-ABCD-EFGH-JKMN"));
  assert.equal(beta.hashInviteCode("CPB-ABCD-EFGH-JKMN").length, 64);
});

test("unit: betaSummary counts whole days and reports expiry", () => {
  const act = Date.parse("2026-01-01T00:00:00Z");
  const row = { id: "x", status: "active", activated_at: new Date(act).toISOString(), expires_at: new Date(act + 30 * DAY).toISOString() };
  assert.equal(beta.betaSummary(row, act).remainingDays, 30);
  assert.equal(beta.betaSummary(row, act + 1).remainingDays, 30, "part of a day still counts");
  assert.equal(beta.betaSummary(row, act + 29 * DAY + 1).remainingDays, 1);
  assert.equal(beta.betaSummary(row, act + 30 * DAY).betaStatus, "expired");
  assert.equal(beta.betaSummary(null), null);
});

// ── Wiring and the welcome screen ────────────────────────────────────────────
const ROOT = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

test("server mounts the beta routes and page addresses", () => {
  const s = read("server.js");
  assert.match(s, /app\.use\("\/api", require\("\.\/routes\/beta"\)\(\)\)/);
  assert.match(s, /\/beta\/apply\.html/);
  assert.match(s, /\/beta\/register\.html/);
  assert.match(s, /\/beta\/admin\.html/);
});

test("welcome screen keeps the regular account flow and adds Apply for Demo Access", () => {
  const core = read("public/core.js");
  const start = core.indexOf("function renderAuth(){");
  const body = core.slice(start, core.indexOf("\nfunction renderOnboard", start));
  assert.match(body, /doLogin\(\)/);
  assert.match(body, /doSignup\(\)/);
  assert.match(body, /Create account/);
  assert.match(body, />Apply for Demo Access</);
  assert.match(body, /href="beta\/apply\.html"/);
  assert.match(body, /href="beta\/register\.html"/);
});

test("beta pages exist and the application form asks for every field", () => {
  const apply = read("public/beta/apply.js");
  for (const f of ["fullName", "email", "country", "tiktokUsername", "otherSocial", "niche", "contentType", "postingFrequency", "motivation"]) {
    assert.ok(apply.includes(f), `apply form has ${f}`);
  }
  for (const p of ["public/beta/apply.html", "public/beta/register.html", "public/beta/admin.html", "public/beta/beta.css"]) assert.ok(fs.existsSync(path.join(ROOT, p)), p);
  const admin = read("public/beta/admin.js");
  assert.match(admin, /sessionStorage/, "admin key kept for the tab only");
  assert.doesNotMatch(admin, /\?key=/, "admin key never in a URL");
});

test("migration: one table, RLS on, linked to auth.users", () => {
  const sql = read("docs/sql/beta_programme.sql");
  assert.match(sql, /create table if not exists public\.beta_applications/);
  assert.match(sql, /references auth\.users\(id\)/);
  assert.match(sql, /enable row level security/);
  assert.doesNotMatch(sql, /create table[^;]*public\.(beta_)?users/i, "no duplicate user table");
  for (const s of ["pending", "approved", "rejected", "registered", "active"]) assert.ok(sql.includes(`'${s}'`));
});
