// Automatic beta emails: the "you're approved, join with your email" message
// sent on approval (delivery status recorded, resend), reminder emails, and
// approvals that still work when email is off or the provider fails. Providers are stubbed at the fetch level, so
// the real request each provider would receive is checked too.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const { createFakeSupabase } = require("./helpers/fakeSupabase");
const createBetaRouter = require("../routes/beta");
const { createMailer, mailerStatus, buildApprovalEmail, buildReminderEmail, parseFrom } = require("../lib/inviteMailer");

const ADMIN_KEY = "test-admin-key-0123456789";
const API_KEY = "re_secret_key_that_must_never_leak";
const MAIL_ENV = { EMAIL_PROVIDER: "resend", EMAIL_API_KEY: API_KEY, EMAIL_FROM: "CreatorPulse <beta@creatorpulse.app>", APP_URL: "https://creatorpulse.onrender.com" };
const APPLICATION = {
  fullName: "Ada Lovelace", email: "ada@example.com", country: "United Kingdom", tiktokUsername: "ada.makes",
  niche: "Technology", contentType: "Short-form video", postingFrequency: "Daily",
  motivation: "I post daily tech explainers and want faster scripting and better hooks.",
};

// A fake provider: records requests and answers with whatever `reply` says.
function fakeProvider() {
  const p = { sent: [], reply: () => ({ status: 200, body: { id: "msg_" + (p.sent.length) } }) };
  p.fetch = async (url, init) => {
    p.sent.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    const r = p.reply(url, init);
    if (r.throw) throw r.throw;
    return new Response(JSON.stringify(r.body || {}), { status: r.status, headers: r.headers || {} });
  };
  return p;
}

async function startApp({ env = MAIL_ENV, provider = fakeProvider() } = {}) {
  const db = createFakeSupabase();
  const fullEnv = { ADMIN_KEY, ...env };
  const app = express();
  app.use(express.json());
  app.use("/api", createBetaRouter({ getDb: () => db, getAuthDb: () => db, env: fullEnv, mailer: createMailer({ env: fullEnv, fetchImpl: provider.fetch }), applyLimit: 1000, joinLimit: 1000 }));
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function call(method, p, body) {
    const res = await fetch(base + p, { method, headers: { "Content-Type": "application/json", "x-admin-key": ADMIN_KEY }, body: body ? JSON.stringify(body) : undefined });
    let data = {}; try { data = await res.json(); } catch (_) {}
    return { status: res.status, data };
  }
  async function applyAndGetId() {
    const a = await call("POST", "/api/beta/apply", APPLICATION);
    assert.equal(a.status, 201, JSON.stringify(a.data));
    return db._tables.beta_applications[db._tables.beta_applications.length - 1].id;
  }
  return { db, call, provider, applyAndGetId, close: () => new Promise((r) => server.close(r)) };
}

test("approving emails the creator automatically and records it as sent", async () => {
  const h = await startApp();
  try {
    const id = await h.applyAndGetId();
    const r = await h.call("POST", `/api/admin/beta/applications/${id}/status`, { status: "approved" });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.email.status, "sent");
    assert.equal(r.data.inviteCode, undefined, "no invitation code");
    assert.equal(h.provider.sent.length, 1, "exactly one email");
    const sent = h.provider.sent[0];
    assert.equal(sent.url, "https://api.resend.com/emails");
    assert.equal(sent.headers.Authorization, `Bearer ${API_KEY}`);
    assert.deepEqual(sent.body.to, ["ada@example.com"]);
    assert.ok(sent.body.text.includes("ada@example.com"), "tells them which email to join with");
    assert.match(sent.body.text, /30 days start the moment you join/);
    assert.doesNotMatch(sent.body.text, /code/i, "no code in the email");
    assert.ok(sent.body.html.includes("https://creatorpulse.onrender.com/beta/register.html?email=ada%40example.com"), "the join link fills in their email");

    const row = h.db._tables.beta_applications[0];
    assert.equal(row.invite_email_status, "sent");
    assert.equal(row.invite_email_attempts, 1);
    assert.equal(row.invite_email_provider, "resend");
    assert.equal(row.invite_email_message_id, "msg_1");

    // The creator joins with that email.
    const j = await h.call("POST", "/api/beta/join", { email: "ada@example.com", password: "correct horse" });
    assert.equal(j.status, 201, JSON.stringify(j.data));
    const list = await h.call("GET", "/api/admin/beta/applications");
    assert.equal(list.data.applications[0].status, "active");
  } finally { await h.close(); }
});

test("a provider failure keeps the approval, records why, and the admin can send again", async () => {
  const provider = fakeProvider();
  provider.reply = () => ({ status: 403, body: { name: "validation_error", message: "The creatorpulse.app domain is not verified." } });
  const h = await startApp({ provider });
  try {
    const id = await h.applyAndGetId();
    const r = await h.call("POST", `/api/admin/beta/applications/${id}/status`, { status: "approved" });
    assert.equal(r.status, 200, "approval succeeds even though the email failed");
    assert.equal(r.data.application.status, "approved");
    assert.equal(r.data.email.status, "failed");
    assert.match(r.data.email.error, /403/);
    assert.match(r.data.email.error, /not verified/);
    assert.ok(!r.data.email.error.includes(API_KEY), "the API key never appears in errors");

    provider.reply = () => ({ status: 200, body: { id: "msg_ok" } });
    const again = await h.call("POST", `/api/admin/beta/applications/${id}/email`, {});
    assert.equal(again.status, 200, JSON.stringify(again.data));
    assert.equal(again.data.email.status, "sent");
    const row = h.db._tables.beta_applications[0];
    assert.equal(row.invite_email_attempts, 2);
    assert.equal(row.invite_email_error, null);
  } finally { await h.close(); }
});

test("network errors and timeouts are recorded as failed, not thrown", async () => {
  const provider = fakeProvider();
  provider.reply = () => ({ throw: Object.assign(new Error("aborted"), { name: "AbortError" }) });
  const h = await startApp({ provider });
  try {
    const id = await h.applyAndGetId();
    const r = await h.call("POST", `/api/admin/beta/applications/${id}/status`, { status: "approved" });
    assert.equal(r.status, 200);
    assert.equal(r.data.email.status, "failed");
    assert.match(r.data.email.error, /didn't answer in time/);
  } finally { await h.close(); }
});

test("with email not configured, approval works and says so", async () => {
  const provider = fakeProvider();
  const h = await startApp({ env: {}, provider });
  try {
    const session = await h.call("GET", "/api/admin/beta/session");
    assert.equal(session.data.email.configured, false);
    assert.match(session.data.email.problem, /EMAIL_PROVIDER/);
    const id = await h.applyAndGetId();
    const r = await h.call("POST", `/api/admin/beta/applications/${id}/status`, { status: "approved" });
    assert.equal(r.status, 200);
    assert.equal(r.data.email.status, "not_configured");
    assert.equal(provider.sent.length, 0, "nothing is sent");
    assert.equal((await h.call("POST", `/api/admin/beta/applications/${id}/email`, {})).status, 409, "can't resend with email off");
  } finally { await h.close(); }
});

test("rejecting clears the delivery status; only approved creators can be emailed again", async () => {
  const h = await startApp();
  try {
    const id = await h.applyAndGetId();
    await h.call("POST", `/api/admin/beta/applications/${id}/status`, { status: "approved" });
    const rej = await h.call("POST", `/api/admin/beta/applications/${id}/status`, { status: "rejected" });
    assert.equal(rej.data.application.invite_email_status, null);
    assert.equal(rej.data.application.invite_email_attempts, 0);
    assert.equal((await h.call("POST", `/api/admin/beta/applications/${id}/email`, {})).status, 409);
  } finally { await h.close(); }
});

test("reminder emails: sent to active creators, at most one a day, recorded in notes", async () => {
  const h = await startApp();
  try {
    const id = await h.applyAndGetId();
    await h.call("POST", `/api/admin/beta/applications/${id}/status`, { status: "approved" });
    assert.equal((await h.call("POST", `/api/admin/beta/applications/${id}/remind`, {})).status, 409, "not joined yet");
    await h.call("POST", "/api/beta/join", { email: "ada@example.com", password: "correct horse" });
    const r = await h.call("POST", `/api/admin/beta/applications/${id}/remind`, {});
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.sent, true);
    const mail = h.provider.sent[h.provider.sent.length - 1];
    assert.deepEqual(mail.body.to, ["ada@example.com"]);
    assert.match(mail.body.subject, /miss you/i);
    assert.match(mail.body.text, /30 days left/);
    const row = h.db._tables.beta_applications[0];
    assert.equal(row.reminder_count, 1);
    assert.ok(row.last_reminder_at);
    assert.ok(row.notes.some((n) => /reminder/i.test(n.text)));
    const twice = await h.call("POST", `/api/admin/beta/applications/${id}/remind`, {});
    assert.equal(twice.status, 409);
    assert.equal(twice.data.code, "TOO_SOON");
  } finally { await h.close(); }
});

test("each provider gets the request shape it documents", async () => {
  const cases = {
    sendgrid: (s) => { assert.equal(s.url, "https://api.sendgrid.com/v3/mail/send"); assert.equal(s.headers.Authorization, "Bearer k"); assert.equal(s.body.personalizations[0].to[0].email, "a@b.co"); assert.deepEqual(s.body.from, { email: "beta@x.com", name: "CreatorPulse" }); assert.equal(s.body.content[1].type, "text/html"); },
    brevo: (s) => { assert.equal(s.url, "https://api.brevo.com/v3/smtp/email"); assert.equal(s.headers["api-key"], "k"); assert.equal(s.body.to[0].email, "a@b.co"); assert.equal(s.body.sender.email, "beta@x.com"); assert.ok(s.body.htmlContent); },
    postmark: (s) => { assert.equal(s.url, "https://api.postmarkapp.com/email"); assert.equal(s.headers["X-Postmark-Server-Token"], "k"); assert.equal(s.body.To, "a@b.co"); assert.equal(s.body.MessageStream, "outbound"); assert.ok(s.body.TextBody); },
    resend: (s) => { assert.equal(s.url, "https://api.resend.com/emails"); assert.equal(s.body.reply_to, "help@x.com"); },
  };
  for (const [provider, check] of Object.entries(cases)) {
    const p = fakeProvider();
    p.reply = () => ({ status: provider === "sendgrid" ? 202 : 200, body: provider === "sendgrid" ? {} : { id: "1", messageId: "1", MessageID: "1" }, headers: provider === "sendgrid" ? { "x-message-id": "sg-1" } : {} });
    const m = createMailer({ env: { EMAIL_PROVIDER: provider, EMAIL_API_KEY: "k", EMAIL_FROM: "CreatorPulse <beta@x.com>", EMAIL_REPLY_TO: "help@x.com" }, fetchImpl: p.fetch });
    const out = await m.send({ to: "a@b.co", subject: "s", html: "<p>h</p>", text: "t" });
    check(p.sent[0]);
    assert.ok(out.messageId, provider + " message id is read");
  }
});

test("unit: configuration checks and the email content", () => {
  assert.equal(mailerStatus({}).configured, false);
  assert.match(mailerStatus({ EMAIL_PROVIDER: "mailchimp", EMAIL_API_KEY: "k", EMAIL_FROM: "a@b.co" }).problem, /must be one of/);
  assert.match(mailerStatus({ EMAIL_PROVIDER: "resend", EMAIL_API_KEY: "k", EMAIL_FROM: "not an email" }).problem, /EMAIL_FROM/);
  assert.deepEqual(mailerStatus({ EMAIL_PROVIDER: "resend", EMAIL_API_KEY: "k" }).missing, ["EMAIL_FROM"]);
  assert.equal(mailerStatus({ EMAIL_PROVIDER: " Resend ", EMAIL_API_KEY: "k", EMAIL_FROM: '"beta@x.com"' }).configured, true, "tolerates spaces, case and quotes");
  assert.deepEqual(parseFrom("CreatorPulse <beta@x.com>"), { raw: "CreatorPulse <beta@x.com>", name: "CreatorPulse", email: "beta@x.com" });

  const e = buildApprovalEmail({ fullName: "<b>Ada</b> Lovelace", email: "ada@example.com", link: "https://x.com/beta/register.html?email=ada%40example.com" });
  assert.ok(!e.html.includes("<b>Ada</b>"), "names are escaped in the HTML");
  assert.ok(e.text.includes("ada@example.com") && e.html.includes("ada@example.com"));
  assert.match(e.text, /start the moment you join/);
  assert.doesNotMatch(e.text, /code/i);
  const m = buildReminderEmail({ fullName: "Ada <i>L</i>", link: "https://x.com/", daysLeft: 1 });
  assert.match(m.text, /1 day left/);
  assert.ok(!m.html.includes("<i>L</i>"));
});

test("wiring: health, admin page, migration and settings know about email", () => {
  const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
  assert.match(read("server.js"), /inviteEmail:/);
  const admin = read("public/beta/admin.js");
  assert.match(admin, /data-act="resend"/);
  assert.match(admin, /data-remind=/);
  assert.match(admin, /Automatic emails are off/);
  assert.match(admin, /Vercel/);
  const sql = read("docs/sql/beta_programme.sql");
  for (const c of ["invite_email_status", "invite_email_sent_at", "invite_email_attempts", "invite_email_error", "last_reminder_at"]) assert.ok(sql.includes(`add column if not exists ${c}`), c);
  const envDoc = read(".env.example");
  for (const k of ["EMAIL_PROVIDER", "EMAIL_API_KEY", "EMAIL_FROM"]) assert.ok(envDoc.includes(k), k);
});
