// Resolves the signed-in Supabase user for a request.
//
// The user id is ALWAYS taken from the verified access token, never from a
// userId the browser sends. Accepts the token from (in order):
//   Authorization: Bearer <token>   (preferred)
//   req.body.token                  (what the older endpoints already send)
//
// Returns the Supabase user object, or null when there is no valid token.
async function getAuthedUser(supabase, req) {
  if (!supabase || !req) return null;
  const header = String((req.headers && req.headers.authorization) || "");
  const bearer = /^Bearer\s+(.+)$/i.exec(header);
  const token = (bearer && bearer[1].trim()) || (req.body && typeof req.body.token === "string" ? req.body.token : "");
  if (!token) return null;
  try {
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data || !data.user || !data.user.id) return null;
    return data.user;
  } catch (_) {
    return null;
  }
}

module.exports = { getAuthedUser };
