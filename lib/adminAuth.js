// Who counts as a CreatorPulse admin, for admin-only endpoints.
//
// Two ways in, both checked on the server for every request:
//   1. x-admin-key: <ADMIN_KEY>    the same secret the existing admin
//                                  endpoints use, compared in constant time.
//   2. Authorization: Bearer <token> of a signed-in user whose email is listed
//                                  in ADMIN_EMAILS (comma separated).
// The key is read from a header only, never the URL, so it doesn't end up in
// server logs or browser history.
const crypto = require("crypto");
const { getAuthedUser } = require("./requestAuth");

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  if (x.length !== y.length) {
    crypto.timingSafeEqual(x, x); // same work either way
    return false;
  }
  return crypto.timingSafeEqual(x, y);
}

function adminEmails(env = process.env) {
  return String(env.ADMIN_EMAILS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
}

// Resolves to { label } for an admin, or null.
async function resolveAdmin(supabase, req, env = process.env) {
  const key = String((env.ADMIN_KEY || "")).trim();
  const sent = String((req.headers && req.headers["x-admin-key"]) || "");
  if (key && sent && safeEqual(sent, key)) return { label: "admin key" };
  const emails = adminEmails(env);
  if (emails.length && supabase) {
    const user = await getAuthedUser(supabase, req);
    const email = user && String(user.email || "").toLowerCase();
    if (email && emails.includes(email)) return { label: email, userId: user.id };
  }
  return null;
}

function requireAdmin(getSupabase, env = process.env) {
  return async (req, res, next) => {
    if (!String(env.ADMIN_KEY || "").trim() && !adminEmails(env).length) {
      return res.status(503).json({ error: "Admin access isn't configured. Set ADMIN_KEY or ADMIN_EMAILS on the server.", code: "ADMIN_NOT_CONFIGURED" });
    }
    try {
      const admin = await resolveAdmin(getSupabase(), req, env);
      if (!admin) return res.status(401).json({ error: "Admins only.", code: "NOT_ADMIN" });
      req.admin = admin;
      next();
    } catch (e) {
      res.status(500).json({ error: "Couldn't check admin access." });
    }
  };
}

module.exports = { requireAdmin, resolveAdmin, adminEmails, safeEqual };
