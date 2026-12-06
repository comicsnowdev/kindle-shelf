// Shared HTTP security headers, input type guards, and host/bind validation helpers.

const CSP_EINK_POLICY = "default-src 'self'; script-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:";

function applySecurityHeaders(req, res, next) {
  res.removeHeader('X-Powered-By');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', CSP_EINK_POLICY);
  next();
}

function asString(value, fallback = '') {
  return typeof value === 'string' ? value : fallback;
}

function isLoopbackHost(host) {
  const normalized = asString(host).trim().toLowerCase().replace(/^\[|\]$/g, '');
  return normalized === '127.0.0.1' || normalized === '::1' || normalized === 'localhost';
}

function isValidHostname(hostname) {
  if (typeof hostname !== 'string' || !hostname || hostname.length > 253) return false;
  if (/^\[[0-9a-fA-F:]+\]$/.test(hostname)) return true;
  if (hostname.startsWith('.') || hostname.endsWith('.') || hostname.includes('..')) return false;
  return /^[a-zA-Z0-9.-]+$/.test(hostname);
}

module.exports = {
  CSP_EINK_POLICY,
  applySecurityHeaders,
  asString,
  isLoopbackHost,
  isValidHostname
};
