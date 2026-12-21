// SPDX-License-Identifier: MPL-2.0
import {
  apiOrigin, AccountError, InvalidRefreshError, endSession, exchange, makeJob,
  permission, processStream, readJson, renew, transaction, validClient
} from "./account-protocol.mjs";

const validToken = value => typeof value === "string" && value.length < 24_000 && /^[!-~]+$/.test(value);

function refreshTime(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value < 1e12 ? value * 1000 : value;
  return typeof value === "string" ? Date.parse(value) || 0 : 0;
}

function credentials(data, previous) {
  if (!validToken(data?.access_token) || data.token_type?.toLowerCase() !== "bearer" ||
      !Number.isFinite(data.expires_in) || data.expires_in <= 0 ||
      !validToken(data.refresh_token === undefined ? previous?.refresh : data.refresh_token)) {
    throw new AccountError("OpenAI hat keinen gültigen Sitzungszugang zurückgegeben.");
  }
  const granted = typeof data.scope === "string" ? data.scope.split(/\s+/) : previous?.granted ?? [];
  if (!granted.includes(permission)) {
    throw new AccountError("OpenAI hat für dieses Konto kein ChatGPT-Kontingent freigegeben. Du kannst in Thunderbird eine API-Verbindung einrichten.");
  }
  return {
    access: data.access_token, refresh: data.refresh_token ?? previous?.refresh,
    expiry: Date.now() + data.expires_in * 1000, refreshAfter: refreshTime(data.earliest_refresh_at),
    granted, models: previous?.models ?? []
  };
}

function suggestModel(models) {
  return (models.find(model => model.id === "gpt-6-luna") ?? models[0])?.id ?? "";
}

export function accountService({storage, verify, revision, fetcher = fetch, startCallback, sessionStorage, vault}) {
  const sessions = new Map();
  const refreshes = new Map();
  const requests = new Map();
  let active;
  let attempt;
  let lastError;
  let write = Promise.resolve();
  let persisted;
  let restored;

  function restore() {
    if (!restored) {
      restored = (async () => {
        persisted = await vault?.read();
        const saved = persisted ? JSON.parse(persisted) : {};
        const memory = (await sessionStorage?.get("chatGPTSession"))?.chatGPTSession;
        const previous = new Map(memory?.accounts ?? []);
        const {profiles} = await storage.read();
        const registered = new Set(profiles.filter(profile => profile.subject).map(profile => profile.clientId));
        const savedAccounts = saved.accounts ?? memory?.accounts ?? [];
        sessions.clear();
        for (const [id, session] of savedAccounts) {
          if (registered.has(id) && validToken(session?.refresh) && Array.isArray(session.granted) &&
              session.granted.includes(permission)) {
            const cached = previous.get(id);
            const access = session.access ?? (cached?.refresh === session.refresh ? cached.access : undefined);
            const expiry = session.expiry ?? (cached?.refresh === session.refresh ? cached.expiry : 0);
            sessions.set(id, {
              refresh: session.refresh, granted: session.granted,
              access: validToken(access) && Number.isFinite(expiry) && expiry > Date.now() ? access : undefined,
              expiry: Number.isFinite(expiry) ? expiry : 0,
              refreshAfter: Number.isFinite(session.refreshAfter) ? session.refreshAfter : 0,
              models: vault ? [] : session.models ?? []
            });
          }
        }
        const selected = persisted ? saved.selected : memory?.selected;
        if (registered.has(selected)) active = selected;
        if (vault && memory) {
          await save();
          await sessionStorage.remove("chatGPTSession").catch(() => {});
        }
      })().catch(() => {
        restored = undefined;
        throw new AccountError("Thunderbirds Passwortverwaltung konnte die ChatGPT-Verbindung nicht laden. Entsperre sie gegebenenfalls und öffne das Add-on erneut.");
      });
    }
    return restored;
  }

  function save() {
    const snapshot = {selected: active, accounts: [...sessions]};
    const accounts = snapshot.accounts.map(([id, {refresh, granted, access, expiry, refreshAfter}]) =>
      [id, {refresh, granted, access, expiry, refreshAfter}]);
    const value = accounts.length ? JSON.stringify({selected: snapshot.selected, accounts}) : "";
    const pending = write.then(async () => {
      if (vault && persisted !== value) {
        try {
          await vault.save(value);
        } catch {
          throw new AccountError("Thunderbirds Passwortverwaltung konnte die ChatGPT-Verbindung nicht speichern. Entsperre sie gegebenenfalls und versuche es erneut.");
        }
        persisted = value;
      } else if (!vault) {
        await sessionStorage?.set({chatGPTSession: snapshot});
      }
    });
    write = pending.catch(() => {});
    return pending;
  }

  async function status() {
    await restore();
    const {profiles} = await storage.read();
    if (!attempt && sessions.has(active) && !sessions.get(active).models.length) {
      try {
        await ready(active);
        lastError = undefined;
      } catch (error) {
        lastError = error instanceof AccountError ? error.message :
          "Die gespeicherte ChatGPT-Verbindung konnte gerade nicht erneuert werden. Versuche es später erneut.";
      }
    }
    const models = sessions.get(active)?.models ?? [];
    return {
      profiles: profiles.filter(profile => profile.subject).map(profile => ({
        id: profile.clientId, label: profile.email, signedIn: sessions.has(profile.clientId)
      })),
      selected: models.length ? active : undefined,
      preferred: active,
      canSignOut: sessions.has(active),
      models,
      suggestedModel: suggestModel(models),
      pending: Boolean(attempt),
      notice: lastError
    };
  }

  async function signIn(id) {
    if (attempt) throw new AccountError("Eine ChatGPT-Anmeldung läuft bereits.");
    const operation = {close() {}};
    attempt = operation;
    lastError = undefined;
    try {
      await restore();
      const {hostId, profiles} = await storage.read();
      const profile = id ? profiles.find(item => item.clientId === id && validClient(id)) :
        profiles.find(item => !item.subject && validClient(item.clientId));
      if (id && !profile) throw new AccountError("Die gewählte Kontoregistrierung wurde nicht gefunden.");
      const flow = transaction(hostId, profile);
      const failure = error => {
        if (attempt === operation) {
          lastError = error instanceof AccountError ? error.message : "Die ChatGPT-Anmeldung ist fehlgeschlagen.";
          attempt = undefined;
        }
      };
      const listener = await startCallback(flow, {
        failed: failure,
        complete: async (result, signal) => {
          if (!profiles.some(item => item.clientId === result.clientId)) {
            await storage.update({clientId: result.clientId});
          }
          const data = await exchange(fetcher, flow, result, signal);
          const identity = await verify(data.id_token, result.clientId, flow.nonce, signal);
          if (profile?.subject && profile.subject !== identity.sub) {
            throw new AccountError("Das angemeldete ChatGPT-Konto stimmt nicht mit der gespeicherten Registrierung überein.");
          }
          const email = identity.email_verified === true && typeof identity.email === "string" ? identity.email.slice(0, 320) : "ChatGPT-Konto";
          await storage.update({clientId: result.clientId, subject: identity.sub, email});
          const session = credentials(data);
          session.models = await listModels(session.access, signal);
          if (attempt !== operation || signal.aborted) {
            throw new AccountError("Die Anmeldung wurde abgebrochen.");
          }
          const previousSession = sessions.get(result.clientId);
          const previousActive = active;
          sessions.set(result.clientId, session);
          active = result.clientId;
          attempt = undefined;
          try {
            await save();
          } catch {
            if (sessions.get(result.clientId) === session) {
              if (previousSession) sessions.set(result.clientId, previousSession);
              else sessions.delete(result.clientId);
              if (active === result.clientId) active = previousActive;
            }
            if (!attempt) lastError = "Die ChatGPT-Sitzung konnte nicht gespeichert werden.";
          }
        }
      });
      if (attempt !== operation) {
        listener.close();
        throw new AccountError("Die Anmeldung wurde abgebrochen.");
      }
      operation.close = listener.close;
      return {url: listener.url};
    } catch (error) {
      if (attempt === operation) attempt = undefined;
      throw error;
    }
  }

  function cancelSignIn() {
    const current = attempt;
    attempt = undefined;
    current?.close();
    return {};
  }

  async function useProfile(id) {
    await restore();
    if (!sessions.has(id)) throw new AccountError("Melde dieses ChatGPT-Konto zuerst an.");
    await ready(id);
    active = id;
    lastError = undefined;
    await save();
    return status();
  }

  async function listModels(access, signal) {
    const response = await request(apiOrigin + "/v1/models", access, {signal});
    const result = await readJson(response, 2_000_000);
    const models = Array.isArray(result.models) ? result.models
      .filter(model => model?.visibility === "list" && typeof model.slug === "string" &&
        /^[A-Za-z0-9][A-Za-z0-9._:-]{0,120}$/.test(model.slug))
      .slice(0, 60).map(model => ({
        id: model.slug,
        name: typeof model.display_name === "string" ? model.display_name.slice(0, 150) : model.slug
      })) : [];
    if (!models.length) {
      throw new AccountError("Für dieses ChatGPT-Konto ist kein Modell für die direkte Nutzung verfügbar.");
    }
    return models;
  }

  async function request(url, access, {signal, body}) {
    const response = await fetcher(url, {
      method: body ? "POST" : "GET",
      headers: {Authorization: "Bearer " + access, ...(body ? {"Content-Type": "application/json"} : {})},
      body, signal, redirect: "error", cache: "no-store", credentials: "omit"
    });
    if (response.ok) return response;
    void response.body?.cancel();
    if (response.status === 401) throw new AccountError("Die ChatGPT-Sitzung ist abgelaufen. Melde dich erneut an.");
    if (response.status === 403) throw new AccountError("OpenAI hat diese Nutzung für dein ChatGPT-Konto nicht freigegeben. Prüfe deinen Tarif oder richte eine API-Verbindung in Thunderbird ein.");
    if (response.status === 429) throw new AccountError("Das ChatGPT-Kontingent ist derzeit ausgeschöpft. Prüfe die Nutzung in deinem ChatGPT-Konto.");
    throw new AccountError("OpenAI konnte die Anfrage nicht abschließen. Versuche es später erneut.");
  }

  async function ready(id) {
    const session = sessions.get(id);
    if (!session) throw new AccountError("Melde dich zuerst mit ChatGPT an.");
    const now = Date.now();
    const valid = Boolean(session.access) && session.expiry > now;
    const refresh = (!valid || session.expiry <= now + 60_000) && session.refreshAfter <= now;
    if (!valid && !refresh) {
      throw new AccountError("OpenAI erlaubt die Erneuerung des Zugangs noch nicht. Versuche es in Kürze erneut.");
    }
    if (valid && !refresh && session.models.length) {
      if (vault) await save();
      return session;
    }
    if (!refreshes.has(id)) {
      const renewal = (async () => {
        let updated = session;
        if (refresh) {
          // Persist any pending replacement before asking OpenAI to rotate it again.
          if (vault) await save();
          if (sessions.get(id) !== session) throw new AccountError("Die ChatGPT-Sitzung wurde inzwischen beendet.");
          try {
            updated = credentials(await renew(fetcher, {clientId: id}, session.refresh, AbortSignal.timeout(20_000)), session);
          } catch (error) {
            if (error instanceof InvalidRefreshError && sessions.get(id) === session) {
              sessions.delete(id);
              await save();
            }
            throw error;
          }
          if (sessions.get(id) !== session) throw new AccountError("Die ChatGPT-Sitzung wurde inzwischen beendet.");
          sessions.set(id, updated);
          await save();
        }
        if (!updated.models.length) {
          const models = await listModels(updated.access, AbortSignal.timeout(20_000));
          if (sessions.get(id) !== updated) throw new AccountError("Die ChatGPT-Sitzung wurde inzwischen beendet.");
          updated = {...updated, models};
          sessions.set(id, updated);
          await save();
        }
        return updated;
      })().finally(() => refreshes.delete(id));
      refreshes.set(id, renewal);
    }
    return refreshes.get(id);
  }

  async function inference({accountId, model}, signal, generate) {
    await restore();
    if (accountId !== active) throw new AccountError("Das ChatGPT-Konto hat sich geändert. Öffne die Schreibunterstützung mit ChatGPT erneut.");
    const session = await ready(accountId);
    signal.throwIfAborted();
    if (active !== accountId || sessions.get(accountId) !== session || !session.models.some(item => item.id === model)) {
      throw new AccountError("Das gewählte Konto oder Modell steht nicht mehr zur Verfügung.");
    }
    const local = new AbortController();
    const running = requests.get(accountId) ?? new Set();
    running.add(local);
    requests.set(accountId, running);
    const reviewSignal = AbortSignal.any([signal, local.signal]);
    async function suggest(prompt) {
      reviewSignal.throwIfAborted();
      const body = JSON.stringify({
        model, input: [{role: "user", content: prompt}],
        store: false, stream: true
      });
      const response = await request(apiOrigin + "/v1/responses", session.access, {signal: reviewSignal, body});
      return processStream(response);
    }

    try {
      return await generate(suggest);
    } finally {
      running.delete(local);
      if (!running.size) requests.delete(accountId);
    }
  }

  function revise({accountId, model, parts, mode, instruction, alternatives}, signal) {
    const job = {...makeJob(parts, mode, revision), instruction: revision.revisionInstruction(instruction, mode)};
    return inference({accountId, model}, signal, async suggest => {
      const check = {...job, id: crypto.randomUUID()};
      if (alternatives && mode !== "spelling") {
        const drafts = revision.parseAccountOptions(await suggest(revision.accountOptionsPrompt(job)), job);
        const suggestions = revision.parseAccountOptions(await suggest(revision.accountOptionsPrompt(check, drafts)), check);
        return {suggestions};
      }
      const draft = revision.parseAccountReply(await suggest(revision.accountPrompt(job)), job);
      const suggestion = mode === "spelling" ? draft :
        revision.parseAccountReply(await suggest(revision.accountPrompt(check, draft)), check);
      return {suggestion};
    });
  }

  function draft({accountId, model, instruction}, signal) {
    const id = crypto.randomUUID();
    const prompt = revision.draftPrompt(id, instruction);
    return inference({accountId, model}, signal, async suggest => ({draft: revision.parseDraft(await suggest(prompt), id)}));
  }

  async function signOut(id) {
    await restore();
    const session = sessions.get(id);
    if (!session) return status();
    const previousActive = active;
    sessions.delete(id);
    for (const request of requests.get(id) ?? []) request.abort();
    if (active === id) active = undefined;
    lastError = undefined;
    try {
      await save();
    } catch {
      sessions.set(id, session);
      active = previousActive;
      throw new AccountError("Die ChatGPT-Verbindung konnte nicht aus Thunderbirds Passwortverwaltung entfernt werden.");
    }
    if (session.refresh) {
      let revoked = false;
      for (let attempt = 0; attempt < 2 && !revoked; attempt++) {
        if (attempt) await new Promise(resolve => setTimeout(resolve, 600));
        revoked = await endSession(fetcher, {clientId: id}, session.refresh).catch(() => false);
      }
      if (!revoked) {
        lastError = "Lokal abgemeldet. OpenAI hat den Widerruf nicht bestätigt. Du kannst den Zugang in deinen ChatGPT-Einstellungen trennen.";
      }
    }
    return status();
  }

  return {status, signIn, cancelSignIn, useProfile, revise, draft, signOut, suggestModel};
}
