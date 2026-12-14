// 30-Day Creator Beta Programme: applications, review, invitation codes,
// registration and the 30-day access window.
//
// Beta creators are ordinary Supabase Auth users. The only table here is
// public.beta_applications (docs/sql/beta_programme.sql), which links to the
// auth user once they register. Everything that touches the database goes
// through createBetaService(), so routes/beta.js stays thin and the whole flow
// can be tested with an in-memory stand-in for Supabase.
const crypto = require("crypto");
const { buildInviteEmail } = require("../lib/inviteMailer");

const TABLE = "beta_applications";
const BETA_DAYS = 30;
const INVITE_VALID_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

const NICHES = ["News", "Sports", "Finance", "Business", "Technology", "AI", "Education", "Health", "Entertainment", "Politics", "Science", "Gaming", "History", "Other"];
const CONTENT_TYPES = ["Short-form video", "Long-form video", "Carousels and images", "Live streams", "Podcasts", "A mix of formats"];
const POSTING_FREQUENCIES = ["Several times a day", "Daily", "A few times a week", "Weekly", "A few times a month"];
const STATUSES = ["pending", "approved", "rejected", "registered", "active"];

// Which review decisions an admin can make from each status. Registered and
// active creators are past review, so they can't be flipped back here.
const ADMIN_TRANSITIONS = {
  pending: ["approved", "rejected"],
  approved: ["rejected", "pending"],
  rejected: ["pending", "approved"],
  registered: [],
  active: [],
};

// Columns an admin screen may see. invite_code_hash is never sent anywhere.
const ADMIN_COLUMNS = "id,created_at,updated_at,full_name,email,country,tiktok_username,other_social,niche,niche_other,content_type,posting_frequency,motivation,status,reviewed_at,reviewed_by,notes,invite_code_hint,invite_created_at,invite_expires_at,invite_email_status,invite_email_sent_at,invite_email_last_attempt_at,invite_email_attempts,invite_email_error,invite_email_provider,user_id,registered_at,activated_at,expires_at";

// Invitation email delivery states (invite_email_status).
const EMAIL_STATUSES = ["sending", "sent", "failed", "not_configured"];
const EMAIL_RESET = { invite_email_status: null, invite_email_sent_at: null, invite_email_last_attempt_at: null, invite_email_attempts: 0, invite_email_error: null, invite_email_provider: null, invite_email_message_id: null };

class BetaError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code || "BETA_ERROR";
  }
}

// ── Input ───────────────────────────────────────────────────────────────────
function clean(v, max) {
  if (typeof v !== "string") return "";
  return v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}
function cleanMultiline(v, max) {
  if (typeof v !== "string") return "";
  return v.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, max);
}
function normEmail(v) {
  return clean(v, 254).toLowerCase();
}
function isEmail(v) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
}
function handle(v) {
  return clean(v, 60).replace(/^@+/, "");
}

// Returns { value } with the cleaned application, or { errors } keyed by field.
function validateApplication(body) {
  const b = body || {};
  const errors = {};
  const value = {
    full_name: clean(b.fullName, 120),
    email: normEmail(b.email),
    country: clean(b.country, 80),
    tiktok_username: handle(b.tiktokUsername),
    other_social: clean(b.otherSocial, 120) || null,
    niche: clean(b.niche, 40),
    niche_other: clean(b.nicheOther, 60) || null,
    content_type: clean(b.contentType, 60),
    posting_frequency: clean(b.postingFrequency, 60),
    motivation: cleanMultiline(b.motivation, 2000),
  };
  if (value.full_name.length < 2) errors.fullName = "Enter your full name.";
  if (!isEmail(value.email)) errors.email = "Enter a valid email address.";
  if (value.country.length < 2) errors.country = "Enter your country.";
  if (!/^[A-Za-z0-9._]{2,30}$/.test(value.tiktok_username)) errors.tiktokUsername = "Enter your TikTok username (letters, numbers, dots and underscores).";
  if (!NICHES.includes(value.niche)) errors.niche = "Choose your main niche.";
  if (value.niche !== "Other") value.niche_other = null;
  else if (!value.niche_other) errors.nicheOther = "Tell us your niche.";
  if (!CONTENT_TYPES.includes(value.content_type)) errors.contentType = "Choose the content you make.";
  if (!POSTING_FREQUENCIES.includes(value.posting_frequency)) errors.postingFrequency = "Choose how often you post.";
  if (value.motivation.length < 20) errors.motivation = "Tell us a little more (at least 20 characters).";
  return Object.keys(errors).length ? { errors } : { value };
}

// ── Invitation codes ────────────────────────────────────────────────────────
// 12 characters from a 31-symbol alphabet with no look-alikes (0/O, 1/I/L):
// about 59 bits, shown as CPB-XXXX-XXXX-XXXX.
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function generateInviteCode() {
  const bytes = crypto.randomBytes(12);
  let s = "";
  for (let i = 0; i < 12; i++) s += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return `CPB-${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}
// Accepts the code however it was typed: any case, spaces, missing dashes.
function normalizeInviteCode(input) {
  const raw = String(input || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const body = raw.startsWith("CPB") ? raw.slice(3) : raw;
  if (body.length !== 12) return null;
  for (const ch of body) if (!CODE_ALPHABET.includes(ch)) return null;
  return `CPB-${body.slice(0, 4)}-${body.slice(4, 8)}-${body.slice(8)}`;
}
function hashInviteCode(code) {
  return crypto.createHash("sha256").update(`creatorpulse-beta:${code}`).digest("hex");
}

// ── Beta window ─────────────────────────────────────────────────────────────
// What the creator (and the admin list) sees about the 30 days.
function betaSummary(row, nowMs) {
  if (!row) return null;
  const now = nowMs == null ? Date.now() : nowMs;
  let betaStatus = row.status;
  let remainingDays = null;
  if (row.status === "active" && row.expires_at) {
    const left = new Date(row.expires_at).getTime() - now;
    remainingDays = Math.max(0, Math.ceil(left / DAY_MS));
    if (left <= 0) betaStatus = "expired";
  } else if (row.status === "registered") {
    remainingDays = BETA_DAYS; // not started yet
  }
  return {
    applicationId: row.id,
    status: row.status,
    betaStatus,
    activatedAt: row.activated_at || null,
    expiresAt: row.expires_at || null,
    remainingDays,
    betaDays: BETA_DAYS,
  };
}

function adminView(row, nowMs) {
  if (!row) return null;
  const { invite_code_hash, ...rest } = row;
  return { ...rest, notes: Array.isArray(row.notes) ? row.notes : [], beta: betaSummary(row, nowMs), allowedTransitions: ADMIN_TRANSITIONS[row.status] || [] };
}

function isDuplicateError(error) {
  if (!error) return false;
  return error.code === "23505" || /duplicate key|already exists|unique/i.test(String(error.message || ""));
}
function isEmailTaken(error) {
  if (!error) return false;
  return error.code === "email_exists" || error.code === "user_already_exists" || error.status === 422 && /already/i.test(String(error.message || "")) || /already (been )?registered|already exists/i.test(String(error.message || ""));
}

// ── Service ────────────────────────────────────────────────────────────────
// deps:
//   db      - Supabase client with the service-role key (tables + auth.admin)
//   authDb  - a client used only for password sign-in. It must not keep a
//             session, so signing a creator in can never change whose rights
//             the service-role client runs with.
//   now     - clock, for tests
// mailer: lib/inviteMailer.js createMailer() (optional). appUrl: public base
// address for the sign-up link in the email.
function emailSummary(row) {
  return { status: row.invite_email_status || null, sentAt: row.invite_email_sent_at || null, error: row.invite_email_error || null, attempts: Number(row.invite_email_attempts) || 0 };
}

function createBetaService({ db, authDb, now = () => Date.now(), mailer = null, appUrl = "" }) {
  if (!db) throw new Error("createBetaService needs a Supabase client");
  const signer = authDb || db;
  const iso = (ms) => new Date(ms).toISOString();

  async function getById(id) {
    const { data, error } = await db.from(TABLE).select("*").eq("id", id).maybeSingle();
    if (error) throw new BetaError(500, "Couldn't load the application.", "DB_ERROR");
    return data || null;
  }
  async function getByInvite(code) {
    const norm = normalizeInviteCode(code);
    if (!norm) return null;
    const { data, error } = await db.from(TABLE).select("*").eq("invite_code_hash", hashInviteCode(norm)).maybeSingle();
    if (error) throw new BetaError(500, "Couldn't check the code.", "DB_ERROR");
    return data || null;
  }
  async function getByUser(userId) {
    const { data, error } = await db.from(TABLE).select("*").eq("user_id", userId).maybeSingle();
    if (error) throw new BetaError(500, "Couldn't load your beta status.", "DB_ERROR");
    return data || null;
  }
  // Conditional update: only applies while the row is still in `fromStatus`,
  // so two admins (or a double-click) can't both win.
  async function updateIf(id, fromStatus, patch, extraNullCol) {
    let q = db.from(TABLE).update(patch).eq("id", id).eq("status", fromStatus);
    if (extraNullCol) q = q.is(extraNullCol, null);
    const { data, error } = await q.select("*");
    if (error) {
      if (isDuplicateError(error)) throw new BetaError(409, "That change clashes with another application.", "CONFLICT");
      throw new BetaError(500, "Couldn't save the change.", "DB_ERROR");
    }
    return (data && data[0]) || null;
  }

  function invitePatch() {
    const code = generateInviteCode();
    const t = now();
    return {
      code,
      patch: {
        invite_code_hash: hashInviteCode(code),
        invite_code_hint: code.slice(-4),
        invite_created_at: iso(t),
        invite_expires_at: iso(t + INVITE_VALID_DAYS * DAY_MS),
      },
    };
  }

  function signupLink(code) {
    const base = String(appUrl || "").trim().replace(/\/+$/, "");
    if (!/^https?:\/\//i.test(base)) return null;
    return `${base}/beta/register?code=${encodeURIComponent(code)}`;
  }

  // Email the code that was just issued. Never throws: the approval has
  // already been saved, so a provider problem is recorded on the application
  // (and shown to the admin, who still has the code to share by hand).
  // Every write is tied to this code's hash, so a slow send for an old code
  // can never overwrite the status of a newer one.
  async function deliverInvite(row, code) {
    const hash = hashInviteCode(code);
    const t = now();
    const tied = (patch) => db.from(TABLE).update(patch).eq("id", row.id).eq("invite_code_hash", hash).select("*")
      .then(({ data }) => (data && data[0]) || null, () => null);
    const st = mailer ? mailer.status() : { configured: false, problem: "Automatic email is not set up." };
    if (!st.configured) {
      const saved = await tied({ invite_email_status: "not_configured", invite_email_error: `Automatic email is not set up. ${st.problem || ""}`.trim(), invite_email_last_attempt_at: iso(t) });
      return saved || row;
    }
    const attempts = (Number(row.invite_email_attempts) || 0) + 1;
    await tied({ invite_email_status: "sending", invite_email_error: null, invite_email_last_attempt_at: iso(t), invite_email_attempts: attempts, invite_email_provider: st.provider });
    let patch;
    try {
      const email = buildInviteEmail({ fullName: row.full_name, code, link: signupLink(code), expiresAt: row.invite_expires_at, betaDays: BETA_DAYS });
      const sent = await mailer.send({ to: row.email, ...email });
      patch = { invite_email_status: "sent", invite_email_sent_at: iso(now()), invite_email_error: null, invite_email_message_id: sent.messageId ? String(sent.messageId).slice(0, 200) : null };
    } catch (e) {
      patch = { invite_email_status: "failed", invite_email_error: String((e && e.message) || "The email couldn't be sent.").slice(0, 400) };
    }
    return (await tied(patch)) || (await getById(row.id)) || row;
  }

  // Public: a creator applies.
  async function submitApplication(body) {
    const { value, errors } = validateApplication(body);
    if (errors) {
      const e = new BetaError(400, "Please check the highlighted fields.", "VALIDATION");
      e.fields = errors;
      throw e;
    }
    const { data: open, error: openErr } = await db.from(TABLE).select("id,status").eq("email", value.email).in("status", ["pending", "approved", "registered", "active"]).limit(1);
    if (openErr) throw new BetaError(500, "Couldn't save your application. Please try again.", "DB_ERROR");
    if (open && open.length) throw new BetaError(409, "We already have an application for this email. We'll be in touch once it's reviewed.", "DUPLICATE");
    const { data, error } = await db.from(TABLE).insert({ ...value, status: "pending" }).select("id,created_at,status").single();
    if (error) {
      if (isDuplicateError(error)) throw new BetaError(409, "We already have an application for this email. We'll be in touch once it's reviewed.", "DUPLICATE");
      throw new BetaError(500, "Couldn't save your application. Please try again.", "DB_ERROR");
    }
    return { id: data.id, status: data.status, createdAt: data.created_at };
  }

  // Admin: list, newest first. Filtering by text happens here rather than in
  // SQL so no user input is ever spliced into a query filter.
  async function listApplications({ status, q } = {}) {
    let query = db.from(TABLE).select(ADMIN_COLUMNS);
    if (status && STATUSES.includes(status)) query = query.eq("status", status);
    const { data, error } = await query.order("created_at", { ascending: false }).limit(1000);
    if (error) throw new BetaError(500, "Couldn't load applications.", "DB_ERROR");
    let rows = data || [];
    const needle = clean(q, 80).toLowerCase();
    if (needle) rows = rows.filter((r) => [r.full_name, r.email, r.tiktok_username, r.country, r.niche].some((f) => String(f || "").toLowerCase().includes(needle)));
    const counts = Object.fromEntries(STATUSES.map((s) => [s, 0]));
    const { data: all } = await db.from(TABLE).select("status").limit(10000);
    for (const r of all || []) if (counts[r.status] != null) counts[r.status]++;
    const t = now();
    return { applications: rows.map((r) => adminView(r, t)), counts };
  }

  async function getApplication(id) {
    const row = await getById(id);
    if (!row) throw new BetaError(404, "Application not found.", "NOT_FOUND");
    return adminView(row, now());
  }

  // Admin: approve / reject / back to pending. Approving issues a code, which
  // is returned once here and never stored in readable form.
  async function setStatus(id, nextStatus, adminLabel) {
    const row = await getById(id);
    if (!row) throw new BetaError(404, "Application not found.", "NOT_FOUND");
    const allowed = ADMIN_TRANSITIONS[row.status] || [];
    if (!allowed.includes(nextStatus)) throw new BetaError(409, `An application that is ${row.status} can't be moved to ${nextStatus}.`, "BAD_TRANSITION");
    const patch = { status: nextStatus, reviewed_at: iso(now()), reviewed_by: adminLabel || "admin" };
    let code = null;
    if (nextStatus === "approved") {
      const inv = invitePatch();
      code = inv.code;
      Object.assign(patch, inv.patch);
    } else {
      // Rejecting or reopening withdraws any outstanding code.
      Object.assign(patch, { invite_code_hash: null, invite_code_hint: null, invite_created_at: null, invite_expires_at: null }, EMAIL_RESET);
    }
    if (nextStatus === "approved") Object.assign(patch, EMAIL_RESET);
    let updated = await updateIf(id, row.status, patch);
    if (!updated) throw new BetaError(409, "Someone else changed this application. Refresh and try again.", "STALE");
    if (code) updated = await deliverInvite(updated, code);
    return { application: adminView(updated, now()), inviteCode: code, email: emailSummary(updated) };
  }

  // Admin: a fresh code for an approved creator (lost or failed email,
  // expired code), emailed to them unless send is false. Codes are stored
  // only as a hash, so "resend" always means a new code; the previous one
  // stops working immediately.
  async function regenerateInvite(id, { send = true } = {}) {
    const row = await getById(id);
    if (!row) throw new BetaError(404, "Application not found.", "NOT_FOUND");
    if (row.status !== "approved") throw new BetaError(409, "Invitations can only be sent to approved applications.", "BAD_STATUS");
    if (send && row.invite_email_status === "sending" && row.invite_email_last_attempt_at && now() - new Date(row.invite_email_last_attempt_at).getTime() < 60 * 1000) {
      throw new BetaError(409, "An invitation email is already being sent. Wait a moment, then refresh.", "SENDING");
    }
    const inv = invitePatch();
    let updated = await updateIf(id, "approved", { ...inv.patch, ...(send ? {} : { invite_email_status: null, invite_email_error: null }) });
    if (!updated) throw new BetaError(409, "Someone else changed this application. Refresh and try again.", "STALE");
    if (send) updated = await deliverInvite(updated, inv.code);
    return { application: adminView(updated, now()), inviteCode: inv.code, email: emailSummary(updated) };
  }
  function emailStatus() {
    return mailer ? mailer.status() : { configured: false, problem: "Automatic email is not set up." };
  }

  async function addNote(id, text, adminLabel) {
    const note = cleanMultiline(text, 2000);
    if (!note) throw new BetaError(400, "Write a note first.", "VALIDATION");
    const row = await getById(id);
    if (!row) throw new BetaError(404, "Application not found.", "NOT_FOUND");
    const notes = [...(Array.isArray(row.notes) ? row.notes : []), { at: iso(now()), by: adminLabel || "admin", text: note }];
    const updated = await updateIf(id, row.status, { notes });
    if (!updated) throw new BetaError(409, "Someone else changed this application. Refresh and try again.", "STALE");
    return adminView(updated, now());
  }

  // Public: is this code usable? Returns who it's for, so the creator can
  // confirm it's theirs before setting a password.
  async function checkInvite(code) {
    if (!normalizeInviteCode(code)) throw new BetaError(400, "That doesn't look like a CreatorPulse invitation code. It should look like CPB-XXXX-XXXX-XXXX.", "BAD_CODE");
    const row = await getByInvite(code);
    if (!row || row.status !== "approved" || row.user_id) throw new BetaError(404, "This invitation code isn't valid. It may have been used or replaced. Contact the CreatorPulse team for a new one.", "INVALID_CODE");
    if (row.invite_expires_at && new Date(row.invite_expires_at).getTime() <= now()) throw new BetaError(410, "This invitation code has expired. Ask the CreatorPulse team for a new one.", "EXPIRED_CODE");
    return row;
  }
  async function validateInvite(code) {
    const row = await checkInvite(code);
    return { valid: true, email: row.email, fullName: row.full_name, inviteExpiresAt: row.invite_expires_at };
  }

  async function signIn(email, password) {
    const { data, error } = await signer.auth.signInWithPassword({ email, password });
    if (error || !data || !data.session) return null;
    return data;
  }

  // Public: create the account for an approved application and link it.
  // The email always comes from the application, never from the request.
  async function register({ code, password, name }) {
    const row = await checkInvite(code);
    const pw = typeof password === "string" ? password : "";
    if (pw.length < 8) throw new BetaError(400, "Choose a password of at least 8 characters.", "WEAK_PASSWORD");
    if (pw.length > 72) throw new BetaError(400, "Passwords can be at most 72 characters.", "WEAK_PASSWORD");
    const displayName = clean(name, 120) || row.full_name;

    let userId = null;
    let createdNow = false;
    const { data: created, error: createErr } = await db.auth.admin.createUser({
      email: row.email,
      password: pw,
      // The code was sent to this address by the team, which is what proves
      // the creator owns it, so no second confirmation email is needed.
      email_confirm: true,
      user_metadata: { name: displayName, niches: [], platforms: [], primaryPlatform: "", postsPerDay: 3, betaApplicationId: row.id },
    });
    if (createErr) {
      if (!isEmailTaken(createErr)) throw new BetaError(502, "Couldn't create your account. Please try again.", "AUTH_ERROR");
      // They already have a regular CreatorPulse account: link that one,
      // provided they prove it's theirs with its password.
      const existing = await signIn(row.email, pw);
      if (!existing) throw new BetaError(409, `${row.email} already has a CreatorPulse account. Enter that account's password to add the beta to it.`, "ACCOUNT_EXISTS");
      userId = existing.user.id;
    } else {
      userId = created.user.id;
      createdNow = true;
    }

    const already = await getByUser(userId);
    if (already && already.id !== row.id) {
      if (createdNow) await db.auth.admin.deleteUser(userId).catch(() => {});
      throw new BetaError(409, "This account is already part of the beta.", "ALREADY_LINKED");
    }

    const t = now();
    const linked = await updateIf(row.id, "approved", {
      status: "registered",
      user_id: userId,
      registered_at: iso(t),
      invite_code_hash: null, // single use
    }, "user_id");
    if (!linked) {
      if (createdNow) await db.auth.admin.deleteUser(userId).catch(() => {});
      throw new BetaError(409, "This invitation code was just used. If that wasn't you, contact the CreatorPulse team.", "CODE_USED");
    }

    const session = await signIn(row.email, pw);
    return { application: betaSummary(linked, t), session, email: row.email, name: displayName };
  }

  // Signed-in creator starts their 30 days. Pressing it twice is harmless.
  async function activate(userId) {
    const row = await getByUser(userId);
    if (!row) throw new BetaError(404, "This account isn't part of the beta.", "NOT_BETA");
    if (row.status === "active") return betaSummary(row, now());
    if (row.status !== "registered") throw new BetaError(409, "This beta place can't be activated.", "BAD_STATUS");
    const t = now();
    const updated = await updateIf(row.id, "registered", { status: "active", activated_at: iso(t), expires_at: iso(t + BETA_DAYS * DAY_MS) });
    if (!updated) {
      const again = await getByUser(userId);
      if (again && again.status === "active") return betaSummary(again, now());
      throw new BetaError(409, "Couldn't activate. Please try again.", "STALE");
    }
    return betaSummary(updated, t);
  }

  async function statusForUser(userId) {
    return betaSummary(await getByUser(userId), now());
  }

  return { submitApplication, listApplications, getApplication, setStatus, regenerateInvite, emailStatus, addNote, validateInvite, register, activate, statusForUser };
}

module.exports = {
  createBetaService,
  emailSummary,
  EMAIL_STATUSES,
  validateApplication,
  generateInviteCode,
  normalizeInviteCode,
  hashInviteCode,
  betaSummary,
  BetaError,
  NICHES,
  CONTENT_TYPES,
  POSTING_FREQUENCIES,
  STATUSES,
  ADMIN_TRANSITIONS,
  BETA_DAYS,
  INVITE_VALID_DAYS,
};
