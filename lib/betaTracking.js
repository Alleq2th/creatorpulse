// Records real CreatorPulse usage for 30-Day Beta creators, on the server.
//
// trackGeneration(tool) is placed in front of the EXISTING generation
// endpoints (/api/generate, /api/generate-cards, /api/generate-image). It
// never changes what those endpoints do or return: it only watches the
// response, and once a successful result has been sent, records a
// "generation" event for the signed-in creator. Nothing is recorded for
// failed generations, for signed-out requests, or for accounts that are not
// active beta creators. Tracking errors are logged and never reach the user.
//
// The app may describe what was made in body.cpTrack = { tool, template,
// platform, format }; the user is always taken from the verified token.
const { getAuthedUser } = require("./requestAuth");
const { createBetaDashboardService } = require("../services/betaDashboard");

function succeeded(body) {
  if (!body || typeof body !== "object" || body.error) return false;
  if (typeof body.text === "string") return body.text.trim().length > 0;
  if (Array.isArray(body.images)) return body.images.length > 0;
  if (body.image) return true;
  return false;
}

function createBetaTracker({ getDb, now } = {}) {
  const db = () => (getDb ? getDb() : require("../config/supabase").supabase);
  function service() {
    const d = db();
    return d ? createBetaDashboardService({ db: d, now }) : null;
  }

  async function record(userId, event) {
    const svc = service();
    if (!svc || !userId) return null;
    try { return await svc.recordEvent(userId, event); }
    catch (e) { console.warn("[beta-tracking]", event.type, e && e.message); return null; }
  }

  function trackGeneration(defaultTool) {
    return (req, res, next) => {
      const track = (req.body && typeof req.body.cpTrack === "object" && req.body.cpTrack) || {};
      const original = res.json.bind(res);
      res.json = (body) => {
        const out = original(body);
        if (res.statusCode < 400 && succeeded(body)) {
          // After the response, so tracking never slows down a generation.
          setImmediate(async () => {
            try {
              const user = await getAuthedUser(db(), req);
              if (!user) return;
              const p = record(user.id, {
                type: "generation",
                tool: track.tool || defaultTool,
                template: track.template || (req.body && req.body.templateId) || null,
                platform: track.platform || (req.body && req.body.platform) || null,
                format: track.format || (req.body && req.body.format) || null,
              });
              if (typeof req.__betaTracked === "function") req.__betaTracked(p);
            } catch (e) { console.warn("[beta-tracking]", e && e.message); }
          });
        }
        return out;
      };
      next();
    };
  }

  return { trackGeneration, recordLogin: (userId) => record(userId, { type: "login" }), record, succeeded };
}

module.exports = { createBetaTracker, succeeded };
