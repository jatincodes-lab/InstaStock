import { createHash, createPublicKey, verify } from "node:crypto";

const AUTHORIZATION_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const DISCOVERY_ENDPOINT = "https://accounts.google.com/.well-known/openid-configuration";
let signingKeys;
let signingKeysExpireAt = 0;

export function googleAuthorizationUrl({ clientId, redirectUri, state, nonce, verifier }) {
  const url = new URL(AUTHORIZATION_ENDPOINT);
  url.search = new URLSearchParams({
    client_id: clientId, redirect_uri: redirectUri, response_type: "code", scope: "openid email profile",
    state, nonce, code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
  }).toString();
  return url;
}

export async function exchangeGoogleCode({ code, clientId, clientSecret, redirectUri, verifier }) {
  const response = await fetch(TOKEN_ENDPOINT, {
    method: "POST", signal: AbortSignal.timeout(10000), headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: "authorization_code", code_verifier: verifier }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || typeof result?.id_token !== "string") throw new Error("google_token_exchange_failed");
  return result.id_token;
}

async function loadSigningKeys(force = false) {
  if (!force && signingKeys && Date.now() < signingKeysExpireAt) return signingKeys;
  const discoveryResponse = await fetch(DISCOVERY_ENDPOINT, { signal: AbortSignal.timeout(5000) });
  const discovery = await discoveryResponse.json().catch(() => null);
  if (!discoveryResponse.ok || discovery?.issuer !== "https://accounts.google.com" || typeof discovery.jwks_uri !== "string") throw new Error("google_keys_unavailable");
  const keyResponse = await fetch(discovery.jwks_uri, { signal: AbortSignal.timeout(5000) });
  const keySet = await keyResponse.json().catch(() => null);
  if (!keyResponse.ok || !Array.isArray(keySet?.keys)) throw new Error("google_keys_unavailable");
  const maxAge = Number(/max-age=(\d+)/i.exec(keyResponse.headers.get("cache-control") || "")?.[1] || 300);
  signingKeys = keySet.keys;
  signingKeysExpireAt = Date.now() + Math.max(60, maxAge) * 1000;
  return signingKeys;
}

export async function verifyGoogleIdToken(token, { clientId, nonce }) {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("google_token_invalid");
  let header; let claims;
  try { header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")); claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")); }
  catch { throw new Error("google_token_invalid"); }
  if (header.alg !== "RS256" || typeof header.kid !== "string") throw new Error("google_token_invalid");
  let key = (await loadSigningKeys()).find((item) => item.kid === header.kid && item.kty === "RSA" && item.use === "sig");
  if (!key) key = (await loadSigningKeys(true)).find((item) => item.kid === header.kid && item.kty === "RSA" && item.use === "sig");
  if (!key || !verify("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), createPublicKey({ key, format: "jwk" }), Buffer.from(parts[2], "base64url"))) throw new Error("google_token_invalid");
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  const now = Math.floor(Date.now() / 1000);
  if (!(["https://accounts.google.com", "accounts.google.com"].includes(claims.iss) && audiences.includes(clientId) &&
      (audiences.length < 2 || claims.azp === clientId) && Number(claims.exp) > now && Number(claims.iat) <= now + 60 &&
      claims.nonce === nonce && typeof claims.sub === "string" && claims.sub.length > 0 && typeof claims.email === "string" &&
      (claims.email_verified === true || claims.email_verified === "true"))) throw new Error("google_token_invalid");
  return { subject: claims.sub, email: claims.email, hostedDomain: typeof claims.hd === "string" ? claims.hd : "" };
}

export function googleEmailIsAuthoritative(email, hostedDomain) {
  const domain = email.slice(email.lastIndexOf("@") + 1).toLowerCase();
  return domain === "gmail.com" || Boolean(hostedDomain && hostedDomain.toLowerCase() === domain);
}
