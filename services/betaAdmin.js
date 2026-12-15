// 30-Day Creator Beta: the administrator workspace. Programme-wide numbers,
// creator management, recurring feedback and downloadable reports.
//
// Every figure here is counted from the database rows themselves
// (beta_applications, beta_activity_events, beta_daily_progress,
// beta_feedback). Nothing is estimated or stored twice. Admin access is
// checked in routes/beta.js (lib/adminAuth.js) before any of this runs.
const { totalDays, isLive, sweepEnded, readProgrammeSettings, completionTarget, betaSummary, PARTICIPANT_STATUSES, ENDED_STATUSES, BetaError } = require("./betaProgramme");
const dash = require("./betaDashboard");

const APPS = "beta_applications";
const EVENTS = "beta_activity_events";
const PROGRESS = "beta_daily_progress";
const FEEDBACK = "beta_feedback";
const DAY_MS = 24 * 60 * 60 * 1000;
const INACTIVE_AFTER_MS = 3 * DAY_MS; // an active creator with no activity for 3 days
const MAX_ROWS = 50000;


// The end-of-beta question: who would pay, and a few things creators said.
// "asked" counts everyone who has reached the question (last days or ended).
function surveySummary(apps, t) {
  const asked = apps.filter((a) => a.user_id && (a.survey_answered_at || ["completed", "expired"].includes(a.status) ||
    (a.status === "active" && a.expires_at && Date.parse(a.expires_at) - t <= 3 * DAY_MS)));
  const answered = apps.filter((a) => a.survey_answered_at);
  const n = (v) => answered.filter((a) => a.survey_would_pay === v).length;
  const quotes = answered.filter((a) => a.survey_testimonial).sort((a, b) => String(b.survey_answered_at).localeCompare(String(a.survey_answered_at)))
    .slice(0, 5).map((a) => ({ name: a.full_name, text: a.survey_testimonial, shareable: !!a.survey_testimonial_ok }));
  return { asked: asked.length, answered: answered.length, yes: n("yes"), maybe: n("maybe"), no: n("no"), quotes };
}

function nicheOf(r) { return r.niche === "Other" && r.niche_other ? r.niche_other : r.niche; }

// Words that say nothing on their own, left out when looking for themes.
const STOP = new Set("the and for that this with have from your they them there their what when where which would could should about into just like make made more most much very really also than then been being does doing dont cant wont isnt its it's i'm im you are was were will can not but all any our out get got app creatorpulse please thanks thank some only even still after before because while each other same such here those these over under again too way thing things feel feels".split(" "));

// ── CSV ──────────────────────────────────────────────────────────────────
// Every cell is quoted, and a cell that a spreadsheet would run as a formula
// (=, +, -, @, tab, CR) is prefixed with an apostrophe.
function csvCell(v) {
  if (v === null || v === undefined) return '""';
  let s = typeof v === "object" ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}
function toCsv(header, rows) {
  return [header.map(csvCell).join(","), ...rows.map((r) => r.map(csvCell).join(","))].join("\r\n") + "\r\n";
}

const REPORTS = {
  participation: "Creator participation",
  "daily-activity": "Daily activity",
  generations: "Content generation",
  feedback: "Feedback submissions",
  niches: "Niche distribution",
  completion: "Programme completion",
  survey: "End-of-beta answers",
};

function createBetaAdminService({ db, now = () => Date.now() }) {
  if (!db) throw new Error("createBetaAdminService needs a Supabase client");
  const dashSvc = dash.createBetaDashboardService({ db, now });
  const iso = (ms) => new Date(ms).toISOString();

  async function rows(table, cols, build) {
    let q = db.from(table).select(cols);
    if (build) q = build(q);
    const { data, error } = await q.limit(MAX_ROWS);
    if (error) throw new BetaError(500, "Couldn't load beta programme data.", "DB_ERROR");
    return data || [];
  }

  // Everything the workspace needs in one pass, with ended programmes closed
  // first so the numbers are current.
  async function load({ withEvents = true } = {}) {
    await sweepEnded(db, now());
    const [apps, events, progress, feedback, settings] = await Promise.all([
      rows(APPS, "*").then((list) => list.map(({ invite_code_hash, ...r }) => r)),
      withEvents ? rows(EVENTS, "application_id,event_type,created_at,activity_date,day_number,tool,template,platform,format") : Promise.resolve([]),
      rows(PROGRESS, "application_id,day_number,activity_date,completed_at"),
      rows(FEEDBACK, "id,application_id,category,status,rating,related_feature,created_at,description"),
      readProgrammeSettings(db),
    ]);
    return { apps, events, progress, feedback, settings };
  }

  function indexBy(list, key) {
    const m = {};
    for (const x of list) (m[x[key]] || (m[x[key]] = [])).push(x);
    return m;
  }

  // One creator's numbers for the list, the profile and the reports.
  function summarise(app, evs, prog, fbs, t, settings) {
    const days = totalDays(app);
    const tl = dash.programmeTimeline(app, (prog || []).map((p) => p.day_number), t);
    let logins = 0, sessions = 0, generations = 0, last = null;
    for (const e of evs || []) {
      if (e.event_type === "login") logins++; else if (e.event_type === "session") sessions++; else if (e.event_type === "generation") generations++;
      if (!last || e.created_at > last) last = e.created_at;
    }
    const live = isLive(app, t);
    const since = Math.max(Date.parse(last || 0) || 0, Date.parse(app.activated_at || 0) || 0);
    const inactive = live && t - since >= INACTIVE_AFTER_MS;
    const missedInARow = (() => {
      if (!live || !tl.currentDay) return 0;
      let n = 0;
      for (let d = tl.currentDay - 1; d >= 1; d--) { if (tl.calendar[d - 1].state === "missed") n++; else break; }
      return n;
    })();
    return {
      applicationId: app.id,
      name: app.full_name,
      email: app.email,
      tiktok: app.tiktok_username,
      country: app.country,
      niche: nicheOf(app),
      status: app.status,
      beta: betaSummary(app, t),
      programmeDays: days,
      extendedDays: Number(app.extended_days) || 0,
      startDate: app.activated_at || null,
      endDate: app.expires_at || null,
      registeredAt: app.registered_at || null,
      completedAt: app.completed_at || null,
      revokedAt: app.revoked_at || null,
      currentDay: tl.currentDay,
      daysCompleted: tl.daysCompleted,
      daysRemaining: tl.daysRemaining,
      completionTarget: completionTarget(days, settings.completionPercent),
      progressPercent: Math.round((tl.daysCompleted / days) * 100),
      logins, sessions, generations,
      feedbackCount: (fbs || []).length,
      lastActiveAt: last,
      inactive,
      missedInARow,
      neverActivated: app.status === "registered",
    };
  }

  // ── Overview ────────────────────────────────────────────────────────────
  async function overview() {
    const t = now();
    const { apps, events, progress, feedback, settings } = await load();
    const count = (s) => apps.filter((a) => a.status === s).length;
    const participants = apps.filter((a) => PARTICIPANT_STATUSES.includes(a.status) && a.user_id);
    const evBy = indexBy(events, "application_id");
    const prBy = indexBy(progress, "application_id");
    const fbBy = indexBy(feedback, "application_id");
    const people = participants.map((a) => summarise(a, evBy[a.id], prBy[a.id], fbBy[a.id], t, settings));
    const live = people.filter((p) => p.status === "active" && isLive(apps.find((a) => a.id === p.applicationId), t));
    const today = new Date(t).toISOString().slice(0, 10);
    const generations = events.filter((e) => e.event_type === "generation");
    const niches = {};
    for (const a of apps) { const n = nicheOf(a) || "Unknown"; niches[n] = (niches[n] || 0) + 1; }
    const fbStatus = Object.fromEntries(dash.FEEDBACK_STATUSES.map((s) => [s.id, 0]));
    for (const f of feedback) if (fbStatus[f.status] != null) fbStatus[f.status]++;
    // Generations per day over the last 14 days, for a small chart.
    const trend = [];
    for (let i = 13; i >= 0; i--) {
      const d = new Date(t - i * DAY_MS).toISOString().slice(0, 10);
      trend.push({ date: d, generations: generations.filter((e) => String(e.created_at).slice(0, 10) === d).length });
    }
    return {
      stats: {
        totalApplications: apps.length,
        pending: count("pending"),
        approved: apps.filter((a) => !["pending", "rejected"].includes(a.status)).length,
        awaitingSignup: count("approved"),
        rejected: count("rejected"),
        registered: participants.length,
        notActivated: count("registered"),
        active: live.length,
        completed: count("completed"),
        expired: count("expired"),
        revoked: count("revoked"),
        totalGenerations: generations.length,
        generationsToday: generations.filter((e) => String(e.created_at).slice(0, 10) === today).length,
        totalFeedback: feedback.length,
        openFeedback: feedback.filter((f) => !["resolved", "declined"].includes(f.status)).length,
        inactive: people.filter((p) => p.inactive).length,
        completedToday: progress.filter((p) => String(p.completed_at).slice(0, 10) === today).length,
        averageDaysCompleted: people.length ? Math.round((people.reduce((n, p) => n + p.daysCompleted, 0) / people.length) * 10) / 10 : 0,
      },
      feedbackByStatus: fbStatus,
      niches: Object.entries(niches).sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ name, count: n })),
      trend,
      needsAttention: people.filter((p) => p.inactive).sort((a, b) => String(a.lastActiveAt || "").localeCompare(String(b.lastActiveAt || ""))).slice(0, 8),
      survey: surveySummary(apps, t),
      programme: settings,
      generatedAt: iso(t),
    };
  }

  // ── Creators ────────────────────────────────────────────────────────────
  async function listCreators({ q, niche, status, inactive } = {}) {
    const t = now();
    const { apps, events, progress, feedback, settings } = await load();
    const evBy = indexBy(events, "application_id");
    const prBy = indexBy(progress, "application_id");
    const fbBy = indexBy(feedback, "application_id");
    let list = apps.filter((a) => PARTICIPANT_STATUSES.includes(a.status) && a.user_id)
      .map((a) => summarise(a, evBy[a.id], prBy[a.id], fbBy[a.id], t, settings));
    const niches = [...new Set(list.map((p) => p.niche).filter(Boolean))].sort();
    const needle = String(q || "").trim().toLowerCase().slice(0, 80);
    if (needle) list = list.filter((p) => [p.name, p.email, p.tiktok, p.country, p.niche].some((f) => String(f || "").toLowerCase().includes(needle)));
    if (niche) list = list.filter((p) => p.niche === String(niche));
    if (status && PARTICIPANT_STATUSES.includes(status)) list = list.filter((p) => p.status === status);
    if (inactive === true || inactive === "1" || inactive === "true") list = list.filter((p) => p.inactive);
    list.sort((a, b) => (b.inactive - a.inactive) || String(b.lastActiveAt || b.registeredAt || "").localeCompare(String(a.lastActiveAt || a.registeredAt || "")));
    return { creators: list, niches, programme: settings };
  }

  async function creatorProfile(applicationId) {
    const t = now();
    await sweepEnded(db, t);
    const { data: app, error } = await db.from(APPS).select("*").eq("id", applicationId).maybeSingle();
    if (error) throw new BetaError(500, "Couldn't load the creator.", "DB_ERROR");
    if (!app) throw new BetaError(404, "Creator not found.", "NOT_FOUND");
    const settings = await readProgrammeSettings(db);
    const [{ data: evs }, { data: prog }] = await Promise.all([
      db.from(EVENTS).select("event_type,created_at,activity_date,day_number,tool,template,platform,format").eq("application_id", app.id).order("created_at", { ascending: false }).limit(5000),
      db.from(PROGRESS).select("day_number,activity_date,completed_at").eq("application_id", app.id).order("day_number", { ascending: true }).limit(400),
    ]);
    const fb = await dashSvc.adminListFeedback({ applicationId: app.id });
    const summary = summarise(app, evs || [], prog || [], fb.feedback, t, settings);
    const tl = dash.programmeTimeline(app, (prog || []).map((p) => p.day_number), t);
    const agg = dash.aggregate(evs || []);
    const doneAt = {};
    for (const p of prog || []) doneAt[p.day_number] = p.completed_at;
    const daily = tl.calendar.map((c) => ({ ...c, completedAt: doneAt[c.day] || null, ...(agg.perDay[c.day] ? { logins: agg.perDay[c.day].logins, sessions: agg.perDay[c.day].sessions, generations: agg.perDay[c.day].generations } : { logins: 0, sessions: 0, generations: 0 }) }));
    const { invite_code_hash, ...safe } = app;
    return {
      creator: summary,
      application: { ...safe, notes: Array.isArray(app.notes) ? app.notes : [], canExtend: !!app.activated_at && app.status !== "registered", canRevoke: ["registered", "active", "completed", "expired"].includes(app.status), canRestore: app.status === "revoked", canRemind: isLive(app, t) },
      daily,
      generations: (evs || []).filter((e) => e.event_type === "generation").slice(0, 300).map((e) => ({ at: e.created_at, day: e.day_number, tool: e.tool, template: e.template, platform: e.platform, format: e.format })),
      favourites: agg.top,
      feedback: fb.feedback,
    };
  }

  // ── Recurring complaints ────────────────────────────────────────────────
  // Groups open feedback by feature and by category, and finds words that
  // several different reports share, so the same problem reported by five
  // creators stands out from one-offs.
  async function feedbackInsights() {
    const list = await rows(FEEDBACK, "id,application_id,category,status,rating,related_feature,description,created_at");
    const open = list.filter((f) => !["resolved", "declined"].includes(f.status));
    const groups = {};
    for (const f of open) {
      const k = f.related_feature + "|" + f.category;
      const g = groups[k] || (groups[k] = { feature: f.related_feature, category: f.category, categoryLabel: dash.categoryLabel(f.category), count: 0, creators: new Set(), ratingTotal: 0, latestAt: null, ids: [] });
      g.count++; g.creators.add(f.application_id); g.ratingTotal += Number(f.rating) || 0; g.ids.push(f.id);
      if (!g.latestAt || f.created_at > g.latestAt) g.latestAt = f.created_at;
    }
    const recurring = Object.values(groups).filter((g) => g.count >= 2)
      .map((g) => ({ feature: g.feature, category: g.category, categoryLabel: g.categoryLabel, count: g.count, creators: g.creators.size, averageRating: Math.round((g.ratingTotal / g.count) * 10) / 10, latestAt: g.latestAt, feedbackIds: g.ids.slice(0, 20) }))
      .sort((a, b) => b.creators - a.creators || b.count - a.count);
    const words = {};
    for (const f of open) {
      const seen = new Set(String(f.description || "").toLowerCase().match(/[\p{L}\p{N}']{4,}/gu) || []);
      for (const w of seen) { if (STOP.has(w)) continue; const x = words[w] || (words[w] = { word: w, reports: 0, creators: new Set() }); x.reports++; x.creators.add(f.application_id); }
    }
    const themes = Object.values(words).filter((w) => w.creators.size >= 2).map((w) => ({ word: w.word, reports: w.reports, creators: w.creators.size })).sort((a, b) => b.creators - a.creators || b.reports - a.reports).slice(0, 15);
    const byFeature = {};
    for (const f of list) { const x = byFeature[f.related_feature] || (byFeature[f.related_feature] = { feature: f.related_feature, total: 0, open: 0, ratingTotal: 0 }); x.total++; x.ratingTotal += Number(f.rating) || 0; if (!["resolved", "declined"].includes(f.status)) x.open++; }
    return {
      recurring,
      themes,
      features: Object.values(byFeature).map((x) => ({ feature: x.feature, total: x.total, open: x.open, averageRating: Math.round((x.ratingTotal / x.total) * 10) / 10 })).sort((a, b) => b.open - a.open || b.total - a.total),
      openCount: open.length,
    };
  }

  // ── Reports ─────────────────────────────────────────────────────────────
  async function report(type) {
    if (!REPORTS[type]) throw new BetaError(404, "Unknown report.", "NOT_FOUND");
    const t = now();
    const { apps, events, progress, feedback, settings } = await load();
    const byId = Object.fromEntries(apps.map((a) => [a.id, a]));
    const evBy = indexBy(events, "application_id");
    const prBy = indexBy(progress, "application_id");
    const fbBy = indexBy(feedback, "application_id");
    const participants = apps.filter((a) => PARTICIPANT_STATUSES.includes(a.status) && a.user_id);
    const people = participants.map((a) => summarise(a, evBy[a.id], prBy[a.id], fbBy[a.id], t, settings));
    const d = (v) => (v ? String(v).slice(0, 10) : "");
    let header, body;
    if (type === "participation") {
      header = ["Name", "Email", "TikTok", "Country", "Niche", "Status", "Start date", "End date", "Programme days", "Extended days", "Current day", "Days completed", "Days remaining", "Logins", "Creation sessions", "Generations", "Feedback sent", "Last active", "Inactive"];
      body = people.map((p) => [p.name, p.email, p.tiktok, p.country, p.niche, p.status, d(p.startDate), d(p.endDate), p.programmeDays, p.extendedDays, p.currentDay || "", p.daysCompleted, p.daysRemaining, p.logins, p.sessions, p.generations, p.feedbackCount, p.lastActiveAt || "", p.inactive ? "yes" : "no"]);
    } else if (type === "daily-activity") {
      header = ["Name", "Email", "Day", "Date", "State", "Logins", "Creation sessions", "Generations", "Completed at"];
      body = [];
      for (const a of participants) {
        if (!a.activated_at) continue;
        const prog = prBy[a.id] || [];
        const tl = dash.programmeTimeline(a, prog.map((p) => p.day_number), t);
        const agg = dash.aggregate(evBy[a.id] || []);
        const doneAt = Object.fromEntries(prog.map((p) => [p.day_number, p.completed_at]));
        for (const c of tl.calendar) {
          if (c.state === "upcoming") continue;
          const x = agg.perDay[c.day] || { logins: 0, sessions: 0, generations: 0 };
          body.push([a.full_name, a.email, c.day, c.date, c.state, x.logins, x.sessions, x.generations, doneAt[c.day] || ""]);
        }
      }
    } else if (type === "generations") {
      header = ["When", "Name", "Email", "Niche", "Programme day", "Tool", "Template", "Platform", "Format"];
      body = events.filter((e) => e.event_type === "generation").sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
        .map((e) => { const a = byId[e.application_id] || {}; return [e.created_at, a.full_name || "", a.email || "", nicheOf(a) || "", e.day_number, e.tool || "", e.template || "", e.platform || "", e.format || ""]; });
    } else if (type === "feedback") {
      const full = await rows(FEEDBACK, "*");
      header = ["Submitted", "Name", "Email", "Category", "Related feature", "Rating", "Status", "Description", "Reply to creator", "Internal notes", "Attachments", "Status changed"];
      body = full.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).map((f) => {
        const a = byId[f.application_id] || {};
        return [f.created_at, a.full_name || "", a.email || "", dash.categoryLabel(f.category), f.related_feature, f.rating, dash.statusLabel(f.status), f.description, f.admin_response || "",
          (Array.isArray(f.internal_notes) ? f.internal_notes : []).map((n) => `${String(n.at).slice(0, 10)} ${n.by}: ${n.text}`).join(" | "), (Array.isArray(f.attachments) ? f.attachments : []).length, f.status_changed_at || ""];
      });
    } else if (type === "niches") {
      const m = {};
      for (const a of apps) {
        const n = nicheOf(a) || "Unknown";
        const x = m[n] || (m[n] = { applications: 0, approved: 0, participants: 0, active: 0, completed: 0, generations: 0, daysCompleted: 0 });
        x.applications++;
        if (!["pending", "rejected"].includes(a.status)) x.approved++;
        if (PARTICIPANT_STATUSES.includes(a.status) && a.user_id) x.participants++;
        if (isLive(a, t)) x.active++;
        if (a.status === "completed") x.completed++;
        x.generations += (evBy[a.id] || []).filter((e) => e.event_type === "generation").length;
        x.daysCompleted += (prBy[a.id] || []).length;
      }
      header = ["Niche", "Applications", "Approved", "Beta testers", "Active now", "Completed", "Generations", "Average days completed"];
      body = Object.entries(m).sort((a, b) => b[1].applications - a[1].applications).map(([n, x]) => [n, x.applications, x.approved, x.participants, x.active, x.completed, x.generations, x.participants ? Math.round((x.daysCompleted / x.participants) * 10) / 10 : 0]);
    } else if (type === "survey") {
      header = ["Answered", "Name", "Email", "Niche", "Status", "Would pay", "Fair price", "In their words", "OK to share"];
      body = apps.filter((a) => a.survey_answered_at).sort((a, b) => String(b.survey_answered_at).localeCompare(String(a.survey_answered_at)))
        .map((a) => [a.survey_answered_at, a.full_name, a.email, nicheOf(a), a.status, a.survey_would_pay || "", a.survey_price || "", a.survey_testimonial || "", a.survey_testimonial_ok ? "yes" : "no"]);
    } else {
      header = ["Name", "Email", "Niche", "Status", "Outcome", "Start date", "End date", "Programme days", "Days completed", "Days needed to complete", "Completion %", "Ended on"];
      body = people.map((p) => [p.name, p.email, p.niche, p.status,
        p.status === "completed" ? "Completed" : p.status === "expired" ? "Expired" : p.status === "revoked" ? "Revoked" : p.status === "registered" ? "Not started" : "In progress",
        d(p.startDate), d(p.endDate), p.programmeDays, p.daysCompleted, p.completionTarget, p.progressPercent, d(p.completedAt || p.revokedAt)]);
    }
    const stamp = new Date(t).toISOString().slice(0, 10);
    return { filename: `creatorpulse-beta-${type}-${stamp}.csv`, csv: toCsv(header, body), rows: body.length, title: REPORTS[type] };
  }

  return { overview, listCreators, creatorProfile, feedbackInsights, report };
}

module.exports = { createBetaAdminService, toCsv, csvCell, REPORTS, INACTIVE_AFTER_MS };
