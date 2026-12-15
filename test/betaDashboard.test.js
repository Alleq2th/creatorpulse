// 30-Day Beta dashboard: real activity tracking, daily completion (only a
// successful generation completes a day, never twice), the feedback centre
// with statuses and attachments, and the admin-configurable community link.
// Runs over HTTP against the in-memory Supabase stand-in.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const { createFakeSupabase } = require("./helpers/fakeSupabase");
const createBetaRouter = require("../routes/beta");
const { createBetaTracker, succeeded } = require("../lib/betaTracking");
const dash = require("../services/betaDashboard");

const DAY = 24 * 60 * 60 * 1000;
const ADMIN_KEY = "test-admin-key-0123456789";
const PNG = "data:image/png;base64," + Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").toString("base64");

async function start() {
  const db = createFakeSupabase();
  const t = { now: Date.parse("2026-12-14T09:00:00Z") };
  const now = () => t.now;
  const tracker = createBetaTracker({ getDb: () => db, now });
  const app = express();
  app.use(express.json({ limit: "12mb" }));
  // Stand-ins for the existing generation endpoints, behind the same tracker
  // server.js puts in front of the real ones.
  const pending = [];
  app.use((req, _res, next) => { req.__betaTracked = (p) => pending.push(p); next(); });
  app.post("/api/generate", tracker.trackGeneration("Script"), (req, res) => {
    if (req.body.fail) return res.status(500).json({ error: "Groq API error", text: "" });
    if (req.body.empty) return res.json({ text: "" });
    res.json({ text: "Hook: three things nobody tells you" });
  });
  app.post("/api/generate-cards", tracker.trackGeneration("Graphics"), (req, res) => res.json({ images: ["data:image/png;base64,AAAA"] }));
  app.post("/api/auth/login", async (req, res) => {
    const { data } = await db.auth.signInWithPassword(req.body);
    if (!data.session) return res.status(400).json({ error: "bad" });
    tracker.recordLogin(data.user.id).then((r) => pending.push(Promise.resolve(r)));
    res.json({ token: data.session.access_token });
  });
  app.use("/api", createBetaRouter({ getDb: () => db, getAuthDb: () => db, now, env: { ADMIN_KEY }, applyLimit: 1000, codeLimit: 1000, feedbackLimit: 1000 }));
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function call(method, p, body, headers) {
    const res = await fetch(base + p, { method, headers: { "Content-Type": "application/json", ...(headers || {}) }, body: body ? JSON.stringify(body) : undefined });
    let data = {}; try { data = await res.json(); } catch (_) {}
    return { status: res.status, data };
  }
  async function settle() { await new Promise((r) => setTimeout(r, 30)); await Promise.all(pending.splice(0)); await new Promise((r) => setTimeout(r, 5)); }
  const admin = { "x-admin-key": ADMIN_KEY };

  // An approved, registered beta creator.
  async function creator({ activate = true } = {}) {
    const ap = await call("POST", "/api/beta/apply", { fullName: "Tobi Adeyemi", email: "tobi@example.com", country: "Nigeria", tiktokUsername: "tobi.sports", niche: "Sports", contentType: "Short-form video", postingFrequency: "Daily", motivation: "I post football breakdowns daily and want faster carousels." });
    assert.equal(ap.status, 201);
    const id = db._tables.beta_applications[0].id;
    const ok = await call("POST", `/api/admin/beta/applications/${id}/status`, { status: "approved" }, admin);
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    const row = db._tables.beta_applications.find((a) => a.id === id);
    const reg = await call("POST", "/api/beta/join", { email: row.email, password: "goodpassword" });
    assert.equal(reg.status, 201, JSON.stringify(reg.data));
    const auth = { Authorization: `Bearer ${reg.data.token}` };
    // Joining starts the 30 days at once. A creator who signed up under the
    // old invitation-code flow but never started is "registered": recreate
    // that state when a test needs it.
    if (!(activate)) {
      Object.assign(row, { status: "registered", activated_at: null, expires_at: null, programme_days: null });
      db._tables.beta_activity_events = (db._tables.beta_activity_events || []).filter((e) => e.application_id !== id);
    }
    await settle();
    return { id, auth, token: reg.data.token };
  }
  return { db, t, call, admin, settle, creator, close: () => new Promise((r) => server.close(r)) };
}

test("dashboard shows the creator, niche, dates, current day and real counts", async () => {
  const h = await start();
  try {
    const c = await h.creator();
    const r = await h.call("GET", "/api/beta/dashboard", null, c.auth);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const d = r.data.dashboard;
    assert.equal(d.creator.name, "Tobi Adeyemi");
    assert.equal(d.creator.niche, "Sports");
    assert.equal(d.creator.tiktok, "tobi.sports");
    assert.equal(d.programme.status, "active");
    assert.equal(d.programme.currentDay, 1);
    assert.equal(d.programme.daysCompleted, 0);
    assert.equal(d.programme.daysRemaining, 30);
    assert.equal(Date.parse(d.programme.endDate) - Date.parse(d.programme.startDate), 30 * DAY);
    assert.equal(d.calendar.length, 30);
    assert.equal(d.calendar[0].state, "today");
    assert.equal(d.activity.logins, 1, "joining signs them in on day 1, so that sign-in counts");
    assert.equal(d.activity.generations, 0);
    assert.equal(d.activity.sessions, 0);
    assert.ok(r.data.options.categories.length === 7);
  } finally { await h.close(); }
});

test("logging in does not complete a day; a successful generation does, once", async () => {
  const h = await start();
  try {
    const c = await h.creator();
    await h.call("POST", "/api/auth/login", { email: "tobi@example.com", password: "goodpassword" });
    await h.call("POST", "/api/beta/activity", { type: "session" }, c.auth);
    await h.settle();
    let d = (await h.call("GET", "/api/beta/dashboard", null, c.auth)).data.dashboard;
    assert.equal(d.activity.logins, 2, "the sign-in when joining, plus this one");
    assert.equal(d.activity.sessions, 1);
    assert.equal(d.programme.daysCompleted, 0, "login + session alone never complete a day");
    assert.equal(d.programme.todayCompleted, false);

    // Failed and empty generations don't count
    await h.call("POST", "/api/generate", { fail: true, cpTrack: { tool: "TikTok Script" } }, c.auth);
    await h.call("POST", "/api/generate", { empty: true }, c.auth);
    await h.settle();
    d = (await h.call("GET", "/api/beta/dashboard", null, c.auth)).data.dashboard;
    assert.equal(d.activity.generations, 0);
    assert.equal(d.programme.daysCompleted, 0);

    // Two successful generations at once: one completed day, two generations
    await Promise.all([
      h.call("POST", "/api/generate", { cpTrack: { tool: "TikTok Script", platform: "tiktok" } }, c.auth),
      h.call("POST", "/api/generate-cards", { slides: [{}], templateId: "viral_hook", platform: "tiktok", cpTrack: { tool: "TikTok No-Face Graphic", template: "Viral Hook" } }, c.auth),
    ]);
    await h.settle();
    d = (await h.call("GET", "/api/beta/dashboard", null, c.auth)).data.dashboard;
    assert.equal(d.activity.generations, 2);
    assert.equal(d.programme.daysCompleted, 1);
    assert.equal(d.programme.todayCompleted, true);
    assert.equal(d.calendar[0].state, "completed");
    assert.equal(h.db._tables.beta_daily_progress.length, 1, "no duplicate completion rows");
    assert.deepEqual(d.activity.tools.map((x) => x.name).sort(), ["TikTok No-Face Graphic", "TikTok Script"]);
    assert.deepEqual(d.activity.templates, [{ name: "Viral Hook", count: 1 }]);

    // Day 3: day 2 shows as missed, day 3 completes with a new generation
    h.t.now += 2 * DAY;
    await h.call("POST", "/api/generate", {}, c.auth);
    await h.settle();
    d = (await h.call("GET", "/api/beta/dashboard", null, c.auth)).data.dashboard;
    assert.equal(d.programme.currentDay, 3);
    assert.equal(d.programme.daysCompleted, 2);
    assert.equal(d.programme.daysRemaining, 28);
    assert.equal(d.calendar[1].state, "missed");
    assert.equal(d.calendar[2].state, "completed");
    assert.equal(d.activity.recent.length, 3);
    assert.equal(d.activity.recent[2].generations, 1);
  } finally { await h.close(); }
});

test("nothing is tracked before activation, after the 30 days, signed out, or for non-beta accounts", async () => {
  const h = await start();
  try {
    const c = await h.creator({ activate: false });
    await h.call("POST", "/api/generate", {}, c.auth);
    await h.settle();
    let d = (await h.call("GET", "/api/beta/dashboard", null, c.auth)).data.dashboard;
    assert.equal(d.programme.status, "not_started");
    assert.equal(d.activity.generations, 0);
    assert.equal(h.db._tables.beta_activity_events.length, 0);

    await h.call("POST", "/api/beta/activate", null, c.auth);
    await h.call("POST", "/api/generate", {}); // signed out
    const other = h.db._addUser("someone@else.com", "password1");
    const { data } = await h.db.auth.signInWithPassword({ email: "someone@else.com", password: "password1" });
    await h.call("POST", "/api/generate", {}, { Authorization: `Bearer ${data.session.access_token}` });
    await h.settle();
    assert.equal(h.db._tables.beta_activity_events.length, 0);
    assert.equal((await h.call("GET", "/api/beta/dashboard", null, { Authorization: `Bearer ${data.session.access_token}` })).status, 403);
    assert.ok(other);

    h.t.now += 30 * DAY + 1000;
    await h.call("POST", "/api/generate", {}, c.auth);
    await h.settle();
    d = (await h.call("GET", "/api/beta/dashboard", null, c.auth)).data.dashboard;
    assert.equal(d.programme.status, "ended");
    assert.equal(d.programme.daysRemaining, 0);
    assert.equal(d.activity.generations, 0, "after day 30 nothing more is recorded");
  } finally { await h.close(); }
});

test("creation sessions are deduplicated within 30 minutes and only sessions can be reported", async () => {
  const h = await start();
  try {
    const c = await h.creator();
    await h.call("POST", "/api/beta/activity", { type: "session" }, c.auth);
    h.t.now += 10 * 60 * 1000;
    await h.call("POST", "/api/beta/activity", { type: "session" }, c.auth);
    h.t.now += 31 * 60 * 1000;
    await h.call("POST", "/api/beta/activity", { type: "session" }, c.auth);
    const fake = await h.call("POST", "/api/beta/activity", { type: "generation" }, c.auth);
    assert.equal(fake.status, 400, "generations can't be reported from the browser");
    const d = (await h.call("GET", "/api/beta/dashboard", null, c.auth)).data.dashboard;
    assert.equal(d.activity.sessions, 2);
    assert.equal(d.programme.daysCompleted, 0);
    assert.equal((await h.call("POST", "/api/beta/activity", { type: "session" })).status, 401);
  } finally { await h.close(); }
});

test("feedback: validation, multiple submissions with attachments, statuses and replies", async () => {
  const h = await start();
  try {
    const c = await h.creator();
    const bad = await h.call("POST", "/api/beta/feedback", { category: "nope", rating: 9, description: "short" }, c.auth);
    assert.equal(bad.status, 400);
    assert.ok(bad.data.fields.category && bad.data.fields.rating && bad.data.fields.description && bad.data.fields.relatedFeature);
    const badFile = await h.call("POST", "/api/beta/feedback", { category: "bug", rating: 2, relatedFeature: "Templates", description: "The export cuts off text.", attachments: [{ name: "x.exe", data: "data:application/x-msdownload;base64,AAAA" }] }, c.auth);
    assert.equal(badFile.status, 400);
    assert.ok(badFile.data.fields.attachments);

    const one = await h.call("POST", "/api/beta/feedback", { category: "bug", rating: 2, relatedFeature: "Editing and export", description: "Exported carousel cuts off the headline on slide 2.", attachments: [{ name: "shot.png", data: PNG }] }, c.auth);
    assert.equal(one.status, 201, JSON.stringify(one.data));
    assert.equal(one.data.feedback.status, "submitted");
    assert.equal(one.data.feedback.statusLabel, "Submitted");
    assert.equal(one.data.feedback.attachments.length, 1);
    assert.match(one.data.feedback.attachments[0].url, /^https:\/\/storage\.test\/beta-feedback\//);
    assert.equal(h.db.storage._files.size, 1);
    assert.equal(h.db._tables.beta_feedback[0].attachments[0].path.includes(c.id), true);

    h.t.now += 1000;
    const two = await h.call("POST", "/api/beta/feedback", { category: "feature_request", rating: 5, relatedFeature: "Templates", description: "Please add a match result template for basketball." }, c.auth);
    assert.equal(two.status, 201);

    let list = (await h.call("GET", "/api/beta/feedback", null, c.auth)).data.feedback;
    assert.equal(list.length, 2);
    assert.equal(list[0].category, "feature_request", "newest first");

    // Admin sees it with the creator, moves it along and replies
    const al = await h.call("GET", "/api/admin/beta/feedback", null, h.admin);
    assert.equal(al.status, 200);
    assert.equal(al.data.feedback.length, 2);
    assert.equal(al.data.counts.submitted, 2);
    assert.equal(al.data.feedback[1].creator.email, "tobi@example.com");
    const bugId = one.data.feedback.id;
    const up = await h.call("POST", `/api/admin/beta/feedback/${bugId}`, { status: "in_progress", response: "Thanks! Fix is on the way." }, h.admin);
    assert.equal(up.status, 200, JSON.stringify(up.data));
    assert.equal((await h.call("POST", `/api/admin/beta/feedback/${bugId}`, { status: "done" }, h.admin)).status, 400);
    assert.equal((await h.call("POST", `/api/admin/beta/feedback/${bugId}`, { status: "resolved" })).status, 401);
    assert.equal((await h.call("GET", "/api/admin/beta/feedback?status=in_progress", null, h.admin)).data.feedback.length, 1);

    list = (await h.call("GET", "/api/beta/feedback", null, c.auth)).data.feedback;
    const bug = list.find((f) => f.id === bugId);
    assert.equal(bug.status, "in_progress");
    assert.equal(bug.statusLabel, "In Progress");
    assert.equal(bug.response, "Thanks! Fix is on the way.");

    // A failed upload saves nothing
    h.db.storage._fail = true;
    const failed = await h.call("POST", "/api/beta/feedback", { category: "bug", rating: 1, relatedFeature: "Studio (video)", description: "Camera freezes after 10 seconds.", attachments: [{ name: "a.png", data: PNG }] }, c.auth);
    assert.equal(failed.status, 502);
    assert.equal(h.db._tables.beta_feedback.length, 2);
  } finally { await h.close(); }
});

test("community: admin sets the WhatsApp link; creators see it with defaults", async () => {
  const h = await start();
  try {
    const c = await h.creator();
    let cm = await h.call("GET", "/api/beta/community", null, c.auth);
    assert.equal(cm.status, 200);
    assert.equal(cm.data.community.whatsappUrl, null);
    assert.equal(cm.data.community.welcome, dash.DEFAULT_COMMUNITY.welcome);
    assert.ok(cm.data.community.instructions.length >= 3);

    const bad = await h.call("POST", "/api/admin/beta/settings", { whatsappUrl: "https://evil.example.com/join" }, h.admin);
    assert.equal(bad.status, 400);
    assert.ok(bad.data.fields.whatsappUrl);
    assert.equal((await h.call("POST", "/api/admin/beta/settings", { whatsappUrl: "https://chat.whatsapp.com/AbC123" })).status, 401);

    const ok = await h.call("POST", "/api/admin/beta/settings", { whatsappUrl: "https://chat.whatsapp.com/AbC123", welcome: "Hey testers!" }, h.admin);
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    assert.equal(ok.data.settings.whatsappUrl, "https://chat.whatsapp.com/AbC123");
    await h.call("POST", "/api/admin/beta/settings", { whatsappUrl: "https://chat.whatsapp.com/NewLink9" }, h.admin);
    assert.equal(h.db._tables.beta_settings.filter((r) => r.key === "whatsapp_invite_url").length, 1, "updated in place");

    cm = await h.call("GET", "/api/beta/community", null, c.auth);
    assert.equal(cm.data.community.whatsappUrl, "https://chat.whatsapp.com/NewLink9");
    assert.equal(cm.data.community.welcome, "Hey testers!");
  } finally { await h.close(); }
});

test("admin sees each creator's testing progress", async () => {
  const h = await start();
  try {
    const c = await h.creator();
    await h.call("POST", "/api/generate", {}, c.auth);
    await h.settle();
    const r = await h.call("GET", `/api/admin/beta/applications/${c.id}/activity`, null, h.admin);
    assert.equal(r.status, 200);
    assert.equal(r.data.activity.daysCompleted, 1);
    assert.equal(r.data.activity.generations, 1);
    assert.equal(r.data.activity.logins, 1, "the sign-in when joining");
  } finally { await h.close(); }
});

test("helpers: success detection, day numbers and WhatsApp links", () => {
  assert.equal(succeeded({ text: "hi" }), true);
  assert.equal(succeeded({ text: "  " }), false);
  assert.equal(succeeded({ images: [] }), false);
  assert.equal(succeeded({ image: "data:x" }), true);
  assert.equal(succeeded({ error: "x", text: "y" }), false);
  const row = { activated_at: "2026-12-01T10:00:00Z", expires_at: "2026-12-31T10:00:00Z" };
  assert.equal(dash.dayNumberAt(row, Date.parse("2026-12-01T10:00:00Z")), 1);
  assert.equal(dash.dayNumberAt(row, Date.parse("2026-12-02T09:59:59Z")), 1);
  assert.equal(dash.dayNumberAt(row, Date.parse("2026-12-02T10:00:00Z")), 2);
  assert.equal(dash.dayNumberAt(row, Date.parse("2026-12-31T09:59:59Z")), 30);
  assert.equal(dash.dayNumberAt(row, Date.parse("2026-12-31T10:00:00Z")), null);
  assert.equal(dash.validWhatsAppUrl("https://wa.me/2348000000000"), "https://wa.me/2348000000000");
  assert.equal(dash.validWhatsAppUrl("http://chat.whatsapp.com/x"), null);
  assert.equal(dash.validWhatsAppUrl(""), "");
});

test("wiring: server tracks the existing generation endpoints and logins; app has the dashboard", () => {
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  assert.match(server, /app\.post\("\/api\/generate-cards", betaTracker\.trackGeneration/);
  assert.match(server, /app\.post\("\/api\/generate-image", betaTracker\.trackGeneration/);
  assert.match(server, /checkLimitMiddleware\("scripts"\), betaTracker\.trackGeneration\("Script"\)/);
  assert.match(server, /betaTracker\.recordLogin\(data\.user\.id\)/);
  assert.ok(server.indexOf("betaTracker.trackGeneration(\"Graphics\")") < server.indexOf('app.use("/api", require("./routes/cards"))'), "tracker mounted before the cards router");
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
  assert.match(html, /betaDashboard\.js/);
  assert.match(html, /betaDashboard\.css/);
  const ui = fs.readFileSync(path.join(__dirname, "..", "public", "betaDashboard.js"), "utf8");
  assert.match(ui, /Create Today's Content/);
  assert.match(ui, /setTab\("create"\)/, "opens the existing Create workflow");
  assert.doesNotMatch(ui, /\/api\/generate/, "the dashboard has no generation engine of its own");
  assert.doesNotMatch(ui + fs.readFileSync(path.join(__dirname, "..", "public", "betaDashboard.css"), "utf8"), /\u2014/, "no em dashes");
  const css = fs.readFileSync(path.join(__dirname, "..", "public", "betaDashboard.css"), "utf8");
  assert.match(css, /#7657FF/);
  const core = fs.readFileSync(path.join(__dirname, "..", "public", "core.js"), "utf8");
  assert.match(core, /beta: \(typeof window\.pageBeta/);
  assert.match(core, /cpTrack:betaTrackInfo\("Script"\)/);
  const sql = fs.readFileSync(path.join(__dirname, "..", "docs", "sql", "beta_programme.sql"), "utf8");
  assert.match(sql, /primary key \(application_id, day_number\)/);
  for (const t of ["beta_activity_events", "beta_daily_progress", "beta_feedback", "beta_settings"]) assert.match(sql, new RegExp(`create table if not exists public\\.${t}`));
});
