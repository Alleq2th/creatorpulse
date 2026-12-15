/* CreatorPulse 30-Day Creator Beta dashboard (Profile → Beta, or the Beta
 * pill in the top bar; beta creators open on it after signing in).
 *
 * Every number on these screens comes from the server (/api/beta/dashboard),
 * which counts real logins, creation sessions and successful generations.
 * Nothing here is simulated. "Create Today's Content" opens the existing
 * Create workflow; the server records the generation when it succeeds.
 *
 * Screens: home · feedback (list) · feedback-new · feedback-detail · community
 */
(function () {
  "use strict";

  var D = { view: "home", loading: false, error: "", data: null, options: null, feedback: null, fbLoading: false, fbError: "", community: null, cmLoading: false, cmError: "", detailId: null, form: null, sending: false, formError: "", fields: {}, notice: "", activating: false, focus: null };
  window.__betaDash = D;

  function E(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function base() { return (typeof API !== "undefined" ? API : "") || ""; }
  function rerender() { if (typeof S !== "undefined" && S.tab === "beta" && typeof window.render === "function") window.render(); }
  function fmtDate(iso, opts) {
    if (!iso) return "";
    var d = new Date(iso.length === 10 ? iso + "T12:00:00Z" : iso);
    if (isNaN(d)) return "";
    return d.toLocaleDateString(undefined, opts || { day: "numeric", month: "short", year: "numeric" });
  }
  function ago(iso) {
    var t = Date.parse(iso); if (!t) return "";
    var s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 60) return "just now";
    if (s < 3600) return Math.floor(s / 60) + " min ago";
    if (s < 86400) return Math.floor(s / 3600) + " h ago";
    return fmtDate(iso);
  }

  // JSON call with the app's session; refreshes an expired token once.
  async function call(path, opts, retried) {
    opts = opts || {};
    if (typeof S === "undefined" || !S.token) return { ok: false, status: 401, data: { error: "Sign in first." } };
    var res, data = {};
    try {
      res = await fetch(base() + path, { method: opts.method || "GET", headers: { "Content-Type": "application/json", Authorization: "Bearer " + S.token }, body: opts.body ? JSON.stringify(opts.body) : undefined });
      try { data = await res.json(); } catch (e) { data = {}; }
    } catch (e) {
      return { ok: false, status: 0, data: { error: "Couldn't reach CreatorPulse. Check your connection and try again." } };
    }
    if (res.status === 401 && !retried && typeof tryRefreshToken === "function" && S.refreshToken) {
      if (await tryRefreshToken()) return call(path, opts, true);
    }
    return { ok: res.ok, status: res.status, data: data || {} };
  }

  // ── Loading ───────────────────────────────────────────────────────────
  window.cpBetaLoad = async function () {
    D.loading = !D.data; D.error = ""; rerender();
    var r = await call("/api/beta/dashboard");
    D.loading = false;
    if (r.ok) { D.data = r.data.dashboard; D.options = r.data.options; }
    else D.error = r.status === 403 ? "This account isn't part of the 30-Day Creator Beta." : (r.data.error || "Couldn't load your beta dashboard.");
    rerender();
    if (D.view === "feedback" || D.view === "feedback-detail") loadFeedback();
    if (D.view === "community") loadCommunity();
  };
  async function loadFeedback() {
    D.fbLoading = !D.feedback; D.fbError = ""; rerender();
    var r = await call("/api/beta/feedback");
    D.fbLoading = false;
    if (r.ok) D.feedback = r.data.feedback || [];
    else D.fbError = r.data.error || "Couldn't load your feedback.";
    rerender();
  }
  async function loadCommunity() {
    D.cmLoading = !D.community; D.cmError = ""; rerender();
    var r = await call("/api/beta/community");
    D.cmLoading = false;
    if (r.ok) D.community = r.data.community;
    else D.cmError = r.data.error || "Couldn't load the community details.";
    rerender();
  }

  // A content creation session: the creator opened Create or Studio. The
  // server only counts a new one after 30 quiet minutes.
  var lastSession = 0;
  window.cpBetaNoteSession = function () {
    if (typeof S === "undefined" || !S.token || !S.beta || S.beta.status !== "active" || S.beta.betaStatus === "expired") return;
    if (Date.now() - lastSession < 5 * 60 * 1000) return;
    lastSession = Date.now();
    call("/api/beta/activity", { method: "POST", body: { type: "session" } });
  };

  // ── Navigation ────────────────────────────────────────────────────────
  window.cpBetaGo = function (view, id) {
    var prev = D.view, prevId = D.detailId;
    if (window.pushBackState && view !== prev) window.pushBackState(function () { D.view = prev; D.detailId = prevId; rerender(); });
    D.view = view; D.detailId = id || null; D.notice = ""; D.formError = ""; D.fields = {};
    if (view === "feedback" || view === "feedback-detail") loadFeedback();
    if (view === "community") loadCommunity();
    if (view === "feedback-new" && !D.form) D.form = { category: "", rating: 0, description: "", relatedFeature: "", attachments: [] };
    rerender();
    try { window.scrollTo(0, 0); } catch (e) {}
  };
  window.cpBetaCreate = function () { window.setTab("create"); };
  window.cpBetaActivate = async function () {
    if (D.activating) return;
    D.activating = true; D.error = ""; rerender();
    var r = await call("/api/beta/activate", { method: "POST" });
    D.activating = false;
    if (!r.ok) { D.error = r.data.error || "Couldn't start your beta. Try again."; rerender(); return; }
    if (typeof S !== "undefined") S.beta = r.data.beta;
    window.cpBetaLoad();
  };

  // ── Icons ─────────────────────────────────────────────────────────────
  var IC = {
    spark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M5.6 18.4l2.8-2.8M15.6 8.4l2.8-2.8"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
    chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
    users: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
    back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
    chev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    clip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>',
    star: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.3 1.3-6.6L2.5 9.4l6.6-.8z"/></svg>',
    wa: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm5.3 14.1c-.2.6-1.3 1.2-1.8 1.3-.5.1-1 .1-1.7-.1-.4-.1-.9-.3-1.5-.6-2.6-1.1-4.3-3.7-4.4-3.9-.1-.2-1.1-1.4-1.1-2.7s.7-1.9.9-2.2c.2-.3.5-.3.7-.3h.5c.2 0 .4 0 .6.5l.8 1.9c.1.2.1.3 0 .5l-.3.5-.4.4c-.1.1-.3.3-.1.6.2.3.7 1.2 1.5 1.9 1 .9 1.9 1.2 2.2 1.3.3.1.4.1.6-.1l.8-1c.2-.3.4-.2.6-.1l1.8.9c.3.1.4.2.5.3.1.2.1.6-.1 1.2z"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>',
  };

  // ── Pieces ────────────────────────────────────────────────────────────
  var PARENT = { feedback: "home", community: "home", "feedback-new": "feedback", "feedback-detail": "feedback" };
  function head(title, sub) {
    return '<div class="bd-head"><button class="bd-back" aria-label="Back" onclick="cpBetaGo(\'' + (PARENT[D.view] || "home") + '\')">' + IC.back + '</button><div><h1 class="bd-h1">' + E(title) + "</h1>" + (sub ? '<p class="bd-sub">' + E(sub) + "</p>" : "") + "</div></div>";
  }
  function initials(name) { return String(name || "?").trim().split(/\s+/).slice(0, 2).map(function (w) { return w[0]; }).join("").toUpperCase(); }
  function stat(n, label) { return '<div class="bd-stat"><b>' + E(n) + "</b><span>" + E(label) + "</span></div>"; }
  function list(items, empty) {
    if (!items || !items.length) return '<div class="bd-empty-s">' + E(empty) + "</div>";
    var max = items[0].count || 1;
    return '<ul class="bd-uses">' + items.map(function (i) {
      return '<li><span class="nm">' + E(i.name) + '</span><span class="ct">' + E(i.count) + '</span><span class="bar"><span style="width:' + Math.max(8, Math.round((i.count / max) * 100)) + '%"></span></span></li>';
    }).join("") + "</ul>";
  }
  function statusPill(f) { return '<span class="bd-pill st-' + E(f.status) + '">' + E(f.statusLabel) + "</span>"; }
  function stars(n) { var s = ""; for (var i = 1; i <= 5; i++) s += '<span class="' + (i <= n ? "on" : "") + '">' + IC.star + "</span>"; return '<span class="bd-stars" aria-label="' + n + ' out of 5">' + s + "</span>"; }

  // ── Screens ───────────────────────────────────────────────────────────
  function viewHome() {
    if (D.loading && !D.data) return '<div class="bd-skel"><div></div><div></div><div></div></div>';
    if (D.error && !D.data) return '<div class="bd-card bd-center"><p>' + E(D.error) + '</p><button class="bd-btn bd-btn-ghost" onclick="cpBetaLoad()">Try again</button></div>';
    var d = D.data; if (!d) return "";
    var c = d.creator, p = d.programme, a = d.activity;
    var started = p.status !== "not_started", ended = p.status === "ended" || p.status === "revoked";
    var canFb = p.canSubmitFeedback !== false;

    var profile = '<section class="bd-profile">' +
      (c.avatarUrl ? '<img class="bd-av" src="' + E(c.avatarUrl) + '" alt="">' : '<div class="bd-av">' + E(initials(c.name)) + "</div>") +
      '<div class="bd-id"><div class="bd-badge">' + IC.spark + " " + E(p.betaDays) + "-Day Beta participant</div>" +
      '<div class="bd-name">' + E(c.name) + "</div>" +
      '<div class="bd-meta">' + (c.tiktok ? "@" + E(c.tiktok) + " · " : "") + '<span class="bd-niche">' + E(c.niche) + "</span></div></div></section>";

    var hero;
    if (!started) {
      hero = '<section class="bd-hero"><div class="bd-kicker">Ready when you are</div><div class="bd-day">' + E(p.betaDays) + ' days</div>' +
        '<p class="bd-hero-p">Your beta hasn\'t started yet. Your ' + E(p.betaDays) + ' days begin the moment you start, not before.</p>' +
        (D.error ? '<div class="bd-alert">' + E(D.error) + "</div>" : "") +
        '<button class="bd-btn bd-btn-primary" onclick="cpBetaActivate()"' + (D.activating ? " disabled" : "") + ">" + (D.activating ? "Starting…" : "Start my " + E(p.betaDays) + " days") + "</button></section>";
    } else {
      var cells = d.calendar.map(function (x) {
        return '<span class="bd-cell ' + x.state + '" title="Day ' + x.day + (x.date ? " · " + E(fmtDate(x.date, { day: "numeric", month: "short" })) : "") + " · " + x.state + '">' + (x.state === "completed" ? IC.check : x.day) + "</span>";
      }).join("");
      hero = '<section class="bd-hero">' +
        '<div class="bd-row"><div><div class="bd-kicker">' + (ended ? (p.outcome === "completed" ? "Programme complete" : p.outcome === "revoked" ? "Beta access ended" : "Programme ended") : "Programme day") + '</div><div class="bd-day">' + (ended ? (p.outcome === "completed" ? "Done" : "Ended") : "Day " + p.currentDay) + '<small> of ' + p.betaDays + "</small></div></div>" +
        '<div class="bd-ring" style="--p:' + p.progressPercent + '"><div><b>' + p.progressPercent + '%</b><span>complete</span></div></div></div>' +
        '<div class="bd-meter" role="progressbar" aria-label="Days completed" aria-valuemin="0" aria-valuemax="' + p.betaDays + '" aria-valuenow="' + p.daysCompleted + '"><span style="width:' + p.progressPercent + '%"></span><i style="left:' + p.elapsedPercent + '%"></i></div>' +
        '<div class="bd-dates"><span>Started ' + E(fmtDate(p.startDate)) + "</span><span>Ends " + E(fmtDate(p.endDate)) + "</span></div>" +
        '<div class="bd-stats3">' + stat(p.daysCompleted, "days completed") + stat(p.daysRemaining, p.daysRemaining === 1 ? "day remaining" : "days remaining") + stat(p.currentDay || 0, "current day") + "</div>" +
        '<div class="bd-grid" aria-label="Your ' + E(p.betaDays) + ' testing days">' + cells + "</div>" +
        '<div class="bd-legend"><span><i class="completed"></i>Completed</span><span><i class="today"></i>Today</span><span><i class="missed"></i>Missed</span><span><i class="upcoming"></i>Upcoming</span></div>' +
        "</section>";
    }

    var today = "";
    if (started && !ended) {
      today = '<section class="bd-today ' + (p.todayCompleted ? "done" : "") + '">' +
        '<div class="bd-today-ic">' + (p.todayCompleted ? IC.check : IC.spark) + "</div>" +
        '<div class="bd-today-t"><b>' + (p.todayCompleted ? "Day " + p.currentDay + " complete" : "Today's testing isn't done yet") + "</b>" +
        "<span>" + (p.todayCompleted ? "Nice work. Keep creating as much as you like; it all helps." : "Generate at least one piece of content to complete day " + p.currentDay + ". Logging in alone doesn't count.") + "</span></div></section>";
    }
    if (ended) {
      today = '<section class="bd-today done"><div class="bd-today-ic">' + IC.check + '</div><div class="bd-today-t"><b>' +
        (p.outcome === "completed" ? "Thank you for completing the beta" : p.outcome === "revoked" ? "Your beta access has ended" : "Your beta programme has ended") + "</b>" +
        "<span>Your account, everything you created and your feedback are all still here, and you can keep using CreatorPulse as normal. Beta-only features like new feedback reports and the testers' group are closed. If you think this is a mistake, contact the CreatorPulse team.</span></div></section>";
    }
    var survey = surveyCard(d);
    var cta = (started && !ended) ? '<button class="bd-btn bd-btn-primary bd-btn-lg" onclick="cpBetaCreate()">' + IC.plus + " Create Today's Content</button>" : (ended ? "" : "");

    var activity = started ? '<section class="bd-card"><div class="bd-card-h"><h2>Your activity</h2><span>All time</span></div>' +
      '<div class="bd-stats3 bd-stats-dark">' + stat(a.generations, a.generations === 1 ? "generation" : "generations") + stat(a.sessions, a.sessions === 1 ? "creation session" : "creation sessions") + stat(a.logins, a.logins === 1 ? "login" : "logins") + "</div>" +
      (a.recent && a.recent.length ? '<div class="bd-sub-h">Last ' + a.recent.length + " days</div>" + recentBars(a.recent) : "") +
      '<div class="bd-two"><div><div class="bd-sub-h">Tools used</div>' + list(a.tools, "Nothing generated yet.") + '</div><div><div class="bd-sub-h">Templates</div>' + list(a.templates, "No templates used yet.") + "</div></div>" +
      "</section>" : "";

    var openFb = (D.feedback || []).filter(function (f) { return f.status !== "resolved" && f.status !== "declined"; }).length;
    var nav = '<section class="bd-nav">' +
      '<button class="bd-tile" onclick="cpBetaGo(\'feedback\')"><span class="bd-tile-ic">' + IC.chat + '</span><span class="bd-tile-t"><b>Feedback centre</b><span>Report bugs, request features, track replies' + (openFb ? " · " + openFb + " open" : "") + "</span></span>" + IC.chev + "</button>" +
      (canFb ? '<button class="bd-tile" onclick="cpBetaGo(\'community\')"><span class="bd-tile-ic wa">' + IC.users + '</span><span class="bd-tile-t"><b>Community</b><span>Join the beta WhatsApp group</span></span>' + IC.chev + "</button>" : "") + "</section>";

    return profile + hero + survey + today + cta + activity + nav;
  }

  // The short end-of-beta question: shown in the last few days and after the
  // programme ends, until answered. One required answer, two optional ones.
  var PAY = [["yes", "Yes"], ["maybe", "Maybe"], ["no", "No"]];
  function surveyCard(d) {
    var sv = D.sv || (D.sv = { wouldPay: "", price: "", testimonial: "", ok: false, sending: false, error: "", done: false });
    if (sv.done) return '<section class="bd-card bd-survey"><div class="bd-ok" role="status">' + IC.check + " Thank you! Your answer helps us shape what comes next.</div></section>";
    if (!d.survey || !d.survey.due) return "";
    var prices = (D.options && D.options.surveyPrices) || [];
    return '<section class="bd-card bd-survey"><div class="bd-card-h"><h2>One quick question</h2><span>30 seconds</span></div>' +
      '<p class="bd-sub" style="margin:0 0 10px">Your beta is nearly over. Would you pay to keep using CreatorPulse after it ends?</p>' +
      '<div class="bd-chips">' + PAY.map(function (x) { return '<button type="button" class="bd-chip" aria-pressed="' + (sv.wouldPay === x[0]) + '" onclick="cpBetaSurvey(\'wouldPay\',\'' + x[0] + '\')">' + x[1] + "</button>"; }).join("") + "</div>" +
      (sv.wouldPay && sv.wouldPay !== "no" && prices.length ? '<p class="bd-sub" style="margin:14px 0 8px">What would feel like a fair price? <small>(optional)</small></p><div class="bd-chips">' + prices.map(function (x) { return '<button type="button" class="bd-chip" aria-pressed="' + (sv.price === x) + '" onclick="cpBetaSurvey(\'price\',' + E(JSON.stringify(x)) + ')">' + E(x) + "</button>"; }).join("") + "</div>" : "") +
      '<p class="bd-sub" style="margin:14px 0 8px">In one sentence, what did CreatorPulse do for you? <small>(optional)</small></p>' +
      '<textarea class="bd-input" rows="3" maxlength="600" placeholder="e.g. It cut my posting time in half." oninput="cpBetaSurvey(\'testimonial\',this.value,true)">' + E(sv.testimonial) + "</textarea>" +
      '<label class="bd-check" style="display:flex;gap:8px;align-items:flex-start;margin:10px 0 4px;font-size:13px"><input type="checkbox"' + (sv.ok ? " checked" : "") + ' onchange="cpBetaSurvey(\'ok\',this.checked,true)"> You can share this with my name on the CreatorPulse website.</label>' +
      (sv.error ? '<div class="bd-alert">' + E(sv.error) + "</div>" : "") +
      '<button class="bd-btn bd-btn-primary" style="margin-top:10px" onclick="cpBetaSurveySend()"' + (sv.sending || !sv.wouldPay ? " disabled" : "") + ">" + (sv.sending ? "Sending…" : "Send answer") + "</button></section>";
  }
  window.cpBetaSurvey = function (k, v, quiet) {
    var sv = D.sv; if (!sv) return;
    sv[k] = v; sv.error = "";
    if (k === "wouldPay" && v === "no") sv.price = "";
    if (!quiet) rerender();
  };
  window.cpBetaSurveySend = async function () {
    var sv = D.sv; if (!sv || sv.sending || !sv.wouldPay) return;
    sv.sending = true; sv.error = ""; rerender();
    var r = await call("/api/beta/survey", { method: "POST", body: { wouldPay: sv.wouldPay, price: sv.price, testimonial: sv.testimonial, testimonialOk: !!sv.ok } });
    sv.sending = false;
    if (!r.ok) { sv.error = r.data.error || "Couldn't send. Try again."; rerender(); return; }
    sv.done = true;
    if (D.data) D.data.survey = r.data.beta && r.data.beta.survey;
    rerender();
  };

  function recentBars(days) {
    var max = 1;
    days.forEach(function (d) { max = Math.max(max, d.generations + d.sessions); });
    return '<div class="bd-bars">' + days.map(function (d) {
      var h = Math.round(((d.generations + d.sessions) / max) * 100);
      return '<div class="bd-barcol" title="Day ' + d.day + ": " + d.generations + " generations, " + d.sessions + ' sessions"><div class="bd-bartrack"><span style="height:' + (d.generations + d.sessions ? Math.max(8, h) : 0) + '%"></span></div><small>' + E(fmtDate(d.date, { weekday: "short" }).slice(0, 2)) + "</small><b>" + d.generations + "</b></div>";
    }).join("") + '</div><div class="bd-bars-k">Bar height: sessions + generations. Number: generations.</div>';
  }

  function viewFeedback() {
    var body;
    if (D.fbLoading && !D.feedback) body = '<div class="bd-skel"><div></div><div></div></div>';
    else if (D.fbError && !D.feedback) body = '<div class="bd-card bd-center"><p>' + E(D.fbError) + '</p><button class="bd-btn bd-btn-ghost" onclick="cpBetaGo(\'feedback\')">Try again</button></div>';
    else if (!D.feedback || !D.feedback.length) body = '<div class="bd-card bd-center bd-emptybox">' + IC.chat + "<b>No feedback yet</b><p>Found a bug or have an idea? Tell us. Every report goes straight to the team.</p></div>";
    else body = '<div class="bd-fblist">' + D.feedback.map(function (f) {
      return '<button class="bd-fb" onclick="cpBetaGo(\'feedback-detail\',\'' + E(f.id) + '\')"><div class="bd-fb-top"><span class="bd-fb-cat">' + E(f.categoryLabel) + "</span>" + statusPill(f) + '</div><div class="bd-fb-desc">' + E(f.description.length > 140 ? f.description.slice(0, 140) + "…" : f.description) + '</div><div class="bd-fb-meta">' + E(f.relatedFeature) + " · " + E(fmtDate(f.createdAt)) + (f.attachments.length ? " · " + f.attachments.length + " attachment" + (f.attachments.length > 1 ? "s" : "") : "") + (f.response ? ' · <b class="bd-replied">Team replied</b>' : "") + "</div></button>";
    }).join("") + "</div>";
    return head("Feedback centre", "Everything you send, and where it's at.") +
      (D.notice ? '<div class="bd-ok" role="status">' + IC.check + " " + E(D.notice) + "</div>" : "") +
      (D.data && D.data.programme && D.data.programme.canSubmitFeedback === false
        ? '<div class="bd-card bd-center"><p>Your beta programme has ended, so new reports are closed. Your earlier feedback and the team\'s replies are below.</p></div>'
        : '<button class="bd-btn bd-btn-primary" onclick="cpBetaGo(\'feedback-new\')">' + IC.plus + " New feedback</button>") + body;
  }

  function fieldErr(k) { return D.fields[k] ? '<div class="bd-ferr">' + E(D.fields[k]) + "</div>" : ""; }
  function viewFeedbackNew() {
    var f = D.form, o = D.options || { categories: [], relatedFeatures: [], maxAttachments: 3 };
    var cats = o.categories.map(function (c) { return '<button type="button" class="bd-chip" aria-pressed="' + (f.category === c.id) + '" onclick="cpBetaForm(\'category\',\'' + E(c.id) + '\')">' + E(c.label) + "</button>"; }).join("");
    var rate = ""; for (var i = 1; i <= 5; i++) rate += '<button type="button" class="bd-rate ' + (i <= f.rating ? "on" : "") + '" aria-label="' + i + ' out of 5" aria-pressed="' + (f.rating === i) + '" onclick="cpBetaForm(\'rating\',' + i + ')">' + IC.star + "</button>";
    var rateWords = ["", "Very poor", "Poor", "Okay", "Good", "Excellent"];
    var feats = '<option value="">Choose a feature</option>' + o.relatedFeatures.map(function (x) { return '<option' + (f.relatedFeature === x ? " selected" : "") + ">" + E(x) + "</option>"; }).join("");
    var files = f.attachments.map(function (a, idx) {
      return '<div class="bd-file">' + (a.type.indexOf("image/") === 0 ? '<img src="' + a.data + '" alt="">' : '<span class="bd-file-ic">' + IC.clip + "</span>") + '<span class="nm">' + E(a.name) + '</span><button type="button" aria-label="Remove ' + E(a.name) + '" onclick="cpBetaRemoveFile(' + idx + ')">' + IC.x + "</button></div>";
    }).join("");
    return head("New feedback", "Be as specific as you can. Screenshots help.") +
      '<form class="bd-card bd-form" onsubmit="event.preventDefault();cpBetaSubmit()">' +
      (D.formError ? '<div class="bd-alert" role="alert">' + E(D.formError) + "</div>" : "") +
      '<div class="bd-field"><label>What kind of feedback?</label><div class="bd-chips">' + cats + "</div>" + fieldErr("category") + "</div>" +
      '<div class="bd-field"><label>How was your experience?</label><div class="bd-rates">' + rate + '<span class="bd-rate-w">' + E(rateWords[f.rating] || "") + "</span></div>" + fieldErr("rating") + "</div>" +
      '<div class="bd-field"><label for="bd-feat">Related feature</label><select id="bd-feat" class="bd-input" onchange="cpBetaForm(\'relatedFeature\',this.value)">' + feats + "</select>" + fieldErr("relatedFeature") + "</div>" +
      '<div class="bd-field"><label for="bd-desc">Description</label><textarea id="bd-desc" class="bd-input bd-ta" maxlength="4000" placeholder="What happened? What did you expect? Steps to reproduce help us fix bugs fast." oninput="cpBetaForm(\'description\',this.value,true)">' + E(f.description) + "</textarea>" + fieldErr("description") + "</div>" +
      '<div class="bd-field"><label>Screenshots or attachments <span class="opt">(optional, up to ' + o.maxAttachments + ")</span></label>" +
      (files ? '<div class="bd-files">' + files + "</div>" : "") +
      (f.attachments.length < o.maxAttachments ? '<label class="bd-attach">' + IC.clip + ' Add screenshot or file<input type="file" accept="image/png,image/jpeg,image/webp,image/gif,application/pdf,text/plain" multiple onchange="cpBetaAddFiles(this)"></label>' : "") +
      fieldErr("attachments") + '<div class="bd-hint">Images, PDFs or text files. 4 MB each.</div></div>' +
      '<button class="bd-btn bd-btn-primary" type="submit"' + (D.sending ? " disabled" : "") + ">" + (D.sending ? "Sending…" : "Send feedback") + "</button></form>";
  }

  function viewFeedbackDetail() {
    var f = (D.feedback || []).find(function (x) { return x.id === D.detailId; });
    if (!f) return head("Feedback") + (D.fbLoading ? '<div class="bd-skel"><div></div></div>' : '<div class="bd-card bd-center"><p>We couldn\'t find that report.</p></div>');
    var steps = ["submitted", "under_review", "planned", "in_progress", "resolved"];
    var at = steps.indexOf(f.status);
    var track = f.status === "declined"
      ? '<div class="bd-declined">This report was declined.' + (f.response ? "" : " Thanks for taking the time to send it.") + "</div>"
      : '<ol class="bd-track">' + steps.map(function (s, i) { var lab = { submitted: "Submitted", under_review: "Under Review", planned: "Planned", in_progress: "In Progress", resolved: "Resolved" }[s]; return '<li class="' + (i < at ? "done" : i === at ? "now" : "") + '"><i></i><span>' + lab + "</span></li>"; }).join("") + "</ol>";
    return head(f.categoryLabel, "Sent " + fmtDate(f.createdAt)) +
      '<section class="bd-card"><div class="bd-fb-top">' + statusPill(f) + stars(f.rating) + "</div>" + track +
      (f.statusChangedAt && f.status !== "submitted" ? '<div class="bd-hint">Status updated ' + E(ago(f.statusChangedAt)) + "</div>" : "") +
      (f.response ? '<div class="bd-reply"><b>Reply from the CreatorPulse team</b><p>' + E(f.response) + "</p></div>" : "") +
      '<div class="bd-sub-h">Related feature</div><p class="bd-p">' + E(f.relatedFeature) + "</p>" +
      '<div class="bd-sub-h">Description</div><p class="bd-p bd-pre">' + E(f.description) + "</p>" +
      (f.attachments.length ? '<div class="bd-sub-h">Attachments</div><div class="bd-files">' + f.attachments.map(function (a) {
        if (!a.url) return '<div class="bd-file"><span class="bd-file-ic">' + IC.clip + '</span><span class="nm">' + E(a.name) + "</span></div>";
        return '<a class="bd-file" href="' + E(a.url) + '" target="_blank" rel="noopener">' + (a.type.indexOf("image/") === 0 ? '<img src="' + E(a.url) + '" alt="">' : '<span class="bd-file-ic">' + IC.clip + "</span>") + '<span class="nm">' + E(a.name) + "</span></a>";
      }).join("") + "</div>" : "") +
      "</section>";
  }

  function viewCommunity() {
    var c = D.community;
    if (D.cmLoading && !c) return head("Community") + '<div class="bd-skel"><div></div><div></div></div>';
    if (D.cmError && !c) return head("Community") + '<div class="bd-card bd-center"><p>' + E(D.cmError) + '</p><button class="bd-btn bd-btn-ghost" onclick="cpBetaGo(\'community\')">Try again</button></div>';
    if (!c) return head("Community");
    return head("Community", "Meet the other beta creators.") +
      '<section class="bd-hero bd-hero-wa"><div class="bd-wa-ic">' + IC.wa + '</div><p class="bd-hero-p">' + E(c.welcome) + "</p>" +
      (c.whatsappUrl ? '<a class="bd-btn bd-btn-wa" href="' + E(c.whatsappUrl) + '" target="_blank" rel="noopener noreferrer">' + IC.wa + " Join the WhatsApp group</a>" : '<div class="bd-soon">The WhatsApp group link isn\'t ready yet. Check back soon.</div>') +
      "</section>" +
      '<section class="bd-card"><div class="bd-card-h"><h2>How the beta works</h2></div><ol class="bd-steps">' + c.instructions.map(function (s) { return "<li>" + E(s) + "</li>"; }).join("") + "</ol></section>";
  }

  // ── Form actions ──────────────────────────────────────────────────────
  window.cpBetaForm = function (k, v, quiet) {
    if (!D.form) return;
    D.form[k] = v;
    if (D.fields[k]) { delete D.fields[k]; quiet = false; }
    if (!quiet) rerender();
  };
  window.cpBetaRemoveFile = function (i) { if (D.form) { D.form.attachments.splice(i, 1); rerender(); } };

  // Big phone screenshots are shrunk before upload so they stay under 4 MB
  // and send quickly on mobile data; they stay sharp enough to read.
  function readFile(file) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(fr.result); };
      fr.onerror = function () { reject(new Error("read")); };
      fr.readAsDataURL(file);
    });
  }
  function shrinkImage(dataUrl) {
    return new Promise(function (resolve) {
      var img = new Image();
      img.onload = function () {
        var max = 1800, w = img.naturalWidth, h = img.naturalHeight, k = Math.min(1, max / Math.max(w, h));
        var cv = document.createElement("canvas");
        cv.width = Math.round(w * k); cv.height = Math.round(h * k);
        cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
        resolve(cv.toDataURL("image/jpeg", 0.85));
      };
      img.onerror = function () { resolve(dataUrl); };
      img.src = dataUrl;
    });
  }
  window.cpBetaAddFiles = async function (input) {
    var o = D.options || { maxAttachments: 3 };
    var files = Array.prototype.slice.call(input.files || []);
    input.value = "";
    delete D.fields.attachments;
    for (var i = 0; i < files.length; i++) {
      if (D.form.attachments.length >= o.maxAttachments) { D.fields.attachments = "You can attach up to " + o.maxAttachments + " files."; break; }
      var f = files[i];
      if (!/^(image\/(png|jpeg|webp|gif)|application\/pdf|text\/plain)$/.test(f.type)) { D.fields.attachments = f.name + " isn't a supported file type."; continue; }
      try {
        var data = await readFile(f);
        var type = f.type, name = f.name;
        if (/^image\/(png|jpeg|webp)$/.test(type) && f.size > 1.5 * 1024 * 1024) { data = await shrinkImage(data); type = "image/jpeg"; name = name.replace(/\.\w+$/, "") + ".jpg"; }
        if (Math.round((data.length - data.indexOf(",") - 1) * 0.75) > 4 * 1024 * 1024) { D.fields.attachments = f.name + " is larger than 4 MB."; continue; }
        D.form.attachments.push({ name: name, type: type, data: data });
      } catch (e) { D.fields.attachments = "Couldn't read " + f.name + "."; }
    }
    rerender();
  };

  window.cpBetaSubmit = async function () {
    var f = D.form; if (!f || D.sending) return;
    var errs = {};
    if (!f.category) errs.category = "Choose what kind of feedback this is.";
    if (!f.rating) errs.rating = "Rate your experience from 1 to 5.";
    if (!f.relatedFeature) errs.relatedFeature = "Choose the feature this is about.";
    if (String(f.description || "").trim().length < 10) errs.description = "Tell us a little more (at least 10 characters).";
    D.fields = errs; D.formError = "";
    if (Object.keys(errs).length) { rerender(); return; }
    D.sending = true; rerender();
    var r = await call("/api/beta/feedback", { method: "POST", body: { category: f.category, rating: f.rating, relatedFeature: f.relatedFeature, description: f.description, attachments: f.attachments.map(function (a) { return { name: a.name, data: a.data }; }) } });
    D.sending = false;
    if (!r.ok) { D.formError = r.data.error || "Couldn't send your feedback."; D.fields = r.data.fields || {}; rerender(); return; }
    D.feedback = [r.data.feedback].concat(D.feedback || []);
    D.form = null;
    D.view = "feedback"; D.fields = {};
    D.notice = "Thanks! Your feedback was sent. You'll see its status here.";
    if (window.pushBackState) window.pushBackState(function () { D.view = "home"; rerender(); });
    rerender();
    loadFeedback(); // the full list from the server, including earlier reports
    try { window.scrollTo(0, 0); } catch (e) {}
  };

  // ── Page ──────────────────────────────────────────────────────────────
  window.pageBeta = function () {
    if (!D.data && !D.loading && !D.error) setTimeout(window.cpBetaLoad, 0);
    var v = D.view, html;
    if (v === "feedback") html = viewFeedback();
    else if (v === "feedback-new") html = viewFeedbackNew();
    else if (v === "feedback-detail") html = viewFeedbackDetail();
    else if (v === "community") html = viewCommunity();
    else html = viewHome();
    // A background refresh elsewhere in the app re-renders everything; keep
    // the creator's cursor in the description box if they were typing.
    var act = document.activeElement;
    if (act && act.id === "bd-desc") {
      var pos = act.selectionStart;
      requestAnimationFrame(function () { var el = document.getElementById("bd-desc"); if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch (e) {} } });
    }
    var top = v === "home" ? '<div class="bd-top"><div class="bd-brand"><img src="/logo-64.png" alt="">CreatorPulse <span>Beta</span></div><button class="bd-iconbtn" aria-label="Refresh" onclick="cpBetaLoad()"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/></svg></button></div>' : "";
    return '<main class="page active bd" data-view="' + E(v) + '">' + top + '<div class="bd-body">' + html + "</div></main>";
  };
})();
