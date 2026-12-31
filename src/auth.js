// Password hashing (PBKDF2 via WebCrypto) + HMAC-signed session tokens.
// Works in Cloudflare Workers and Node 20+ (global crypto).

const enc = new TextEncoder();
const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (hex) => new Uint8Array(hex.match(/.{1,2}/g).map((h) => parseInt(h, 16)));
const b64url = (str) => btoa(unescape(encodeURIComponent(str))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = (s) => decodeURIComponent(escape(atob(s.replace(/-/g, "+").replace(/_/g, "/"))));

export function randomSaltHex(bytes = 16) {
  return toHex(crypto.getRandomValues(new Uint8Array(bytes)).buffer);
}

export async function hashPassword(password, saltHex = randomSaltHex(), iterations = 100000) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: fromHex(saltHex), iterations, hash: "SHA-256" }, key, 256);
  return { hash: toHex(bits), salt: saltHex };
}

export async function verifyPassword(password, saltHex, expectedHash) {
  if (!password || !saltHex || !expectedHash) return false;
  const { hash } = await hashPassword(password, saltHex);
  // constant-time-ish compare
  if (hash.length !== expectedHash.length) return false;
  let diff = 0;
  for (let i = 0; i < hash.length; i++) diff |= hash.charCodeAt(i) ^ expectedHash.charCodeAt(i);
  return diff === 0;
}

async function hmacHex(secret, payload) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toHex(await crypto.subtle.sign("HMAC", key, enc.encode(payload)));
}

// Session token: base64url(JSON payload incl. exp) + "." + hmac hex
export async function makeSession(secret, data, ttlMs = 7 * 24 * 3600 * 1000) {
  const payload = b64url(JSON.stringify({ ...data, exp: Date.now() + ttlMs }));
  return `${payload}.${await hmacHex(secret, payload)}`;
}

export async function verifySession(secret, token) {
  if (!secret || !token || !token.includes(".")) return null;
  const [payload, sig] = token.split(".");
  if ((await hmacHex(secret, payload)) !== sig) return null;
  try {
    const data = JSON.parse(unb64url(payload));
    if (!data.exp || data.exp < Date.now()) return null;
    return data;
  } catch { return null; }
}

// Secret for signing cookies. Prefer SESSION_SECRET; fall back to deriving
// from ADMIN_PASSWORD so a fresh deploy still works, but set SESSION_SECRET.
export function sessionSecret(env) {
  return env.SESSION_SECRET || (env.ADMIN_PASSWORD ? `cp-session:${env.ADMIN_PASSWORD}` : "");
}
