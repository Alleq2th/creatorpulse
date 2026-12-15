// 30-Day Creator Beta Programme: applications, review, joining and the
// 30-day access window.
//
// There are no invitation codes. Once an application is approved, the
// creator joins with the same email address they applied with: either on the
// Join page (email + password) or simply by signing in to CreatorPulse with
// that email. Joining starts their 30 days straight away. The programme is
// always 30 days; admins can't change the length for everyone.
//
// Beta creators are ordinary Supabase Auth users. The only table here is
// public.beta_applications (docs/sql/beta_programme.sql), which links to the
// auth user once they register. Everything that touches the database goes
// through createBetaService(), so routes/beta.js stays thin and the whole flow
// can be tested with an in-memory stand-in for Supabase.
const { buildApprovalEmail, buildReminderEmail } = require("../lib/inviteMailer");

const TABLE = "beta_applications";
const BETA_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

const NICHES = ["News", "Sports", "Finance", "Business", "Technology", "AI", "Education", "Health", "Entertainment", "Politics", "Science", "Gaming", "History", "Other"];
const CONTENT_TYPES = ["Short-form video", "Long-form video", "Carousels and images", "Live streams", "Podcasts", "A mix of formats"];
const POSTING_FREQUENCIES = ["Several times a day", "Daily", "A few times a week", "Weekly", "A few times a month"];
const STATUSES = ["pending", "approved", "rejected", "registered", "active", "completed", "expired", "revoked"];
// Statuses that mean the creator has (or had) an account in the programme.
const PARTICIPANT_STATUSES = ["registered", "active", "completed", "expired", "revoked"];
// The programme is over for these: their account, content and feedback are
// kept, but beta-only features (tracking, new feedback, community) stop.
const ENDED_STATUSES = ["completed", "expired", "revoked"];

// Programme settings (stored in beta_settings). The length is fixed at 30
// days; only the completion rule (how many days count as "completed") can be
// changed.
const SETTINGS_TABLE = "beta_settings";
const PROGRAMME_DEFAULTS = { programmeDays: BETA_DAYS, completionPercent: 50 };
const PROGRAMME_LIMITS = { completionPercent: [10, 100] };
// Reminders: at most one per creator per day.
const REMINDER_GAP_MS = 20 * 60 * 60 * 1000;
// The short end-of-beta question shows from this many days before the end.
const SURVEY_DAYS_BEFORE_END = 3;
const SURVEY_PAY = ["yes", "maybe", "no"];
const SURVEY_PRICES = ["Nothing, only if it's free", "Under $5 a month", "$5 to $10 a month", "$10 to $20 a month", "More than $20 a month"];
const MAX_TOTAL_DAYS = 365; // matches the day_number check in the database
const MAX_EXTEND_DAYS = 60;

// Which review decisions an admin can make from each status. Registered and
// active creators are past review, so they can't be flipped back here.
const ADMIN_TRANSITIONS = {
  pending: ["approved", "rejected"],
  approved: ["rejected", "pending"],
  rejected: ["pending", "approved"],
  registered: [],
  active: [],
  completed: [],
  expired: [],
  revoked: [],
};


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

// ── Beta window ─────────────────────────────────────────────────────────────
// How many days this creator's programme lasts, extensions included. Taken
// from the window itself once it has started, so an extension simply moves
// expires_at and every count follows.
function totalDays(row) {
  if (row && row.activated_at && row.expires_at) {
    const n = Math.round((Date.parse(row.expires_at) - Date.parse(row.activated_at)) / DAY_MS);
    if (n >= 1) return Math.min(MAX_TOTAL_DAYS, n);
  }
  const p = Number(row && row.programme_days);
  return Number.isInteger(p) && p >= 1 ? p : BETA_DAYS;
}

// Whether the creator can still use beta-only features right now.
function isLive(row, nowMs) {
  if (!row || row.status !== "active" || !row.expires_at) return false;
  return Date.parse(row.expires_at) > (nowMs == null ? Date.now() : nowMs);
}

// What the creator (and the admin list) sees about their programme window.
function betaSummary(row, nowMs) {
  if (!row) return null;
  const now = nowMs == null ? Date.now() : nowMs;
  let betaStatus = row.status;
  let remainingDays = null;
  const days = totalDays(row);
  if (row.status === "active" && row.expires_at) {
    const left = new Date(row.expires_at).getTime() - now;
    remainingDays = Math.max(0, Math.ceil(left / DAY_MS));
    if (left <= 0) betaStatus = "expired";
  } else if (row.status === "registered") {
    remainingDays = days; // not started yet
  } else if (ENDED_STATUSES.includes(row.status)) {
    remainingDays = 0;
  }
  const survey = {
    answeredAt: row.survey_answered_at || null,
    // Shown near the end of the programme and after it, until answered.
    due: !row.survey_answered_at && (
      (betaStatus === "active" && remainingDays != null && remainingDays <= SURVEY_DAYS_BEFORE_END) ||
      betaStatus === "completed" || betaStatus === "expired"),
  };
  return {
    applicationId: row.id,
    status: row.status,
    betaStatus,
    survey,
    activatedAt: row.activated_at || null,
    expiresAt: row.expires_at || null,
    completedAt: row.completed_at || null,
    revokedAt: row.revoked_at || null,
    remainingDays,
    betaDays: days,
    ended: ENDED_STATUSES.includes(betaStatus),
  };
}

// ── Programme settings ─────────────────────────────────────────────────────
function clampInt(v, [lo, hi]) {
  const n = Number(v);
  return Number.isInteger(n) && n >= lo && n <= hi ? n : null;
}
async function readProgrammeSettings(db) {
  const out = { ...PROGRAMME_DEFAULTS };
  if (!db) return out;
  try {
    const { data } = await db.from(SETTINGS_TABLE).select("key,value").in("key", ["completion_percent"]);
    for (const r of data || []) {
      if (r.key === "completion_percent") { const n = clampInt(Number(r.value), PROGRAMME_LIMITS.completionPercent); if (n) out.completionPercent = n; }
    }
  } catch (_) { /* defaults */ }
  return out;
}
// Days a creator must complete for their programme to count as completed
// rather than expired.
function completionTarget(days, percent) {
  return Math.max(1, Math.ceil((days * percent) / 100));
}

// Closes one creator's programme once their window has passed: marks it
// completed (enough testing days done) or expired, and keeps everything else.
// Conditional on the row still being active, so it is safe to run from many
// requests at once. Returns the row as it now is.
async function finalizeIfEnded(db, row, nowMs, settings) {
  if (!row || row.status !== "active" || !row.expires_at) return row;
  const t = nowMs == null ? Date.now() : nowMs;
  if (Date.parse(row.expires_at) > t) return row;
  const st = settings || await readProgrammeSettings(db);
  const { data: done } = await db.from("beta_daily_progress").select("day_number").eq("application_id", row.id).limit(MAX_TOTAL_DAYS + 5);
  const completed = (done || []).length >= completionTarget(totalDays(row), st.completionPercent);
  const { data } = await db.from(TABLE).update({ status: completed ? "completed" : "expired", completed_at: new Date(t).toISOString() })
    .eq("id", row.id).eq("status", "active").select("*");
  if (data && data[0]) return data[0];
  const { data: again } = await db.from(TABLE).select("*").eq("id", row.id).maybeSingle();
  return again || row;
}

// Closes every programme whose window has passed. Cheap when nothing is due.
async function sweepEnded(db, nowMs) {
  const t = nowMs == null ? Date.now() : nowMs;
  const { data, error } = await db.from(TABLE).select("*").eq("status", "active").limit(5000);
  if (error || !data) return 0;
  const due = data.filter((r) => r.expires_at && Date.parse(r.expires_at) <= t);
  if (!due.length) return 0;
  const st = await readProgrammeSettings(db);
  let n = 0;
  for (const r of due) { const out = await finalizeIfEnded(db, r, t, st); if (out && out.status !== "active") n++; }
  return n;
}

function adminView(row, nowMs) {
  if (!row) return null;
  const { invite_code_hash, ...rest } = row;
  return { ...rest, notes: Array.isArray(row.notes) ? row.notes : [], beta: betaSummary(row, nowMs), allowedTransitions: ADMIN_TRANSITIONS[row.status] || [], canExtend: !!row.activated_at && row.status !== "registered", canRevoke: ["registered", "active", "completed", "expired"].includes(row.status), canRestore: row.status === "revoked", canRemind: isLive(row, nowMs) };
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

  function link(path) {
    const base = String(appUrl || "").trim().replace(/\/+$/, "");
    if (!/^https?:\/\//i.test(base)) return null;
    return base + path;
  }
  function mailStatus() {
    return mailer ? mailer.status() : { configured: false, problem: "Automatic email is not set up." };
  }

  // Email "you're approved, join with this email". Never throws: the approval
  // is already saved, so a provider problem is recorded on the application
  // and shown to the admin. Writes only apply while the application is still
  // approved and not yet joined.
  async function deliverApproval(row) {
    const t = now();
    const tied = (patch) => db.from(TABLE).update(patch).eq("id", row.id).eq("status", "approved").select("*")
      .then(({ data }) => (data && data[0]) || null, () => null);
    const st = mailStatus();
    if (!st.configured) {
      const saved = await tied({ invite_email_status: "not_configured", invite_email_error: `Automatic email is not set up. ${st.problem || ""}`.trim(), invite_email_last_attempt_at: iso(t) });
      return saved || row;
    }
    const attempts = (Number(row.invite_email_attempts) || 0) + 1;
    await tied({ invite_email_status: "sending", invite_email_error: null, invite_email_last_attempt_at: iso(t), invite_email_attempts: attempts, invite_email_provider: st.provider });
    let patch;
    try {
      const email = buildApprovalEmail({ fullName: row.full_name, email: row.email, link: link("/beta/register.html?email=" + encodeURIComponent(row.email)), betaDays: BETA_DAYS });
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
    const { data: open, error: openErr } = await db.from(TABLE).select("id,status").eq("email", value.email).in("status", ["pending", "approved", "registered", "active", "completed", "expired", "revoked"]).limit(1);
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
    await sweepEnded(db, now());
    // "*" rather than a column list, so the list keeps working whether or not
    // the latest database update has been run. adminView drops the code hash.
    let query = db.from(TABLE).select("*");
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

  // Admin: approve / reject / back to pending. Approving emails the creator
  // (when email is set up) to say they can join with their email.
  async function setStatus(id, nextStatus, adminLabel) {
    const row = await getById(id);
    if (!row) throw new BetaError(404, "Application not found.", "NOT_FOUND");
    const allowed = ADMIN_TRANSITIONS[row.status] || [];
    if (!allowed.includes(nextStatus)) throw new BetaError(409, `An application that is ${row.status} can't be moved to ${nextStatus}.`, "BAD_TRANSITION");
    const patch = { status: nextStatus, reviewed_at: iso(now()), reviewed_by: adminLabel || "admin", ...EMAIL_RESET };
    let updated = await updateIf(id, row.status, patch);
    if (!updated) throw new BetaError(409, "Someone else changed this application. Refresh and try again.", "STALE");
    if (nextStatus === "approved") updated = await deliverApproval(updated);
    return { application: adminView(updated, now()), email: emailSummary(updated) };
  }

  // Admin: send the "you're approved" email again.
  async function resendApproval(id) {
    const row = await getById(id);
    if (!row) throw new BetaError(404, "Application not found.", "NOT_FOUND");
    if (row.status !== "approved") throw new BetaError(409, "Only approved creators who haven't joined yet can be emailed again.", "BAD_STATUS");
    if (!mailStatus().configured) throw new BetaError(409, "Automatic email isn't set up yet, so nothing can be sent. Tell the creator yourself that they can join with their email.", "EMAIL_OFF");
    if (row.invite_email_status === "sending" && row.invite_email_last_attempt_at && now() - new Date(row.invite_email_last_attempt_at).getTime() < 60 * 1000) {
      throw new BetaError(409, "The email is already being sent. Wait a moment, then refresh.", "SENDING");
    }
    const updated = await deliverApproval(row);
    return { application: adminView(updated, now()), email: emailSummary(updated) };
  }
  function emailStatus() { return mailStatus(); }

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

  async function signIn(email, password) {
    const { data, error } = await signer.auth.signInWithPassword({ email, password });
    if (error || !data || !data.session) return null;
    return data;
  }

  // The approved, not-yet-joined application for this email, if any.
  async function approvedFor(email) {
    const em = normEmail(email);
    if (!em) return null;
    const { data, error } = await db.from(TABLE).select("*").eq("email", em).eq("status", "approved").is("user_id", null).limit(1);
    if (error) throw new BetaError(500, "Couldn't check your application.", "DB_ERROR");
    return (data && data[0]) || null;
  }

  // Link an account to its approved application and start the 30 days now.
  // Conditional on the application still being approved and unlinked, so a
  // double tap or two devices can't both win. Returns the row, or null.
  async function linkAndStart(row, userId) {
    const t = now();
    const patch = { status: "active", user_id: userId, registered_at: iso(t), activated_at: iso(t), expires_at: iso(t + BETA_DAYS * DAY_MS), programme_days: BETA_DAYS, invite_code_hash: null };
    try { return await updateIf(row.id, "approved", patch, "user_id"); }
    catch (e) {
      if (e && e.code === "CONFLICT") throw e;
      // Before the admin-workspace database update there is no programme_days
      // column; the window itself still records the length.
      const { programme_days, ...rest } = patch;
      return updateIf(row.id, "approved", rest, "user_id");
    }
  }

  // Public: join the beta with the email you applied with and a password.
  // Creates the CreatorPulse account (or uses the existing one, if the
  // password matches) and starts the 30 days.
  async function join({ email, password, name }) {
    const em = normEmail(email);
    if (!isEmail(em)) { const e = new BetaError(400, "Enter the email address you applied with.", "VALIDATION"); e.fields = { email: "Enter a valid email address." }; throw e; }
    const pw = typeof password === "string" ? password : "";
    if (pw.length < 8) throw new BetaError(400, "Choose a password of at least 8 characters.", "WEAK_PASSWORD");
    if (pw.length > 72) throw new BetaError(400, "Passwords can be at most 72 characters.", "WEAK_PASSWORD");

    const row = await approvedFor(em);
    if (!row) {
      const { data: rows } = await db.from(TABLE).select("status").eq("email", em).order("created_at", { ascending: false }).limit(1);
      const last = rows && rows[0];
      if (!last) throw new BetaError(404, "We don't have a beta application for this email. Check the spelling, or apply first.", "NO_APPLICATION");
      if (last.status === "pending") throw new BetaError(409, "Your application is still being reviewed. We'll let you know as soon as it's approved.", "PENDING");
      if (last.status === "rejected") throw new BetaError(403, "This application wasn't approved for the beta. You can still create a regular CreatorPulse account.", "REJECTED");
      throw new BetaError(409, "You've already joined the beta with this email. Sign in to CreatorPulse to continue.", "ALREADY_JOINED");
    }
    const displayName = clean(name, 120) || row.full_name;

    // Create the account exactly like the regular sign-up does (Supabase
    // signUp), so the same email-confirmation rules apply. The beta never
    // marks an email as confirmed on its own: knowing someone's email is not
    // enough to take their place.
    let userId = null;
    let createdNow = false;
    let session = null;
    const { data: up, error: upErr } = await signer.auth.signUp({
      email: row.email,
      password: pw,
      options: { data: { name: displayName, niches: [], platforms: [], primaryPlatform: "", postsPerDay: 3 } },
    });
    // Supabase hides whether an email is taken when confirmation is on: it
    // returns a user with no identities instead of an error.
    const taken = (upErr && isEmailTaken(upErr)) || (!upErr && up && up.user && Array.isArray(up.user.identities) && up.user.identities.length === 0);
    if (upErr && !taken) {
      if (/password/i.test(String(upErr.message || ""))) throw new BetaError(400, String(upErr.message).slice(0, 200), "WEAK_PASSWORD");
      throw new BetaError(502, "Couldn't create your account. Please try again.", "AUTH_ERROR");
    }
    if (taken) {
      // They already have a regular CreatorPulse account: use that one,
      // provided the password is right.
      const existing = await signIn(row.email, pw);
      if (!existing) throw new BetaError(409, `${row.email} already has a CreatorPulse account. Enter that account's password (or use "Forgot password" in the app).`, "ACCOUNT_EXISTS");
      userId = existing.user.id;
      session = existing;
    } else if (up && up.session && up.user) {
      userId = up.user.id;
      createdNow = true;
      session = { user: up.user, session: up.session };
    } else {
      // Email confirmation is switched on: nothing is linked until they
      // confirm and sign in, which joins them automatically (autoJoin).
      return { application: null, session: null, needsConfirmation: true, email: row.email, name: displayName };
    }

    const already = await getByUser(userId);
    if (already && already.id !== row.id) {
      if (createdNow) await db.auth.admin.deleteUser(userId).catch(() => {});
      throw new BetaError(409, "This account is already part of the beta.", "ALREADY_LINKED");
    }
    const linked = await linkAndStart(row, userId);
    if (!linked) {
      if (createdNow) await db.auth.admin.deleteUser(userId).catch(() => {});
      throw new BetaError(409, "You've already joined the beta with this email. Sign in to CreatorPulse to continue.", "ALREADY_JOINED");
    }
    return { application: betaSummary(linked, now()), session, needsConfirmation: false, email: row.email, name: displayName };
  }

  // Signed-in user: if their email has an approved application, join them
  // automatically (and start a place that was set up but never started).
  // Called when someone signs in and whenever the app checks beta status.
  // Never throws.
  async function autoJoin(user) {
    try {
      if (!user || !user.id) return null;
      const mine = await getByUser(user.id);
      if (mine) {
        if (mine.status === "registered") { await activate(user.id); return getByUser(user.id); }
        return mine;
      }
      const row = await approvedFor(user.email);
      if (!row) return null;
      return await linkAndStart(row, user.id);
    } catch (_) { return null; }
  }

  // Signed-in creator starts their 30 days. Pressing it twice is harmless.
  async function activate(userId) {
    const row = await getByUser(userId);
    if (!row) throw new BetaError(404, "This account isn't part of the beta.", "NOT_BETA");
    if (row.status === "active") return betaSummary(row, now());
    if (row.status !== "registered") throw new BetaError(409, "This beta place can't be activated.", "BAD_STATUS");
    const t = now();
    const days = BETA_DAYS;
    const patch = { status: "active", programme_days: days, activated_at: iso(t), expires_at: iso(t + days * DAY_MS) };
    let updated;
    try { updated = await updateIf(row.id, "registered", patch); }
    catch (e) {
      // Before the admin-workspace database update is run there is no
      // programme_days column; the window itself still records the length.
      const { programme_days, ...rest } = patch;
      updated = await updateIf(row.id, "registered", rest);
    }
    if (!updated) {
      const again = await getByUser(userId);
      if (again && again.status === "active") return betaSummary(again, now());
      throw new BetaError(409, "Couldn't activate. Please try again.", "STALE");
    }
    return betaSummary(updated, t);
  }

  async function statusForUser(userId, user) {
    if (user) await autoJoin(user);
    const row = await getByUser(userId);
    return betaSummary(await finalizeIfEnded(db, row, now()), now());
  }

  function withNote(row, text, adminLabel) {
    return [...(Array.isArray(row.notes) ? row.notes : []), { at: iso(now()), by: adminLabel || "admin", text }];
  }

  // Admin: give a creator more days. Works during the programme, after it has
  // ended (completed or expired) and after access was revoked; the creator is
  // active again until the new end date. Nothing is deleted or reset.
  async function extendAccess(id, days, adminLabel) {
    const n = clampInt(Number(days), [1, MAX_EXTEND_DAYS]);
    if (!n) throw new BetaError(400, `Choose between 1 and ${MAX_EXTEND_DAYS} days.`, "VALIDATION");
    const row = await getById(id);
    if (!row) throw new BetaError(404, "Application not found.", "NOT_FOUND");
    if (!row.activated_at || !["active", "completed", "expired", "revoked"].includes(row.status)) {
      throw new BetaError(409, "Only creators who have started their programme can be extended.", "BAD_STATUS");
    }
    const t = now();
    const from = Math.max(Date.parse(row.expires_at) || t, t);
    const end = from + n * DAY_MS;
    if ((end - Date.parse(row.activated_at)) / DAY_MS > MAX_TOTAL_DAYS) throw new BetaError(400, `A programme can last at most ${MAX_TOTAL_DAYS} days in total.`, "VALIDATION");
    const updated = await updateIf(id, row.status, {
      status: "active", expires_at: iso(end), extended_days: (Number(row.extended_days) || 0) + n,
      completed_at: null, revoked_at: null, revoked_by: null, revoke_reason: null,
      notes: withNote(row, `Extended beta access by ${n} day${n === 1 ? "" : "s"}, to ${iso(end).slice(0, 10)}.`, adminLabel),
    });
    if (!updated) throw new BetaError(409, "Someone else changed this creator. Refresh and try again.", "STALE");
    return adminView(updated, now());
  }

  // Admin: end a creator's beta access now. Their account, content and
  // feedback stay; only beta-only features stop.
  async function revokeAccess(id, reason, adminLabel) {
    const row = await getById(id);
    if (!row) throw new BetaError(404, "Application not found.", "NOT_FOUND");
    if (!["registered", "active", "completed", "expired"].includes(row.status)) throw new BetaError(409, "Only creators with a beta account can have access revoked.", "BAD_STATUS");
    const why = cleanMultiline(reason, 500) || null;
    const updated = await updateIf(id, row.status, {
      status: "revoked", revoked_at: iso(now()), revoked_by: adminLabel || "admin", revoke_reason: why,
      notes: withNote(row, `Revoked beta access${why ? `: ${why}` : "."}`, adminLabel),
    });
    if (!updated) throw new BetaError(409, "Someone else changed this creator. Refresh and try again.", "STALE");
    return adminView(updated, now());
  }

  // Admin: undo a revoke. A creator who never started goes back to
  // registered; one whose window is still open goes back to active. If their
  // window has already passed, extend them instead.
  async function restoreAccess(id, adminLabel) {
    const row = await getById(id);
    if (!row) throw new BetaError(404, "Application not found.", "NOT_FOUND");
    if (row.status !== "revoked") throw new BetaError(409, "Only revoked creators can be restored.", "BAD_STATUS");
    let next;
    if (!row.activated_at) next = "registered";
    else if (row.expires_at && Date.parse(row.expires_at) > now()) next = "active";
    else throw new BetaError(409, "This creator's programme dates have passed. Use Extend access to give them more days.", "WINDOW_PASSED");
    const updated = await updateIf(id, "revoked", {
      status: next, revoked_at: null, revoked_by: null, revoke_reason: null,
      notes: withNote(row, "Restored beta access.", adminLabel),
    });
    if (!updated) throw new BetaError(409, "Someone else changed this creator. Refresh and try again.", "STALE");
    return adminView(updated, now());
  }

  // Admin: nudge a creator who hasn't been using the app. Emails them when
  // email is set up; otherwise returns a ready-made message the admin can
  // send from their own email app. At most one email per creator per day.
  async function sendReminder(id, adminLabel) {
    const row = await getById(id);
    if (!row) throw new BetaError(404, "Application not found.", "NOT_FOUND");
    if (!isLive(row, now())) throw new BetaError(409, "Only creators in an active programme can be reminded.", "BAD_STATUS");
    const last = row.last_reminder_at ? Date.parse(row.last_reminder_at) : 0;
    const daysLeft = betaSummary(row, now()).remainingDays;
    const message = buildReminderEmail({ fullName: row.full_name, link: link("/"), daysLeft, betaDays: BETA_DAYS });
    const st = mailStatus();
    if (!st.configured) {
      return { sent: false, emailOff: true, draft: { to: row.email, subject: message.subject, body: message.text }, application: adminView(row, now()) };
    }
    if (last && now() - last < REMINDER_GAP_MS) {
      throw new BetaError(409, `${row.full_name.split(" ")[0]} was already reminded today. Try again tomorrow.`, "TOO_SOON");
    }
    try {
      await mailer.send({ to: row.email, ...message });
    } catch (e) {
      throw new BetaError(502, `The reminder didn't send. ${String((e && e.message) || "").slice(0, 200)}`.trim(), "EMAIL_FAILED");
    }
    const notes = withNote(row, "Sent a reminder email.", adminLabel);
    let updated = null;
    try { updated = await updateIf(id, row.status, { last_reminder_at: iso(now()), reminder_count: (Number(row.reminder_count) || 0) + 1, notes }); }
    catch (_) { /* reminder columns not added yet: keep the note at least */ }
    if (!updated) updated = await updateIf(id, row.status, { notes }).catch(() => null);
    return { sent: true, application: adminView(updated || row, now()) };
  }

  // Signed-in creator answers the short end-of-beta question.
  async function submitSurvey(userId, body) {
    const row = await getByUser(userId);
    if (!row) throw new BetaError(404, "This account isn't part of the beta.", "NOT_BETA");
    if (!betaSummary(row, now()).survey.due && !row.survey_answered_at) throw new BetaError(409, "This question opens near the end of your beta.", "NOT_YET");
    const b = body || {};
    const errors = {};
    const wouldPay = clean(b.wouldPay, 10).toLowerCase();
    if (!SURVEY_PAY.includes(wouldPay)) errors.wouldPay = "Choose an answer.";
    const price = clean(b.price, 60);
    if (price && !SURVEY_PRICES.includes(price)) errors.price = "Choose one of the options.";
    const testimonial = cleanMultiline(b.testimonial, 600) || null;
    if (Object.keys(errors).length) { const e = new BetaError(400, "Please answer the question.", "VALIDATION"); e.fields = errors; throw e; }
    const patch = {
      survey_answered_at: iso(now()), survey_would_pay: wouldPay, survey_price: price || null,
      survey_testimonial: testimonial, survey_testimonial_ok: !!(testimonial && b.testimonialOk === true),
    };
    const { data, error } = await db.from(TABLE).update(patch).eq("id", row.id).select("*");
    if (error) throw new BetaError(500, "Couldn't save your answer. Please try again.", "DB_ERROR");
    return betaSummary((data && data[0]) || { ...row, ...patch }, now());
  }

  async function programmeSettings() {
    return { ...(await readProgrammeSettings(db)), defaults: PROGRAMME_DEFAULTS, limits: PROGRAMME_LIMITS };
  }
  async function saveProgrammeSettings(body, adminLabel) {
    const b = body || {};
    const errors = {};
    const rows = [];
    const t = iso(now());
    if (b.programmeDays !== undefined && Number(b.programmeDays) !== BETA_DAYS) {
      errors.programmeDays = `The programme is always ${BETA_DAYS} days.`;
    }
    if (b.completionPercent !== undefined) {
      const n = clampInt(Number(b.completionPercent), PROGRAMME_LIMITS.completionPercent);
      if (!n) errors.completionPercent = `Choose between ${PROGRAMME_LIMITS.completionPercent[0]}% and ${PROGRAMME_LIMITS.completionPercent[1]}%.`;
      else rows.push({ key: "completion_percent", value: String(n), updated_at: t, updated_by: adminLabel || "admin" });
    }
    if (Object.keys(errors).length) { const e = new BetaError(400, "Please check the highlighted fields.", "VALIDATION"); e.fields = errors; throw e; }
    if (rows.length) {
      const { error } = await db.from(SETTINGS_TABLE).upsert(rows, { onConflict: "key" });
      if (error) throw new BetaError(500, "Couldn't save the programme settings.", "DB_ERROR");
    }
    return programmeSettings();
  }

  return { submitApplication, listApplications, getApplication, setStatus, resendApproval, emailStatus, addNote, join, autoJoin, activate, statusForUser, extendAccess, revokeAccess, restoreAccess, sendReminder, submitSurvey, programmeSettings, saveProgrammeSettings, sweep: () => sweepEnded(db, now()) };
}

module.exports = {
  createBetaService,
  emailSummary,
  EMAIL_STATUSES,
  validateApplication,
  betaSummary,
  totalDays,
  isLive,
  readProgrammeSettings,
  completionTarget,
  finalizeIfEnded,
  sweepEnded,
  PARTICIPANT_STATUSES,
  ENDED_STATUSES,
  PROGRAMME_DEFAULTS,
  PROGRAMME_LIMITS,
  MAX_EXTEND_DAYS,
  BetaError,
  NICHES,
  CONTENT_TYPES,
  POSTING_FREQUENCIES,
  STATUSES,
  ADMIN_TRANSITIONS,
  BETA_DAYS,
  SURVEY_PAY,
  SURVEY_PRICES,
};
