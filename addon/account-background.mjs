// SPDX-License-Identifier: MPL-2.0
import {AccountError, authOrigin, authorizeUrl, parseCallback, validClient} from "./account-protocol.mjs";
import {verifyAccountToken} from "./account-identity.mjs";
import {accountService} from "./account-service.mjs";

export function accountStorage(local) {
  let busy = Promise.resolve();

  async function read() {
    const {chatGPTRegistration} = await local.get("chatGPTRegistration");
    if (chatGPTRegistration) return chatGPTRegistration;
    const registration = {hostId: "urn:uuid:" + crypto.randomUUID(), profiles: []};
    await local.set({chatGPTRegistration: registration});
    return registration;
  }

  function serialize(operation) {
    const pending = busy.then(operation);
    busy = pending.catch(() => {});
    return pending;
  }

  return {
    read: () => serialize(read),
    update: profile => serialize(async () => {
      if (!validClient(profile.clientId)) throw new AccountError("Die Kontoregistrierung ist ungültig.");
      const {hostId, profiles} = await read();
      const index = profiles.findIndex(item => item.clientId === profile.clientId);
      if (index !== -1) {
        const previous = profiles[index];
        if (!profile.subject) return;
        if (previous.subject && previous.subject !== profile.subject) {
          throw new AccountError("Diese Registrierung gehört zu einem anderen ChatGPT-Konto.");
        }
        profiles[index] = profile;
      } else {
        profiles.push(profile);
      }
      await local.set({chatGPTRegistration: {hostId, profiles}});
    })
  };
}

export async function beginCallback(api, flow, {complete, failed}) {
  const abort = new AbortController();
  flow.redirectUri = await api.start(flow.state);

  function close() {
    abort.abort();
    void api.close(flow.state).catch(() => {});
  }

  let url;
  try {
    url = await authorizeUrl(flow);
  } catch (error) {
    close();
    throw error;
  }

  void (async () => {
    try {
      const callback = await api.wait(flow.state);
      abort.signal.throwIfAborted();
      if (!callback) throw new AccountError("Die Anmeldefrist ist abgelaufen. Starte die Anmeldung erneut.");
      const result = parseCallback(new URL(callback), flow);
      if (!result) throw new AccountError("Thunderbird hat keine passende Anmelderückmeldung erhalten.");
      await complete(result, abort.signal);
    } catch (error) {
      if (!abort.signal.aborted) failed(error);
    } finally {
      close();
    }
  })();

  return {url, close};
}

const uiActions = {
  "accounts.html": new Set(["status", "sign-in", "cancel-sign-in", "select", "sign-out"]),
  "popup.html": new Set(["status", "revise", "draft", "cancel"])
};
const requestIdPattern = /^[a-f0-9-]{36}$/;

export function registerAccountMessages(browser, revision) {
  const requests = new Map();
  const vault = browser.chatgptVault;
  const service = accountService({
    storage: accountStorage(browser.storage.local),
    sessionStorage: browser.storage.session,
    vault,
    revision,
    verify: verifyAccountToken,
    startCallback: (flow, handlers) => beginCallback(browser.chatgptCallback, flow, handlers)
  });

  async function handle({action, data, requestId}) {
    switch (action) {
      case "status":
        if (!browser.chatgptCallback || !vault) {
          return {unavailable: true, notice: "Thunderbird hat die integrierte ChatGPT-Anmeldung oder ihre Passwortverwaltung nicht geladen."};
        }
        return service.status();
      case "sign-in": {
        if (!browser.chatgptCallback || !vault) throw new AccountError("Die integrierte ChatGPT-Anmeldung ist nicht verfügbar.");
        const {url} = await service.signIn(data?.accountId);
        try {
          const target = new URL(url);
          if (target.origin !== authOrigin || target.pathname !== "/api/accounts/authorize") {
            throw new AccountError("Die Anmeldeadresse war ungültig.");
          }
          await browser.windows.openDefaultBrowser(url);
        } catch {
          service.cancelSignIn();
          throw new AccountError("Thunderbird konnte die OpenAI-Anmeldung im Standardbrowser nicht öffnen.");
        }
        return {pending: true};
      }
      case "cancel-sign-in":
        service.cancelSignIn();
        return service.status();
      case "select":
        return service.useProfile(data?.accountId);
      case "sign-out":
        return service.signOut(data?.accountId);
      case "cancel":
        requests.get(data?.target)?.abort();
        return {};
      case "revise":
      case "draft": {
        if (typeof requestId !== "string" || !requestIdPattern.test(requestId) ||
            requests.has(requestId) || requests.size >= 8) {
          throw new AccountError("Die Textprüfung konnte nicht gestartet werden.");
        }
        const controller = new AbortController();
        requests.set(requestId, controller);
        try {
          const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(115_000)]);
          return await service[action](data ?? {}, signal);
        } finally {
          requests.delete(requestId);
        }
      }
    }
  }

  browser.runtime.onMessage.addListener((message, sender) => {
    if (message?.tool !== "chatgpt-account" || typeof sender.url !== "string") return undefined;
    // Account setup includes a draft tab ID in its query string.
    const source = sender.url.split(/[?#]/, 1)[0];
    const page = Object.keys(uiActions).find(name => source === browser.runtime.getURL(name));
    if (!page || !uiActions[page].has(message.action)) return undefined;
    return handle(message).catch(error => ({
      error: error instanceof AccountError ? error.message :
        "Thunderbird konnte den ChatGPT-Vorgang nicht abschließen."
    }));
  });
}
