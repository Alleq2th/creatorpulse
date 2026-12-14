/* Shared helpers for the CreatorPulse beta pages. */
(function () {
  "use strict";
  try { if (localStorage.getItem("cp_theme") === "dark") document.documentElement.setAttribute("data-theme", "dark"); } catch (e) {}

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  // JSON call. Never throws: returns { ok, status, data }.
  async function call(path, opts) {
    opts = opts || {};
    var headers = Object.assign({ "Content-Type": "application/json" }, opts.headers || {});
    try {
      var res = await fetch(path, { method: opts.method || "GET", headers: headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
      var data = {};
      try { data = await res.json(); } catch (e) {}
      return { ok: res.ok, status: res.status, data: data || {} };
    } catch (e) {
      return { ok: false, status: 0, data: { error: "Couldn't reach CreatorPulse. Check your connection and try again." } };
    }
  }

  // The main app keeps its session in localStorage "cp_v2" (core.js
  // saveSession). Reading and writing the same key means a creator who
  // registers here opens the app already signed in.
  function session() {
    try { var j = JSON.parse(localStorage.getItem("cp_v2") || "null"); return j && j.token ? j : null; } catch (e) { return null; }
  }
  function saveSession(token, refreshToken, user) {
    try {
      var prev = session() || {};
      localStorage.setItem("cp_v2", JSON.stringify({ token: token, refreshToken: refreshToken || null, user: user, connections: prev.connections || {} }));
    } catch (e) {}
  }
  // Swap an expired access token for a fresh one, the same way the app does.
  async function refreshedToken() {
    var s = session();
    if (!s || !s.refreshToken) return null;
    var r = await call("/api/auth/refresh", { method: "POST", body: { refreshToken: s.refreshToken } });
    if (!r.ok || !r.data.token) return null;
    saveSession(r.data.token, r.data.refreshToken, s.user);
    return r.data.token;
  }
  // Calls with the stored session, retrying once with a refreshed token.
  async function authedCall(path, opts) {
    var s = session();
    if (!s) return { ok: false, status: 401, data: { error: "Sign in first." } };
    opts = opts || {};
    var r = await call(path, Object.assign({}, opts, { headers: Object.assign({}, opts.headers || {}, { Authorization: "Bearer " + s.token }) }));
    if (r.status === 401) {
      var t = await refreshedToken();
      if (t) r = await call(path, Object.assign({}, opts, { headers: Object.assign({}, opts.headers || {}, { Authorization: "Bearer " + t }) }));
    }
    return r;
  }
  function fmtDate(iso) {
    if (!iso) return "—";
    var d = new Date(iso);
    if (isNaN(d)) return "—";
    return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  }
  function fmtDateTime(iso) {
    if (!iso) return "—";
    var d = new Date(iso);
    if (isNaN(d)) return "—";
    return d.toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  }
  var CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';

  window.CPBeta = { esc: esc, call: call, session: session, saveSession: saveSession, authedCall: authedCall, refreshedToken: refreshedToken, fmtDate: fmtDate, fmtDateTime: fmtDateTime, CHECK: CHECK };
})();
