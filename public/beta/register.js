/* Join the beta: approved creators enter the email they applied with and a
   password. That creates (or uses) their CreatorPulse account and starts
   their 30 days straight away. No code is needed.
   A creator who is already signed in lands straight on their status. */
(function () {
  "use strict";
  var B = window.CPBeta, esc = B.esc;
  var root = document.getElementById("app");
  var params = new URLSearchParams(location.search);
  var st = {
    step: "form", // form | active | confirm | loading
    email: params.get("email") || "",
    name: "", password: "",
    beta: null,
    error: "", errorCode: "", busy: false,
  };

  function btn(label, busyLabel) {
    return '<button class="bt-btn bt-btn-primary" type="submit"' + (st.busy ? " disabled" : "") + ">" + (st.busy ? '<span class="bt-sp"></span> ' + busyLabel : label) + "</button>";
  }
  function alertHtml() {
    if (!st.error) return "";
    var extra = st.errorCode === "NO_APPLICATION" ? ' <a class="bt-link" href="apply.html">Apply for Demo Access</a>'
      : st.errorCode === "ALREADY_JOINED" ? ' <a class="bt-link" href="../">Sign in</a>' : "";
    return '<div class="bt-alert bt-alert-err" role="alert">' + esc(st.error) + extra + "</div>";
  }

  function render() {
    var h = "";
    if (st.step === "loading") {
      h = '<div class="bt-done"><p>Checking your beta status…</p></div>';
    } else if (st.step === "form") {
      h = "<h2>Join the beta</h2><p class=\"bt-sub\">Approved? Use the same email you applied with and choose a password. Your 30 days start as soon as you join.</p>" + alertHtml() +
        '<form id="f-join" novalidate>' +
        '<div class="bt-field"><label for="email">Email you applied with</label><input class="bt-input" id="email" name="email" type="email" inputmode="email" autocomplete="username" autocapitalize="off" spellcheck="false" maxlength="254" placeholder="you@example.com" value="' + esc(st.email) + '"></div>' +
        '<div class="bt-field"><label for="name">Name <span class="opt">(optional)</span></label><input class="bt-input" id="name" name="name" autocomplete="name" maxlength="120" value="' + esc(st.name) + '"></div>' +
        '<div class="bt-field"><label for="password">Password</label><input class="bt-input" id="password" name="password" type="password" autocomplete="new-password" minlength="8" maxlength="72" placeholder="At least 8 characters" value="' + esc(st.password) + '">' +
        '<div class="bt-hint">Already have a CreatorPulse account with this email? Enter its password, or just sign in to the app as usual.</div></div>' +
        btn("Join and start my 30 days", "Joining…") + "</form>" +
        '<div class="bt-foot">Already joined? <a class="bt-link" href="../">Sign in to CreatorPulse</a></div>';
    } else if (st.step === "confirm") {
      h = '<div class="bt-done"><h2>Check your email</h2><p>We sent a confirmation link to <b>' + esc(st.email) + "</b>. Tap it, then sign in to CreatorPulse. Your 30 days start the first time you sign in.</p>" +
        '<div class="bt-actions"><a class="bt-btn bt-btn-primary" href="../">Go to sign in</a></div></div>';
    } else if (st.step === "active") {
      var b = st.beta || {};
      var ended = b.ended || b.betaStatus === "expired";
      var pct = Math.max(0, Math.min(100, Math.round(((b.remainingDays || 0) / (b.betaDays || 30)) * 100)));
      h = '<div class="bt-done" style="padding-bottom:0">' +
        (ended
          ? "<h2>Your beta has ended</h2><p>Thanks for testing CreatorPulse. Your account still works as a regular account.</p>"
          : '<span class="ad-badge active" style="margin-bottom:10px">You\'re in</span><div class="bt-days">' + esc(b.remainingDays) + '</div><p style="margin-bottom:0">' + (b.remainingDays === 1 ? "day" : "days") + " of beta access left</p>") +
        "</div>" +
        (ended ? "" : '<div class="bt-meter" aria-hidden="true"><span style="width:' + pct + '%"></span></div>') +
        '<div class="bt-kv"><span>Started</span><b>' + esc(B.fmtDate(b.activatedAt)) + "</b></div>" +
        '<div class="bt-kv"><span>' + (ended ? "Ended" : "Ends") + "</span><b>" + esc(B.fmtDate(b.expiresAt)) + "</b></div>" +
        '<div class="bt-actions" style="margin-top:16px"><a class="bt-btn bt-btn-primary" href="../">Open CreatorPulse</a></div>';
    }
    root.innerHTML = h;
    var first = root.querySelector("input:not([hidden]):not([type=hidden])");
    if (first && !st.busy && st.step === "form") (st.email ? root.querySelector("#password") || first : first).focus();
  }

  root.addEventListener("input", function (e) { if (e.target.name && e.target.name in st) st[e.target.name] = e.target.value; });

  async function join() {
    st.error = ""; st.errorCode = "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(st.email.trim())) { st.error = "Enter the email address you applied with."; render(); return; }
    if (st.password.length < 8) { st.error = "Choose a password of at least 8 characters."; render(); return; }
    st.busy = true; render();
    var r = await B.call("/api/beta/join", { method: "POST", body: { email: st.email.trim(), password: st.password, name: st.name } });
    st.busy = false;
    if (!r.ok) { st.error = r.data.error || "Couldn't join. Please try again."; st.errorCode = r.data.code || ""; render(); return; }
    st.password = "";
    if (r.data.needsConfirmation) { st.step = "confirm"; render(); return; }
    if (r.data.token) B.saveSession(r.data.token, r.data.refreshToken, r.data.user);
    st.beta = r.data.beta; st.step = "active";
    render();
  }

  root.addEventListener("submit", function (e) {
    e.preventDefault();
    if (st.busy) return;
    if (e.target.id === "f-join") join();
  });

  // Already signed in: show where they are (joining them if approved).
  (async function boot() {
    if (B.session()) {
      st.step = "loading"; render();
      var r = await B.authedCall("/api/beta/me");
      var b = r.ok && r.data.beta;
      if (b && (b.status === "active" || b.ended)) { st.beta = b; st.step = "active"; }
      else st.step = "form";
    }
    render();
  })();
})();
