// Fetches a remote image for /api/image-proxy without letting the proxy be
// pointed at internal services or used as a general download relay.
//
// Rules:
//   - http/https only, default ports only (80/443)
//   - the hostname must resolve to public IP addresses only (checked again on
//     every redirect, which are followed manually, max 3)
//   - the response must be an image/* content type
//   - the body is capped at MAX_BYTES
const dns = require("dns").promises;
const net = require("net");
const fetch = require("node-fetch");

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 10000;

class ProxyError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function isPrivateIPv4(ip) {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = p;
  return a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||   // carrier-grade NAT
    (a === 169 && b === 254) ||             // link-local / cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224;                               // multicast + reserved
}

function isPrivateIP(ip) {
  if (net.isIPv4(ip)) return isPrivateIPv4(ip);
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
    if (mapped) return isPrivateIPv4(mapped[1]);
    return v === "::" || v === "::1" || v.startsWith("fc") || v.startsWith("fd") ||
      v.startsWith("fe8") || v.startsWith("fe9") || v.startsWith("fea") || v.startsWith("feb") ||
      v.startsWith("ff");
  }
  return true;
}

async function assertPublicUrl(raw) {
  let u;
  try { u = new URL(String(raw)); } catch (_) { throw new ProxyError(400, "Invalid url"); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new ProxyError(400, "Only http(s) urls are allowed");
  if (u.username || u.password) throw new ProxyError(400, "Credentials in url are not allowed");
  if (u.port && u.port !== "80" && u.port !== "443") throw new ProxyError(400, "Port not allowed");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) {
    throw new ProxyError(400, "Host not allowed");
  }
  let addrs;
  if (net.isIP(host)) addrs = [host];
  else {
    try { addrs = (await dns.lookup(host, { all: true })).map(a => a.address); }
    catch (_) { throw new ProxyError(502, "Host could not be resolved"); }
  }
  if (!addrs.length || addrs.some(isPrivateIP)) throw new ProxyError(400, "Host not allowed");
  return u;
}

async function safeFetchImage(raw) {
  let current = await assertPublicUrl(raw);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const r = await fetch(current.toString(), {
      redirect: "manual",
      timeout: TIMEOUT_MS,
      size: MAX_BYTES,
      headers: { "User-Agent": "Mozilla/5.0 (CreatorPulse image proxy)", Accept: "image/*" }
    });
    if (r.status >= 300 && r.status < 400) {
      const loc = r.headers.get("location");
      if (!loc) throw new ProxyError(502, "Redirect without location");
      current = await assertPublicUrl(new URL(loc, current).toString());
      continue;
    }
    if (!r.ok) throw new ProxyError(502, "Failed to fetch image");
    const type = String(r.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!type.startsWith("image/") || type === "image/svg+xml") throw new ProxyError(415, "Not an image");
    const declared = Number(r.headers.get("content-length") || 0);
    if (declared > MAX_BYTES) throw new ProxyError(413, "Image too large");
    let buffer;
    try { buffer = await r.buffer(); }
    catch (e) { throw new ProxyError(e && e.type === "max-size" ? 413 : 502, e && e.type === "max-size" ? "Image too large" : "Failed to read image"); }
    return { buffer, contentType: type };
  }
  throw new ProxyError(502, "Too many redirects");
}

module.exports = { safeFetchImage, assertPublicUrl, isPrivateIP, ProxyError, MAX_BYTES };
