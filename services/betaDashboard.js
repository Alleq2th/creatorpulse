// 30-Day Creator Beta: the creator's dashboard, real usage tracking, daily
// completion, the feedback centre and the community settings.
//
// Everything is stored in Supabase (docs/sql/beta_programme.sql):
//   beta_activity_events  one row per login, creation session or successful
//                         generation, recorded by the server itself
//   beta_daily_progress   one row per completed programme day. A unique
//                         (application_id, day_number) key means a day can
//                         only ever be completed once, however many pieces of
//                         content are generated that day.
//   beta_feedback         feedback, bug reports and requests, with a status
//   beta_settings         admin settings such as the WhatsApp invitation link
//
// A testing day is completed ONLY by a successful generation from the
// existing content engine. Logins and sessions are counted, never completed.
const crypto = require("crypto");
const { totalDays, isLive, finalizeIfEnded, PARTICIPANT_STATUSES, ENDED_STATUSES } = require("./betaProgramme");

const DAY_MS = 24 * 60 * 60 * 1000;
const APPS = "beta_applications";
const EVENTS = "beta_activity_events";
const PROGRESS = "beta_daily_progress";
const FEEDBACK = "beta_feedback";
const SETTINGS = "beta_settings";
const BUCKET = "beta-feedback";

const EVENT_TYPES = ["login", "session", "generation"];
const SESSION_GAP_MS = 30 * 60 * 1000; // a new creation session after 30 quiet minutes

const FEEDBACK_CATEGORIES = [
  { id: "general", label: "General feedback" },
  { id: "bug", label: "Bug report" },
  { id: "feature_request", label: "Feature request" },
  { id: "design", label: "Design suggestion" },
  { id: "content_quality", label: "Content quality complaint" },
  { id: "missing_feature", label: "Missing feature" },
  { id: "performance", label: "Performance issue" },
];
const FEEDBACK_STATUSES = [
  { id: "submitted", label: "Submitted" },
  { id: "under_review", label: "Under Review" },
  { id: "planned", label: "Planned" },
  { id: "in_progress", label: "In Progress" },
  { id: "resolved", label: "Resolved" },
  { id: "declined", label: "Declined" },
];
const RELATED_FEATURES = [
  "Content creation", "Templates", "Editing and export", "Studio (video)", "Plus AI",
  "Trends and news", "Hooks", "Calendar", "Account and login", "Beta dashboard", "Other",
];
const ATTACH_TYPES = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "application/pdf": "pdf", "text/plain": "txt" };
const MAX_ATTACHMENTS = 3;
const MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_BYTES = 8 * 1024 * 1024;

const DEFAULT_COMMUNITY = {
  welcome: "Welcome to the CreatorPulse 30-Day Creator Beta. You're one of a small group of creators shaping what CreatorPulse becomes. Join the WhatsApp group to meet the other testers and talk to the team directly.",
  instructions: [
    "Open CreatorPulse every day and tap Create Today's Content.",
    "Generate at least one piece of content to complete the day. Logging in alone doesn't count.",
    "Try different platforms, formats and templates so we learn what works and what doesn't.",
    "Report anything that breaks, feels slow or looks wrong in the Feedback centre. Screenshots help a lot.",
    "Share wins and questions in the WhatsApp group. Be kind and keep it about CreatorPulse.",
  ].join("\n"),
};

class DashError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code || "BETA_ERROR"; }
}

function clean(v, max) {
  if (typeof v !== "string") return "";
  return v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}
function cleanMultiline(v, max) {
  if (typeof v !== "string") return "";
  return v.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, max);
}
// Tool / template / platform labels come from the app, so keep them short and plain.
function tag(v, max) {
  return clean(String(v == null ? "" : v), max || 60).replace(/[^\p{L}\p{N} +&()._:/-]/gu, "").trim() || null;
}

// Which programme day a moment falls on: 1..length of the programme, or null
// outside the window.
function dayNumberAt(row, t) {
  if (!row || !row.activated_at || !row.expires_at) return null;
  const start = Date.parse(row.activated_at);
  const end = Date.parse(row.expires_at);
  if (!(t >= start) || !(t < end)) return null;
  const n = Math.floor((t - start) / DAY_MS) + 1;
  return n >= 1 && n <= totalDays(row) ? n : null;
}
function isoDate(ms) { return new Date(ms).toISOString().slice(0, 10); }

// Where a creator is in their programme, and the state of every day:
// completed, missed, today or upcoming. Shared by the creator's dashboard and
// the admin's view of that creator, so both always agree.
function programmeTimeline(row, completedDays, t) {
  const days = totalDays(row);
  const completed = completedDays instanceof Set ? completedDays : new Set(completedDays || []);
  const started = !!row.activated_at && row.status !== "registered";
  const revoked = row.status === "revoked";
  const windowOver = started && (!!row.expires_at && Date.parse(row.expires_at) <= t);
  const ended = started && (windowOver || ENDED_STATUSES.includes(row.status));
  let currentDay = null;
  if (started) currentDay = windowOver ? days : (dayNumberAt(row, t) || (revoked ? Math.min(days, Math.floor((t - Date.parse(row.activated_at)) / DAY_MS) + 1) : null));
  const calendar = [];
  for (let n = 1; n <= days; n++) {
    let state = "upcoming";
    if (completed.has(n)) state = "completed";
    else if (started && currentDay && n < currentDay) state = "missed";
    else if (started && !ended && n === currentDay) state = "today";
    else if (windowOver) state = "missed";
    calendar.push({ day: n, state, date: started ? isoDate(Date.parse(row.activated_at) + (n - 1) * DAY_MS) : null });
  }
  let status = "not_started";
  if (revoked) status = "revoked";
  else if (ended) status = "ended";
  else if (started) status = "active";
  const outcome = row.status === "completed" ? "completed" : row.status === "expired" ? "expired" : revoked ? "revoked" : null;
  const daysCompleted = [...completed].filter((n) => n >= 1 && n <= days).length;
  return {
    status, outcome, started, ended, days, currentDay, calendar, daysCompleted,
    daysRemaining: !started ? days : ended ? 0 : Math.max(0, Math.ceil((Date.parse(row.expires_at) - t) / DAY_MS)),
    todayCompleted: !!(currentDay && !ended && completed.has(currentDay)),
  };
}

function validWhatsAppUrl(v) {
  const s = clean(v, 300);
  if (!s) return "";
  let u;
  try { u = new URL(s); } catch (_) { return null; }
  if (u.protocol !== "https:") return null;
  const host = u.hostname.toLowerCase();
  if (!(host === "chat.whatsapp.com" || host === "wa.me" || host === "whatsapp.com" || host.endsWith(".whatsapp.com"))) return null;
  return u.toString();
}

function parseDataUrl(s) {
  const m = /^data:([a-z0-9.+/-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(s || ""));
  if (!m) return null;
  return { type: m[1].toLowerCase(), buf: Buffer.from(m[2].replace(/\s+/g, ""), "base64") };
}

// Counts, favourite tools/templates/platforms and per-day totals from a list
// of activity events.
function aggregate(events) {
  const counts = { logins: 0, sessions: 0, generations: 0 };
  const tools = {}, templates = {}, platforms = {}, formats = {};
  const perDay = {};
  for (const e of events || []) {
    if (e.event_type === "login") counts.logins++;
    else if (e.event_type === "session") counts.sessions++;
    else if (e.event_type === "generation") {
      counts.generations++;
      if (e.tool) tools[e.tool] = (tools[e.tool] || 0) + 1;
      if (e.template) templates[e.template] = (templates[e.template] || 0) + 1;
      if (e.platform) platforms[e.platform] = (platforms[e.platform] || 0) + 1;
      if (e.format) formats[e.format] = (formats[e.format] || 0) + 1;
    }
    if (e.day_number) {
      const d = perDay[e.day_number] || (perDay[e.day_number] = { day: e.day_number, date: e.activity_date, logins: 0, sessions: 0, generations: 0 });
      d[e.event_type === "login" ? "logins" : e.event_type === "session" ? "sessions" : "generations"]++;
    }
  }
  const top = (o, n) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n || 6).map(([name, count]) => ({ name, count }));
  return { counts, perDay, top: { tools: top(tools), templates: top(templates), platforms: top(platforms), formats: top(formats) } };
}

function categoryLabel(id) { const c = FEEDBACK_CATEGORIES.find((x) => x.id === id); return c ? c.label : id; }
function statusLabel(id) { const s = FEEDBACK_STATUSES.find((x) => x.id === id); return s ? s.label : id; }

function createBetaDashboardService({ db, now = () => Date.now() }) {
  if (!db) throw new Error("createBetaDashboardService needs a Supabase client");
  const iso = (ms) => new Date(ms).toISOString();

  // The creator's beta application, closing it first if their window has
  // passed. Includes ended programmes (completed, expired, revoked) so they
  // can still read their own history and feedback.
  async function participant(userId) {
    if (!userId) return null;
    const { data, error } = await db.from(APPS).select("*").eq("user_id", userId).maybeSingle();
    if (error) throw new DashError(500, "Couldn't load your beta status.", "DB_ERROR");
    if (!data || !PARTICIPANT_STATUSES.includes(data.status)) return null;
    return finalizeIfEnded(db, data, now());
  }
  async function requireParticipant(userId) {
    const row = await participant(userId);
    if (!row) throw new DashError(403, "This account isn't part of the 30-Day Creator Beta.", "NOT_BETA");
    return row;
  }
  // Beta-only features (new feedback, the community) are for creators whose
  // programme hasn't ended.
  async function requireCurrentParticipant(userId) {
    const row = await requireParticipant(userId);
    if (row.status === "revoked") throw new DashError(403, "Your beta access has been revoked. Your account and content are still here.", "BETA_REVOKED");
    if (!(row.status === "registered" || isLive(row, now()))) throw new DashError(403, "Your beta programme has ended. Your account, content and feedback are still here.", "BETA_ENDED");
    return row;
  }

  // ── Tracking ────────────────────────────────────────────────────────────
  // Records one event for a beta creator. Returns null (and records nothing)
  // for anyone who isn't an active beta creator inside their 30 days.
  async function recordEvent(userId, { type, tool, template, platform, format } = {}) {
    if (!EVENT_TYPES.includes(type)) throw new DashError(400, "Unknown activity type.", "VALIDATION");
    const row = await participant(userId);
    if (!row || row.status !== "active") return null;
    const t = now();
    const day = dayNumberAt(row, t);
    if (!day) return null;

    if (type === "session") {
      const { data: recent } = await db.from(EVENTS).select("id,created_at").eq("application_id", row.id).eq("event_type", "session").order("created_at", { ascending: false }).limit(1);
      const last = recent && recent[0];
      if (last && t - Date.parse(last.created_at) < SESSION_GAP_MS) return { deduped: true, day };
    }

    const event = {
      application_id: row.id,
      user_id: userId,
      event_type: type,
      created_at: iso(t),
      activity_date: isoDate(t),
      day_number: day,
      tool: type === "generation" ? tag(tool, 60) : null,
      template: type === "generation" ? tag(template, 80) : null,
      platform: type === "generation" ? tag(platform, 40) : null,
      format: type === "generation" ? tag(format, 60) : null,
    };
    const { data: saved, error } = await db.from(EVENTS).insert(event).select("id").single();
    if (error) throw new DashError(500, "Couldn't record activity.", "DB_ERROR");

    let completedDay = false;
    if (type === "generation") {
      // The unique (application_id, day_number) key makes a second completion
      // for the same day fail, so a day is never counted twice, even when two
      // generations finish at the same moment.
      const { error: pErr } = await db.from(PROGRESS).insert({
        application_id: row.id, user_id: userId, day_number: day, activity_date: event.activity_date,
        completed_at: event.created_at, first_event_id: saved ? saved.id : null,
      });
      if (!pErr) completedDay = true;
      else if (!(pErr.code === "23505" || /duplicate|unique/i.test(String(pErr.message || "")))) throw new DashError(500, "Couldn't record today's progress.", "DB_ERROR");
    }
    return { recorded: true, day, completedDay };
  }

  // ── Dashboard ───────────────────────────────────────────────────────────
  async function dashboard(user) {
    const row = await requireParticipant(user.id);
    const t = now();
    const meta = user.user_metadata || {};

    const [{ data: days, error: dErr }, { data: events, error: eErr }] = await Promise.all([
      db.from(PROGRESS).select("day_number,activity_date,completed_at").eq("application_id", row.id).order("day_number", { ascending: true }).limit(400),
      db.from(EVENTS).select("event_type,created_at,activity_date,day_number,tool,template,platform,format").eq("application_id", row.id).order("created_at", { ascending: false }).limit(5000),
    ]);
    if (dErr || eErr) throw new DashError(500, "Couldn't load your beta activity.", "DB_ERROR");

    const tl = programmeTimeline(row, (days || []).map((d) => d.day_number), t);
    const agg = aggregate(events);
    const recent = [];
    if (tl.started && tl.currentDay) {
      for (let n = Math.max(1, tl.currentDay - 6); n <= tl.currentDay; n++) {
        recent.push(agg.perDay[n] || { day: n, date: isoDate(Date.parse(row.activated_at) + (n - 1) * DAY_MS), logins: 0, sessions: 0, generations: 0 });
      }
    }

    return {
      creator: {
        name: meta.name || row.full_name,
        email: user.email || row.email,
        avatarUrl: meta.avatarUrl || null,
        tiktok: row.tiktok_username || null,
        country: row.country || null,
        niche: row.niche === "Other" && row.niche_other ? row.niche_other : row.niche,
      },
      programme: {
        status: tl.status,
        outcome: tl.outcome,
        betaDays: tl.days,
        startDate: row.activated_at || null,
        endDate: row.expires_at || null,
        currentDay: tl.currentDay,
        daysCompleted: tl.daysCompleted,
        daysRemaining: tl.daysRemaining,
        todayCompleted: tl.todayCompleted,
        progressPercent: Math.round((tl.daysCompleted / tl.days) * 100),
        elapsedPercent: tl.started ? Math.min(100, Math.round(((tl.currentDay || 0) / tl.days) * 100)) : 0,
        canSubmitFeedback: row.status === "registered" || isLive(row, t),
      },
      calendar: tl.calendar,
      activity: {
        logins: agg.counts.logins,
        sessions: agg.counts.sessions,
        generations: agg.counts.generations,
        tools: agg.top.tools,
        templates: agg.top.templates,
        platforms: agg.top.platforms,
        recent,
      },
    };
  }

  // ── Feedback ────────────────────────────────────────────────────────────
  function feedbackView(r, urls) {
    return {
      id: r.id,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      category: r.category,
      categoryLabel: categoryLabel(r.category),
      rating: r.rating,
      description: r.description,
      relatedFeature: r.related_feature,
      status: r.status,
      statusLabel: statusLabel(r.status),
      statusChangedAt: r.status_changed_at || null,
      response: r.admin_response || null,
      attachments: (Array.isArray(r.attachments) ? r.attachments : []).map((a, i) => ({ name: a.name, type: a.type, size: a.size, url: urls ? urls[r.id + ":" + i] || null : null })),
    };
  }

  async function signAll(rows) {
    const urls = {};
    if (!db.storage) return urls;
    const jobs = [];
    for (const r of rows) {
      (Array.isArray(r.attachments) ? r.attachments : []).forEach((a, i) => {
        jobs.push(db.storage.from(BUCKET).createSignedUrl(a.path, 60 * 60).then(({ data }) => { if (data && data.signedUrl) urls[r.id + ":" + i] = data.signedUrl; }, () => {}));
      });
    }
    await Promise.all(jobs);
    return urls;
  }

  async function listFeedback(userId) {
    const row = await requireParticipant(userId);
    const { data, error } = await db.from(FEEDBACK).select("*").eq("application_id", row.id).order("created_at", { ascending: false }).limit(200);
    if (error) throw new DashError(500, "Couldn't load your feedback.", "DB_ERROR");
    const urls = await signAll(data || []);
    return (data || []).map((r) => feedbackView(r, urls));
  }

  function validateFeedback(body) {
    const b = body || {};
    const errors = {};
    const category = clean(b.category, 40);
    const rating = Number(b.rating);
    const description = cleanMultiline(b.description, 4000);
    const related = clean(b.relatedFeature, 60);
    if (!FEEDBACK_CATEGORIES.some((c) => c.id === category)) errors.category = "Choose what kind of feedback this is.";
    if (!(Number.isInteger(rating) && rating >= 1 && rating <= 5)) errors.rating = "Rate your experience from 1 to 5.";
    if (description.length < 10) errors.description = "Tell us a little more (at least 10 characters).";
    if (!RELATED_FEATURES.includes(related)) errors.relatedFeature = "Choose the feature this is about.";

    const files = Array.isArray(b.attachments) ? b.attachments : [];
    const parsed = [];
    if (files.length > MAX_ATTACHMENTS) errors.attachments = `Attach up to ${MAX_ATTACHMENTS} files.`;
    let total = 0;
    for (const f of files.slice(0, MAX_ATTACHMENTS)) {
      const p = parseDataUrl(f && f.data);
      if (!p || !ATTACH_TYPES[p.type]) { errors.attachments = "Attachments must be images (PNG, JPG, WebP, GIF), PDFs or text files."; break; }
      if (p.buf.length > MAX_ATTACHMENT_BYTES) { errors.attachments = "Each attachment must be 4 MB or smaller."; break; }
      total += p.buf.length;
      parsed.push({ name: clean(f.name, 120) || `attachment.${ATTACH_TYPES[p.type]}`, type: p.type, buf: p.buf });
    }
    if (total > MAX_TOTAL_BYTES) errors.attachments = "Attachments can be 8 MB in total.";
    return Object.keys(errors).length ? { errors } : { value: { category, rating, description, related_feature: related }, files: parsed };
  }

  async function submitFeedback(userId, body) {
    const row = await requireCurrentParticipant(userId);
    const { value, files, errors } = validateFeedback(body);
    if (errors) { const e = new DashError(400, "Please check the highlighted fields.", "VALIDATION"); e.fields = errors; throw e; }
    const t = now();
    const id = crypto.randomUUID();
    const attachments = [];
    if (files.length) {
      if (!db.storage) throw new DashError(503, "Attachments can't be saved right now. Send your feedback without them, or try again later.", "STORAGE_UNAVAILABLE");
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const p = `${row.id}/${id}/${i + 1}.${ATTACH_TYPES[f.type]}`;
        const { error } = await db.storage.from(BUCKET).upload(p, f.buf, { contentType: f.type, upsert: false });
        if (error) {
          await db.storage.from(BUCKET).remove(attachments.map((a) => a.path)).catch(() => {});
          throw new DashError(502, "Couldn't upload your attachment. Try again, or send your feedback without it.", "UPLOAD_FAILED");
        }
        attachments.push({ path: p, name: f.name, type: f.type, size: f.buf.length });
      }
    }
    const { data, error } = await db.from(FEEDBACK).insert({
      id, application_id: row.id, user_id: userId, ...value, attachments,
      status: "submitted", created_at: iso(t), status_changed_at: iso(t),
    }).select("*").single();
    if (error) {
      if (attachments.length) await db.storage.from(BUCKET).remove(attachments.map((a) => a.path)).catch(() => {});
      throw new DashError(500, "Couldn't send your feedback. Please try again.", "DB_ERROR");
    }
    const urls = await signAll([data]);
    return feedbackView(data, urls);
  }

  // ── Community settings ─────────────────────────────────────────────────
  async function readSettings() {
    const { data, error } = await db.from(SETTINGS).select("key,value,updated_at,updated_by").limit(50);
    if (error) throw new DashError(500, "Couldn't load community settings.", "DB_ERROR");
    const m = {};
    for (const r of data || []) m[r.key] = r;
    return m;
  }
  async function community() {
    const m = await readSettings();
    return {
      welcome: (m.community_welcome && m.community_welcome.value) || DEFAULT_COMMUNITY.welcome,
      instructions: ((m.community_instructions && m.community_instructions.value) || DEFAULT_COMMUNITY.instructions).split("\n").map((s) => s.trim()).filter(Boolean),
      whatsappUrl: (m.whatsapp_invite_url && m.whatsapp_invite_url.value) || null,
    };
  }
  async function creatorCommunity(userId) {
    await requireCurrentParticipant(userId);
    return community();
  }
  async function adminSettings() {
    const m = await readSettings();
    return {
      whatsappUrl: (m.whatsapp_invite_url && m.whatsapp_invite_url.value) || "",
      welcome: (m.community_welcome && m.community_welcome.value) || "",
      instructions: (m.community_instructions && m.community_instructions.value) || "",
      defaults: DEFAULT_COMMUNITY,
      updatedAt: (m.whatsapp_invite_url && m.whatsapp_invite_url.updated_at) || null,
      updatedBy: (m.whatsapp_invite_url && m.whatsapp_invite_url.updated_by) || null,
    };
  }
  async function saveSettings(body, adminLabel) {
    const b = body || {};
    const errors = {};
    const patch = {};
    if (b.whatsappUrl !== undefined) {
      const u = validWhatsAppUrl(b.whatsappUrl);
      if (u === null) errors.whatsappUrl = "Use a WhatsApp invitation link, like https://chat.whatsapp.com/…";
      else patch.whatsapp_invite_url = u;
    }
    if (b.welcome !== undefined) patch.community_welcome = cleanMultiline(b.welcome, 1200);
    if (b.instructions !== undefined) patch.community_instructions = cleanMultiline(b.instructions, 3000);
    if (Object.keys(errors).length) { const e = new DashError(400, "Please check the highlighted fields.", "VALIDATION"); e.fields = errors; throw e; }
    const t = iso(now());
    const rows = Object.entries(patch).map(([key, value]) => ({ key, value, updated_at: t, updated_by: adminLabel || "admin" }));
    if (rows.length) {
      const { error } = await db.from(SETTINGS).upsert(rows, { onConflict: "key" });
      if (error) throw new DashError(500, "Couldn't save the settings.", "DB_ERROR");
    }
    return adminSettings();
  }

  // ── Admin: feedback and activity ───────────────────────────────────────
  async function adminListFeedback({ status, category, applicationId } = {}) {
    let q = db.from(FEEDBACK).select("*");
    if (status && FEEDBACK_STATUSES.some((s) => s.id === status)) q = q.eq("status", status);
    if (category && FEEDBACK_CATEGORIES.some((c) => c.id === category)) q = q.eq("category", category);
    if (applicationId && /^[0-9a-f-]{36}$/i.test(String(applicationId))) q = q.eq("application_id", applicationId);
    const { data, error } = await q.order("created_at", { ascending: false }).limit(500);
    if (error) throw new DashError(500, "Couldn't load feedback.", "DB_ERROR");
    const rows = data || [];
    const appIds = [...new Set(rows.map((r) => r.application_id))];
    const people = {};
    if (appIds.length) {
      const { data: apps } = await db.from(APPS).select("id,full_name,email,tiktok_username").in("id", appIds);
      for (const a of apps || []) people[a.id] = a;
    }
    const { data: all } = await db.from(FEEDBACK).select("status").limit(10000);
    const counts = Object.fromEntries(FEEDBACK_STATUSES.map((s) => [s.id, 0]));
    for (const r of all || []) if (counts[r.status] != null) counts[r.status]++;
    const urls = await signAll(rows);
    return {
      feedback: rows.map((r) => ({ ...feedbackView(r, urls), applicationId: r.application_id, internalNotes: Array.isArray(r.internal_notes) ? r.internal_notes : [], updatedBy: r.updated_by || null, creator: people[r.application_id] ? { name: people[r.application_id].full_name, email: people[r.application_id].email, tiktok: people[r.application_id].tiktok_username } : null })),
      counts,
    };
  }
  async function adminUpdateFeedback(id, body, adminLabel) {
    const b = body || {};
    const patch = {};
    if (b.status !== undefined) {
      if (!FEEDBACK_STATUSES.some((s) => s.id === b.status)) throw new DashError(400, "Unknown status.", "VALIDATION");
      patch.status = b.status;
      patch.status_changed_at = iso(now());
    }
    if (b.response !== undefined) patch.admin_response = cleanMultiline(b.response, 2000) || null;
    if (!Object.keys(patch).length) throw new DashError(400, "Nothing to change.", "VALIDATION");
    patch.updated_by = adminLabel || "admin";
    const { data, error } = await db.from(FEEDBACK).update(patch).eq("id", id).select("*");
    if (error) throw new DashError(500, "Couldn't update the feedback.", "DB_ERROR");
    if (!data || !data[0]) throw new DashError(404, "Feedback not found.", "NOT_FOUND");
    const urls = await signAll(data);
    return feedbackView(data[0], urls);
  }
  // Internal notes on a feedback item. Admins only; creators never see them.
  async function adminAddFeedbackNote(id, text, adminLabel) {
    const note = cleanMultiline(text, 2000);
    if (!note) throw new DashError(400, "Write a note first.", "VALIDATION");
    const { data: cur, error: gErr } = await db.from(FEEDBACK).select("*").eq("id", id).maybeSingle();
    if (gErr) throw new DashError(500, "Couldn't load the feedback.", "DB_ERROR");
    if (!cur) throw new DashError(404, "Feedback not found.", "NOT_FOUND");
    const notes = [...(Array.isArray(cur.internal_notes) ? cur.internal_notes : []), { at: iso(now()), by: adminLabel || "admin", text: note }];
    const { data, error } = await db.from(FEEDBACK).update({ internal_notes: notes, updated_by: adminLabel || "admin" }).eq("id", id).select("*");
    if (error) throw new DashError(500, "Couldn't save the note.", "DB_ERROR");
    if (!data || !data[0]) throw new DashError(404, "Feedback not found.", "NOT_FOUND");
    const urls = await signAll(data);
    return { ...feedbackView(data[0], urls), applicationId: data[0].application_id, internalNotes: notes };
  }

  async function adminActivity(applicationId) {
    const { data: row, error } = await db.from(APPS).select("*").eq("id", applicationId).maybeSingle();
    if (error) throw new DashError(500, "Couldn't load the application.", "DB_ERROR");
    if (!row) throw new DashError(404, "Application not found.", "NOT_FOUND");
    if (!row.user_id) return { started: false, daysCompleted: 0, logins: 0, sessions: 0, generations: 0, lastActiveAt: null };
    const [{ data: days }, { data: events }] = await Promise.all([
      db.from(PROGRESS).select("day_number").eq("application_id", row.id).limit(400),
      db.from(EVENTS).select("event_type,created_at").eq("application_id", row.id).order("created_at", { ascending: false }).limit(5000),
    ]);
    const c = { logins: 0, sessions: 0, generations: 0 };
    for (const e of events || []) { if (e.event_type === "login") c.logins++; else if (e.event_type === "session") c.sessions++; else if (e.event_type === "generation") c.generations++; }
    const t = now();
    return {
      started: row.status === "active",
      currentDay: row.status === "active" ? (Date.parse(row.expires_at) <= t ? totalDays(row) : dayNumberAt(row, t)) : null,
      totalDays: totalDays(row),
      daysCompleted: (days || []).length,
      ...c,
      lastActiveAt: events && events[0] ? events[0].created_at : null,
    };
  }

  return {
    participant, recordEvent, dashboard,
    listFeedback, submitFeedback, validateFeedback,
    community, creatorCommunity, adminSettings, saveSettings,
    adminListFeedback, adminUpdateFeedback, adminAddFeedbackNote, adminActivity, feedbackView, signAll,
  };
}

module.exports = {
  createBetaDashboardService,
  DashError,
  dayNumberAt,
  programmeTimeline,
  aggregate,
  categoryLabel,
  statusLabel,
  validWhatsAppUrl,
  FEEDBACK_CATEGORIES,
  FEEDBACK_STATUSES,
  RELATED_FEATURES,
  EVENT_TYPES,
  DEFAULT_COMMUNITY,
  MAX_ATTACHMENTS,
  BUCKET,
};
