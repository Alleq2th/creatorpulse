// 30-Day Creator Beta Programme endpoints. Logic lives in
// services/betaProgramme.js; this file only maps HTTP onto it.
//
// Public:
//   POST /api/beta/apply              submit an application
//   POST /api/beta/invite/validate    check an invitation code
//   POST /api/beta/register           create the account with a code
// Signed-in creator (Authorization: Bearer <token>):
//   GET  /api/beta/me                 beta status and days left
//   POST /api/beta/activate           start the 30 days
// Admin (lib/adminAuth.js):
//   GET  /api/admin/beta/session
//   GET  /api/admin/beta/applications[?status=&q=]
//   GET  /api/admin/beta/applications/:id
//   POST /api/admin/beta/applications/:id/status   { status }
//   POST /api/admin/beta/applications/:id/invite   { send?: boolean }  new code, emailed unless send:false
//   GET  /api/admin/beta/email                     is automatic invitation email set up?
//   POST /api/admin/beta/applications/:id/notes    { text }
const express = require("express");
const { createClient } = require("@supabase/supabase-js");
const { createBetaService, BetaError, NICHES, CONTENT_TYPES, POSTING_FREQUENCIES, BETA_DAYS } = require("../services/betaProgramme");
const { requireAdmin } = require("../lib/adminAuth");
const { createMailer } = require("../lib/inviteMailer");
const { getAuthedUser } = require("../lib/requestAuth");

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

  // Public address for the sign-up link in invitation emails. APP_URL wins,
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
  const codeLimiter = limiter({ windowMs: 15 * 60 * 1000, max: opts.codeLimit || 20, message: { error: "Too many code attempts. Try again in 15 minutes." } });

  function service(req) {
    const db = getDb();
    if (!db) throw new BetaError(503, "The beta programme isn't available right now (database not configured).", "NOT_CONFIGURED");
    return createBetaService({ db, authDb: getAuthDb(), now, mailer, appUrl: appUrlFor(req) });
  }
  function publicEmailStatus() {
    const st = mailer.status();
    return st.configured
      ? { configured: true, provider: st.providerLabel || st.provider, from: st.from }
      : { configured: false, problem: st.problem || "Automatic email is not set up." };
  }
  function fail(res, e) {
    if (e instanceof BetaError) return res.status(e.status).json({ error: e.message, code: e.code, ...(e.fields ? { fields: e.fields } : {}) });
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
  router.get("/beta/options", (_req, res) => res.json({ niches: NICHES, contentTypes: CONTENT_TYPES, postingFrequencies: POSTING_FREQUENCIES, betaDays: BETA_DAYS }));

  router.post("/beta/apply", applyLimiter, wrap(async (req, res) => {
    // Honeypot: a hidden field people never fill. Bots get a quiet success.
    if (req.body && typeof req.body.website === "string" && req.body.website.trim()) return res.json({ ok: true });
    const out = await service().submitApplication(req.body);
    res.status(201).json({ ok: true, application: out });
  }));

  router.post("/beta/invite/validate", codeLimiter, wrap(async (req, res) => {
    res.json(await service().validateInvite(req.body && req.body.code));
  }));

  router.post("/beta/register", codeLimiter, wrap(async (req, res) => {
    const b = req.body || {};
    const out = await service().register({ code: b.code, password: b.password, name: b.name });
    const s = out.session;
    res.status(201).json({
      ok: true,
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
    res.json({ beta: await service().statusForUser(user.id) });
  }));

  router.post("/beta/activate", wrap(async (req, res) => {
    const user = await creator(req);
    res.json({ ok: true, beta: await service().activate(user.id) });
  }));

  // ── Admin ────────────────────────────────────────────────────────────────
  const admin = requireAdmin(getDb, env);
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
  router.post("/admin/beta/applications/:id/invite", admin, wrap(async (req, res) => {
    res.json(await service(req).regenerateInvite(idParam(req), { send: !(req.body && req.body.send === false) }));
  }));
  router.post("/admin/beta/applications/:id/notes", admin, wrap(async (req, res) => {
    res.json({ application: await service().addNote(idParam(req), req.body && req.body.text, req.admin.label) });
  }));

  return router;
}

module.exports = createBetaRouter;
module.exports.createBetaRouter = createBetaRouter;
