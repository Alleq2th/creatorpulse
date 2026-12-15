// Beta admin workspace (Task 03): database-derived overview, creator
// management, feedback management with internal notes and recurring
// complaints, programme settings, invitation codes, extend / revoke,
// automatic completion or expiry that keeps every record, CSV reports, and
// server-side admin checks. Runs over HTTP against the in-memory Supabase.
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createFakeSupabase } = require("./helpers/fakeSupabase");
const createBetaRouter = require("../routes/beta");
const { createBetaTracker } = require("../lib/betaTracking");
const { normalizeKey, safeEqual } = require("../lib/adminAuth");

const DAY = 24 * 60 * 60 * 1000;
const ADMIN_KEY = "test-admin-key-0123456789";

async function start() {
  const db = createFakeSupabase();
  const t = { now: Date.parse("2026-12-14T09:00:00Z") };
  const now = () => t.now;
  const tracker = createBetaTracker({ getDb: () => db, now });
  const app = express();
  app.use(express.json({ limit: "12mb" }));
  const pending = [];
  app.use((req, _res, next) => { req.__betaTracked = (p) => pending.push(p); next(); });
  app.post("/api/generate", tracker.trackGeneration("Script"), (req, res) => res.json({ text: "Hook: three things nobody tells you" }));
  app.post("/api/generate-cards", tracker.trackGeneration("Graphics"), (req, res) => res.json({ images: ["data:image/png;base64,AAAA"] }));
  app.use("/api", createBetaRouter({ getDb: () => db, getAuthDb: () => db, now, env: { ADMIN_KEY }, applyLimit: 1000, codeLimit: 1000, feedbackLimit: 1000 }));
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function raw(method, p, body, headers) {
    return fetch(base + p, { method, headers: { "Content-Type": "application/json", ...(headers || {}) }, body: body ? JSON.stringify(body) : undefined });
  }
  async function call(method, p, body, headers) {
    const res = await raw(method, p, body, headers);
    let data = {}; try { data = await res.json(); } catch (_) {}
    return { status: res.status, data };
  }
  async function settle() { await new Promise((r) => setTimeout(r, 30)); await Promise.all(pending.splice(0)); await new Promise((r) => setTimeout(r, 5)); }
  const admin = { "x-admin-key": ADMIN_KEY };
  let n = 0;
  async function apply(over = {}) {
    n++;
    const body = { fullName: over.fullName || `Creator Number${n}`, email: `creator${n}@example.com`, country: "Nigeria", tiktokUsername: `creator.${n}`, niche: over.niche || "Sports", contentType: "Short-form video", postingFrequency: "Daily", motivation: "I post football breakdowns daily and want faster carousels." };
    const ap = await call("POST", "/api/beta/apply", body);
    assert.equal(ap.status, 201, JSON.stringify(ap.data));
    return db._tables.beta_applications.find((a) => a.email === body.email).id;
  }
  async function creator(over = {}) {
    const id = await apply(over);
    const ok = await call("POST", `/api/admin/beta/applications/${id}/status`, { status: "approved" }, admin);
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    const row = db._tables.beta_applications.find((a) => a.id === id);
    const reg = await call("POST", "/api/beta/join", { email: row.email, password: "goodpassword" });
    assert.equal(reg.status, 201, JSON.stringify(reg.data));
    const auth = { Authorization: `Bearer ${reg.data.token}` };
    // Joining starts the 30 days at once. A creator who signed up under the
    // old invitation-code flow but never started is "registered": recreate
    // that state when a test needs it.
    if (!(over.activate !== false)) Object.assign(row, { status: "registered", activated_at: null, expires_at: null, programme_days: null });
    await settle();
    return { id, auth };
  }
  async function generate(c) { await call("POST", "/api/generate", { prompt: "x" }, c.auth); await settle(); }
  async function feedback(c, over = {}) {
    const r = await call("POST", "/api/beta/feedback", { category: "bug", rating: 2, relatedFeature: over.relatedFeature || "Editing and export", description: over.description || "The carousel export is blank on my phone.", ...over }, c.auth);
    return r;
  }
  return { db, t, call, raw, admin, settle, apply, creator, generate, feedback, close: () => new Promise((r) => server.close(r)) };
}

test("admin data needs a verified admin; beta creators and strangers are refused", async () => {
  const h = await start();
  try {
    const c = await h.creator();
    const paths = ["/api/admin/beta/overview", "/api/admin/beta/creators", `/api/admin/beta/creators/${c.id}`, "/api/admin/beta/programme", "/api/admin/beta/feedback/insights", "/api/admin/beta/reports/participation"];
    for (const p of paths) {
      assert.equal((await h.call("GET", p)).status, 401, p + " without credentials");
      assert.equal((await h.call("GET", p, null, { "x-admin-key": "wrong" })).status, 401, p + " with a wrong key");
      const asCreator = await h.call("GET", p, null, c.auth);
      assert.ok([401, 403].includes(asCreator.status), p + " as a beta creator: " + asCreator.status);
    }
    for (const p of [`/api/admin/beta/applications/${c.id}/extend`, `/api/admin/beta/applications/${c.id}/revoke`, `/api/admin/beta/applications/${c.id}/remind`, "/api/admin/beta/programme"]) {
      const r = await h.call("POST", p, { days: 5 }, c.auth);
      assert.ok([401, 403].includes(r.status), p);
    }
    const ok = await h.raw("GET", "/api/admin/beta/overview", null, h.admin);
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get("cache-control") || "", /no-store/);
  } finally { await h.close(); }
});

test("admin key is matched after trimming spaces and quotes, otherwise exactly", () => {
  assert.equal(normalizeKey('  "abc-123" '), "abc-123");
  assert.equal(normalizeKey("`abc-123`"), "abc-123");
  assert.equal(normalizeKey("\u201cabc-123\u201d"), "abc-123");
  assert.ok(safeEqual(normalizeKey("abc-123 "), normalizeKey("abc-123")));
  assert.ok(!safeEqual(normalizeKey("abc-1234"), normalizeKey("abc-123")));
  assert.ok(!safeEqual(normalizeKey("ABC-123"), normalizeKey("abc-123")));
});

test("overview counts come from the database records", async () => {
  const h = await start();
  try {
    await h.apply({ niche: "Finance" }); // pending
    const approvedOnly = await h.apply();
    await h.call("POST", `/api/admin/beta/applications/${approvedOnly}/status`, { status: "approved" }, h.admin);
    await h.creator({ activate: false }); // registered, not started
    const a = await h.creator();
    await h.generate(a); await h.generate(a);
    assert.equal((await h.feedback(a)).status, 201);
    const r = await h.call("GET", "/api/admin/beta/overview", null, h.admin);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const s = r.data.stats;
    assert.equal(s.totalApplications, 4);
    assert.equal(s.pending, 1);
    assert.equal(s.approved, 3);
    assert.equal(s.awaitingSignup, 1);
    assert.equal(s.registered, 2);
    assert.equal(s.notActivated, 1);
    assert.equal(s.active, 1);
    assert.equal(s.completed, 0);
    assert.equal(s.expired, 0);
    assert.equal(s.totalGenerations, 2);
    assert.equal(s.generationsToday, 2);
    assert.equal(s.totalFeedback, 1);
    assert.equal(r.data.niches.find((x) => x.name === "Finance").count, 1);
    assert.equal(r.data.trend.length, 14);
    assert.equal(r.data.trend[13].generations, 2);
  } finally { await h.close(); }
});

test("creators: search, niche filter, profile with daily participation and history, inactive flag", async () => {
  const h = await start();
  try {
    const a = await h.creator({ fullName: "Ada Lovelace", niche: "Technology" });
    const b = await h.creator({ fullName: "Bola Tinubu", niche: "Sports" });
    await h.generate(a);
    let r = await h.call("GET", "/api/admin/beta/creators", null, h.admin);
    assert.equal(r.data.creators.length, 2);
    assert.deepEqual(r.data.niches, ["Sports", "Technology"]);
    r = await h.call("GET", "/api/admin/beta/creators?q=ada", null, h.admin);
    assert.deepEqual(r.data.creators.map((x) => x.name), ["Ada Lovelace"]);
    r = await h.call("GET", "/api/admin/beta/creators?niche=Sports", null, h.admin);
    assert.deepEqual(r.data.creators.map((x) => x.name), ["Bola Tinubu"]);

    h.t.now += 4 * DAY;
    r = await h.call("GET", "/api/admin/beta/creators?inactive=1", null, h.admin);
    assert.equal(r.data.creators.length, 2, "nobody active for 4 days");
    await h.generate(a);
    r = await h.call("GET", "/api/admin/beta/creators?inactive=1", null, h.admin);
    assert.deepEqual(r.data.creators.map((x) => x.name), ["Bola Tinubu"]);

    const p = await h.call("GET", `/api/admin/beta/creators/${a.id}`, null, h.admin);
    assert.equal(p.status, 200, JSON.stringify(p.data));
    assert.equal(p.data.creator.daysCompleted, 2);
    assert.equal(p.data.creator.currentDay, 5);
    assert.equal(p.data.daily.length, 30);
    assert.deepEqual(p.data.daily.slice(0, 5).map((d) => d.state), ["completed", "missed", "missed", "missed", "completed"]);
    assert.equal(p.data.daily[0].generations, 1);
    assert.equal(p.data.generations.length, 2);
    assert.equal(p.data.generations[0].tool, "Script");
    assert.equal(p.data.application.invite_code_hash, undefined, "code hash never leaves the server");
    assert.equal((await h.call("GET", `/api/admin/beta/creators/${b.id}`, null, h.admin)).data.creator.inactive, true);
  } finally { await h.close(); }
});

test("programme end: expired or completed automatically, beta-only access stops, nothing is deleted", async () => {
  const h = await start();
  try {
    const done = await h.creator({ fullName: "Done Creator" });
    const lazy = await h.creator({ fullName: "Lazy Creator" });
    for (let d = 0; d < 15; d++) { await h.generate(done); h.t.now += DAY; } // 15 of 30 = 50%
    assert.equal((await h.feedback(lazy)).status, 201);
    const before = { events: h.db._tables.beta_activity_events.length, fb: h.db._tables.beta_feedback.length };
    h.t.now += 16 * DAY; // past the 30-day window

    const list = await h.call("GET", "/api/admin/beta/creators", null, h.admin);
    const by = Object.fromEntries(list.data.creators.map((x) => [x.name, x]));
    assert.equal(by["Done Creator"].status, "completed");
    assert.equal(by["Lazy Creator"].status, "expired");
    assert.equal(h.db._tables.beta_activity_events.length, before.events, "activity kept");
    assert.equal(h.db._tables.beta_feedback.length, before.fb, "feedback kept");
    const ov = await h.call("GET", "/api/admin/beta/overview", null, h.admin);
    assert.equal(ov.data.stats.completed, 1);
    assert.equal(ov.data.stats.expired, 1);
    assert.equal(ov.data.stats.active, 0);

    // The creator can still read their dashboard and feedback history...
    const dsh = await h.call("GET", "/api/beta/dashboard", null, lazy.auth);
    assert.equal(dsh.status, 200, JSON.stringify(dsh.data));
    assert.equal(dsh.data.dashboard.programme.status, "ended");
    assert.equal(dsh.data.dashboard.programme.canSubmitFeedback, false);
    assert.equal((await h.call("GET", "/api/beta/feedback", null, lazy.auth)).data.feedback.length, 1);
    // ...but beta-only features are closed and nothing more is tracked.
    assert.equal((await h.feedback(lazy)).status, 403);
    assert.equal((await h.call("GET", "/api/beta/community", null, lazy.auth)).status, 403);
    const evs = h.db._tables.beta_activity_events.length;
    await h.generate(lazy);
    assert.equal(h.db._tables.beta_activity_events.length, evs);

    // Extending reopens it from today, keeping the history.
    const ext = await h.call("POST", `/api/admin/beta/applications/${lazy.id}/extend`, { days: 7 }, h.admin);
    assert.equal(ext.status, 200, JSON.stringify(ext.data));
    assert.equal(ext.data.application.status, "active");
    assert.equal(Date.parse(ext.data.application.expires_at), h.t.now + 7 * DAY);
    assert.equal((await h.feedback(lazy)).status, 201);
    assert.equal((await h.call("POST", `/api/admin/beta/applications/${lazy.id}/extend`, { days: 0 }, h.admin)).status, 400);
    assert.equal((await h.call("POST", `/api/admin/beta/applications/${lazy.id}/extend`, { days: 61 }, h.admin)).status, 400);
  } finally { await h.close(); }
});

test("revoke and restore beta access; registered-but-not-started creators can be extended only once started", async () => {
  const h = await start();
  try {
    const c = await h.creator();
    const rv = await h.call("POST", `/api/admin/beta/applications/${c.id}/revoke`, { reason: "Asked to leave" }, h.admin);
    assert.equal(rv.status, 200, JSON.stringify(rv.data));
    assert.equal(rv.data.application.status, "revoked");
    assert.equal((await h.feedback(c)).status, 403);
    assert.equal((await h.call("GET", "/api/beta/dashboard", null, c.auth)).status, 200, "account kept and readable");
    assert.equal((await h.call("GET", "/api/admin/beta/creators?status=revoked", null, h.admin)).data.creators.length, 1);
    const rs = await h.call("POST", `/api/admin/beta/applications/${c.id}/restore`, {}, h.admin);
    assert.equal(rs.status, 200, JSON.stringify(rs.data));
    assert.equal(rs.data.application.status, "active");
    assert.equal((await h.feedback(c)).status, 201);
    assert.equal((await h.call("POST", `/api/admin/beta/applications/${c.id}/restore`, {}, h.admin)).status, 409);

    const r = await h.creator({ activate: false });
    assert.equal((await h.call("POST", `/api/admin/beta/applications/${r.id}/extend`, { days: 5 }, h.admin)).status, 409);
  } finally { await h.close(); }
});

test("programme length is locked at 30 days; only the completion rule can change", async () => {
  const h = await start();
  try {
    let r = await h.call("GET", "/api/admin/beta/programme", null, h.admin);
    assert.equal(r.data.programme.programmeDays, 30);
    r = await h.call("POST", "/api/admin/beta/programme", { programmeDays: 45 }, h.admin);
    assert.equal(r.status, 400);
    assert.ok(r.data.fields.programmeDays, "length can't be changed");
    r = await h.call("POST", "/api/admin/beta/programme", { completionPercent: 500 }, h.admin);
    assert.equal(r.status, 400);
    assert.ok(r.data.fields.completionPercent);
    r = await h.call("POST", "/api/admin/beta/programme", { completionPercent: 60 }, h.admin);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.programme.completionPercent, 60);
    // An old saved length is ignored: everyone gets 30 days.
    h.db._tables.beta_settings = [...(h.db._tables.beta_settings || []), { key: "programme_days", value: "60" }];
    const c = await h.creator();
    const me = await h.call("GET", "/api/beta/dashboard", null, c.auth);
    assert.equal(me.data.dashboard.programme.betaDays, 30);
    const row = h.db._tables.beta_applications.find((a) => a.id === c.id);
    assert.equal(Date.parse(row.expires_at) - Date.parse(row.activated_at), 30 * DAY);
    assert.equal((await h.call("GET", "/api/admin/beta/codes", null, h.admin)).status, 404, "no invitation codes any more");
  } finally { await h.close(); }
});

test("reminders: email off gives a ready-made message; only active creators", async () => {
  const h = await start();
  try {
    const c = await h.creator({ fullName: "Quiet Creator" });
    const r = await h.call("POST", `/api/admin/beta/applications/${c.id}/remind`, {}, h.admin);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.sent, false);
    assert.equal(r.data.draft.to, h.db._tables.beta_applications.find((a) => a.id === c.id).email);
    assert.match(r.data.draft.body, /30 days left|days left/);
    const prof = await h.call("GET", `/api/admin/beta/creators/${c.id}`, null, h.admin);
    assert.equal(prof.data.application.canRemind, true);
    const pendingId = await h.apply();
    assert.equal((await h.call("POST", `/api/admin/beta/applications/${pendingId}/remind`, {}, h.admin)).status, 409, "can't remind someone who hasn't joined");
  } finally { await h.close(); }
});

test("end-of-beta question: opens in the last 3 days, validated, and shows up for the admin", async () => {
  const h = await start();
  try {
    const a = await h.creator({ fullName: "Ada Creator" });
    const b = await h.creator({ fullName: "Bayo Creator" });
    let d = (await h.call("GET", "/api/beta/dashboard", null, a.auth)).data.dashboard;
    assert.equal(d.survey.due, false);
    assert.equal((await h.call("POST", "/api/beta/survey", { wouldPay: "yes" }, a.auth)).status, 409, "not open yet");
    h.t.now += 27 * DAY + 60 * 1000; // 3 days left
    d = (await h.call("GET", "/api/beta/dashboard", null, a.auth)).data.dashboard;
    assert.equal(d.survey.due, true);
    assert.ok(Array.isArray(d.options && d.options.surveyPrices) || Array.isArray((await h.call("GET", "/api/beta/options")).data.surveyPrices));
    let r = await h.call("POST", "/api/beta/survey", { wouldPay: "perhaps" }, a.auth);
    assert.equal(r.status, 400);
    r = await h.call("POST", "/api/beta/survey", { wouldPay: "yes", price: "$5 to $10 a month", testimonial: "=cmd| saved me hours every week", testimonialOk: true }, a.auth);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.beta.survey.due, false);
    r = await h.call("POST", "/api/beta/survey", { wouldPay: "maybe" }, b.auth);
    assert.equal(r.status, 200, JSON.stringify(r.data));

    const ov = await h.call("GET", "/api/admin/beta/overview", null, h.admin);
    assert.equal(ov.data.survey.answered, 2);
    assert.equal(ov.data.survey.yes, 1);
    assert.equal(ov.data.survey.maybe, 1);
    assert.equal(ov.data.survey.quotes[0].shareable, true);
    const prof = await h.call("GET", `/api/admin/beta/creators/${a.id}`, null, h.admin);
    assert.equal(prof.data.application.survey_would_pay, "yes");
    const csv = await (await h.raw("GET", "/api/admin/beta/reports/survey", null, h.admin)).text();
    assert.match(csv, /Ada Creator/);
    assert.match(csv, /'=cmd/, "formula is neutralised");
  } finally { await h.close(); }
});

test("feedback management: filter by creator, internal notes stay private, recurring complaints", async () => {
  const h = await start();
  try {
    const a = await h.creator({ fullName: "Ada Creator" });
    const b = await h.creator({ fullName: "Bayo Creator" });
    assert.equal((await h.feedback(a, { description: "Carousel export comes out blank every time." })).status, 201);
    assert.equal((await h.feedback(b, { description: "My carousel export is blank on Android." })).status, 201);
    assert.equal((await h.feedback(b, { category: "feature_request", rating: 4, relatedFeature: "Studio (video)", description: "Please add a green screen in Studio." })).status, 201);

    let r = await h.call("GET", `/api/admin/beta/feedback?applicationId=${b.id}`, null, h.admin);
    assert.equal(r.data.feedback.length, 2);
    assert.ok(r.data.feedback.every((f) => f.applicationId === b.id));

    const fid = r.data.feedback[0].id;
    const note = await h.call("POST", `/api/admin/beta/feedback/${fid}/notes`, { text: "Same root cause as the PNG export bug." }, h.admin);
    assert.equal(note.status, 200, JSON.stringify(note.data));
    assert.equal(note.data.feedback.internalNotes.length, 1);
    const mine = await h.call("GET", "/api/beta/feedback", null, b.auth);
    assert.ok(!JSON.stringify(mine.data).includes("root cause"), "creators never see internal notes");
    assert.equal((await h.call("POST", `/api/admin/beta/feedback/${fid}/notes`, { text: "" }, h.admin)).status, 400);

    const ins = await h.call("GET", "/api/admin/beta/feedback/insights", null, h.admin);
    assert.equal(ins.status, 200);
    const top = ins.data.recurring[0];
    assert.equal(top.feature, "Editing and export");
    assert.equal(top.creators, 2);
    assert.ok(ins.data.themes.some((w) => w.word === "export" || w.word === "blank"));

    const res = await h.call("POST", `/api/admin/beta/feedback/${fid}`, { status: "resolved", response: "Fixed, thanks!" }, h.admin);
    assert.equal(res.status, 200);
    r = await h.call("GET", "/api/admin/beta/feedback?status=resolved", null, h.admin);
    assert.equal(r.data.feedback.length, 1);
  } finally { await h.close(); }
});

test("reports: seven CSV downloads built from the records, safe to open in spreadsheets", async () => {
  const h = await start();
  try {
    const a = await h.creator({ fullName: "Ada Creator" });
    await h.generate(a);
    assert.equal((await h.feedback(a, { description: "=HYPERLINK(\"http://evil\") click this please" })).status, 201);
    const list = await h.call("GET", "/api/admin/beta/reports", null, h.admin);
    assert.deepEqual(list.data.reports.map((x) => x.id), ["participation", "daily-activity", "generations", "feedback", "niches", "completion", "survey"]);
    for (const type of list.data.reports.map((x) => x.id)) {
      const res = await h.raw("GET", `/api/admin/beta/reports/${type}`, null, h.admin);
      assert.equal(res.status, 200, type);
      assert.match(res.headers.get("content-type"), /text\/csv/);
      assert.match(res.headers.get("content-disposition"), /attachment; filename="creatorpulse-beta-/);
      const csv = await res.text();
      assert.ok(csv.length > 0, type + " has a header");
      if (type !== "survey") assert.ok(csv.split("\n").length >= 2, type + " has rows");
      if (type === "participation") assert.match(csv, /Ada Creator/);
      if (type === "generations") assert.match(csv, /Script/);
      if (type === "feedback") { assert.ok(!/(^|,)"?=HYPERLINK/m.test(csv), "formula is neutralised"); assert.match(csv, /'=HYPERLINK/); }
    }
    assert.equal((await h.call("GET", "/api/admin/beta/reports/passwords", null, h.admin)).status, 404);
  } finally { await h.close(); }
});

test("database script matches the service: new statuses, columns, longer programmes, RLS kept", () => {
  const sql = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "docs", "sql", "beta_programme.sql"), "utf8");
  for (const s of ["completed", "expired", "revoked"]) assert.match(sql, new RegExp(`'${s}'`));
  for (const c of ["programme_days", "extended_days", "completed_at", "revoked_at", "revoked_by", "revoke_reason", "internal_notes", "last_reminder_at", "reminder_count", "survey_answered_at", "survey_would_pay", "survey_price", "survey_testimonial", "survey_testimonial_ok"]) assert.match(sql, new RegExp(`add column if not exists ${c}`));
  assert.match(sql, /day_number between 1 and 365/);
  assert.ok(!/\bdrop table\b/i.test(sql), "never drops tables");
  assert.ok(!/\bdelete from\b/i.test(sql), "never deletes data");
  for (const t of ["beta_applications", "beta_activity_events", "beta_daily_progress", "beta_feedback", "beta_settings"]) {
    assert.match(sql, new RegExp(`alter table public\\.${t}\\s+enable row level security`));
    assert.match(sql, new RegExp(`revoke all on public\\.${t}\\s+from anon, authenticated`));
  }
});

test("admin page has the workspace sections and keeps secrets out of the browser", () => {
  const fs = require("node:fs"), path = require("node:path");
  const js = fs.readFileSync(path.join(__dirname, "..", "public", "beta", "admin.js"), "utf8");
  for (const s of ["overview", "creators", "apps", "feedback", "programme", "community", "reports"]) assert.match(js, new RegExp(`\\["${s}",`));
  assert.ok(!/SUPABASE_SERVICE|service_role|ADMIN_KEY\s*=/.test(js));
  new Function(js); // parses
});
