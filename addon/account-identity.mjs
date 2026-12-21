// SPDX-License-Identifier: MPL-2.0
import {AccountError, authOrigin, readJson} from "./account-protocol.mjs";

const algorithm = {name: "RSASSA-PKCS1-v1_5", hash: "SHA-256"};
const errorMessage = "Die Identität aus der OpenAI-Anmeldung konnte nicht bestätigt werden.";
const utf8 = new TextDecoder("utf-8", {fatal: true});

function decodeBase64Url(value) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new AccountError(errorMessage);
  return Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), character => character.charCodeAt(0));
}

export async function verifyAccountToken(token, clientId, nonce, signal, fetcher = fetch) {
  try {
    if (typeof token !== "string" || token.length > 24_000) throw new AccountError(errorMessage);
    const parts = token.split(".");
    if (parts.length !== 3) throw new AccountError(errorMessage);
    const [headerPart, claimsPart, signature] = parts;
    const header = JSON.parse(utf8.decode(decodeBase64Url(headerPart)));
    if (header?.alg !== "RS256" || typeof header.kid !== "string" || !header.kid ||
        header.kid.length > 256 || header.crit !== undefined || header.b64 !== undefined) {
      throw new AccountError(errorMessage);
    }

    const response = await fetcher(authOrigin + "/.well-known/jwks.json", {
      redirect: "error", credentials: "omit", cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)])
    });
    if (!response.ok) throw new AccountError(errorMessage);
    const {keys} = await readJson(response, 100_000);
    const matching = Array.isArray(keys) ? keys.filter(key => key?.kid === header.kid) : [];
    const [key] = matching;
    if (matching.length !== 1 || key.kty !== "RSA" || (key.alg && key.alg !== "RS256") ||
        (key.use && key.use !== "sig") || "d" in key) {
      throw new AccountError(errorMessage);
    }
    const publicKey = await crypto.subtle.importKey("jwk", key, algorithm, false, ["verify"]);
    const signed = new TextEncoder().encode(headerPart + "." + claimsPart);
    if (publicKey.algorithm.modulusLength < 2048 ||
        !await crypto.subtle.verify(algorithm, publicKey, decodeBase64Url(signature), signed)) {
      throw new AccountError(errorMessage);
    }

    const claims = JSON.parse(utf8.decode(decodeBase64Url(claimsPart)));
    const now = Date.now() / 1000;
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (claims.iss !== authOrigin || !audience.every(value => typeof value === "string") ||
        !audience.includes(clientId) || (audience.length > 1 && claims.azp !== clientId) ||
        (claims.azp !== undefined && claims.azp !== clientId) || claims.nonce !== nonce ||
        typeof claims.sub !== "string" || !claims.sub.trim() || claims.sub.length > 512 ||
        !Number.isFinite(claims.exp) || claims.exp <= now - 5 ||
        !Number.isFinite(claims.iat) || claims.iat < now - 605 || claims.iat > now + 5 ||
        (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now + 5))) {
      throw new AccountError(errorMessage);
    }
    signal.throwIfAborted();
    return claims;
  } catch {
    throw new AccountError(errorMessage);
  }
}
