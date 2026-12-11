// HTTP hardening: security headers, same-origin checks, rate limits and safe serving of uploads.

const TRUST_PROXY = /^(1|true|yes)$/i.test(process.env.TRUST_PROXY || '');

/** Sites the app is allowed to show inside frames (reels, Drive/Figma previews). */
const FRAME_SOURCES = [
  'https://www.youtube.com',
  'https://www.youtube-nocookie.com',
  'https://player.vimeo.com',
  'https://www.instagram.com',
  'https://drive.google.com',
  'https://docs.google.com',
  'https://www.figma.com',
];

const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "media-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self'",
  `frame-src ${FRAME_SOURCES.join(' ')}`,
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

// Uploaded files can never run script, even when opened directly.
const UPLOAD_CSP = "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox";

/** Upload types that are safe to show in the browser; anything else is downloaded instead. */
const INLINE_UPLOAD_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.mp4', '.webm', '.ogv', '.mov', '.mp3', '.ogg', '.wav', '.m4a', '.pdf']);

function isSecureRequest(req) {
  if (req.socket?.encrypted) return true;
  return TRUST_PROXY && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}

function clientIp(req) {
  if (TRUST_PROXY) {
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (fwd) return fwd;
  }
  return req.socket?.remoteAddress || 'unknown';
}

function setSecurityHeaders(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), display-capture=(self), fullscreen=(self), geolocation=(), payment=(), usb=()');
  if (isSecureRequest(req)) res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
}

function setPageCsp(res) {
  res.setHeader('Content-Security-Policy', PAGE_CSP);
}

function uploadHeaders(ext) {
  const inline = INLINE_UPLOAD_EXT.has(ext);
  const headers = { 'Content-Disposition': inline ? 'inline' : 'attachment' };
  // PDFs need the browser's viewer, which a sandbox blocks; they're still non-scripted for our origin.
  if (ext !== '.pdf') headers['Content-Security-Policy'] = UPLOAD_CSP;
  return headers;
}

/**
 * Blocks requests that change data when they come from another website (CSRF).
 * Browsers always send Origin on cross-site POST/PUT/PATCH/DELETE.
 */
function isSameOrigin(req) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;
  const origin = req.headers.origin;
  if (!origin) {
    // No Origin: not a cross-site browser request (e.g. curl, tests); fall back to Sec-Fetch-Site when present
    const site = req.headers['sec-fetch-site'];
    return !site || site === 'same-origin' || site === 'none';
  }
  let originHost;
  try {
    originHost = new URL(origin).host;
  } catch {
    return false;
  }
  const hosts = [req.headers.host];
  if (TRUST_PROXY && req.headers['x-forwarded-host']) hosts.push(String(req.headers['x-forwarded-host']).split(',')[0].trim());
  for (const extra of String(process.env.ALLOWED_ORIGINS || '').split(',')) {
    try {
      if (extra.trim()) hosts.push(new URL(extra.trim()).host);
    } catch {}
  }
  return hosts.includes(originHost);
}

/** Simple fixed-window limiter kept in memory (one server process). */
class RateLimiter {
  constructor({ limit, windowMs }) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.hits = new Map();
    this.sweeper = setInterval(() => this.sweep(), Math.min(windowMs, 60000));
    this.sweeper.unref?.();
  }

  /** Returns 0 when allowed, otherwise seconds to wait. */
  take(key) {
    const now = Date.now();
    let entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + this.windowMs };
      this.hits.set(key, entry);
    }
    entry.count += 1;
    return entry.count > this.limit ? Math.ceil((entry.resetAt - now) / 1000) : 0;
  }

  reset(key) {
    this.hits.delete(key);
  }

  sweep() {
    const now = Date.now();
    for (const [key, entry] of this.hits) if (entry.resetAt <= now) this.hits.delete(key);
  }

  stop() {
    clearInterval(this.sweeper);
  }
}

function tooMany(retryAfter, what = 'attempts') {
  return Object.assign(new Error(`Too many ${what}. Please wait ${retryAfter > 90 ? `${Math.ceil(retryAfter / 60)} minutes` : `${retryAfter} seconds`} and try again.`), {
    statusCode: 429,
    retryAfter,
  });
}

module.exports = {
  TRUST_PROXY,
  isSecureRequest,
  clientIp,
  setSecurityHeaders,
  setPageCsp,
  uploadHeaders,
  isSameOrigin,
  RateLimiter,
  tooMany,
};
