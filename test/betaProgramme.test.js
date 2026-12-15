// 30-Day Creator Beta Programme: application -> admin approval -> join with
// the same email (30 days start) -> expiry, run end to end over HTTP against
// an in-memory Supabase stand-in, plus the rules each step enforces.
// There are no invitation codes.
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
    joinLimit: 1000,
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

test("full flow: apply -> approve -> join with email -> 30 days -> expiry", async () => {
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

    // Can't join before approval
    const early = await h.call("POST", "/api/beta/join", { email: "ada@example.com", password: "correct horse" });
    assert.equal(early.status, 409);
    assert.equal(early.data.code, "PENDING");
    assert.equal(h.db._users.size, 0, "no account created while pending");

    // 2. Admin reviews, adds a note and approves. No code is made.
    const list = await h.call("GET", "/api/admin/beta/applications?status=pending", null, h.admin);
    assert.equal(list.status, 200);
    assert.equal(list.data.applications.length, 1);
    assert.equal(list.data.counts.pending, 1);
    const id = list.data.applications[0].id;
    const note = await h.call("POST", `/api/admin/beta/applications/${id}/notes`, { text: "Strong tech niche, approve." }, h.admin);
    assert.equal(note.status, 200);
    assert.equal(note.data.application.notes[0].by, "admin key");
    const approved = await h.call("POST", `/api/admin/beta/applications/${id}/status`, { status: "approved" }, h.admin);
    assert.equal(approved.status, 200, JSON.stringify(approved.data));
    assert.equal(approved.data.application.status, "approved");
    assert.equal(approved.data.inviteCode, undefined, "no invitation code");
    assert.equal(approved.data.email.status, "not_configured");

    // Someone else's email can't join
    const stranger = await h.call("POST", "/api/beta/join", { email: "nobody@example.com", password: "correct horse" });
    assert.equal(stranger.status, 404);
    assert.equal(stranger.data.code, "NO_APPLICATION");
    // Weak password: nothing created
    assert.equal((await h.call("POST", "/api/beta/join", { email: "ada@example.com", password: "short" })).status, 400);
    assert.equal(h.db._users.size, 0);

    // 3. Join a few days later with the same email (typed with capitals):
    //    account created, linked, signed in, and the 30 days start now.
    h.t.now += 3 * DAY;
    const joinAt = h.t.now;
    const joined = await h.call("POST", "/api/beta/join", { email: " ADA@example.com ", password: "correct horse", name: "Ada L." });
    assert.equal(joined.status, 201, JSON.stringify(joined.data));
    assert.ok(joined.data.token, "comes back signed in");
    assert.equal(joined.data.user.email, "ada@example.com");
    assert.equal(joined.data.user.name, "Ada L.");
    assert.equal(joined.data.beta.status, "active");
    assert.equal(Date.parse(joined.data.beta.activatedAt), joinAt, "30 days start when they join, not when they applied");
    assert.equal(Date.parse(joined.data.beta.expiresAt), joinAt + 30 * DAY);
    assert.equal(joined.data.beta.remainingDays, 30);
    const stored = h.db._tables.beta_applications[0];
    assert.equal(stored.status, "active");
    assert.ok(stored.user_id);
    assert.equal(stored.programme_days, 30);
    assert.equal(h.db._users.get(stored.user_id).email, "ada@example.com");
    assert.equal(h.db._users.size, 1, "one auth user, no duplicate user table");

    // Joining again doesn't restart anything
    h.t.now += DAY;
    const again = await h.call("POST", "/api/beta/join", { email: "ada@example.com", password: "correct horse" });
    assert.equal(again.status, 409);
    assert.equal(again.data.code, "ALREADY_JOINED");
    assert.equal(Date.parse(h.db._tables.beta_applications[0].activated_at), joinAt);

    // The normal login works for the beta account
    const auth = { Authorization: `Bearer ${joined.data.token}` };
    h.t.now = joinAt + 10 * DAY + 1000;
    assert.equal((await h.call("GET", "/api/beta/me", null, auth)).data.beta.remainingDays, 20);
    h.t.now = joinAt + 30 * DAY + 1;
    const ended = (await h.call("GET", "/api/beta/me", null, auth)).data.beta;
    assert.equal(ended.betaStatus, "expired");
    assert.equal(ended.remainingDays, 0);
    assert.equal(ended.survey.due, true, "the end-of-beta question shows once it ends");

    // Admin sees the final state, nothing deleted.
    const after = await h.call("GET", `/api/admin/beta/applications/${id}`, null, h.admin);
    assert.equal(after.data.application.status, "expired");
    assert.ok(after.data.application.completed_at);
    assert.ok(after.data.application.user_id, "account link kept");
    assert.deepEqual(after.data.application.allowedTransitions, [], "past review, can't be flipped back");
  } finally { await h.close(); }
});

test("signing in normally with an approved email joins the beta automatically", async () => {
  const h = await startApp();
  try {
    // Ada already has a regular CreatorPulse account.
    h.db._addUser("ada@example.com", "regular-pass");
    await h.call("POST", "/api/beta/apply", APPLICATION);
    const id = h.db._tables.beta_applications[0].id;
    const { data } = await h.db.auth.signInWithPassword({ email: "ada@example.com", password: "regular-pass" });
    const auth = { Authorization: `Bearer ${data.session.access_token}` };
    // Not approved yet: nothing happens
    assert.equal((await h.call("GET", "/api/beta/me", null, auth)).data.beta, null);
    await h.call("POST", `/api/admin/beta/applications/${id}/status`, { status: "approved" }, h.admin);
    h.t.now += 2 * DAY;
    // The app checks beta status after every sign-in: that joins her.
    const me = await h.call("GET", "/api/beta/me", null, auth);
    assert.equal(me.data.beta.status, "active");
    assert.equal(Date.parse(me.data.beta.activatedAt), h.t.now);
    assert.equal(me.data.beta.betaDays, 30);
    assert.equal(h.db._users.size, 1, "her existing account is used");
    // A different signed-in account can't take her place
    h.db._addUser("other@example.com", "pw123456");
    const o = await h.db.auth.signInWithPassword({ email: "other@example.com", password: "pw123456" });
    assert.equal((await h.call("GET", "/api/beta/me", null, { Authorization: `Bearer ${o.data.session.access_token}` })).data.beta, null);
  } finally { await h.close(); }
});

test("with email confirmation on, joining waits until the email is confirmed", async () => {
  const h = await startApp();
  try {
    h.db.auth._confirmRequired = true;
    await h.call("POST", "/api/beta/apply", APPLICATION);
    const id = h.db._tables.beta_applications[0].id;
    await h.call("POST", `/api/admin/beta/applications/${id}/status`, { status: "approved" }, h.admin);
    const j = await h.call("POST", "/api/beta/join", { email: "ada@example.com", password: "correct horse" });
    assert.equal(j.status, 202, JSON.stringify(j.data));
    assert.equal(j.data.needsConfirmation, true);
    assert.equal(j.data.token, undefined, "not signed in yet");
    const row = h.db._tables.beta_applications[0];
    assert.equal(row.status, "approved", "nothing linked or started before the email is confirmed");
    assert.ok(!row.user_id);
    // They confirm and sign in: the beta starts then.
    h.t.now += DAY;
    h.db.auth._confirm("ada@example.com");
    const { data } = await h.db.auth.signInWithPassword({ email: "ada@example.com", password: "correct horse" });
    const me = await h.call("GET", "/api/beta/me", null, { Authorization: `Bearer ${data.session.access_token}` });
    assert.equal(me.data.beta.status, "active");
    assert.equal(Date.parse(me.data.beta.activatedAt), h.t.now);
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

test("rejecting and reopening; rejected or withdrawn creators can't join", async () => {
  const h = await startApp();
  try {
    await h.call("POST", "/api/beta/apply", APPLICATION);
    const id = h.db._tables.beta_applications[0].id;
    const rej = await h.call("POST", `/api/admin/beta/applications/${id}/status`, { status: "rejected" }, h.admin);
    assert.equal(rej.data.application.status, "rejected");
    const no = await h.call("POST", "/api/beta/join", { email: "ada@example.com", password: "correct horse" });
    assert.equal(no.status, 403);
    assert.equal(no.data.code, "REJECTED");
    assert.equal(h.db._users.size, 0);
    // A rejected creator may apply again
    assert.equal((await h.call("POST", "/api/beta/apply", APPLICATION)).status, 201);
    // ...but the old one can't be reopened while the new one is open
    assert.equal((await h.call("POST", `/api/admin/beta/applications/${id}/status`, { status: "pending" }, h.admin)).status, 409);

    const id2 = h.db._tables.beta_applications[1].id;
    await h.call("POST", `/api/admin/beta/applications/${id2}/status`, { status: "approved" }, h.admin);
    // Withdrawing approval stops them joining
    await h.call("POST", `/api/admin/beta/applications/${id2}/status`, { status: "rejected" }, h.admin);
    assert.equal((await h.call("POST", "/api/beta/join", { email: "ada@example.com", password: "correct horse" })).status, 403);
    // Can't jump straight to active
    assert.equal((await h.call("POST", `/api/admin/beta/applications/${id2}/status`, { status: "active" }, h.admin)).status, 409);
    assert.equal((await h.call("GET", "/api/admin/beta/applications/not-a-uuid", null, h.admin)).status, 404);
    // The invitation-code endpoints are gone
    assert.equal((await h.call("POST", "/api/beta/invite/validate", { code: "CPB-AAAA-AAAA-AAAA" })).status, 404);
    assert.equal((await h.call("POST", "/api/beta/register", { code: "CPB-AAAA-AAAA-AAAA", password: "long enough" })).status, 404);
  } finally { await h.close(); }
});

test("an existing regular account can join with its own password, not someone else's", async () => {
  const h = await startApp();
  try {
    h.db._addUser("ada@example.com", "my-old-password", { name: "Ada", niches: ["Tech"] });
    await h.call("POST", "/api/beta/apply", APPLICATION);
    const id = h.db._tables.beta_applications[0].id;
    await h.call("POST", `/api/admin/beta/applications/${id}/status`, { status: "approved" }, h.admin);

    const wrong = await h.call("POST", "/api/beta/join", { email: "ada@example.com", password: "guessing-123" });
    assert.equal(wrong.status, 409);
    assert.equal(wrong.data.code, "ACCOUNT_EXISTS");
    assert.equal(h.db._tables.beta_applications[0].status, "approved", "nothing linked");

    const right = await h.call("POST", "/api/beta/join", { email: "ada@example.com", password: "my-old-password" });
    assert.equal(right.status, 201, JSON.stringify(right.data));
    assert.deepEqual(right.data.user.niches, ["Tech"], "their existing profile is kept");
    assert.equal(right.data.beta.status, "active");
    assert.equal(h.db._users.size, 1, "no second account");
  } finally { await h.close(); }
});

test("two joins racing for one place: only one wins, the loser's new account is removed", async () => {
  const db = createFakeSupabase();
  const svc = beta.createBetaService({ db, authDb: db });
  await svc.submitApplication(APPLICATION);
  const id = db._tables.beta_applications[0].id;
  await svc.setStatus(id, "approved", "t");
  // Simulate the other request winning between our check and our claim.
  const realFrom = db.from;
  let raced = false;
  db.from = (t) => {
    const b = realFrom(t);
    const realUpdate = b.update;
    b.update = (patch) => {
      if (patch.status === "active" && patch.user_id && !raced) {
        raced = true;
        db._tables.beta_applications[0].status = "active";
        db._tables.beta_applications[0].user_id = "someone-else";
      }
      return realUpdate(patch);
    };
    return b;
  };
  await assert.rejects(svc.join({ email: "ada@example.com", password: "long enough pw" }), (e) => e.status === 409 && e.code === "ALREADY_JOINED");
  assert.equal(db._users.size, 0, "account created for the losing request is deleted");
});

test("the programme is always 30 days and the service has no invitation codes", () => {
  assert.equal(beta.BETA_DAYS, 30);
  for (const fn of ["generateInviteCode", "normalizeInviteCode", "hashInviteCode"]) assert.equal(beta[fn], undefined, fn);
  const svc = beta.createBetaService({ db: createFakeSupabase() });
  for (const fn of ["register", "validateInvite", "issueInvite", "listInvites", "cancelInvite"]) assert.equal(svc[fn], undefined, fn);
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
  assert.doesNotMatch(body, /invitation code/i, "no invitation codes on the welcome screen");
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
  assert.match(admin, /\/api\/auth\/login/, "admins can sign in with their normal email and password");
  for (const f of ["public/beta/apply.js", "public/beta/apply.html", "public/beta/register.js", "public/beta/register.html", "public/beta/admin.js"]) {
    assert.doesNotMatch(read(f), /invitation code|inviteCode|invite\/validate/i, f + " has no invitation-code flow");
  }
});

test("migration: one table, RLS on, linked to auth.users", () => {
  const sql = read("docs/sql/beta_programme.sql");
  assert.match(sql, /create table if not exists public\.beta_applications/);
  assert.match(sql, /references auth\.users\(id\)/);
  assert.match(sql, /enable row level security/);
  assert.doesNotMatch(sql, /create table[^;]*public\.(beta_)?users/i, "no duplicate user table");
  for (const s of ["pending", "approved", "rejected", "registered", "active"]) assert.ok(sql.includes(`'${s}'`));
});
