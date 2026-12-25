import { createPublicKey, createVerify } from 'node:crypto';

// Google's own OAuth2 certs, not Firebase's. Verifying against these means sign-in needs only a
// Google OAuth Client ID (made in Google Cloud Console in under a minute) and nothing from Firebase
// at all: no project to create, no "Web app" to register, no config object to hunt down.
const CERT_URL = 'https://www.googleapis.com/oauth2/v3/certs';
let cache = { keys: null, exp: 0 };

async function googleCerts(fetchFn = fetch) {
  if (cache.keys && Date.now() < cache.exp) return cache.keys;
  const res = await fetchFn(CERT_URL);
  if (!res.ok) throw new Error('Could not load Google signing keys.');
  const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get('cache-control') ?? '')?.[1] ?? 3600);
  const { keys } = await res.json();
  cache = { keys: Object.fromEntries(keys.map((k) => [k.kid, k])), exp: Date.now() + maxAge * 1000 };
  return cache.keys;
}

/**
 * Verifies a Google Sign-In ID token (RS256) and returns {email, name, uid}. Throws on any problem.
 * `getKey(kid)` returns a JWK or PEM for that key id; it defaults to Google's published certificates.
 */
export async function verifyGoogleIdToken(idToken, { clientId, getKey, now = Date.now() }) {
  if (!clientId) throw new Error('Google sign-in is not configured.');
  const parts = String(idToken ?? '').split('.');
  if (parts.length !== 3) throw new Error('Invalid sign-in token.');
  let header, claims;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
    claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
  } catch { throw new Error('Invalid sign-in token.'); }
  if (header.alg !== 'RS256' || !header.kid) throw new Error('Invalid sign-in token.');
  const jwk = getKey ? await getKey(header.kid) : (await googleCerts())[header.kid];
  if (!jwk) throw new Error('Unknown signing key.');
  const key = typeof jwk === 'string' ? jwk : createPublicKey({ key: jwk, format: 'jwk' });
  const ok = createVerify('RSA-SHA256').update(parts[0] + '.' + parts[1]).verify(key, Buffer.from(parts[2], 'base64url'));
  if (!ok) throw new Error('Invalid sign-in token.');
  const t = Math.floor(now / 1000);
  if (claims.aud !== clientId || !['accounts.google.com', 'https://accounts.google.com'].includes(claims.iss)) throw new Error('Token is for a different app.');
  if (!(claims.exp > t) || !(claims.iat <= t + 60) || !claims.sub) throw new Error('Sign-in token has expired.');
  if (!claims.email || claims.email_verified !== true) throw new Error('Your Google email address is not verified.');
  return { email: String(claims.email).toLowerCase(), name: claims.name ?? '', uid: claims.sub };
}
