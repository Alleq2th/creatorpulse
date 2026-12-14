/* Beta registration: invitation code -> account -> activate the 30 days.
   A creator who comes back later (signed in, registered but not activated, or
   already active) lands straight on the right step. */
(function () {
  "use strict";
  var B = window.CPBeta, esc = B.esc;
  var root = document.getElementById("app");
  var params = new URLSearchParams(location.search);
  var st = {
    step: "code", // code | account | activate | active | loading
    code: params.get("code") || "",
    invite: null, // { email, fullName }
    name: "", password: "", confirm: "",
    beta: null,
    error: "", busy: false,
  };

  function btn(label, busyLabel) {
    return '<button class="bt-btn bt-btn-primary" type="submit"' + (st.busy ? " disabled" : "") + ">" + (st.busy ? '<span class="bt-sp"></span> ' + busyLabel : label) + "</button>";
  }
  function alertHtml() { return st.error ? '<div class="bt-alert bt-alert-err" role="alert">' + esc(st.error) + "</div>" : ""; }

  function render() {
    var h = "";
    if (st.step === "loading") {
      h = '<div class="bt-done"><p>Checking your beta status…</p></div>';
    } else if (st.step === "code") {
      h = '<h2>Enter your invitation code</h2><p class="bt-sub">It\'s in the email from the CreatorPulse team and looks like CPB-XXXX-XXXX-XXXX.</p>' + alertHtml() +
        '<form id="f-code" novalidate><div class="bt-field"><label for="code">Invitation code</label>' +
        '<input class="bt-input bt-code" id="code" name="code" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" maxlength="24" placeholder="CPB-XXXX-XXXX-XXXX" value="' + esc(st.code) + '"></div>' +
        btn("Continue", "Checking…") + "</form>" +
        '<div class="bt-foot">Already joined? <a class="bt-link" href="../">Sign in to CreatorPulse</a></div>';
    } else if (st.step === "account") {
      var inv = st.invite || {};
      h = '<h2>Create your account</h2><p class="bt-sub">This account is linked to your approved application.</p>' +
        '<div class="bt-who"><div class="bt-who-av">' + esc((inv.fullName || "?").trim().charAt(0).toUpperCase()) + "</div><div><b>" + esc(inv.fullName) + "</b><small>" + esc(inv.email) + "</small></div></div>" +
        alertHtml() +
        '<form id="f-account" novalidate>' +
        '<input type="email" autocomplete="username" value="' + esc(inv.email) + '" hidden>' +
        '<div class="bt-field"><label for="name">Name</label><input class="bt-input" id="name" name="name" autocomplete="name" maxlength="120" value="' + esc(st.name) + '"></div>' +
        '<div class="bt-field"><label for="password">Password</label><input class="bt-input" id="password" name="password" type="password" autocomplete="new-password" minlength="8" maxlength="72" placeholder="At least 8 characters" value="' + esc(st.password) + '">' +
        '<div class="bt-hint">Already have a CreatorPulse account with this email? Enter its password to add the beta to it.</div></div>' +
        '<div class="bt-field"><label for="confirm">Confirm password</label><input class="bt-input" id="confirm" name="confirm" type="password" autocomplete="new-password" maxlength="72" value="' + esc(st.confirm) + '"></div>' +
        btn("Create account", "Creating your account…") + "</form>" +
        '<div class="bt-foot"><button class="bt-link" data-act="other-code">Use a different code</button></div>';
    } else if (st.step === "activate") {
      h = '<div class="bt-done"><div class="bt-done-icon">' + B.CHECK + '</div><h2>Your account is ready</h2>' +
        "<p>Activate your beta when you're ready to start. You'll get " + ((st.beta && st.beta.betaDays) || 30) + " days of full access from the moment you press the button.</p>" +
        alertHtml() +
        '<form id="f-activate"><div class="bt-actions">' + btn("Activate my 30-day beta", "Activating…") +
        '<a class="bt-btn bt-btn-ghost" href="../">Not yet, open CreatorPulse</a></div></form></div>';
    } else if (st.step === "active") {
      var b = st.beta || {};
      var expired = b.betaStatus === "expired";
      var pct = Math.max(0, Math.min(100, Math.round(((b.remainingDays || 0) / (b.betaDays || 30)) * 100)));
      h = '<div class="bt-done" style="padding-bottom:0">' +
        (expired
          ? "<h2>Your beta has ended</h2><p>Thanks for testing CreatorPulse. Your account still works as a regular account.</p>"
          : '<span class="ad-badge active" style="margin-bottom:10px">Beta active</span><div class="bt-days">' + esc(b.remainingDays) + '</div><p style="margin-bottom:0">' + (b.remainingDays === 1 ? "day" : "days") + " of beta access left</p>") +
        "</div>" +
        (expired ? "" : '<div class="bt-meter" aria-hidden="true"><span style="width:' + pct + '%"></span></div>') +
        '<div class="bt-kv"><span>Activated</span><b>' + esc(B.fmtDate(b.activatedAt)) + "</b></div>" +
        '<div class="bt-kv"><span>' + (expired ? "Ended" : "Ends") + "</span><b>" + esc(B.fmtDate(b.expiresAt)) + "</b></div>" +
        '<div class="bt-actions" style="margin-top:16px"><a class="bt-btn bt-btn-primary" href="../">Open CreatorPulse</a></div>';
    }
    root.innerHTML = h;
    var first = root.querySelector("input:not([hidden]):not([type=hidden])");
    if (first && !st.busy && st.step !== "active") first.focus();
  }

  root.addEventListener("input", function (e) { if (e.target.name && e.target.name in st) st[e.target.name] = e.target.value; });
  root.addEventListener("click", function (e) {
    if (e.target.closest('[data-act="other-code"]')) { st.step = "code"; st.code = ""; st.invite = null; st.error = ""; render(); }
  });

  async function checkCode() {
    st.error = "";
    if (!st.code.trim()) { st.error = "Enter your invitation code."; render(); return; }
    st.busy = true; render();
    var r = await B.call("/api/beta/invite/validate", { method: "POST", body: { code: st.code } });
    st.busy = false;
    if (!r.ok) { st.error = r.data.error || "That code didn't work."; render(); return; }
    st.invite = { email: r.data.email, fullName: r.data.fullName };
    st.name = st.name || r.data.fullName || "";
    st.step = "account"; render();
  }

  async function createAccount() {
    st.error = "";
    if (st.password.length < 8) { st.error = "Choose a password of at least 8 characters."; render(); return; }
    if (st.password !== st.confirm) { st.error = "The passwords don't match."; render(); return; }
    st.busy = true; render();
    var r = await B.call("/api/beta/register", { method: "POST", body: { code: st.code, password: st.password, name: st.name } });
    st.busy = false;
    if (!r.ok) {
      st.error = r.data.error || "Couldn't create your account.";
      if (r.data.code === "INVALID_CODE" || r.data.code === "EXPIRED_CODE" || r.data.code === "CODE_USED") { st.step = "code"; }
      render(); return;
    }
    st.password = st.confirm = "";
    if (r.data.token) B.saveSession(r.data.token, r.data.refreshToken, r.data.user);
    st.beta = r.data.beta;
    st.step = r.data.token ? "activate" : "code";
    if (!r.data.token) st.error = "Your account was created. Sign in to CreatorPulse, then come back here to activate your beta.";
    render();
  }

  async function activate() {
    st.error = ""; st.busy = true; render();
    var r = await B.authedCall("/api/beta/activate", { method: "POST" });
    st.busy = false;
    if (!r.ok) { st.error = r.data.error || "Couldn't activate. Please try again."; render(); return; }
    st.beta = r.data.beta; st.step = "active"; render();
  }

  root.addEventListener("submit", function (e) {
    e.preventDefault();
    if (st.busy) return;
    if (e.target.id === "f-code") checkCode();
    else if (e.target.id === "f-account") createAccount();
    else if (e.target.id === "f-activate") activate();
  });

  // Returning creator: pick up where they left off.
  (async function boot() {
    if (!st.code && B.session()) {
      st.step = "loading"; render();
      var r = await B.authedCall("/api/beta/me");
      var b = r.ok && r.data.beta;
      if (b && b.status === "registered") { st.beta = b; st.step = "activate"; }
      else if (b && b.status === "active") { st.beta = b; st.step = "active"; }
      else st.step = "code";
    }
    render();
  })();
})();
