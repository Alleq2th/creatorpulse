/* Admin review screen for beta applications. Every action is checked again on
   the server (lib/adminAuth.js); this page only decides what to show. The
   admin key is kept for this browser tab only (sessionStorage). */
(function () {
  "use strict";
  var B = window.CPBeta, esc = B.esc;
  var root = document.getElementById("app");
  var KEY_STORE = "cp_admin_key";
  var LABEL = { pending: "Pending", approved: "Approved", rejected: "Rejected", registered: "Registered", active: "Active" };
  var ACTION = { approved: "Approve", rejected: "Reject", pending: "Move back to pending" };
  var st = {
    auth: "checking", // checking | out | in
    who: "", key: "", loginError: "",
    filter: "", q: "", list: [], counts: {}, loading: false, listError: "",
    selected: null, detail: null, busy: "", notice: "", error: "",
    issued: null, // { id, code } shown once after it's generated
    email: null, // { configured, provider, from } | { configured:false, problem }
    note: "",
    section: "apps", // apps | feedback | community
    activity: {}, // application id -> testing progress
    fb: { list: [], counts: {}, filter: "", category: "", loading: false, error: "", open: null, drafts: {}, saving: "", categories: [], statuses: [] },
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
    if (r.ok) { st.auth = "in"; st.who = r.data.admin; st.email = r.data.email || null; render(); loadList(); return; }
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
    var r = await api("/api/admin/beta/feedback" + (qs.length ? "?" + qs.join("&") : ""));
    st.fb.loading = false;
    if (r.status === 401) { st.auth = "out"; render(); return; }
    if (!r.ok) { st.fb.error = r.data.error || "Couldn't load feedback."; render(); return; }
    st.fb.list = r.data.feedback || [];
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
    var rows;
    if (f.error) rows = '<div class="ad-empty">' + esc(f.error) + ' <button class="bt-link" data-act="fb-reload">Try again</button></div>';
    else if (f.loading && !f.list.length) rows = '<div class="ad-empty">Loading feedback…</div>';
    else if (!f.list.length) rows = '<div class="ad-empty">' + (f.filter || f.category ? "No feedback matches." : "No feedback yet. It will appear here as beta creators send it.") + "</div>";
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
        '<button class="bt-btn bt-btn-sm bt-btn-accent" data-fbsave="' + esc(x.id) + '"' + (!dirty || f.saving === x.id ? " disabled" : "") + ">" + (f.saving === x.id ? "Saving…" : "Save") + "</button></div></div>";
    }).join("");
    return '<div class="ad-single"><div class="ad-tabs" role="tablist">' + tabHtml + "</div>" +
      '<div style="margin-bottom:10px;max-width:280px"><select class="bt-select" data-fbcat>' + cats + "</select></div>" +
      (st.error ? '<div class="bt-alert bt-alert-err" role="alert">' + esc(st.error) + "</div>" : "") +
      (st.notice ? '<div class="bt-alert bt-alert-ok" role="status">' + esc(st.notice) + "</div>" : "") +
      '<div class="fb-list">' + rows + "</div></div>";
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

  function sectionTabs() {
    var items = [["apps", "Applications"], ["feedback", "Feedback"], ["community", "Community"]];
    return '<div class="ad-sections" role="tablist">' + items.map(function (i) { return '<button role="tab" data-section="' + i[0] + '" aria-selected="' + (st.section === i[0]) + '">' + i[1] + "</button>"; }).join("") + "</div>";
  }

  function render() {
    if (st.auth === "checking") { root.innerHTML = '<div class="bt-page"><div class="ad-empty">Checking access…</div></div>'; return; }
    if (st.auth === "out") { root.innerHTML = viewLogin(); var k = document.getElementById("key"); if (k) k.focus(); return; }
    var active = document.activeElement;
    var keepSearch = active && active.name === "q";
    var keepNote = active && active.name === "note";
    var keepSel = active && active.id && /^cm-/.test(active.id) ? active.id : (active && active.getAttribute && active.getAttribute("data-fbresp") ? "fbresp:" + active.getAttribute("data-fbresp") : null);
    root.innerHTML = '<div class="ad-page"><div class="ad-bar"><a class="bt-brand" href="../"><img src="../logo-64.png" alt="">CreatorPulse</a><b style="font-size:13px">Beta admin</b><span class="sp"></span>' +
      '<span class="ad-who">' + esc(st.who) + '</span><button class="bt-link" data-act="reload">Refresh</button><button class="bt-link" data-act="logout">Sign out</button></div>' +
      (st.email && !st.email.configured ? '<div class="ad-banner" role="status"><b>Automatic invitation emails are off.</b> Approving still creates a code for you to share by hand. To turn emails on, add EMAIL_PROVIDER, EMAIL_API_KEY and EMAIL_FROM in your Render environment settings.' + (st.email.problem ? " (" + esc(st.email.problem) + ")" : "") + "</div>" : "") +
      sectionTabs() +
      (st.section === "feedback" ? viewFeedback() : st.section === "community" ? viewCommunity() : '<div class="ad-wrap"><div>' + viewList() + "</div>" + viewDetail() + "</div>") + "</div>";
    if (keepSearch) { var q = root.querySelector('input[name="q"]'); if (q) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); } }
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
  });

  root.addEventListener("change", function (e) {
    var id = e.target.getAttribute && e.target.getAttribute("data-fbstatus");
    if (id) { var it = st.fb.list.find(function (x) { return x.id === id; }); var dd = st.fb.drafts[id] || (st.fb.drafts[id] = { status: it.status, response: it.response || "" }); dd.status = e.target.value; render(); return; }
    if (e.target.hasAttribute && e.target.hasAttribute("data-fbcat")) { st.fb.category = e.target.value; loadFeedback(); }
  });

  root.addEventListener("click", async function (e) {
    var t;
    if ((t = e.target.closest("[data-section]"))) {
      st.section = t.getAttribute("data-section"); st.error = ""; st.notice = "";
      if (st.section === "feedback") loadFeedback();
      else if (st.section === "community" && !st.cm.loaded) loadSettings();
      render(); return;
    }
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
    if (e.target.closest('[data-act="reload"]')) { if (st.section === "feedback") loadFeedback(); else if (st.section === "community") loadSettings(); else loadList(); return; }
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
