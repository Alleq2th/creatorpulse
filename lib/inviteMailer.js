// Sends beta emails (approval and reminders) through a transactional email provider's HTTP
// API. No extra npm dependency: each provider is one JSON POST.
//
// Configuration (environment variables in Vercel):
//   EMAIL_PROVIDER   resend | sendgrid | brevo | postmark  (pick one; resend
//                    is the simplest to set up)
//   EMAIL_API_KEY    the provider's API key / server token (a secret)
//   EMAIL_FROM       "CreatorPulse <beta@yourdomain.com>" — must be a sender
//                    address or domain verified with that provider
//   EMAIL_REPLY_TO   optional reply-to address
//   APP_URL          optional public address of the app, used for the sign-up
//                    link in the email (falls back to FRONTEND_URL)
//
// If any required value is missing the mailer reports itself as not
// configured, and approvals still work: the admin tells the creator they're in.
const PROVIDERS = {
  resend: {
    label: "Resend",
    url: "https://api.resend.com/emails",
    headers: (key) => ({ Authorization: `Bearer ${key}` }),
    body: (m) => ({ from: m.from.raw, to: [m.to], subject: m.subject, html: m.html, text: m.text, ...(m.replyTo ? { reply_to: m.replyTo } : {}) }),
    messageId: (json) => json && json.id,
  },
  sendgrid: {
    label: "SendGrid",
    url: "https://api.sendgrid.com/v3/mail/send",
    headers: (key) => ({ Authorization: `Bearer ${key}` }),
    body: (m) => ({
      personalizations: [{ to: [{ email: m.to }] }],
      from: m.from.name ? { email: m.from.email, name: m.from.name } : { email: m.from.email },
      ...(m.replyTo ? { reply_to: { email: m.replyTo } } : {}),
      subject: m.subject,
      content: [{ type: "text/plain", value: m.text }, { type: "text/html", value: m.html }],
    }),
    messageId: (_json, headers) => headers && headers.get && headers.get("x-message-id"),
  },
  brevo: {
    label: "Brevo",
    url: "https://api.brevo.com/v3/smtp/email",
    headers: (key) => ({ "api-key": key }),
    body: (m) => ({
      sender: m.from.name ? { email: m.from.email, name: m.from.name } : { email: m.from.email },
      to: [{ email: m.to }],
      ...(m.replyTo ? { replyTo: { email: m.replyTo } } : {}),
      subject: m.subject, htmlContent: m.html, textContent: m.text,
    }),
    messageId: (json) => json && json.messageId,
  },
  postmark: {
    label: "Postmark",
    url: "https://api.postmarkapp.com/email",
    headers: (key) => ({ "X-Postmark-Server-Token": key }),
    body: (m) => ({ From: m.from.raw, To: m.to, Subject: m.subject, HtmlBody: m.html, TextBody: m.text, MessageStream: "outbound", ...(m.replyTo ? { ReplyTo: m.replyTo } : {}) }),
    messageId: (json) => json && json.MessageID,
  },
};

class MailError extends Error {}

function trimEnv(v) {
  return String(v || "").trim().replace(/^["']|["']$/g, "");
}

// "CreatorPulse <beta@x.com>" or "beta@x.com"
function parseFrom(raw) {
  const s = trimEnv(raw);
  const m = /^\s*"?([^"<]*?)"?\s*<\s*([^>\s]+@[^>\s]+)\s*>\s*$/.exec(s);
  if (m) return { raw: s, name: m[1].trim(), email: m[2] };
  if (/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(s)) return { raw: s, name: "", email: s };
  return null;
}

function mailerStatus(env = process.env) {
  const provider = trimEnv(env.EMAIL_PROVIDER).toLowerCase();
  const missing = [];
  if (!provider) missing.push("EMAIL_PROVIDER");
  else if (!PROVIDERS[provider]) return { configured: false, provider, missing: [], problem: `EMAIL_PROVIDER must be one of: ${Object.keys(PROVIDERS).join(", ")}.` };
  if (!trimEnv(env.EMAIL_API_KEY)) missing.push("EMAIL_API_KEY");
  if (!trimEnv(env.EMAIL_FROM)) missing.push("EMAIL_FROM");
  else if (!parseFrom(env.EMAIL_FROM)) return { configured: false, provider, missing: [], problem: 'EMAIL_FROM must look like "CreatorPulse <beta@yourdomain.com>".' };
  if (missing.length) return { configured: false, provider: provider || null, missing, problem: `Missing ${missing.join(", ")}.` };
  return { configured: true, provider, providerLabel: PROVIDERS[provider].label, from: parseFrom(env.EMAIL_FROM).email };
}

// Pull a short, human message out of a provider error body. Never echoes
// request headers, so the API key can't leak into the admin screen.
function providerMessage(status, text) {
  let msg = "";
  try {
    const j = JSON.parse(text);
    msg = j.message || j.Message || (j.error && (j.error.message || j.error)) || (Array.isArray(j.errors) && j.errors[0] && (j.errors[0].message || j.errors[0])) || j.name || "";
  } catch (_) { msg = text; }
  msg = String(msg || "").replace(/\s+/g, " ").trim().slice(0, 240).replace(/[.\s]+$/, "");
  const hint = status === 401 || status === 403 ? " Check EMAIL_API_KEY and that the sender in EMAIL_FROM is verified with the provider." : "";
  return `Email provider replied ${status}${msg ? `: ${msg}` : ""}.${hint}`;
}

function createMailer({ env = process.env, fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
  function status() { return mailerStatus(env); }

  async function send({ to, subject, html, text }) {
    const st = status();
    if (!st.configured) throw new MailError(`Automatic email is not set up. ${st.problem}`);
    const p = PROVIDERS[st.provider];
    const msg = { from: parseFrom(env.EMAIL_FROM), to, subject, html, text, replyTo: trimEnv(env.EMAIL_REPLY_TO) || null };
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    let res;
    try {
      res = await fetchImpl(p.url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", ...p.headers(trimEnv(env.EMAIL_API_KEY)) },
        body: JSON.stringify(p.body(msg)),
        ...(ctrl ? { signal: ctrl.signal } : {}),
      });
    } catch (e) {
      throw new MailError(e && e.name === "AbortError" ? "The email provider didn't answer in time." : "Couldn't reach the email provider.");
    } finally {
      if (timer) clearTimeout(timer);
    }
    const body = await res.text().catch(() => "");
    if (!res.ok) throw new MailError(providerMessage(res.status, body));
    let json = null;
    try { json = body ? JSON.parse(body) : null; } catch (_) {}
    return { provider: st.provider, messageId: p.messageId(json, res.headers) || null };
  }

  return { status, send };
}

// ── The beta emails ────────────────────────────────────────────────────
function escHtml(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// One simple card layout shared by every beta email.
function emailShell({ kicker, heading, paragraphs, buttonLabel, link, footer }) {
  const button = link
    ? `<p style="margin:24px 0"><a href="${escHtml(link)}" style="display:inline-block;background:#1c1b20;color:#ffffff;text-decoration:none;font-weight:600;padding:13px 22px;border-radius:999px">${escHtml(buttonLabel)}</a></p>`
    : "";
  const body = paragraphs.map((p) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.55;color:#4a4950">${p}</p>`).join("\n");
  return `<!doctype html><html><body style="margin:0;background:#f2f2f4;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1c1b20">
<div style="max-width:520px;margin:0 auto;padding:28px 16px">
<div style="background:#ffffff;border-radius:20px;padding:28px">
<p style="margin:0 0 6px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#6b4fbb;font-weight:700">${escHtml(kicker)}</p>
<h1 style="margin:0 0 14px;font-size:24px;line-height:1.25">${heading}</h1>
${body}
${button}
${link ? `<p style="margin:0;font-size:12px;line-height:1.5;color:#8a8990;word-break:break-all">Button not working? Paste this into your browser: ${escHtml(link)}</p>` : ""}
</div>
${footer ? `<p style="font-size:12px;color:#8a8990;text-align:center;margin:16px 0 0">${footer}</p>` : ""}
</div></body></html>`;
}

// Sent when an application is approved. There is no code: the creator joins
// with the same email address they applied with.
function buildApprovalEmail({ fullName, email, link, betaDays = 30 }) {
  const first = String(fullName || "").trim().split(/\s+/)[0] || "there";
  const subject = "You're in: your CreatorPulse beta is ready";
  const text = [
    `Hi ${first},`,
    "",
    `Your application for the CreatorPulse ${betaDays}-Day Creator Beta has been approved.`,
    "",
    link ? `Join here: ${link}` : "Open CreatorPulse and choose \"Approved? Join the beta\".",
    "",
    `Use this email address (${email}) and choose a password. That's it. Your ${betaDays} days start the moment you join.`,
    "",
    "Already have a CreatorPulse account with this email? Just sign in as usual and your beta starts automatically.",
    "",
    "If you didn't apply, you can ignore this email.",
    "",
    "The CreatorPulse team",
  ].join("\n");
  const html = emailShell({
    kicker: `${betaDays}-Day Creator Beta`,
    heading: `You're in, ${escHtml(first)}.`,
    paragraphs: [
      "Your application for the CreatorPulse beta has been approved.",
      `To join, use this email address (<b>${escHtml(email)}</b>) and choose a password. Your ${betaDays} days start the moment you join.`,
      "Already have a CreatorPulse account with this email? Just sign in as usual and your beta starts automatically.",
    ],
    buttonLabel: "Join the beta",
    link,
    footer: "If you didn't apply for the CreatorPulse beta, you can ignore this email.",
  });
  return { subject, text, html };
}

// A friendly nudge for a creator who hasn't used the app for a few days.
function buildReminderEmail({ fullName, link, daysLeft, betaDays = 30 }) {
  const first = String(fullName || "").trim().split(/\s+/)[0] || "there";
  const left = Number.isFinite(Number(daysLeft)) ? Number(daysLeft) : null;
  const leftText = left != null ? `You have ${left} day${left === 1 ? "" : "s"} left in your ${betaDays}-day beta.` : `Your ${betaDays}-day beta is still running.`;
  const subject = "We miss you on CreatorPulse";
  const text = [
    `Hi ${first},`,
    "",
    `We noticed you haven't opened CreatorPulse for a few days. ${leftText}`,
    "",
    "Make one post today. It only takes a few minutes, and it helps us make CreatorPulse better for creators like you.",
    "",
    link ? `Open CreatorPulse: ${link}` : "",
    "",
    "Stuck on something? Reply to this email or send feedback from your Beta tab.",
    "",
    "The CreatorPulse team",
  ].join("\n");
  const html = emailShell({
    kicker: "Creator Beta",
    heading: `We miss you, ${escHtml(first)}.`,
    paragraphs: [
      `We noticed you haven't opened CreatorPulse for a few days. ${escHtml(leftText)}`,
      "Make one post today. It only takes a few minutes, and it helps us make CreatorPulse better for creators like you.",
      "Stuck on something? Reply to this email or send feedback from your Beta tab.",
    ],
    buttonLabel: "Open CreatorPulse",
    link,
  });
  return { subject, text, html };
}

module.exports = { createMailer, mailerStatus, buildApprovalEmail, buildReminderEmail, parseFrom, MailError, PROVIDERS };
