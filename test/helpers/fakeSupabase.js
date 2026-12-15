// In-memory stand-in for the parts of supabase-js the beta programme uses:
// table queries (select / insert / update with eq, in, is, order, limit) and
// auth (signUp, admin.createUser / deleteUser, getUser, signInWithPassword).
// Set auth._confirmRequired = true to act like a project with email
// confirmation switched on (signUp then returns no session).
// It enforces the same unique rules as docs/sql/beta_programme.sql so the
// race and duplicate paths can be tested.
const crypto = require("crypto");

function createFakeSupabase() {
  const tables = { beta_applications: [] };
  const users = new Map(); // id -> { id, email, password, user_metadata }
  const tokens = new Map(); // token -> user id
  const OPEN = ["pending", "approved", "registered", "active"];

  function violates(table, row, selfId) {
    if (table === "beta_daily_progress") {
      for (const r of tables[table]) if (r !== row && r.application_id === row.application_id && r.day_number === row.day_number) return "beta_daily_progress_pkey";
      return null;
    }
    if (table === "beta_settings") {
      for (const r of tables[table]) if (r !== row && r.key === row.key) return "beta_settings_pkey";
      return null;
    }
    if (table !== "beta_applications") return null;
    for (const r of tables[table]) {
      if (r.id === selfId) continue;
      if (row.invite_code_hash && r.invite_code_hash === row.invite_code_hash) return "invite_code_hash";
      if (row.user_id && r.user_id === row.user_id) return "user_id";
      if (OPEN.includes(row.status) && OPEN.includes(r.status) && String(r.email).toLowerCase() === String(row.email).toLowerCase()) return "open_email";
    }
    if (!["pending", "approved", "rejected", "registered", "active", "completed", "expired", "revoked"].includes(row.status)) return "status_check";
    return null;
  }
  const dupErr = (what) => ({ code: "23505", message: `duplicate key value violates unique constraint (${what})` });

  function pick(row, cols) {
    if (!cols || cols === "*") return { ...row };
    const out = {};
    for (const c of cols.split(",").map((s) => s.trim())) out[c] = row[c] === undefined ? null : row[c];
    return out;
  }

  function builder(table) {
    const st = { op: "select", cols: "*", filters: [], order: null, limit: null, payload: null, returning: null, single: null };
    const b = {
      select(cols) { if (st.op === "select") st.cols = cols || "*"; else st.returning = cols || "*"; return b; },
      insert(row) { st.op = "insert"; st.payload = row; return b; },
      update(patch) { st.op = "update"; st.payload = patch; return b; },
      upsert(rows, opts) { st.op = "upsert"; st.payload = Array.isArray(rows) ? rows : [rows]; st.onConflict = (opts && opts.onConflict) || "id"; return b; },
      eq(c, v) { st.filters.push((r) => r[c] === v); return b; },
      in(c, arr) { st.filters.push((r) => arr.includes(r[c])); return b; },
      is(c, v) { st.filters.push((r) => (r[c] === undefined ? null : r[c]) === v); return b; },
      order(c, o) { st.order = { c, asc: !o || o.ascending !== false }; return b; },
      limit(n) { st.limit = n; return b; },
      maybeSingle() { st.single = "maybe"; return b; },
      single() { st.single = "one"; return b; },
      then(res, rej) { return Promise.resolve().then(run).then(res, rej); },
    };
    function run() {
      const rows = tables[table];
      if (st.op === "upsert") {
        const keys = st.onConflict.split(",").map((k) => k.trim());
        const out = [];
        for (const p of st.payload) {
          const hit = rows.find((r) => keys.every((k) => r[k] === p[k]));
          if (hit) Object.assign(hit, p); else rows.push({ ...p });
          out.push({ ...(hit || p) });
        }
        return { data: out, error: null };
      }
      if (st.op === "insert") {
        const defaults = table === "beta_applications" ? { notes: [], status: "pending" } : {};
        const row = { id: crypto.randomUUID(), created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...defaults, ...st.payload };
        const v = violates(table, row);
        if (v) return { data: null, error: dupErr(v) };
        rows.push(row);
        const out = pick(row, st.returning || "*");
        return { data: st.single ? out : [out], error: null };
      }
      let hit = rows.filter((r) => st.filters.every((f) => f(r)));
      if (st.op === "update") {
        const updated = [];
        for (const r of hit) {
          const next = { ...r, ...st.payload, updated_at: new Date().toISOString() };
          const v = violates(table, next, r.id);
          if (v) return { data: null, error: dupErr(v) };
          Object.assign(r, next);
          updated.push(pick(r, st.returning || "*"));
        }
        return { data: updated, error: null };
      }
      if (st.order) hit = hit.slice().sort((a, b) => (a[st.order.c] < b[st.order.c] ? -1 : a[st.order.c] > b[st.order.c] ? 1 : 0) * (st.order.asc ? 1 : -1));
      if (st.limit != null) hit = hit.slice(0, st.limit);
      const out = hit.map((r) => pick(r, st.cols));
      if (st.single === "maybe") return out.length > 1 ? { data: null, error: { message: "multiple rows" } } : { data: out[0] || null, error: null };
      if (st.single === "one") return out.length === 1 ? { data: out[0], error: null } : { data: null, error: { message: "not exactly one row" } };
      return { data: out, error: null };
    }
    return b;
  }

  function issue(user) {
    const access = "at_" + crypto.randomBytes(8).toString("hex");
    tokens.set(access, user.id);
    return { access_token: access, refresh_token: "rt_" + crypto.randomBytes(8).toString("hex") };
  }
  const pub = (u) => ({ id: u.id, email: u.email, user_metadata: { ...u.user_metadata } });

  const auth = {
    admin: {
      async createUser({ email, password, user_metadata }) {
        const e = String(email).toLowerCase();
        for (const u of users.values()) if (u.email === e) return { data: { user: null }, error: { status: 422, code: "email_exists", message: "A user with this email address has already been registered" } };
        const u = { id: crypto.randomUUID(), email: e, password, user_metadata: user_metadata || {} };
        users.set(u.id, u);
        return { data: { user: pub(u) }, error: null };
      },
      async deleteUser(id) { users.delete(id); return { data: {}, error: null }; },
    },
    _confirmRequired: false,
    // Like Supabase: with confirmation off, a taken email is an error; with it
    // on, a taken email returns a user with no identities and no session.
    async signUp({ email, password, options }) {
      const e = String(email).toLowerCase();
      for (const u of users.values()) if (u.email === e) {
        if (auth._confirmRequired) return { data: { user: { id: crypto.randomUUID(), email: e, identities: [] }, session: null }, error: null };
        return { data: { user: null, session: null }, error: { status: 422, code: "user_already_exists", message: "User already registered" } };
      }
      const u = { id: crypto.randomUUID(), email: e, password, user_metadata: (options && options.data) || {}, confirmed: !auth._confirmRequired };
      users.set(u.id, u);
      if (auth._confirmRequired) return { data: { user: { ...pub(u), identities: [{ id: u.id }] }, session: null }, error: null };
      return { data: { user: { ...pub(u), identities: [{ id: u.id }] }, session: issue(u) }, error: null };
    },
    _confirm(email) { for (const u of users.values()) if (u.email === String(email).toLowerCase()) u.confirmed = true; },
    async getUser(token) {
      const id = tokens.get(token);
      const u = id && users.get(id);
      return u ? { data: { user: pub(u) }, error: null } : { data: { user: null }, error: { message: "invalid token" } };
    },
    async signInWithPassword({ email, password }) {
      for (const u of users.values()) {
        if (u.email === String(email).toLowerCase() && u.password === password && u.confirmed === false) return { data: { user: null, session: null }, error: { status: 400, code: "email_not_confirmed", message: "Email not confirmed" } };
        if (u.email === String(email).toLowerCase() && u.password === password) return { data: { user: pub(u), session: issue(u) }, error: null };
      }
      return { data: { user: null, session: null }, error: { status: 400, message: "Invalid login credentials" } };
    },
  };

  // Private bucket stand-in: upload / remove / createSignedUrl.
  const files = new Map();
  const storage = {
    _files: files,
    _fail: false,
    from(bucket) {
      return {
        async upload(p, buf, opts) {
          if (storage._fail) return { data: null, error: { message: "storage down" } };
          const key = bucket + "/" + p;
          if (files.has(key)) return { data: null, error: { message: "exists" } };
          files.set(key, { buf, type: opts && opts.contentType });
          return { data: { path: p }, error: null };
        },
        async remove(paths) { for (const p of paths || []) files.delete(bucket + "/" + p); return { data: [], error: null }; },
        async createSignedUrl(p, secs) { return files.has(bucket + "/" + p) ? { data: { signedUrl: `https://storage.test/${bucket}/${p}?ttl=${secs}` }, error: null } : { data: null, error: { message: "missing" } }; },
      };
    },
  };

  return {
    storage,
    from: (t) => { if (!tables[t]) tables[t] = []; return builder(t); },
    auth,
    _tables: tables,
    _users: users,
    _addUser(email, password, meta) { const u = { id: crypto.randomUUID(), email: email.toLowerCase(), password, user_metadata: meta || {} }; users.set(u.id, u); return u; },
  };
}

module.exports = { createFakeSupabase };
