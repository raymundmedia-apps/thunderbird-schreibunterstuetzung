// SPDX-License-Identifier: MPL-2.0
export const authOrigin = "https://auth.openai.com";
export const apiOrigin = "https://api.openai.com";
export const resource = apiOrigin + "/v1";
export const scopes = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
export const permission = "chatgpt.tokens.use.direct";
export const dynamicClient = "dynamic_agent_client";
export const validClient = id => typeof id === "string" && /^oaiapp_[A-Za-z0-9_-]{1,160}$/.test(id);
export const callbackPath = "/auth/callback";
const tokenUrl = authOrigin + "/api/accounts/oauth/token";
const fetchOptions = {redirect: "error", credentials: "omit", cache: "no-store"};

export class AccountError extends Error {}
export class InvalidRefreshError extends AccountError {}

const revokedRefresh = new Set([
  "invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired",
  "refresh_token_invalidated", "refresh_token_reused"
]);

function base64Url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function randomValue(length) {
  return base64Url(crypto.getRandomValues(new Uint8Array(length)));
}

export function transaction(hostId, profile) {
  return {
    hostId, profile, clientId: profile?.clientId ?? dynamicClient,
    state: randomValue(32), nonce: randomValue(32), verifier: randomValue(48)
  };
}

export async function authorizeUrl(flow) {
  const challenge = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(flow.verifier));
  const url = new URL(authOrigin + "/api/accounts/authorize");
  url.search = new URLSearchParams({
    client_id: flow.clientId,
    ext_agent_host_id: flow.hostId,
    response_type: "code",
    redirect_uri: flow.redirectUri,
    scope: scopes,
    resource,
    state: flow.state,
    nonce: flow.nonce,
    code_challenge_method: "S256",
    code_challenge: base64Url(new Uint8Array(challenge))
  });
  if (!flow.profile) {
    url.searchParams.set("agent_name_hint", "Schreibunterstützung mit ChatGPT");
  }
  return url.href;
}

export function parseCallback(url, flow) {
  const query = url.searchParams;
  if (url.origin + url.pathname !== flow.redirectUri || query.getAll("state").length !== 1 ||
      query.get("state") !== flow.state) {
    return null;
  }
  if (query.has("error")) {
    throw new AccountError("Die ChatGPT-Anmeldung wurde nicht freigegeben oder ist fehlgeschlagen.");
  }
  const code = query.get("code");
  const suppliedId = query.get("client_id");
  const clientId = suppliedId ?? flow.profile?.clientId;
  if (query.getAll("code").length !== 1 || query.getAll("client_id").length > 1 ||
      !code || code.length > 6000 || !validClient(clientId) ||
      (flow.profile && flow.profile.clientId !== clientId)) {
    throw new AccountError("OpenAI hat keinen passenden Anmeldecode zurückgegeben.");
  }
  return {code, clientId};
}

export async function readJson(response, max = 500_000) {
  let total = 0;
  let result = "";
  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) {
        return JSON.parse(result + decoder.decode());
      }
      total += value.byteLength;
      if (total > max) {
        void reader.cancel();
        throw new AccountError("Die Antwort von OpenAI war zu groß.");
      }
      result += decoder.decode(value, {stream: true});
    }
  } finally {
    reader.releaseLock();
  }
}

async function tokenRequest(fetcher, fields, signal) {
  const refreshing = fields.grant_type === "refresh_token";
  const response = await fetcher(tokenUrl, {
    ...fetchOptions,
    method: "POST",
    body: new URLSearchParams({...fields, resource}),
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)])
  });
  if (!response.ok) {
    if (refreshing && (response.status === 400 || response.status === 401)) {
      const error = await readJson(response, 16_000).catch(() => undefined);
      if (revokedRefresh.has(error?.error?.code ?? error?.error)) {
        throw new InvalidRefreshError("Der gespeicherte ChatGPT-Zugang wurde beendet. Melde dich erneut an.");
      }
    } else {
      void response.body?.cancel();
    }
    throw new AccountError(refreshing
      ? "OpenAI konnte den gespeicherten Zugang gerade nicht erneuern. Versuche es später erneut."
      : "OpenAI konnte die Anmeldung nicht abschließen. Versuche es erneut.");
  }
  return readJson(response);
}

export function exchange(fetcher, flow, result, signal) {
  return tokenRequest(fetcher, {
    grant_type: "authorization_code", client_id: result.clientId, code: result.code,
    code_verifier: flow.verifier, redirect_uri: flow.redirectUri
  }, signal);
}

export function renew(fetcher, profile, refreshToken, signal) {
  return tokenRequest(fetcher, {
    grant_type: "refresh_token", client_id: profile.clientId, refresh_token: refreshToken
  }, signal);
}

export async function endSession(fetcher, profile, refreshToken) {
  const discovery = await fetcher(authOrigin + "/.well-known/openid-configuration", {
    ...fetchOptions, signal: AbortSignal.timeout(5000)
  });
  if (!discovery.ok) {
    return false;
  }
  const metadata = await readJson(discovery);
  const endpoint = new URL(metadata.revocation_endpoint);
  if (metadata.issuer !== authOrigin || endpoint.origin !== authOrigin || endpoint.username ||
      endpoint.password) {
    return false;
  }
  const response = await fetcher(endpoint, {
    ...fetchOptions,
    method: "POST",
    body: new URLSearchParams({token: refreshToken, token_type_hint: "refresh_token", client_id: profile.clientId}),
    signal: AbortSignal.timeout(5000)
  });
  void response.body?.cancel();
  return response.status === 200;
}

export async function processStream(response, maximum = 1_000_000) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let buffer = "";
  let result = "";
  let completed = false;
  try {
    while (!completed) {
      const {done, value} = await reader.read();
      if (done) {
        break;
      }
      total += value.byteLength;
      if (total > maximum) {
        throw new AccountError("Die Antwort war zu lang. Wähle einen kürzeren Text.");
      }
      buffer += decoder.decode(value, {stream: true});
      for (let separator; (separator = /\r?\n\r?\n/.exec(buffer));) {
        const payload = buffer.slice(0, separator.index).split(/\r?\n/)
          .filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
        buffer = buffer.slice(separator.index + separator[0].length);
        if (!payload || payload === "[DONE]") {
          continue;
        }
        const event = JSON.parse(payload);
        if (event.type === "response.output_text.delta" && typeof event.delta === "string") {
          result += event.delta;
        }
        if (["response.failed", "response.incomplete", "error"].includes(event.type)) {
          throw new AccountError("OpenAI hat die Textprüfung nicht abgeschlossen. Prüfe das Kontingent oder versuche es mit kürzerem Text.");
        }
        if (event.type === "response.completed") {
          completed = true;
          break;
        }
      }
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (!completed || !result.trim()) {
    throw new AccountError("Von OpenAI kam kein vollständiger Textvorschlag.");
  }
  return result;
}

export function makeJob(parts, mode, revision) {
  if (!["spelling", "polish", "rewrite"].includes(mode) || !Array.isArray(parts) || !parts.length ||
      parts.length > revision.maxParts || parts.some((part, index) => !part ||
      part.id !== index || !Number.isSafeInteger(part.line) || part.line < 0 ||
      typeof part.text !== "string" || !part.text.trim()) ||
      parts.reduce((total, part) => total + part.text.length, 0) > revision.maxCharacters) {
    throw new AccountError("Wähle eigenen E-Mail-Text mit höchstens 6.000 Zeichen und 100 Abschnitten.");
  }
  return {id: crypto.randomUUID(), mode, parts: parts.map(({id, line, text}) => ({id, line, text}))};
}
