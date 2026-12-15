// 30-Day Creator Beta Programme endpoints. Logic lives in
// services/betaProgramme.js; this file only maps HTTP onto it.
//
// Public:
//   POST /api/beta/apply              submit an application
//   POST /api/beta/join               { email, password, name? } join with the
//                                     email you applied with; starts the 30 days
// Signed-in creator (Authorization: Bearer <token>):
//   GET  /api/beta/me                 beta status and days left (joins an
//                                     approved creator automatically)
//   POST /api/beta/activate           start the 30 days (older places only)
//   POST /api/beta/survey             the short end-of-beta question
//   GET  /api/beta/dashboard          programme progress and real activity
//   POST /api/beta/activity           { type: "session" } a creation session
//   GET  /api/beta/feedback           this creator's feedback, newest first
//   POST /api/beta/feedback           submit feedback (optional attachments)
//   GET  /api/beta/community          welcome, instructions, WhatsApp link
// Admin (lib/adminAuth.js):
//   GET  /api/admin/beta/session
//   GET  /api/admin/beta/applications[?status=&q=]
//   GET  /api/admin/beta/applications/:id
//   POST /api/admin/beta/applications/:id/status   { status }
//   POST /api/admin/beta/applications/:id/email    send the "you're approved" email again
//   GET  /api/admin/beta/email                     is automatic email set up?
//   POST /api/admin/beta/applications/:id/notes    { text }
//   GET  /api/admin/beta/applications/:id/activity testing progress
//   GET  /api/admin/beta/feedback[?status=&category=]
//   POST /api/admin/beta/feedback/:id              { status?, response? }
//   GET  /api/admin/beta/settings
//   POST /api/admin/beta/settings                  { whatsappUrl?, welcome?, instructions? }
// Admin workspace (Task 03):
//   GET  /api/admin/beta/overview                  programme-wide numbers
//   GET  /api/admin/beta/creators[?q=&niche=&status=&inactive=1]
//   GET  /api/admin/beta/creators/:id              profile, daily participation, generation history, feedback
//   POST /api/admin/beta/applications/:id/extend   { days }
//   POST /api/admin/beta/applications/:id/revoke   { reason? }
//   POST /api/admin/beta/applications/:id/restore
//   POST /api/admin/beta/applications/:id/remind   reminder for an inactive creator
//   GET  /api/admin/beta/programme                 programme length (fixed 30) and completion rule
//   POST /api/admin/beta/programme                 { completionPercent }
//   GET  /api/admin/beta/feedback/insights         recurring complaints
//   POST /api/admin/beta/feedback/:id/notes        { text }  internal, never shown to creators
//   GET  /api/admin/beta/reports/:type             CSV download
const express = require("express");
const { createClient } = require("@supabase/supabase-js");
const { createBetaService, BetaError, NICHES, CONTENT_TYPES, POSTING_FREQUENCIES, BETA_DAYS, SURVEY_PRICES } = require("../services/betaProgramme");
const { requireAdmin } = require("../lib/adminAuth");
const { createMailer } = require("../lib/inviteMailer");
const { getAuthedUser } = require("../lib/requestAuth");
const dash = require("../services/betaDashboard");
const { createBetaAdminService, REPORTS } = require("../services/betaAdmin");

let rateLimit = null;
try { rateLimit = require("express-rate-limit"); } catch (_) {}
const limiter = (opts) => rateLimit
  ? rateLimit({ standardHeaders: true, legacyHeaders: false, ...opts })
  : (_req, _res, next) => next();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A client for password sign-in only. It keeps no session, so signing a
// creator in can never change what the shared service-role client is allowed
// to do.
function defaultAuthClient() {
  const { cleanUrl, cleanKey } = require("../config/supabase");
  const anon = String(process.env.SUPABASE_ANON_KEY || "").trim().replace(/^["']|["']$/g, "");
  if (!cleanUrl || !(anon || cleanKey)) return null;
  return createClient(cleanUrl, anon || cleanKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
}

function createBetaRouter(opts = {}) {
  const getDb = opts.getDb || (() => require("../config/supabase").supabase);
  const getAuthDb = opts.getAuthDb || (() => { if (!getAuthDb._c) getAuthDb._c = defaultAuthClient(); return getAuthDb._c; });
  const now = opts.now;
  const env = opts.env || process.env;
  const mailer = opts.mailer || createMailer({ env });
  const router = express.Router();

  // Public address for links in beta emails. APP_URL wins,
  // then FRONTEND_URL, then the address the admin is using right now.
  function appUrlFor(req) {
    const configured = String(env.APP_URL || env.FRONTEND_URL || "").trim();
    if (/^https?:\/\//i.test(configured)) return configured;
    const host = req && req.get && req.get("host");
    if (!host) return "";
    const proto = String((req.get("x-forwarded-proto") || req.protocol || "https")).split(",")[0].trim();
    return `${proto}://${host}`;
  }

  const applyLimiter = limiter({ windowMs: 60 * 60 * 1000, max: opts.applyLimit || 8, message: { error: "Too many applications from this connection. Try again in an hour." } });
  const joinLimiter = limiter({ windowMs: 15 * 60 * 1000, max: opts.joinLimit || opts.codeLimit || 20, message: { error: "Too many attempts. Try again in 15 minutes." } });

  function service(req) {
    const db = getDb();
    if (!db) throw new BetaError(503, "The beta programme isn't available right now (database not configured).", "NOT_CONFIGURED");
    return createBetaService({ db, authDb: getAuthDb(), now, mailer, appUrl: appUrlFor(req) });
  }
  function dashService() {
    const db = getDb();
    if (!db) throw new BetaError(503, "The beta programme isn't available right now (database not configured).", "NOT_CONFIGURED");
    return dash.createBetaDashboardService({ db, now });
  }
  function adminService() {
    const db = getDb();
    if (!db) throw new BetaError(503, "The beta programme isn't available right now (database not configured).", "NOT_CONFIGURED");
    return createBetaAdminService({ db, now });
  }
  function publicEmailStatus() {
    const st = mailer.status();
    return st.configured
      ? { configured: true, provider: st.providerLabel || st.provider, from: st.from }
      : { configured: false, problem: st.problem || "Automatic email is not set up." };
  }
  function fail(res, e) {
    if (e instanceof BetaError || e instanceof dash.DashError) return res.status(e.status).json({ error: e.message, code: e.code, ...(e.fields ? { fields: e.fields } : {}) });
    console.error("[beta]", e && (e.message || e));
    return res.status(500).json({ error: "Something went wrong. Please try again." });
  }
  const wrap = (fn) => async (req, res) => { try { await fn(req, res); } catch (e) { fail(res, e); } };
  async function creator(req) {
    const user = await getAuthedUser(getDb(), req);
    if (!user) throw new BetaError(401, "Sign in first.", "NOT_SIGNED_IN");
    return user;
  }
  function idParam(req) {
    if (!UUID_RE.test(String(req.params.id || ""))) throw new BetaError(404, "Application not found.", "NOT_FOUND");
    return req.params.id;
  }

  // Form options, so the page and the server can never disagree.
  router.get("/beta/options", (_req, res) => res.json({ niches: NICHES, contentTypes: CONTENT_TYPES, postingFrequencies: POSTING_FREQUENCIES, betaDays: BETA_DAYS, surveyPrices: SURVEY_PRICES }));

  router.post("/beta/apply", applyLimiter, wrap(async (req, res) => {
    // Honeypot: a hidden field people never fill. Bots get a quiet success.
    if (req.body && typeof req.body.website === "string" && req.body.website.trim()) return res.json({ ok: true });
    const out = await service().submitApplication(req.body);
    res.status(201).json({ ok: true, application: out });
  }));

  router.post("/beta/join", joinLimiter, wrap(async (req, res) => {
    const b = req.body || {};
    const out = await service().join({ email: b.email, password: b.password, name: b.name });
    if (out.needsConfirmation) return res.status(202).json({ ok: true, needsConfirmation: true, email: out.email });
    const s = out.session;
    if (s && s.user) dashService().recordEvent(s.user.id, { type: "login" }).catch(() => {});
    res.status(201).json({
      ok: true,
      needsConfirmation: false,
      beta: out.application,
      // Same shape as /api/auth/login, so the app can open signed in.
      token: s ? s.session.access_token : null,
      refreshToken: s ? s.session.refresh_token : null,
      user: s ? {
        name: (s.user.user_metadata && s.user.user_metadata.name) || out.name,
        niches: (s.user.user_metadata && s.user.user_metadata.niches) || [],
        platforms: (s.user.user_metadata && s.user.user_metadata.platforms) || [],
        primaryPlatform: (s.user.user_metadata && s.user.user_metadata.primaryPlatform) || "",
        postsPerDay: (s.user.user_metadata && s.user.user_metadata.postsPerDay) || 3,
        avatarUrl: (s.user.user_metadata && s.user.user_metadata.avatarUrl) || null,
        email: out.email,
      } : null,
    });
  }));

  router.get("/beta/me", wrap(async (req, res) => {
    const user = await creator(req);
    res.json({ beta: await service().statusForUser(user.id, user) });
  }));

  router.post("/beta/activate", wrap(async (req, res) => {
    const user = await creator(req);
    res.json({ ok: true, beta: await service().activate(user.id) });
  }));

  router.post("/beta/survey", wrap(async (req, res) => {
    const user = await creator(req);
    res.json({ ok: true, beta: await service().submitSurvey(user.id, req.body) });
  }));

  // ── Creator dashboard ──────────────────────────────────────────────────────
  router.get("/beta/dashboard", wrap(async (req, res) => {
    const user = await creator(req);
    const dashboard = await dashService().dashboard(user);
    const beta = await service().statusForUser(user.id).catch(() => null);
    res.json({
      dashboard: { ...dashboard, survey: (beta && beta.survey) || null },
      options: {
        surveyPrices: SURVEY_PRICES,
        categories: dash.FEEDBACK_CATEGORIES,
        statuses: dash.FEEDBACK_STATUSES,
        relatedFeatures: dash.RELATED_FEATURES,
        maxAttachments: dash.MAX_ATTACHMENTS,
      },
    });
  }));
  // The app reports that the creator opened the content creation workflow.
  // Only "session" can be reported this way: logins and generations are
  // recorded by the server itself, so they can't be faked from the browser.
  router.post("/beta/activity", wrap(async (req, res) => {
    const user = await creator(req);
    const type = String((req.body && req.body.type) || "");
    if (type !== "session") throw new BetaError(400, "Only creation sessions can be reported.", "VALIDATION");
    const out = await dashService().recordEvent(user.id, { type: "session" });
    res.json({ ok: true, recorded: !!(out && out.recorded) });
  }));
  router.get("/beta/feedback", wrap(async (req, res) => {
    const user = await creator(req);
    res.json({ feedback: await dashService().listFeedback(user.id) });
  }));
  const feedbackLimiter = limiter({ windowMs: 60 * 60 * 1000, max: opts.feedbackLimit || 30, message: { error: "That's a lot of feedback in one hour. Try again a little later." } });
  router.post("/beta/feedback", feedbackLimiter, wrap(async (req, res) => {
    const user = await creator(req);
    res.status(201).json({ ok: true, feedback: await dashService().submitFeedback(user.id, req.body) });
  }));
  router.get("/beta/community", wrap(async (req, res) => {
    const user = await creator(req);
    res.json({ community: await dashService().creatorCommunity(user.id) });
  }));

  // ── Admin ────────────────────────────────────────────────────────────────
  const adminCheck = requireAdmin(getDb, env);
  // Admin responses hold creators' personal data: never cache them.
  const admin = (req, res, next) => { res.set("Cache-Control", "no-store"); adminCheck(req, res, next); };
  router.get("/admin/beta/session", admin, (req, res) => res.json({ ok: true, admin: req.admin.label, email: publicEmailStatus() }));
  router.get("/admin/beta/email", admin, (req, res) => res.json(publicEmailStatus()));
  router.get("/admin/beta/applications", admin, wrap(async (req, res) => {
    res.json(await service().listApplications({ status: req.query.status, q: req.query.q }));
  }));
  router.get("/admin/beta/applications/:id", admin, wrap(async (req, res) => {
    res.json({ application: await service().getApplication(idParam(req)) });
  }));
  router.post("/admin/beta/applications/:id/status", admin, wrap(async (req, res) => {
    res.json(await service(req).setStatus(idParam(req), String((req.body && req.body.status) || ""), req.admin.label));
  }));
  router.post("/admin/beta/applications/:id/email", admin, wrap(async (req, res) => {
    res.json(await service(req).resendApproval(idParam(req)));
  }));
  router.post("/admin/beta/applications/:id/remind", admin, wrap(async (req, res) => {
    res.json(await service(req).sendReminder(idParam(req), req.admin.label));
  }));
  router.post("/admin/beta/applications/:id/notes", admin, wrap(async (req, res) => {
    res.json({ application: await service().addNote(idParam(req), req.body && req.body.text, req.admin.label) });
  }));

  router.get("/admin/beta/applications/:id/activity", admin, wrap(async (req, res) => {
    res.json({ activity: await dashService().adminActivity(idParam(req)) });
  }));
  router.get("/admin/beta/feedback", admin, wrap(async (req, res) => {
    const out = await dashService().adminListFeedback({ status: req.query.status, category: req.query.category, applicationId: req.query.applicationId });
    res.json({ ...out, categories: dash.FEEDBACK_CATEGORIES, statuses: dash.FEEDBACK_STATUSES });
  }));
  router.post("/admin/beta/feedback/:id", admin, wrap(async (req, res) => {
    if (!UUID_RE.test(String(req.params.id || ""))) throw new BetaError(404, "Feedback not found.", "NOT_FOUND");
    res.json({ feedback: await dashService().adminUpdateFeedback(req.params.id, req.body, req.admin.label) });
  }));
  router.get("/admin/beta/feedback/insights", admin, wrap(async (req, res) => {
    res.json(await adminService().feedbackInsights());
  }));
  router.post("/admin/beta/feedback/:id/notes", admin, wrap(async (req, res) => {
    if (!UUID_RE.test(String(req.params.id || ""))) throw new BetaError(404, "Feedback not found.", "NOT_FOUND");
    res.json({ feedback: await dashService().adminAddFeedbackNote(req.params.id, req.body && req.body.text, req.admin.label) });
  }));

  router.get("/admin/beta/overview", admin, wrap(async (req, res) => {
    res.json(await adminService().overview());
  }));
  router.get("/admin/beta/creators", admin, wrap(async (req, res) => {
    res.json(await adminService().listCreators({ q: req.query.q, niche: req.query.niche, status: req.query.status, inactive: req.query.inactive }));
  }));
  router.get("/admin/beta/creators/:id", admin, wrap(async (req, res) => {
    res.json(await adminService().creatorProfile(idParam(req)));
  }));
  router.post("/admin/beta/applications/:id/extend", admin, wrap(async (req, res) => {
    res.json({ application: await service().extendAccess(idParam(req), req.body && req.body.days, req.admin.label) });
  }));
  router.post("/admin/beta/applications/:id/revoke", admin, wrap(async (req, res) => {
    res.json({ application: await service().revokeAccess(idParam(req), req.body && req.body.reason, req.admin.label) });
  }));
  router.post("/admin/beta/applications/:id/restore", admin, wrap(async (req, res) => {
    res.json({ application: await service().restoreAccess(idParam(req), req.admin.label) });
  }));
  router.get("/admin/beta/programme", admin, wrap(async (req, res) => {
    res.json({ programme: await service().programmeSettings() });
  }));
  router.post("/admin/beta/programme", admin, wrap(async (req, res) => {
    res.json({ programme: await service().saveProgrammeSettings(req.body, req.admin.label) });
  }));
  router.get("/admin/beta/reports", admin, (req, res) => res.json({ reports: Object.entries(REPORTS).map(([id, title]) => ({ id, title })) }));
  router.get("/admin/beta/reports/:type", admin, wrap(async (req, res) => {
    const out = await adminService().report(String(req.params.type || ""));
    res.set("Content-Type", "text/csv; charset=utf-8");
    res.set("Content-Disposition", `attachment; filename="${out.filename}"`);
    res.send("\ufeff" + out.csv); // BOM so Excel reads names with accents correctly
  }));

  router.get("/admin/beta/settings", admin, wrap(async (req, res) => {
    res.json({ settings: await dashService().adminSettings() });
  }));
  router.post("/admin/beta/settings", admin, wrap(async (req, res) => {
    res.json({ settings: await dashService().saveSettings(req.body, req.admin.label) });
  }));

  return router;
}

module.exports = createBetaRouter;
module.exports.createBetaRouter = createBetaRouter;
