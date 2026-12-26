import crypto from 'node:crypto';

const DEFAULT_DEV_SECRET = crypto.randomBytes(32).toString('hex');

function getSecret() {
  return process.env.SESSION_SECRET || DEFAULT_DEV_SECRET;
}

export function getOwnerPasscode() {
  return process.env.OWNER_PASSCODE || 'rohit5am';
}

export function hashPasscode(passcode) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(passcode), salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPasscode(input, storedHash = '') {
  const provided = String(input || '');
  if (!provided) return false;

  if (storedHash && storedHash.includes(':')) {
    const [salt, keyHex] = storedHash.split(':');
    const derived = crypto.scryptSync(provided, salt, 32);
    const key = Buffer.from(keyHex, 'hex');
    if (derived.length !== key.length) return false;
    return crypto.timingSafeEqual(derived, key);
  }

  const expected = Buffer.from(getOwnerPasscode(), 'utf8');
  const supplied = Buffer.from(provided, 'utf8');
  if (expected.length !== supplied.length) return false;
  return crypto.timingSafeEqual(expected, supplied);
}

export function createSessionToken(user = {}) {
  const payload = Buffer.from(
    JSON.stringify({
      uid: user.id || 'primary_owner',
      username: user.username || 'rohit',
      fullName: user.full_name || 'Rohit Vooda',
      role: user.role === 'staff' ? 'staff' : 'owner',
      iat: Date.now(),
      exp: Date.now() + 1000 * 60 * 60 * 24 * 7, // 7 days
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', getSecret()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function decodeSessionToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', getSecret()).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!['owner', 'staff'].includes(data.role)) return null;
    if (typeof data.exp !== 'number' || data.exp < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

export function verifySessionToken(token) {
  return Boolean(decodeSessionToken(token));
}

export function parseCookieHeader(header = '') {
  const cookies = {};
  header.split(';').forEach((part) => {
    const idx = part.indexOf('=');
    if (idx === -1) return;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    cookies[k] = decodeURIComponent(v);
  });
  return cookies;
}

export function extractToken(req) {
  const cookies = parseCookieHeader(req.headers.cookie || '');
  const authHeader = req.headers.authorization || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  return bearer || cookies.hg_session || '';
}

export function requireAuth(req, res, next) {
  const session = decodeSessionToken(extractToken(req));
  if (!session) {
    return res.status(401).json({ error: 'Sign-in required.' });
  }
  req.user = session;
  return next();
}

export function requireOwner(req, res, next) {
  const session = decodeSessionToken(extractToken(req));
  if (!session) {
    return res.status(401).json({ error: 'Owner sign-in required.' });
  }
  if (session.role !== 'owner') {
    return res.status(403).json({ error: 'Owner permission required.' });
  }
  req.user = session;
  return next();
}
