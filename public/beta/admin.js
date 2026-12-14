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

  function render() {
    if (st.auth === "checking") { root.innerHTML = '<div class="bt-page"><div class="ad-empty">Checking access…</div></div>'; return; }
    if (st.auth === "out") { root.innerHTML = viewLogin(); var k = document.getElementById("key"); if (k) k.focus(); return; }
    var active = document.activeElement;
    var keepSearch = active && active.name === "q";
    var keepNote = active && active.name === "note";
    root.innerHTML = '<div class="ad-page"><div class="ad-bar"><a class="bt-brand" href="../"><img src="../logo-64.png" alt="">CreatorPulse</a><b style="font-size:13px">Beta applications</b><span class="sp"></span>' +
      '<span class="ad-who">' + esc(st.who) + '</span><button class="bt-link" data-act="reload">Refresh</button><button class="bt-link" data-act="logout">Sign out</button></div>' +
      (st.email && !st.email.configured ? '<div class="ad-banner" role="status"><b>Automatic invitation emails are off.</b> Approving still creates a code for you to share by hand. To turn emails on, add EMAIL_PROVIDER, EMAIL_API_KEY and EMAIL_FROM in your Render environment settings.' + (st.email.problem ? " (" + esc(st.email.problem) + ")" : "") + "</div>" : "") +
      '<div class="ad-wrap"><div>' + viewList() + "</div>" + viewDetail() + "</div></div>";
    if (keepSearch) { var q = root.querySelector('input[name="q"]'); if (q) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); } }
    if (keepNote) { var n = root.querySelector('textarea[name="note"]'); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }
  }

  var searchTimer = null;
  root.addEventListener("input", function (e) {
    if (e.target.name === "key") st.key = e.target.value;
    if (e.target.name === "note") st.note = e.target.value;
    if (e.target.name === "q") { st.q = e.target.value; clearTimeout(searchTimer); searchTimer = setTimeout(loadList, 250); }
  });

  root.addEventListener("click", async function (e) {
    var t;
    if ((t = e.target.closest("[data-filter]"))) { st.filter = t.getAttribute("data-filter"); loadList(); return; }
    if ((t = e.target.closest(".ad-row"))) {
      var id = t.getAttribute("data-id");
      st.selected = id; st.error = ""; st.notice = ""; st.note = "";
      if (!st.issued || st.issued.id !== id) st.issued = null;
      st.detail = st.list.find(function (a) { return a.id === id; }) || null;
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
    if (e.target.closest('[data-act="reload"]')) { loadList(); return; }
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
