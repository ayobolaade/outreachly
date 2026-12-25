import { createVerify } from 'node:crypto';

const CERT_URL = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
let cache = { certs: null, exp: 0 };

async function googleCerts(fetchFn = fetch) {
  if (cache.certs && Date.now() < cache.exp) return cache.certs;
  const res = await fetchFn(CERT_URL);
  if (!res.ok) throw new Error('Could not load Google signing keys.');
  const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get('cache-control') ?? '')?.[1] ?? 3600);
  cache = { certs: await res.json(), exp: Date.now() + maxAge * 1000 };
  return cache.certs;
}

/**
 * Verifies a Firebase ID token (RS256) and returns {email, name, uid}. Throws on any problem.
 * `getKey(kid)` returns a PEM certificate or public key; it defaults to Google's published certificates.
 */
export async function verifyFirebaseToken(idToken, { projectId, getKey, now = Date.now() }) {
  if (!projectId) throw new Error('Google sign-in is not configured.');
  const parts = String(idToken ?? '').split('.');
  if (parts.length !== 3) throw new Error('Invalid sign-in token.');
  let header, claims;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
    claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
  } catch { throw new Error('Invalid sign-in token.'); }
  if (header.alg !== 'RS256' || !header.kid) throw new Error('Invalid sign-in token.');
  const pem = getKey ? await getKey(header.kid) : (await googleCerts())[header.kid];
  if (!pem) throw new Error('Unknown signing key.');
  const ok = createVerify('RSA-SHA256').update(parts[0] + '.' + parts[1]).verify(pem, Buffer.from(parts[2], 'base64url'));
  if (!ok) throw new Error('Invalid sign-in token.');
  const t = Math.floor(now / 1000);
  if (claims.aud !== projectId || claims.iss !== `https://securetoken.google.com/${projectId}`) throw new Error('Token is for a different app.');
  if (!(claims.exp > t) || !(claims.iat <= t + 60) || !claims.sub) throw new Error('Sign-in token has expired.');
  if (!claims.email || claims.email_verified !== true) throw new Error('Your Google email address is not verified.');
  return { email: String(claims.email).toLowerCase(), name: claims.name ?? '', uid: claims.sub };
}
