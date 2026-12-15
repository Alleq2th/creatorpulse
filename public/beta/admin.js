/* Admin review screen for beta applications. Every action is checked again on
   the server (lib/adminAuth.js); this page only decides what to show. The
   admin key is kept for this browser tab only (sessionStorage). */
(function () {
  "use strict";
  var B = window.CPBeta, esc = B.esc;
  var root = document.getElementById("app");
  var KEY_STORE = "cp_admin_key";
  var LABEL = { pending: "Pending", approved: "Approved", rejected: "Rejected", registered: "Registered", active: "Active", completed: "Completed", expired: "Expired", revoked: "Revoked" };
  var ACTION = { approved: "Approve", rejected: "Reject", pending: "Move back to pending" };
  var st = {
    auth: "checking", // checking | out | in
    who: "", key: "", loginError: "",
    filter: "", q: "", list: [], counts: {}, loading: false, listError: "",
    selected: null, detail: null, busy: "", notice: "", error: "",
    issued: null, // { id, code } shown once after it's generated
    email: null, // { configured, provider, from } | { configured:false, problem }
    note: "",
    section: "overview", // overview | creators | apps | feedback | programme | community | reports
    activity: {}, // application id -> testing progress
    fb: { list: [], counts: {}, filter: "", category: "", creator: "", creatorName: "", creatorOptions: {}, insights: null, notes: {}, noteSaving: "", loading: false, error: "", open: null, drafts: {}, saving: "", categories: [], statuses: [] },
    ov: { data: null, loading: false, error: "" },
    cr: { list: [], niches: [], q: "", niche: "", status: "", inactive: false, loading: false, error: "", selected: null, profile: null, profileLoading: false, profileError: "", extendDays: 7, revokeReason: "", note: "", allDays: false, allGens: false },
    pg: { loaded: false, loading: false, error: "", settings: null, form: { programmeDays: "", completionPercent: "" }, fields: {}, saving: false, notice: "", formError: "", codes: [], people: [], issued: null, codeError: "", allUsed: false },
    rp: { busy: "", error: "", done: {} },
    cm: { loaded: false, loading: false, error: "", notice: "", form: { whatsappUrl: "", welcome: "", instructions: "" }, defaults: null, saving: false, fields: {} },
  };

  function headers() {
    var h = {};
    var k = sessionStorage.getItem(KEY_STORE);
    if (k) h["x-admin-key"] = k;
    var s = B.session();
    if (s && s.token) h.Authorization = "Bearer " + s.token;
    return h;
  }
  async function api(path, opts) {
    opts = opts || {};
    var r = await B.call(path, { method: opts.method, body: opts.body, headers: headers() });
    // A signed-in admin's access token lasts about an hour; refresh it once.
    if (r.status === 401 && !sessionStorage.getItem(KEY_STORE) && B.session() && await B.refreshedToken()) {
      r = await B.call(path, { method: opts.method, body: opts.body, headers: headers() });
    }
    return r;
  }

  async function checkSession() {
    var r = await api("/api/admin/beta/session");
    if (r.ok) { st.auth = "in"; st.who = r.data.admin; st.email = r.data.email || null; render(); loadList(); loadSection(); return; }
    st.auth = "out";
    if (r.status === 503) st.loginError = r.data.error;
    else if (sessionStorage.getItem(KEY_STORE)) { sessionStorage.removeItem(KEY_STORE); st.loginError = "That admin key wasn't accepted."; }
    render();
  }

  async function loadList() {
    st.loading = true; st.listError = ""; render();
    var qs = [];
    if (st.filter) qs.push("status=" + encodeURIComponent(st.filter));
    if (st.q.trim()) qs.push("q=" + encodeURIComponent(st.q.trim()));
    var r = await api("/api/admin/beta/applications" + (qs.length ? "?" + qs.join("&") : ""));
    st.loading = false;
    if (r.status === 401) { st.auth = "out"; render(); return; }
    if (!r.ok) { st.listError = r.data.error || "Couldn't load applications."; render(); return; }
    st.list = r.data.applications || [];
    st.counts = r.data.counts || {};
    if (st.selected) {
      var fresh = st.list.find(function (a) { return a.id === st.selected; });
      if (fresh) st.detail = fresh;
    }
    render();
  }

  async function loadActivity(id) {
    var r = await api("/api/admin/beta/applications/" + id + "/activity");
    if (r.ok) { st.activity[id] = r.data.activity; render(); }
  }

  async function loadFeedback() {
    st.fb.loading = true; st.fb.error = ""; render();
    var qs = [];
    if (st.fb.filter) qs.push("status=" + encodeURIComponent(st.fb.filter));
    if (st.fb.category) qs.push("category=" + encodeURIComponent(st.fb.category));
    if (st.fb.creator) qs.push("applicationId=" + encodeURIComponent(st.fb.creator));
    var r = await api("/api/admin/beta/feedback" + (qs.length ? "?" + qs.join("&") : ""));
    st.fb.loading = false;
    if (r.status === 401) { st.auth = "out"; render(); return; }
    if (!r.ok) { st.fb.error = r.data.error || "Couldn't load feedback."; render(); return; }
    st.fb.list = r.data.feedback || [];
    st.fb.list.forEach(function (x) { if (x.applicationId && x.creator) st.fb.creatorOptions[x.applicationId] = x.creator.name; });
    st.fb.counts = r.data.counts || {};
    st.fb.categories = r.data.categories || [];
    st.fb.statuses = r.data.statuses || [];
    render();
  }

  async function loadSettings() {
    st.cm.loading = true; st.cm.error = ""; render();
    var r = await api("/api/admin/beta/settings");
    st.cm.loading = false;
    if (r.status === 401) { st.auth = "out"; render(); return; }
    if (!r.ok) { st.cm.error = r.data.error || "Couldn't load the community settings."; render(); return; }
    var x = r.data.settings;
    st.cm.loaded = true;
    st.cm.defaults = x.defaults;
    st.cm.form = { whatsappUrl: x.whatsappUrl || "", welcome: x.welcome || "", instructions: x.instructions || "" };
    st.cm.updatedAt = x.updatedAt; st.cm.updatedBy = x.updatedBy;
    render();
  }

  function replaceInList(app) {
    st.list = st.list.map(function (a) { return a.id === app.id ? app : a; });
    st.detail = app;
  }

  async function act(path, body, busyLabel) {
    st.busy = busyLabel; st.error = ""; st.notice = ""; render();
    var r = await api(path, { method: "POST", body: body || {} });
    st.busy = "";
    if (r.status === 401) { st.auth = "out"; render(); return null; }
    if (!r.ok) { st.error = r.data.error || "That didn't work."; render(); return null; }
    return r.data;
  }

  function badge(app) {
    var s = app.beta && app.beta.betaStatus === "expired" ? "expired" : app.status;
    return '<span class="ad-badge ' + s + '">' + esc(s === "expired" ? "Expired" : LABEL[s] || s) + "</span>";
  }

  function mailOn() { return !!(st.email && st.email.configured); }

  // One line saying what happened to this creator's invitation email.
  function mailStatus(a) {
    var s = a.invite_email_status;
    var first = esc(a.full_name.split(" ")[0]);
    if (s === "sent") return '<div class="ad-mail ok" role="status"><span class="dot"></span><span>Invitation emailed to ' + esc(a.email) + (a.invite_email_sent_at ? " · " + esc(B.fmtDateTime(a.invite_email_sent_at)) : "") + (a.invite_email_attempts > 1 ? " · " + esc(a.invite_email_attempts) + " sends" : "") + "</span></div>";
    if (s === "sending") return '<div class="ad-mail" role="status"><span class="dot"></span><span>Sending the invitation email…</span></div>';
    if (s === "failed") return '<div class="ad-mail err" role="alert"><span class="dot"></span><span><b>Email to ' + first + " didn't send.</b> " + esc(a.invite_email_error || "") + "</span></div>";
    if (s === "not_configured") return '<div class="ad-mail off"><span class="dot"></span><span>Not emailed: automatic email is off. Share the code with ' + first + " yourself.</span></div>";
    return '<div class="ad-mail off"><span class="dot"></span><span>Not emailed yet.</span></div>';
  }

  function viewLogin() {
    return '<div class="bt-page"><div class="bt-shell" style="max-width:400px"><div class="bt-top"><a class="bt-brand" href="../"><img src="../logo-64.png" alt="">CreatorPulse</a></div>' +
      '<div class="bt-card"><h2>Beta admin</h2><p class="bt-sub">Enter the admin key, or sign in to CreatorPulse with an admin account and reload this page.</p>' +
      (st.loginError ? '<div class="bt-alert bt-alert-err" role="alert">' + esc(st.loginError) + "</div>" : "") +
      '<form id="f-login"><div class="bt-field"><label for="key">Admin key</label><input class="bt-input" id="key" name="key" type="password" autocomplete="current-password" value="' + esc(st.key) + '"></div>' +
      '<button class="bt-btn bt-btn-primary" type="submit">Sign in</button></form></div></div></div>';
  }

  function viewList() {
    var tabs = [["", "All"]].concat(Object.keys(LABEL).map(function (k) { return [k, LABEL[k]]; }));
    var total = Object.keys(st.counts).reduce(function (n, k) { return n + (st.counts[k] || 0); }, 0);
    var tabHtml = tabs.map(function (t) {
      var n = t[0] ? (st.counts[t[0]] || 0) : total;
      return '<button class="ad-tab" role="tab" data-filter="' + t[0] + '" aria-selected="' + (st.filter === t[0]) + '">' + esc(t[1]) + ' <span class="n">' + n + "</span></button>";
    }).join("");
    var rows;
    if (st.listError) rows = '<div class="ad-empty">' + esc(st.listError) + ' <button class="bt-link" data-act="reload">Try again</button></div>';
    else if (st.loading && !st.list.length) rows = '<div class="ad-empty">Loading applications…</div>';
    else if (!st.list.length) rows = '<div class="ad-empty">' + (st.q || st.filter ? "No applications match." : "No applications yet. They'll appear here as creators apply.") + "</div>";
    else rows = st.list.map(function (a) {
      var mailTag = a.status === "approved" && a.invite_email_status === "failed" ? ' <span class="ad-tag err">Email failed</span>' : a.status === "approved" && a.invite_email_status === "sent" ? ' <span class="ad-tag">Emailed</span>' : "";
      return '<button class="ad-row" data-id="' + esc(a.id) + '" aria-current="' + (st.selected === a.id) + '"><span class="nm">' + esc(a.full_name) + mailTag + "</span>" + badge(a) +
        '<span class="meta">@' + esc(a.tiktok_username) + " · " + esc(a.niche === "Other" && a.niche_other ? a.niche_other : a.niche) + " · " + esc(a.country) + " · applied " + esc(B.fmtDate(a.created_at)) + "</span></button>";
    }).join("");
    return '<div class="ad-tabs" role="tablist">' + tabHtml + "</div>" +
      '<form id="f-search" style="margin-bottom:10px"><input class="bt-input" name="q" type="search" placeholder="Search name, email, TikTok, country or niche" value="' + esc(st.q) + '"></form>' +
      '<div class="ad-list">' + rows + "</div>";
  }

  function dl(pairs) {
    return '<dl class="ad-dl">' + pairs.filter(Boolean).map(function (p) { return "<dt>" + esc(p[0]) + "</dt><dd>" + p[1] + "</dd>"; }).join("") + "</dl>";
  }

  function viewDetail() {
    var a = st.detail;
    if (!a) return '<div class="ad-detail"><div class="ad-empty">Choose an application to review it.</div></div>';
    var busy = !!st.busy;
    var actions = (a.allowedTransitions || []).map(function (s) {
      var cls = s === "approved" ? "bt-btn-accent" : s === "rejected" ? "bt-btn-danger" : "bt-btn-ghost";
      return '<button class="bt-btn bt-btn-sm ' + cls + '" data-status="' + s + '"' + (busy ? " disabled" : "") + ">" + esc(ACTION[s]) + (s === "approved" ? (mailOn() ? " and email invitation" : " and create code") : "") + "</button>";
    }).join("");

    var invite = "";
    if (st.issued && st.issued.id === a.id) {
      var link = location.origin + "/beta/register.html?code=" + encodeURIComponent(st.issued.code);
      var mail = "mailto:" + encodeURIComponent(a.email) + "?subject=" + encodeURIComponent("Your CreatorPulse beta invitation") +
        "&body=" + encodeURIComponent("Hi " + a.full_name.split(" ")[0] + ",\n\nYou're in! Here is your invitation code for the CreatorPulse 30-Day Creator Beta:\n\n" + st.issued.code + "\n\nCreate your account here: " + link + "\n\nYour 30 days start when you activate your beta, not before. The code works for " + 14 + " days.\n\nThe CreatorPulse team");
      var emailed = a.invite_email_status === "sent";
      invite = '<div class="ad-invite" role="status">' + mailStatus(a) +
        (emailed ? "<b>Backup copy of the code</b> — only needed if " + esc(a.full_name.split(" ")[0]) + " can't find the email. It won't be shown again." : "<b>Invitation code</b> — copy it now; it won\'t be shown again.") +
        '<span class="bt-code" id="issued-code">' + esc(st.issued.code) + "</span>" +
        '<div class="ad-actions"><button class="bt-btn bt-btn-sm bt-btn-ghost" data-act="copy">Copy code</button><button class="bt-btn bt-btn-sm bt-btn-ghost" data-act="copy-link" data-link="' + esc(link) + '">Copy sign-up link</button>' +
        (emailed ? "" : '<a class="bt-btn bt-btn-sm bt-btn-ghost" href="' + esc(mail) + '">Write the email myself</a>') +
        (mailOn() && a.status === "approved" ? '<button class="bt-btn bt-btn-sm bt-btn-accent" data-act="resend"' + (busy ? " disabled" : "") + ">" + (emailed ? "Resend email" : "Try sending again") + "</button>" : "") +
        "</div></div>";
    } else if (a.status === "approved") {
      var expired = a.invite_expires_at && new Date(a.invite_expires_at) < new Date();
      invite = '<div class="ad-invite">' + mailStatus(a) + "<b>" + (a.invite_code_hint ? "Code ending …" + esc(a.invite_code_hint) : "No code issued") + "</b>" +
        (a.invite_expires_at ? '<div style="font-size:12px;margin:4px 0 10px">' + (expired ? "Expired " : "Valid until ") + esc(B.fmtDate(a.invite_expires_at)) + "</div>" : "") +
        '<div class="ad-actions">' +
        (mailOn() ? '<button class="bt-btn bt-btn-sm bt-btn-accent" data-act="resend"' + (busy || a.invite_email_status === "sending" ? " disabled" : "") + ">" + (st.busy === "invite" ? "Sending…" : "Resend invitation email") + "</button>" : "") +
        '<button class="bt-btn bt-btn-sm bt-btn-ghost" data-act="regen"' + (busy ? " disabled" : "") + ">" + (mailOn() ? "New code without emailing" : "Generate a new code") + "</button></div>" +
        '<div class="bt-hint">' + (mailOn() ? "Resending sends a fresh code. " : "") + "The old code stops working straight away.</div></div>";
    }

    var beta = a.beta || {};
    var betaRows = [];
    if (a.registered_at) betaRows.push(["Registered", esc(B.fmtDateTime(a.registered_at))]);
    if (a.activated_at) betaRows.push(["Activated", esc(B.fmtDateTime(a.activated_at))]);
    if (a.expires_at) betaRows.push(["Expires", esc(B.fmtDateTime(a.expires_at))]);
    if (a.status === "active") betaRows.push(["Days left", esc(beta.remainingDays) + (beta.betaStatus === "expired" ? " (ended)" : "")]);
    if (a.status === "registered") betaRows.push(["Beta", "Not activated yet"]);
    var act = st.activity[a.id];
    if (act && (a.status === "active" || a.status === "registered")) {
      if (act.started) betaRows.push(["Testing progress", esc(act.daysCompleted) + " of 30 days completed" + (act.currentDay ? " · on day " + esc(act.currentDay) : "")]);
      betaRows.push(["Activity", esc(act.generations) + " generations · " + esc(act.sessions) + " creation sessions · " + esc(act.logins) + " logins"]);
      betaRows.push(["Last active", act.lastActiveAt ? esc(B.fmtDateTime(act.lastActiveAt)) : "Not yet"]);
    }

    var notes = (a.notes || []).slice().reverse().map(function (n) {
      return '<div class="ad-note"><small>' + esc(B.fmtDateTime(n.at)) + " · " + esc(n.by) + "</small><p>" + esc(n.text) + "</p></div>";
    }).join("") || '<div class="bt-hint" style="margin-bottom:8px">No notes yet. Notes are only visible to admins.</div>';

    return '<div class="ad-detail">' +
      '<div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start"><div><h2>' + esc(a.full_name) + '</h2><div class="ad-who">' + esc(a.email) + "</div></div>" + badge(a) + "</div>" +
      (st.error ? '<div class="bt-alert bt-alert-err" role="alert" style="margin-top:12px">' + esc(st.error) + "</div>" : "") +
      (st.notice ? '<div class="bt-alert bt-alert-ok" role="status" style="margin-top:12px">' + esc(st.notice) + "</div>" : "") +
      dl([
        ["Country", esc(a.country)],
        ["TikTok", '<a href="https://www.tiktok.com/@' + encodeURIComponent(a.tiktok_username) + '" target="_blank" rel="noopener noreferrer">@' + esc(a.tiktok_username) + "</a>"],
        a.other_social ? ["Other social", esc(a.other_social)] : null,
        ["Niche", esc(a.niche) + (a.niche_other ? " — " + esc(a.niche_other) : "")],
        ["Content type", esc(a.content_type)],
        ["Posting", esc(a.posting_frequency)],
        ["Applied", esc(B.fmtDateTime(a.created_at))],
        a.reviewed_at ? ["Last reviewed", esc(B.fmtDateTime(a.reviewed_at)) + " by " + esc(a.reviewed_by || "admin")] : null,
      ]) +
      '<div class="bt-section">Why they want to join</div><div class="ad-why">' + esc(a.motivation) + "</div>" +
      (actions ? '<div class="bt-section">Decision</div><div class="ad-actions">' + actions + "</div>" : "") +
      invite +
      (betaRows.length ? '<div class="bt-section">Beta</div>' + dl(betaRows) : "") +
      '<div class="bt-section">Internal notes</div>' + notes +
      '<form id="f-note" style="margin-top:8px"><textarea class="bt-textarea" name="note" style="min-height:70px" maxlength="2000" placeholder="Add a note for the team">' + esc(st.note) + "</textarea>" +
      '<div style="margin-top:8px"><button class="bt-btn bt-btn-sm bt-btn-ghost" type="submit"' + (busy ? " disabled" : "") + ">Add note</button></div></form>" +
      "</div>";
  }

  var FB_STATUS = { submitted: "Submitted", under_review: "Under Review", planned: "Planned", in_progress: "In Progress", resolved: "Resolved", declined: "Declined" };
  function viewFeedback() {
    var f = st.fb;
    var total = Object.keys(f.counts).reduce(function (n, k) { return n + (f.counts[k] || 0); }, 0);
    var tabs = [["", "All", total]].concat(Object.keys(FB_STATUS).map(function (k) { return [k, FB_STATUS[k], f.counts[k] || 0]; }));
    var tabHtml = tabs.map(function (t) { return '<button class="ad-tab" role="tab" data-fbfilter="' + t[0] + '" aria-selected="' + (f.filter === t[0]) + '">' + esc(t[1]) + ' <span class="n">' + t[2] + "</span></button>"; }).join("");
    var cats = '<option value="">All categories</option>' + (f.categories || []).map(function (c) { return '<option value="' + esc(c.id) + '"' + (f.category === c.id ? " selected" : "") + ">" + esc(c.label) + "</option>"; }).join("");
    var creatorOpts = '<option value="">All creators</option>' + Object.keys(f.creatorOptions).sort(function (a, b) { return String(f.creatorOptions[a]).localeCompare(String(f.creatorOptions[b])); }).map(function (id) { return '<option value="' + esc(id) + '"' + (f.creator === id ? " selected" : "") + ">" + esc(f.creatorOptions[id]) + "</option>"; }).join("");
    var rows;
    if (f.error) rows = '<div class="ad-empty">' + esc(f.error) + ' <button class="bt-link" data-act="fb-reload">Try again</button></div>';
    else if (f.loading && !f.list.length) rows = '<div class="ad-empty">Loading feedback…</div>';
    else if (!f.list.length) rows = '<div class="ad-empty">' + (f.filter || f.category || f.creator ? "No feedback matches." : "No feedback yet. It will appear here as beta creators send it.") + "</div>";
    else rows = f.list.map(function (x) {
      var d = f.drafts[x.id] || { status: x.status, response: x.response || "" };
      var dirty = d.status !== x.status || (d.response || "") !== (x.response || "");
      var opts = Object.keys(FB_STATUS).map(function (k) { return '<option value="' + k + '"' + (d.status === k ? " selected" : "") + ">" + FB_STATUS[k] + "</option>"; }).join("");
      var files = (x.attachments || []).map(function (a) { return a.url ? '<a class="fb-att" href="' + esc(a.url) + '" target="_blank" rel="noopener">' + (a.type.indexOf("image/") === 0 ? '<img src="' + esc(a.url) + '" alt="">' : "") + "<span>" + esc(a.name) + "</span></a>" : '<span class="fb-att"><span>' + esc(a.name) + "</span></span>"; }).join("");
      return '<div class="fb-item"><div class="fb-hd"><b>' + esc(x.categoryLabel) + '</b><span class="fb-st ' + esc(x.status) + '">' + esc(x.statusLabel) + '</span></div>' +
        '<div class="fb-meta">' + (x.creator ? esc(x.creator.name) + " · " + esc(x.creator.email) + " · " : "") + esc(x.relatedFeature) + " · " + "★".repeat(x.rating) + "☆".repeat(5 - x.rating) + " · " + esc(B.fmtDateTime(x.createdAt)) + "</div>" +
        '<div class="fb-desc">' + esc(x.description) + "</div>" + (files ? '<div class="fb-atts">' + files + "</div>" : "") +
        '<div class="fb-edit"><select class="bt-select" data-fbstatus="' + esc(x.id) + '">' + opts + "</select>" +
        '<textarea class="bt-textarea" data-fbresp="' + esc(x.id) + '" maxlength="2000" placeholder="Reply to the creator (optional, they will see this)">' + esc(d.response || "") + "</textarea>" +
        '<button class="bt-btn bt-btn-sm bt-btn-accent" data-fbsave="' + esc(x.id) + '"' + (!dirty || f.saving === x.id ? " disabled" : "") + ">" + (f.saving === x.id ? "Saving…" : "Save") + "</button></div>" +
        (x.status !== "resolved" ? '<div style="margin-top:8px"><button class="bt-link" data-fbresolve="' + esc(x.id) + '">Mark as resolved</button></div>' : "") +
        '<div class="fb-internal"><div class="fb-internal-h">Internal notes <span>only admins see these</span></div>' +
        (x.internalNotes || []).map(function (n) { return '<div class="ad-note"><small>' + esc(B.fmtDateTime(n.at)) + " · " + esc(n.by) + "</small><p>" + esc(n.text) + "</p></div>"; }).join("") +
        '<div class="fb-internal-add"><textarea class="bt-textarea" data-fbnote="' + esc(x.id) + '" maxlength="2000" placeholder="Add an internal note">' + esc(f.notes[x.id] || "") + '</textarea><button class="bt-btn bt-btn-sm bt-btn-ghost" data-fbnotesave="' + esc(x.id) + '"' + (!(f.notes[x.id] || "").trim() || f.noteSaving === x.id ? " disabled" : "") + ">" + (f.noteSaving === x.id ? "Saving…" : "Add note") + "</button></div></div></div>";
    }).join("");
    return '<div class="ad-single"><div class="ad-tabs" role="tablist">' + tabHtml + "</div>" +
      '<div class="ws-filters"><select class="bt-select" data-fbcat>' + cats + '</select><select class="bt-select" data-fbcreator>' + creatorOpts + "</select></div>" +
      insightsHtml() +
      (st.error ? '<div class="bt-alert bt-alert-err" role="alert">' + esc(st.error) + "</div>" : "") +
      (st.notice ? '<div class="bt-alert bt-alert-ok" role="status">' + esc(st.notice) + "</div>" : "") +
      '<div class="fb-list">' + rows + "</div></div>";
  }

  function insightsHtml() {
    var I = st.fb.insights;
    if (!I || (!I.recurring.length && !I.themes.length)) return "";
    var rec = I.recurring.slice(0, 6).map(function (g) {
      return '<button class="ws-mini" data-fbtheme="1" data-cat="' + esc(g.category) + '"><b>' + esc(g.feature) + " · " + esc(g.categoryLabel) + "</b><span>" + g.count + " open reports from " + g.creators + " creator" + (g.creators === 1 ? "" : "s") + " · avg " + g.averageRating + "★</span></button>";
    }).join("");
    var th = I.themes.length ? '<div class="ws-themes">' + I.themes.slice(0, 12).map(function (w) { return '<span title="' + w.reports + " reports, " + w.creators + ' creators">' + esc(w.word) + " <b>" + w.creators + "</b></span>"; }).join("") + "</div>" : "";
    return '<details class="ws-card ws-insights" open><summary><h3>Recurring complaints</h3><span class="bt-hint">' + I.openCount + " open reports</span></summary>" +
      (rec || '<div class="bt-hint">No feature has more than one open report yet.</div>') +
      (th ? '<div class="ws-sub">Words several creators use</div>' + th : "") + "</details>";
  }

  function viewCommunity() {
    var c = st.cm;
    if (c.loading && !c.loaded) return '<div class="ad-single"><div class="ad-empty">Loading…</div></div>';
    if (c.error && !c.loaded) return '<div class="ad-single"><div class="ad-empty">' + esc(c.error) + ' <button class="bt-link" data-act="cm-reload">Try again</button></div></div>';
    var d = c.defaults || {};
    return '<div class="ad-single"><form id="f-community" class="ad-detail" style="position:static;max-width:680px">' +
      "<h2>Community</h2><p class=\"bt-sub\">What beta creators see in the Community section of their dashboard.</p>" +
      (c.notice ? '<div class="bt-alert bt-alert-ok" role="status">' + esc(c.notice) + "</div>" : "") +
      (c.error ? '<div class="bt-alert bt-alert-err" role="alert">' + esc(c.error) + "</div>" : "") +
      '<div class="bt-field' + (c.fields.whatsappUrl ? " has-err" : "") + '"><label for="cm-wa">WhatsApp group invitation link</label><input class="bt-input" id="cm-wa" name="whatsappUrl" type="url" inputmode="url" placeholder="https://chat.whatsapp.com/…" value="' + esc(c.form.whatsappUrl) + '">' +
      (c.fields.whatsappUrl ? '<div class="bt-ferr">' + esc(c.fields.whatsappUrl) + "</div>" : '<div class="bt-hint">In WhatsApp: open the group, tap its name, then Invite via link, and copy it. Leave empty to hide the button.</div>') + "</div>" +
      '<div class="bt-field"><label for="cm-welcome">Welcome message <span class="opt">(optional)</span></label><textarea class="bt-textarea" id="cm-welcome" name="welcome" maxlength="1200" placeholder="' + esc(d.welcome || "") + '">' + esc(c.form.welcome) + '</textarea><div class="bt-hint">Leave empty to use the default shown in grey.</div></div>' +
      '<div class="bt-field"><label for="cm-ins">Participation instructions <span class="opt">(optional, one per line)</span></label><textarea class="bt-textarea" id="cm-ins" name="instructions" style="min-height:150px" maxlength="3000" placeholder="' + esc(d.instructions || "") + '">' + esc(c.form.instructions) + "</textarea></div>" +
      (c.updatedAt ? '<div class="bt-hint" style="margin-bottom:12px">Last saved ' + esc(B.fmtDateTime(c.updatedAt)) + (c.updatedBy ? " by " + esc(c.updatedBy) : "") + "</div>" : "") +
      '<button class="bt-btn bt-btn-accent" type="submit"' + (c.saving ? " disabled" : "") + ">" + (c.saving ? "Saving…" : "Save community settings") + "</button></form></div>";
  }


  // ══ Admin workspace (Task 03): overview, creators, programme, reports ══
  var STATUS_LABEL = { registered: "Not started", active: "Active", completed: "Completed", expired: "Expired", revoked: "Revoked" };
  function num(n) { return n == null ? "–" : String(n); }
  function fmtD(v) { return v ? B.fmtDate(v) : "–"; }
  function creatorBadge(p) {
    var s = p.status === "active" && p.beta && p.beta.betaStatus === "expired" ? "expired" : p.status;
    return '<span class="ad-badge ' + esc(s) + '">' + esc(STATUS_LABEL[s] || s) + "</span>";
  }

  async function loadOverview() {
    st.ov.loading = true; st.ov.error = ""; render();
    var r = await api("/api/admin/beta/overview");
    st.ov.loading = false;
    if (r.status === 401) { st.auth = "out"; render(); return; }
    if (!r.ok) { st.ov.error = r.data.error || "Couldn't load the overview."; render(); return; }
    st.ov.data = r.data; render();
  }
  async function loadCreators() {
    st.cr.loading = true; st.cr.error = ""; render();
    var qs = [];
    if (st.cr.q.trim()) qs.push("q=" + encodeURIComponent(st.cr.q.trim()));
    if (st.cr.niche) qs.push("niche=" + encodeURIComponent(st.cr.niche));
    if (st.cr.status) qs.push("status=" + encodeURIComponent(st.cr.status));
    if (st.cr.inactive) qs.push("inactive=1");
    var r = await api("/api/admin/beta/creators" + (qs.length ? "?" + qs.join("&") : ""));
    st.cr.loading = false;
    if (r.status === 401) { st.auth = "out"; render(); return; }
    if (!r.ok) { st.cr.error = r.data.error || "Couldn't load creators."; render(); return; }
    st.cr.list = r.data.creators || [];
    if (!st.cr.q && !st.cr.niche && !st.cr.status && !st.cr.inactive) st.cr.niches = r.data.niches || [];
    else if (!st.cr.niches.length) st.cr.niches = r.data.niches || [];
    render();
  }
  async function loadProfile(id) {
    st.cr.selected = id; st.cr.profileLoading = true; st.cr.profileError = ""; render();
    var r = await api("/api/admin/beta/creators/" + id);
    st.cr.profileLoading = false;
    if (r.status === 401) { st.auth = "out"; render(); return; }
    if (!r.ok) { st.cr.profileError = r.data.error || "Couldn't load this creator."; render(); return; }
    st.cr.profile = r.data; render();
    // On phones the profile sits under the list; bring it into view.
    if (window.matchMedia && window.matchMedia("(max-width: 900px)").matches) {
      var det = root.querySelector(".ad-detail"); if (det) det.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }
  async function loadProgramme() {
    st.pg.loading = true; st.pg.error = ""; render();
    var res = await Promise.all([api("/api/admin/beta/programme"), api("/api/admin/beta/codes"), api("/api/admin/beta/creators")]);
    st.pg.loading = false;
    if (res.some(function (r) { return r.status === 401; })) { st.auth = "out"; render(); return; }
    var bad = res.find(function (r) { return !r.ok; });
    if (bad) { st.pg.error = bad.data.error || "Couldn't load the programme settings."; render(); return; }
    st.pg.settings = res[0].data.programme;
    st.pg.form = { programmeDays: String(st.pg.settings.programmeDays), completionPercent: String(st.pg.settings.completionPercent) };
    st.pg.codes = res[1].data.codes || [];
    st.pg.people = res[2].data.creators || [];
    st.pg.loaded = true; render();
  }
  async function loadInsights() {
    var r = await api("/api/admin/beta/feedback/insights");
    if (r.ok) { st.fb.insights = r.data; render(); }
  }

  function statCard(n, label, opts) {
    opts = opts || {};
    var tag = opts.go ? "button" : "div";
    return "<" + tag + ' class="ws-stat' + (opts.tone ? " " + opts.tone : "") + '"' + (opts.go ? ' data-go="' + esc(opts.go) + '"' : "") + '><b>' + esc(num(n)) + "</b><span>" + esc(label) + "</span>" + (opts.sub ? "<small>" + esc(opts.sub) + "</small>" : "") + "</" + tag + ">";
  }
  function bars(items, key, labelKey) {
    var max = 1; items.forEach(function (x) { max = Math.max(max, x[key]); });
    return '<div class="ws-hbars">' + items.map(function (x) {
      return '<div class="ws-hbar"><span class="l">' + esc(x[labelKey]) + '</span><span class="t"><i style="width:' + Math.round((x[key] / max) * 100) + '%"></i></span><b>' + esc(x[key]) + "</b></div>";
    }).join("") + "</div>";
  }

  function viewOverview() {
    var o = st.ov;
    if (o.loading && !o.data) return '<div class="ad-single"><div class="ad-empty">Loading the overview…</div></div>';
    if (o.error && !o.data) return '<div class="ad-single"><div class="ad-empty">' + esc(o.error) + ' <button class="bt-link" data-act="ov-reload">Try again</button></div></div>';
    var d = o.data; if (!d) return "";
    var s = d.stats;
    var max = 1; d.trend.forEach(function (t) { max = Math.max(max, t.generations); });
    var trend = '<div class="ws-vbars">' + d.trend.map(function (t) {
      return '<div class="c" title="' + esc(t.date) + ": " + t.generations + ' generations"><span style="height:' + (t.generations ? Math.max(6, Math.round((t.generations / max) * 100)) : 0) + '%"></span><small>' + esc(t.date.slice(8)) + "</small></div>";
    }).join("") + "</div>";
    var attention = d.needsAttention.length ? d.needsAttention.map(function (p) {
      return '<button class="ws-mini" data-creator="' + esc(p.applicationId) + '"><b>' + esc(p.name) + "</b><span>Day " + esc(p.currentDay || "–") + " · " + esc(p.daysCompleted) + " done · last active " + (p.lastActiveAt ? esc(B.fmtDateTime(p.lastActiveAt)) : "never") + "</span></button>";
    }).join("") : '<div class="bt-hint">Nobody is inactive right now. Creators show here after 3 days with no activity.</div>';
    var fbs = Object.keys(FB_STATUS).map(function (k) { return { label: FB_STATUS[k], n: d.feedbackByStatus[k] || 0 }; });
    return '<div class="ad-single">' +
      '<div class="ws-h"><h2>Programme overview</h2><span class="bt-hint">Counted from the database just now · ' + esc(B.fmtDateTime(d.generatedAt)) + "</span></div>" +
      '<div class="ws-stats">' +
      statCard(s.totalApplications, "Total applications", { go: "apps:" }) +
      statCard(s.pending, "Pending applications", { go: "apps:pending", tone: s.pending ? "warn" : "" }) +
      statCard(s.approved, "Approved applicants", { go: "apps:approved", sub: s.awaitingSignup + " still to sign up" }) +
      statCard(s.registered, "Registered beta testers", { go: "creators:", sub: s.notActivated + " not started yet" }) +
      statCard(s.active, "Currently active", { go: "creators:active", tone: "ok", sub: s.inactive + " inactive 3+ days" }) +
      statCard(s.completed, "Completed", { go: "creators:completed" }) +
      statCard(s.expired, "Expired", { go: "creators:expired", sub: s.revoked ? s.revoked + " revoked" : "" }) +
      statCard(s.totalGenerations, "Content generated", { sub: s.generationsToday + " today" }) +
      statCard(s.totalFeedback, "Feedback submissions", { go: "feedback:", sub: s.openFeedback + " open" }) +
      "</div>" +
      '<div class="ws-cols">' +
      '<div class="ws-card"><h3>Content generated, last 14 days</h3>' + trend + '<div class="bt-hint">' + esc(s.completedToday) + " testing days completed today · average " + esc(s.averageDaysCompleted) + " days completed per tester</div></div>" +
      '<div class="ws-card"><h3>Needs attention</h3>' + attention + "</div>" +
      '<div class="ws-card"><h3>Niches (all applications)</h3>' + (d.niches.length ? bars(d.niches, "count", "name") : '<div class="bt-hint">No applications yet.</div>') + "</div>" +
      '<div class="ws-card"><h3>Feedback by status</h3>' + bars(fbs, "n", "label") + "</div>" +
      "</div>" +
      '<div class="bt-hint" style="margin-top:12px">Programme length for new starters: ' + esc(d.programme.programmeDays) + " days · a programme counts as completed with " + esc(d.programme.completionPercent) + "% of days done.</div>" +
      "</div>";
  }

  function viewCreators() {
    var c = st.cr;
    var nicheOpts = '<option value="">All niches</option>' + c.niches.map(function (n) { return '<option' + (c.niche === n ? " selected" : "") + ">" + esc(n) + "</option>"; }).join("");
    var stOpts = '<option value="">Any status</option>' + Object.keys(STATUS_LABEL).map(function (k) { return '<option value="' + k + '"' + (c.status === k ? " selected" : "") + ">" + STATUS_LABEL[k] + "</option>"; }).join("");
    var rows;
    if (c.error) rows = '<div class="ad-empty">' + esc(c.error) + ' <button class="bt-link" data-act="cr-reload">Try again</button></div>';
    else if (c.loading && !c.list.length) rows = '<div class="ad-empty">Loading creators…</div>';
    else if (!c.list.length) rows = '<div class="ad-empty">' + (c.q || c.niche || c.status || c.inactive ? "No creators match." : "No beta testers yet. Creators appear here once they register with their invitation code.") + "</div>";
    else rows = c.list.map(function (p) {
      return '<button class="ad-row" data-creator="' + esc(p.applicationId) + '" aria-current="' + (c.selected === p.applicationId) + '"><span class="nm">' + esc(p.name) + (p.inactive ? ' <span class="ad-tag err">Inactive</span>' : "") + "</span>" + creatorBadge(p) +
        '<span class="meta">' + esc(p.niche || "") + " · " + (p.startDate ? "day " + esc(p.currentDay || "–") + " of " + esc(p.programmeDays) + " · " + esc(p.daysCompleted) + " days done" : "not started") + " · " + esc(p.generations) + " generations · " + (p.lastActiveAt ? "active " + esc(B.fmtDate(p.lastActiveAt)) : "no activity yet") + "</span>" +
        '<span class="ws-prog"><i style="width:' + esc(p.progressPercent) + '%"></i></span></button>';
    }).join("");
    return '<div class="ad-wrap"><div>' +
      '<form id="f-crsearch" style="margin-bottom:8px"><input class="bt-input" name="crq" type="search" placeholder="Search name, email, TikTok, country or niche" value="' + esc(c.q) + '"></form>' +
      '<div class="ws-filters"><select class="bt-select" data-crniche>' + nicheOpts + '</select><select class="bt-select" data-crstatus>' + stOpts + '</select>' +
      '<label class="ws-check"><input type="checkbox" data-crinactive' + (c.inactive ? " checked" : "") + "> Inactive only</label></div>" +
      '<div class="ad-list">' + rows + "</div></div>" + viewProfile() + "</div>";
  }

  function viewProfile() {
    var c = st.cr;
    if (!c.selected) return '<div class="ad-detail"><div class="ad-empty">Choose a creator to see their profile, daily participation and content history.</div></div>';
    if (c.profileLoading && (!c.profile || c.profile.creator.applicationId !== c.selected)) return '<div class="ad-detail"><div class="ad-empty">Loading…</div></div>';
    if (c.profileError) return '<div class="ad-detail"><div class="ad-empty">' + esc(c.profileError) + "</div></div>";
    var P = c.profile; if (!P) return "";
    var p = P.creator, a = P.application;
    var busy = !!st.busy;
    var actions = "";
    if (a.canExtend) {
      actions += '<div class="ws-act"><label for="ext-days">Extend access by</label><div class="ws-inline"><select class="bt-select" id="ext-days" data-extdays>' +
        [1, 3, 7, 14, 30, 60].map(function (n) { return '<option value="' + n + '"' + (String(c.extendDays) === String(n) ? " selected" : "") + ">" + n + (n === 1 ? " day" : " days") + "</option>"; }).join("") +
        '</select><button class="bt-btn bt-btn-sm bt-btn-accent" data-act="extend"' + (busy ? " disabled" : "") + ">" + (st.busy === "extend" ? "Extending…" : "Extend") + "</button></div>" +
        '<div class="bt-hint">' + (a.status === "active" ? "Adds days to their end date." : "Reopens their beta from today. Their history is kept.") + "</div></div>";
    }
    if (a.canRevoke) {
      actions += '<div class="ws-act"><label for="rv-reason">Revoke beta access</label><textarea class="bt-textarea" id="rv-reason" data-rvreason maxlength="500" style="min-height:52px" placeholder="Reason (optional, for the team)">' + esc(c.revokeReason) + '</textarea><button class="bt-btn bt-btn-sm bt-btn-danger" data-act="revoke"' + (busy ? " disabled" : "") + ' style="margin-top:6px">Revoke access</button>' +
        '<div class="bt-hint">Their account, content and feedback are kept. Beta-only features stop straight away.</div></div>';
    }
    if (a.canRestore) actions += '<div class="ws-act"><button class="bt-btn bt-btn-sm bt-btn-accent" data-act="restore"' + (busy ? " disabled" : "") + ">Restore access</button>" + (a.revoke_reason ? '<div class="bt-hint">Revoked: ' + esc(a.revoke_reason) + "</div>" : "") + "</div>";
    var cells = P.daily.map(function (d) {
      return '<span class="bd-cellx ' + esc(d.state) + '" title="Day ' + d.day + (d.date ? " · " + esc(d.date) : "") + " · " + esc(d.state) + " · " + d.generations + " generations, " + d.sessions + " sessions, " + d.logins + ' logins">' + d.day + "</span>";
    }).join("");
    var activeDays = P.daily.filter(function (d) { return d.state !== "upcoming"; }).slice().reverse();
    var dayRows = activeDays.length ? '<table class="ws-table"><thead><tr><th>Day</th><th>Date</th><th>State</th><th>Gen.</th><th>Sess.</th><th>Logins</th></tr></thead><tbody>' + activeDays.slice(0, c.allDays ? 400 : 10).map(function (d) {
      return "<tr><td>" + d.day + "</td><td>" + esc(d.date || "") + '</td><td><span class="ws-dot ' + esc(d.state) + '"></span>' + esc(d.state) + "</td><td>" + d.generations + "</td><td>" + d.sessions + "</td><td>" + d.logins + "</td></tr>";
    }).join("") + "</tbody></table>" + (activeDays.length > 10 && !c.allDays ? '<button class="bt-link" data-act="all-days">Show all ' + activeDays.length + " days</button>" : "") : '<div class="bt-hint">No programme days yet.</div>';
    var gens = P.generations.length ? '<table class="ws-table"><thead><tr><th>When</th><th>Tool</th><th>Template</th><th>Platform</th></tr></thead><tbody>' + P.generations.slice(0, c.allGens ? 300 : 12).map(function (g) {
      return "<tr><td>" + esc(B.fmtDateTime(g.at)) + "</td><td>" + esc(g.tool || "–") + "</td><td>" + esc(g.template || "–") + "</td><td>" + esc(g.platform || "–") + "</td></tr>";
    }).join("") + "</tbody></table>" + (P.generations.length > 12 && !c.allGens ? '<button class="bt-link" data-act="all-gens">Show all ' + P.generations.length + "</button>" : "") : '<div class="bt-hint">Nothing generated yet.</div>';
    var fav = function (list) { return list && list.length ? list.map(function (x) { return esc(x.name) + " (" + x.count + ")"; }).join(", ") : "–"; };
    var fb = P.feedback.length ? P.feedback.slice(0, 6).map(function (x) {
      return '<div class="ad-note"><small>' + esc(B.fmtDateTime(x.createdAt)) + " · " + esc(x.categoryLabel) + " · " + esc(x.relatedFeature) + " · " + "★".repeat(x.rating) + ' · <span class="fb-st ' + esc(x.status) + '">' + esc(x.statusLabel) + "</span></small><p>" + esc(x.description.length > 220 ? x.description.slice(0, 220) + "…" : x.description) + "</p></div>";
    }).join("") + '<button class="bt-link" data-act="creator-feedback">Open all of ' + esc(p.name.split(" ")[0]) + "'s feedback (" + P.feedback.length + ")</button>" : '<div class="bt-hint">No feedback from this creator yet.</div>';
    var notes = (a.notes || []).slice().reverse().map(function (n) { return '<div class="ad-note"><small>' + esc(B.fmtDateTime(n.at)) + " · " + esc(n.by) + "</small><p>" + esc(n.text) + "</p></div>"; }).join("") || '<div class="bt-hint">No notes yet.</div>';
    return '<div class="ad-detail">' +
      '<div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start"><div><h2>' + esc(p.name) + '</h2><div class="ad-who">' + esc(p.email) + " · " + '<a href="https://www.tiktok.com/@' + encodeURIComponent(p.tiktok || "") + '" target="_blank" rel="noopener noreferrer">@' + esc(p.tiktok) + "</a></div></div>" + creatorBadge(p) + "</div>" +
      (st.error ? '<div class="bt-alert bt-alert-err" role="alert" style="margin-top:12px">' + esc(st.error) + "</div>" : "") +
      (st.notice ? '<div class="bt-alert bt-alert-ok" role="status" style="margin-top:12px">' + esc(st.notice) + "</div>" : "") +
      (p.inactive ? '<div class="ad-mail err" style="margin-top:12px"><span class="dot"></span><span><b>Inactive.</b> No activity for 3 days or more' + (p.missedInARow ? ", " + p.missedInARow + " days missed in a row" : "") + ".</span></div>" : "") +
      '<div class="ws-progbig"><div><b>' + esc(p.daysCompleted) + "</b> of " + esc(p.programmeDays) + " days completed</div><span class=\"ws-prog\"><i style=\"width:" + esc(p.progressPercent) + '%"></i></span><div class="bt-hint">Needs ' + esc(p.completionTarget) + " to count as completed</div></div>" +
      dl([
        ["Niche", esc(p.niche || "–")],
        ["Country", esc(p.country || "–")],
        ["Programme", p.startDate ? esc(fmtD(p.startDate)) + " → " + esc(fmtD(p.endDate)) : "Not started"],
        ["Length", esc(p.programmeDays) + " days" + (p.extendedDays ? " (incl. " + esc(p.extendedDays) + " extended)" : "")],
        p.startDate ? ["Current day", esc(p.currentDay || "–") + " · " + esc(p.daysRemaining) + " left"] : null,
        ["Activity", esc(p.generations) + " generations · " + esc(p.sessions) + " sessions · " + esc(p.logins) + " logins"],
        ["Last active", p.lastActiveAt ? esc(B.fmtDateTime(p.lastActiveAt)) : "Not yet"],
        ["Favourite tools", fav(P.favourites.tools)],
        ["Templates", fav(P.favourites.templates)],
        ["Platforms", fav(P.favourites.platforms)],
        p.completedAt ? ["Ended", esc(B.fmtDateTime(p.completedAt))] : null,
        p.revokedAt ? ["Revoked", esc(B.fmtDateTime(p.revokedAt))] : null,
      ]) +
      (actions ? '<div class="bt-section">Access</div>' + actions : "") +
      '<div class="bt-section">Daily participation</div><div class="ws-days">' + cells + '</div><div class="bd-legendx"><span><i class="completed"></i>Completed</span><span><i class="today"></i>Today</span><span><i class="missed"></i>Missed</span><span><i class="upcoming"></i>Upcoming</span></div>' + dayRows +
      '<div class="bt-section">Content generation history</div>' + gens +
      '<div class="bt-section">Feedback</div>' + fb +
      '<div class="bt-section">Internal notes</div>' + notes +
      '<form id="f-crnote" style="margin-top:8px"><textarea class="bt-textarea" name="crnote" style="min-height:60px" maxlength="2000" placeholder="Add a note for the team">' + esc(c.note) + '</textarea><div style="margin-top:8px"><button class="bt-btn bt-btn-sm bt-btn-ghost" type="submit"' + (busy ? " disabled" : "") + ">Add note</button></div></form>" +
      "</div>";
  }

  var CODE_STATE = { valid: "Valid", expired: "Expired", none: "Cancelled", used: "Used" };
  function viewProgramme() {
    var g = st.pg;
    if (g.loading && !g.loaded) return '<div class="ad-single"><div class="ad-empty">Loading…</div></div>';
    if (g.error && !g.loaded) return '<div class="ad-single"><div class="ad-empty">' + esc(g.error) + ' <button class="bt-link" data-act="pg-reload">Try again</button></div></div>';
    var s = g.settings || {}, lim = s.limits || { programmeDays: [7, 90], completionPercent: [10, 100] };
    var outstanding = g.codes.filter(function (x) { return x.state !== "used"; });
    var used = g.codes.filter(function (x) { return x.state === "used"; });
    var codeRows = function (list, showActions) {
      if (!list.length) return '<div class="bt-hint">None.</div>';
      return '<table class="ws-table"><thead><tr><th>Creator</th><th>Code</th><th>State</th><th>' + (showActions ? "Valid until" : "Used") + "</th>" + (showActions ? "<th></th>" : "") + "</tr></thead><tbody>" + list.map(function (x) {
        return "<tr><td><b>" + esc(x.name) + '</b><br><span class="ad-who">' + esc(x.email) + "</span></td><td>" + (x.hint ? "…" + esc(x.hint) : "–") + '</td><td><span class="ws-code ' + esc(x.state) + '">' + esc(CODE_STATE[x.state]) + "</span></td><td>" + esc(fmtD(showActions ? x.expiresAt : x.usedAt)) + "</td>" +
          (showActions ? '<td class="ws-tdact"><button class="bt-btn bt-btn-sm bt-btn-ghost" data-newcode="' + esc(x.applicationId) + '">New code</button>' + (x.state === "valid" || x.state === "expired" ? '<button class="bt-btn bt-btn-sm bt-btn-ghost" data-cancelcode="' + esc(x.applicationId) + '">Cancel</button>' : "") + "</td>" : "") + "</tr>";
      }).join("") + "</tbody></table>";
    };
    var dates = g.people.filter(function (p) { return p.startDate; });
    return '<div class="ad-single"><div class="ws-cols">' +
      '<form id="f-programme" class="ws-card"><h3>Programme settings</h3>' +
      (g.notice ? '<div class="bt-alert bt-alert-ok" role="status">' + esc(g.notice) + "</div>" : "") +
      (g.formError ? '<div class="bt-alert bt-alert-err" role="alert">' + esc(g.formError) + "</div>" : "") +
      '<div class="bt-field' + (g.fields.programmeDays ? " has-err" : "") + '"><label for="pg-days">Programme length (days)</label><input class="bt-input" id="pg-days" name="programmeDays" type="number" inputmode="numeric" min="' + lim.programmeDays[0] + '" max="' + lim.programmeDays[1] + '" value="' + esc(g.form.programmeDays) + '">' +
      (g.fields.programmeDays ? '<div class="bt-ferr">' + esc(g.fields.programmeDays) + "</div>" : '<div class="bt-hint">Applies to creators who start from now on. Use Extend on a creator to change someone already in the programme.</div>') + "</div>" +
      '<div class="bt-field' + (g.fields.completionPercent ? " has-err" : "") + '"><label for="pg-pct">Days needed to count as completed (%)</label><input class="bt-input" id="pg-pct" name="completionPercent" type="number" inputmode="numeric" min="' + lim.completionPercent[0] + '" max="' + lim.completionPercent[1] + '" value="' + esc(g.form.completionPercent) + '">' +
      (g.fields.completionPercent ? '<div class="bt-ferr">' + esc(g.fields.completionPercent) + "</div>" : '<div class="bt-hint">When a programme ends, creators with at least this share of days done are marked Completed; the rest Expired.</div>') + "</div>" +
      '<button class="bt-btn bt-btn-accent" type="submit"' + (g.saving ? " disabled" : "") + ">" + (g.saving ? "Saving…" : "Save programme settings") + "</button>" +
      '<div class="bt-hint" style="margin-top:12px">The WhatsApp group link and welcome text are in <button class="bt-link" type="button" data-section="community">Community</button>.</div></form>' +
      '<div class="ws-card"><h3>Invitation codes</h3>' +
      (g.issued ? '<div class="ad-invite" role="status"><b>New code for ' + esc(g.issued.name) + "</b> — copy it now; it won't be shown again." + '<span class="bt-code">' + esc(g.issued.code) + '</span><div class="ad-actions"><button class="bt-btn bt-btn-sm bt-btn-ghost" data-act="pg-copy">Copy code</button></div></div>' : "") +
      (g.codeError ? '<div class="bt-alert bt-alert-err" role="alert">' + esc(g.codeError) + "</div>" : "") +
      '<div class="bt-hint" style="margin-bottom:8px">Codes are stored scrambled, so only the last four characters show. "New code" replaces the old one straight away. Approve applications in Applications to create codes.</div>' +
      '<div class="ws-sub">Outstanding (' + outstanding.length + ")</div>" + codeRows(outstanding, true) +
      '<div class="ws-sub">Used (' + used.length + ")</div>" + codeRows(used.slice(0, g.allUsed ? 2000 : 8), false) + (used.length > 8 && !g.allUsed ? '<button class="bt-link" data-act="pg-allused">Show all ' + used.length + "</button>" : "") +
      "</div>" +
      '<div class="ws-card ws-wide"><h3>Programme dates</h3>' + (dates.length ? '<table class="ws-table"><thead><tr><th>Creator</th><th>Status</th><th>Start</th><th>End</th><th>Days left</th><th>Done</th></tr></thead><tbody>' + dates.map(function (p) {
        return '<tr><td><button class="bt-link" data-creator="' + esc(p.applicationId) + '">' + esc(p.name) + "</button></td><td>" + creatorBadge(p) + "</td><td>" + esc(fmtD(p.startDate)) + "</td><td>" + esc(fmtD(p.endDate)) + "</td><td>" + esc(p.daysRemaining) + "</td><td>" + esc(p.daysCompleted) + "/" + esc(p.programmeDays) + "</td></tr>";
      }).join("") + "</tbody></table>" : '<div class="bt-hint">Nobody has started yet.</div>') + "</div>" +
      "</div></div>";
  }

  var REPORT_INFO = [
    ["participation", "Creator participation", "One row per beta tester: status, dates, days completed, activity totals and last active."],
    ["daily-activity", "Daily activity", "Every programme day for every tester: completed or missed, with logins, sessions and generations."],
    ["generations", "Content generation", "Every successful generation: who, when, programme day, tool, template, platform and format."],
    ["feedback", "Feedback submissions", "All feedback with category, rating, status, your replies and internal notes."],
    ["niches", "Niche distribution", "Applications, testers, completions and generations per niche."],
    ["completion", "Programme completion", "Each tester's outcome: completed, expired, revoked or in progress."],
  ];
  function viewReports() {
    var r = st.rp;
    return '<div class="ad-single"><div class="ws-h"><h2>Reports</h2><span class="bt-hint">CSV files that open in Excel, Google Sheets or Numbers. Built from the database when you download.</span></div>' +
      (r.error ? '<div class="bt-alert bt-alert-err" role="alert">' + esc(r.error) + "</div>" : "") +
      '<div class="ws-reports">' + REPORT_INFO.map(function (x) {
        return '<div class="ws-card"><h3>' + esc(x[1]) + '</h3><p class="bt-hint">' + esc(x[2]) + '</p><button class="bt-btn bt-btn-sm bt-btn-accent" data-report="' + x[0] + '"' + (r.busy === x[0] ? " disabled" : "") + ">" + (r.busy === x[0] ? "Preparing…" : "Download CSV") + "</button>" + (r.done[x[0]] ? '<span class="bt-hint" style="margin-left:8px">Downloaded ' + esc(r.done[x[0]]) + "</span>" : "") + "</div>";
      }).join("") + "</div></div>";
  }

  async function downloadReport(type) {
    st.rp.busy = type; st.rp.error = ""; render();
    try {
      var res = await fetch("/api/admin/beta/reports/" + encodeURIComponent(type), { headers: headers() });
      if (res.status === 401) { st.rp.busy = ""; st.auth = "out"; render(); return; }
      if (!res.ok) { var j = {}; try { j = await res.json(); } catch (e) {} throw new Error(j.error || "Couldn't build that report."); }
      var blob = await res.blob();
      var name = (/filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") || "") || [])[1] || ("creatorpulse-beta-" + type + ".csv");
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a"); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
      st.rp.done[type] = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    } catch (e) { st.rp.error = e.message || "Couldn't download the report."; }
    st.rp.busy = ""; render();
  }

  function loadSection() {
    if (st.section === "overview") loadOverview();
    else if (st.section === "creators") { loadCreators(); if (st.cr.selected) loadProfile(st.cr.selected); }
    else if (st.section === "feedback") { loadFeedback(); loadInsights(); }
    else if (st.section === "programme") loadProgramme();
    else if (st.section === "community" && !st.cm.loaded) loadSettings();
  }
  function go(section) { st.section = section; st.error = ""; st.notice = ""; loadSection(); render(); }
  function openCreator(id) { st.section = "creators"; st.error = ""; st.notice = ""; st.cr.allDays = false; st.cr.allGens = false; st.cr.note = ""; st.cr.revokeReason = ""; if (!st.cr.list.length) loadCreators(); loadProfile(id); }

  function sectionTabs() {
    var items = [["overview", "Overview"], ["creators", "Creators"], ["apps", "Applications"], ["feedback", "Feedback"], ["programme", "Programme"], ["community", "Community"], ["reports", "Reports"]];
    return '<div class="ad-sections" role="tablist">' + items.map(function (i) { return '<button role="tab" data-section="' + i[0] + '" aria-selected="' + (st.section === i[0]) + '">' + i[1] + "</button>"; }).join("") + "</div>";
  }

  function render() {
    if (st.auth === "checking") { root.innerHTML = '<div class="bt-page"><div class="ad-empty">Checking access…</div></div>'; return; }
    if (st.auth === "out") { root.innerHTML = viewLogin(); var k = document.getElementById("key"); if (k) k.focus(); return; }
    var active = document.activeElement;
    var keepSearch = active && active.name === "q";
    var keepNote = active && active.name === "note";
    var keepName = active && active.name && /^(crq|crnote)$/.test(active.name) ? active.name : (active && active.id && /^(rv-reason|pg-days|pg-pct)$/.test(active.id) ? "#" + active.id : (active && active.getAttribute && active.getAttribute("data-fbnote") ? "fbnote:" + active.getAttribute("data-fbnote") : null));
    var keepSel = active && active.id && /^cm-/.test(active.id) ? active.id : (active && active.getAttribute && active.getAttribute("data-fbresp") ? "fbresp:" + active.getAttribute("data-fbresp") : null);
    root.innerHTML = '<div class="ad-page"><div class="ad-bar"><a class="bt-brand" href="../"><img src="../logo-64.png" alt="">CreatorPulse</a><b style="font-size:13px">Beta admin</b><span class="sp"></span>' +
      '<span class="ad-who">' + esc(st.who) + '</span><button class="bt-link" data-act="reload">Refresh</button><button class="bt-link" data-act="logout">Sign out</button></div>' +
      (st.email && !st.email.configured ? '<div class="ad-banner" role="status"><b>Automatic invitation emails are off.</b> Approving still creates a code for you to share by hand. To turn emails on, add EMAIL_PROVIDER, EMAIL_API_KEY and EMAIL_FROM in your Vercel project\'s Environment Variables.' + (st.email.problem ? " (" + esc(st.email.problem) + ")" : "") + "</div>" : "") +
      sectionTabs() +
      (st.section === "overview" ? viewOverview() : st.section === "creators" ? viewCreators() : st.section === "programme" ? viewProgramme() : st.section === "reports" ? viewReports() :
       st.section === "feedback" ? viewFeedback() : st.section === "community" ? viewCommunity() : '<div class="ad-wrap"><div>' + viewList() + "</div>" + viewDetail() + "</div>") + "</div>";
    if (keepSearch) { var q = root.querySelector('input[name="q"]'); if (q) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); } }
    var activeTab = root.querySelector('.ad-sections [aria-selected="true"]');
    if (activeTab && activeTab.scrollIntoView) { var bar = activeTab.parentNode; if (activeTab.offsetLeft + activeTab.offsetWidth > bar.scrollLeft + bar.clientWidth || activeTab.offsetLeft < bar.scrollLeft) bar.scrollLeft = activeTab.offsetLeft - 20; }
    if (keepName) {
      var ke = keepName.indexOf("fbnote:") === 0 ? root.querySelector('[data-fbnote="' + keepName.slice(7) + '"]') : keepName[0] === "#" ? document.getElementById(keepName.slice(1)) : root.querySelector('[name="' + keepName + '"]');
      if (ke) { ke.focus(); try { ke.setSelectionRange(ke.value.length, ke.value.length); } catch (e3) {} }
    }
    if (keepNote) { var n = root.querySelector('textarea[name="note"]'); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }
    if (keepSel) {
      var el = keepSel.indexOf("fbresp:") === 0 ? root.querySelector('[data-fbresp="' + keepSel.slice(7) + '"]') : document.getElementById(keepSel);
      if (el) { el.focus(); try { el.setSelectionRange(el.value.length, el.value.length); } catch (e2) {} }
    }
  }

  var searchTimer = null;
  root.addEventListener("input", function (e) {
    if (e.target.name === "key") st.key = e.target.value;
    if (e.target.name === "note") st.note = e.target.value;
    if (e.target.id === "cm-wa" || e.target.id === "cm-welcome" || e.target.id === "cm-ins") { st.cm.form[e.target.name] = e.target.value; st.cm.notice = ""; if (st.cm.fields[e.target.name]) { delete st.cm.fields[e.target.name]; } return; }
    var fr = e.target.getAttribute && e.target.getAttribute("data-fbresp");
    if (fr) { var it = st.fb.list.find(function (x) { return x.id === fr; }); var dd = st.fb.drafts[fr] || (st.fb.drafts[fr] = { status: it.status, response: it.response || "" }); dd.response = e.target.value; var btn = root.querySelector('[data-fbsave="' + fr + '"]'); if (btn) btn.disabled = dd.status === it.status && (dd.response || "") === (it.response || ""); return; }
    if (e.target.name === "q") { st.q = e.target.value; clearTimeout(searchTimer); searchTimer = setTimeout(loadList, 250); }
    if (e.target.name === "crq") { st.cr.q = e.target.value; clearTimeout(searchTimer); searchTimer = setTimeout(loadCreators, 250); }
    if (e.target.name === "crnote") st.cr.note = e.target.value;
    if (e.target.hasAttribute && e.target.hasAttribute("data-rvreason")) st.cr.revokeReason = e.target.value;
    if (e.target.id === "pg-days" || e.target.id === "pg-pct") { st.pg.form[e.target.name] = e.target.value; st.pg.notice = ""; delete st.pg.fields[e.target.name]; }
    var fn = e.target.getAttribute && e.target.getAttribute("data-fbnote");
    if (fn) { st.fb.notes[fn] = e.target.value; var nb = root.querySelector('[data-fbnotesave="' + fn + '"]'); if (nb) nb.disabled = !e.target.value.trim(); }
  });

  root.addEventListener("change", function (e) {
    var id = e.target.getAttribute && e.target.getAttribute("data-fbstatus");
    if (id) { var it = st.fb.list.find(function (x) { return x.id === id; }); var dd = st.fb.drafts[id] || (st.fb.drafts[id] = { status: it.status, response: it.response || "" }); dd.status = e.target.value; render(); return; }
    if (e.target.hasAttribute && e.target.hasAttribute("data-fbcat")) { st.fb.category = e.target.value; loadFeedback(); }
    if (e.target.hasAttribute && e.target.hasAttribute("data-fbcreator")) { st.fb.creator = e.target.value; loadFeedback(); }
    if (e.target.hasAttribute && e.target.hasAttribute("data-crniche")) { st.cr.niche = e.target.value; loadCreators(); }
    if (e.target.hasAttribute && e.target.hasAttribute("data-crstatus")) { st.cr.status = e.target.value; loadCreators(); }
    if (e.target.hasAttribute && e.target.hasAttribute("data-crinactive")) { st.cr.inactive = e.target.checked; loadCreators(); }
    if (e.target.hasAttribute && e.target.hasAttribute("data-extdays")) st.cr.extendDays = e.target.value;
  });

  root.addEventListener("click", async function (e) {
    var t;
    if ((t = e.target.closest("[data-section]"))) { go(t.getAttribute("data-section")); return; }
    if ((t = e.target.closest("[data-go]"))) {
      var g = t.getAttribute("data-go").split(":");
      if (g[0] === "apps") { st.filter = g[1] || ""; go("apps"); loadList(); }
      else if (g[0] === "creators") { st.cr.status = g[1] || ""; st.cr.inactive = false; go("creators"); }
      else if (g[0] === "feedback") { st.fb.filter = ""; st.fb.creator = ""; go("feedback"); }
      return;
    }
    if ((t = e.target.closest("[data-creator]"))) { openCreator(t.getAttribute("data-creator")); return; }
    if (e.target.closest('[data-act="ov-reload"]')) { loadOverview(); return; }
    if (e.target.closest('[data-act="cr-reload"]')) { loadCreators(); return; }
    if (e.target.closest('[data-act="pg-reload"]')) { loadProgramme(); return; }
    if (e.target.closest('[data-act="all-days"]')) { st.cr.allDays = true; render(); return; }
    if (e.target.closest('[data-act="all-gens"]')) { st.cr.allGens = true; render(); return; }
    if (e.target.closest('[data-act="pg-allused"]')) { st.pg.allUsed = true; render(); return; }
    if (e.target.closest('[data-act="creator-feedback"]')) {
      var P = st.cr.profile; if (!P) return;
      st.fb.creator = P.creator.applicationId; st.fb.creatorOptions[P.creator.applicationId] = P.creator.name; st.fb.filter = ""; st.fb.category = "";
      go("feedback"); return;
    }
    if ((t = e.target.closest('[data-act="extend"]'))) {
      var P1 = st.cr.profile; if (!P1) return;
      var nDays = Number(st.cr.extendDays) || 7;
      if (!confirm("Give " + P1.creator.name + " " + nDays + " more day" + (nDays === 1 ? "" : "s") + " of beta access?")) return;
      var ex = await act("/api/admin/beta/applications/" + P1.creator.applicationId + "/extend", { days: nDays }, "extend");
      if (!ex) return;
      st.notice = "Access extended to " + B.fmtDate(ex.application.expires_at) + ".";
      loadProfile(P1.creator.applicationId); loadCreators(); return;
    }
    if ((t = e.target.closest('[data-act="revoke"]'))) {
      var P2 = st.cr.profile; if (!P2) return;
      if (!confirm("Revoke " + P2.creator.name + "'s beta access now? Their account, content and feedback are kept, and you can restore access later.")) return;
      var rv = await act("/api/admin/beta/applications/" + P2.creator.applicationId + "/revoke", { reason: st.cr.revokeReason }, "revoke");
      if (!rv) return;
      st.cr.revokeReason = ""; st.notice = "Beta access revoked.";
      loadProfile(P2.creator.applicationId); loadCreators(); return;
    }
    if ((t = e.target.closest('[data-act="restore"]'))) {
      var P3 = st.cr.profile; if (!P3) return;
      var rs3 = await act("/api/admin/beta/applications/" + P3.creator.applicationId + "/restore", {}, "restore");
      if (!rs3) return;
      st.notice = "Access restored.";
      loadProfile(P3.creator.applicationId); loadCreators(); return;
    }
    if ((t = e.target.closest("[data-cancelcode]"))) {
      var cid = t.getAttribute("data-cancelcode");
      if (!confirm("Cancel this invitation code? It stops working straight away. You can issue a new one later.")) return;
      st.pg.codeError = ""; st.pg.issued = null;
      var cc = await api("/api/admin/beta/applications/" + cid + "/invite/cancel", { method: "POST", body: {} });
      if (cc.status === 401) { st.auth = "out"; render(); return; }
      if (!cc.ok) { st.pg.codeError = cc.data.error || "Couldn't cancel the code."; render(); return; }
      loadProgramme(); return;
    }
    if ((t = e.target.closest("[data-newcode]"))) {
      var nid = t.getAttribute("data-newcode");
      var who = st.pg.codes.find(function (x) { return x.applicationId === nid; });
      if (!confirm("Create a new code for " + (who ? who.name : "this creator") + "? Any current code stops working. It won't be emailed.")) return;
      st.pg.codeError = "";
      var nc = await api("/api/admin/beta/applications/" + nid + "/invite", { method: "POST", body: { send: false } });
      if (nc.status === 401) { st.auth = "out"; render(); return; }
      if (!nc.ok) { st.pg.codeError = nc.data.error || "Couldn't create a code."; render(); return; }
      st.pg.issued = { name: who ? who.name : "", code: nc.data.inviteCode };
      loadProgramme(); return;
    }
    if (e.target.closest('[data-act="pg-copy"]')) { if (st.pg.issued) copy(st.pg.issued.code, "Code copied."); return; }
    if ((t = e.target.closest("[data-report]"))) { downloadReport(t.getAttribute("data-report")); return; }
    if ((t = e.target.closest("[data-fbnotesave]"))) {
      var nf = t.getAttribute("data-fbnotesave"), txt = (st.fb.notes[nf] || "").trim();
      if (!txt) return;
      st.fb.noteSaving = nf; render();
      var nr = await api("/api/admin/beta/feedback/" + nf + "/notes", { method: "POST", body: { text: txt } });
      st.fb.noteSaving = "";
      if (nr.status === 401) { st.auth = "out"; render(); return; }
      if (!nr.ok) { st.error = nr.data.error || "Couldn't save the note."; render(); return; }
      delete st.fb.notes[nf];
      st.fb.list = st.fb.list.map(function (x) { return x.id === nf ? Object.assign({}, x, { internalNotes: nr.data.feedback.internalNotes }) : x; });
      st.notice = "Internal note added. Creators never see these."; render(); return;
    }
    if ((t = e.target.closest("[data-fbresolve]"))) {
      var rid = t.getAttribute("data-fbresolve"), item = st.fb.list.find(function (x) { return x.id === rid; });
      if (!item) return;
      var dr = st.fb.drafts[rid];
      st.fb.saving = rid; st.error = ""; st.notice = ""; render();
      var rr = await api("/api/admin/beta/feedback/" + rid, { method: "POST", body: { status: "resolved", response: dr ? dr.response : (item.response || "") } });
      st.fb.saving = "";
      if (rr.status === 401) { st.auth = "out"; render(); return; }
      if (!rr.ok) { st.error = rr.data.error || "Couldn't save."; render(); return; }
      delete st.fb.drafts[rid];
      st.notice = "Marked as resolved. The creator can see the new status.";
      loadFeedback(); loadInsights(); return;
    }
    if ((t = e.target.closest("[data-fbclearcreator]"))) { st.fb.creator = ""; loadFeedback(); return; }
    if ((t = e.target.closest("[data-fbtheme]"))) { st.fb.filter = ""; st.fb.category = t.getAttribute("data-cat") || ""; loadFeedback(); return; }
    if ((t = e.target.closest("[data-fbfilter]"))) { st.fb.filter = t.getAttribute("data-fbfilter"); loadFeedback(); return; }
    if ((t = e.target.closest("[data-fbsave]"))) {
      var fid = t.getAttribute("data-fbsave");
      var draft = st.fb.drafts[fid]; if (!draft) return;
      st.fb.saving = fid; st.error = ""; st.notice = ""; render();
      var sr = await api("/api/admin/beta/feedback/" + fid, { method: "POST", body: { status: draft.status, response: draft.response } });
      st.fb.saving = "";
      if (sr.status === 401) { st.auth = "out"; render(); return; }
      if (!sr.ok) { st.error = sr.data.error || "Couldn't save."; render(); return; }
      delete st.fb.drafts[fid];
      st.notice = "Saved. The creator can see the new status" + (sr.data.feedback.response ? " and your reply." : ".");
      loadFeedback(); return;
    }
    if (e.target.closest('[data-act="fb-reload"]')) { loadFeedback(); return; }
    if (e.target.closest('[data-act="cm-reload"]')) { loadSettings(); return; }
    if ((t = e.target.closest("[data-filter]"))) { st.filter = t.getAttribute("data-filter"); loadList(); return; }
    if ((t = e.target.closest(".ad-row"))) {
      var id = t.getAttribute("data-id");
      st.selected = id; st.error = ""; st.notice = ""; st.note = "";
      if (!st.issued || st.issued.id !== id) st.issued = null;
      st.detail = st.list.find(function (a) { return a.id === id; }) || null;
      if (st.detail && (st.detail.status === "active" || st.detail.status === "registered")) loadActivity(id);
      render(); return;
    }
    if ((t = e.target.closest("[data-status]"))) {
      var next = t.getAttribute("data-status");
      if (next === "rejected" && st.detail.status === "approved" && !confirm("Reject this approved creator? Their invitation code will stop working.")) return;
      var d = await act("/api/admin/beta/applications/" + st.detail.id + "/status", { status: next }, "status");
      if (!d) return;
      replaceInList(d.application);
      st.issued = d.inviteCode ? { id: d.application.id, code: d.inviteCode } : null;
      st.notice = next === "approved" ? approvedNotice(d) : next === "rejected" ? "Application rejected." : "Moved back to pending.";
      if (next === "approved" && d.email && d.email.status === "failed") { st.error = "Approved, but the invitation email didn't send. Try again, or share the code below yourself."; st.notice = ""; }
      loadList(); return;
    }
    if ((t = e.target.closest('[data-act="resend"]'))) {
      if (!confirm("Email " + st.detail.full_name.split(" ")[0] + " a new invitation? It contains a fresh code, and the previous code stops working.")) return;
      var rs = await act("/api/admin/beta/applications/" + st.detail.id + "/invite", { send: true }, "invite");
      if (!rs) return;
      replaceInList(rs.application);
      st.issued = { id: rs.application.id, code: rs.inviteCode };
      if (rs.email && rs.email.status === "sent") st.notice = "Invitation emailed again with a new code.";
      else st.error = "The email didn't send. " + ((rs.email && rs.email.error) || "") + " The new code is below if you want to share it yourself.";
      render(); return;
    }
    if ((t = e.target.closest('[data-act="regen"]'))) {
      if (!confirm("Generate a new code without emailing it? The current one will stop working.")) return;
      var r = await act("/api/admin/beta/applications/" + st.detail.id + "/invite", { send: false }, "invite");
      if (!r) return;
      replaceInList(r.application);
      st.issued = { id: r.application.id, code: r.inviteCode };
      st.notice = "New code generated.";
      render(); return;
    }
    if ((t = e.target.closest('[data-act="copy"]'))) { copy(st.issued && st.issued.code, "Code copied."); return; }
    if ((t = e.target.closest('[data-act="copy-link"]'))) { copy(t.getAttribute("data-link"), "Sign-up link copied."); return; }
    if (e.target.closest('[data-act="reload"]')) { if (st.section === "apps") loadList(); else if (st.section === "community") loadSettings(); else loadSection(); return; }
    if (e.target.closest('[data-act="logout"]')) { sessionStorage.removeItem(KEY_STORE); st.auth = "out"; st.list = []; st.detail = null; st.selected = null; st.issued = null; render(); return; }
  });

  function approvedNotice(d) {
    var s = d.email && d.email.status;
    if (s === "sent") return "Approved. The invitation email is on its way.";
    if (s === "not_configured") return "Approved. Automatic email is off, so send the code below yourself.";
    return "Approved. Send the invitation code below.";
  }

  function copy(text, msg) {
    if (!text) return;
    var done = function () { st.notice = msg; render(); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () { window.prompt("Copy this:", text); });
    else window.prompt("Copy this:", text);
  }

  root.addEventListener("submit", async function (e) {
    e.preventDefault();
    if (e.target.id === "f-login") {
      if (!st.key.trim()) { st.loginError = "Enter the admin key."; render(); return; }
      sessionStorage.setItem(KEY_STORE, st.key.trim());
      st.key = ""; st.loginError = ""; st.auth = "checking"; render();
      checkSession(); return;
    }
    if (e.target.id === "f-community") {
      st.cm.saving = true; st.cm.error = ""; st.cm.notice = ""; st.cm.fields = {}; render();
      var cr = await api("/api/admin/beta/settings", { method: "POST", body: st.cm.form });
      st.cm.saving = false;
      if (cr.status === 401) { st.auth = "out"; render(); return; }
      if (!cr.ok) { st.cm.error = cr.data.error || "Couldn't save."; st.cm.fields = cr.data.fields || {}; render(); return; }
      var x = cr.data.settings;
      st.cm.form = { whatsappUrl: x.whatsappUrl || "", welcome: x.welcome || "", instructions: x.instructions || "" };
      st.cm.updatedAt = x.updatedAt; st.cm.updatedBy = x.updatedBy;
      st.cm.notice = "Saved. Beta creators see the changes the next time they open Community.";
      render(); return;
    }
    if (e.target.id === "f-search") { clearTimeout(searchTimer); loadList(); return; }
    if (e.target.id === "f-crsearch") { clearTimeout(searchTimer); loadCreators(); return; }
    if (e.target.id === "f-crnote") {
      var Pn = st.cr.profile; if (!Pn || !st.cr.note.trim()) return;
      var dn = await act("/api/admin/beta/applications/" + Pn.creator.applicationId + "/notes", { text: st.cr.note }, "note");
      if (!dn) return;
      st.cr.note = ""; st.notice = "Note added.";
      Pn.application.notes = dn.application.notes || Pn.application.notes; render(); return;
    }
    if (e.target.id === "f-programme") {
      st.pg.saving = true; st.pg.formError = ""; st.pg.notice = ""; st.pg.fields = {}; render();
      var pr = await api("/api/admin/beta/programme", { method: "POST", body: { programmeDays: Number(st.pg.form.programmeDays), completionPercent: Number(st.pg.form.completionPercent) } });
      st.pg.saving = false;
      if (pr.status === 401) { st.auth = "out"; render(); return; }
      if (!pr.ok) { st.pg.formError = pr.data.error || "Couldn't save."; st.pg.fields = pr.data.fields || {}; render(); return; }
      st.pg.settings = pr.data.programme;
      st.pg.form = { programmeDays: String(pr.data.programme.programmeDays), completionPercent: String(pr.data.programme.completionPercent) };
      st.pg.notice = "Saved. New starters get " + pr.data.programme.programmeDays + " days."; render(); return;
    }
    if (e.target.id === "f-note") {
      if (!st.note.trim()) return;
      var d = await act("/api/admin/beta/applications/" + st.detail.id + "/notes", { text: st.note }, "note");
      if (!d) return;
      st.note = "";
      replaceInList(d.application);
      st.notice = "Note added.";
      render();
    }
  });

  render();
  checkSession();
})();
