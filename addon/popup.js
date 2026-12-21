// SPDX-License-Identifier: MPL-2.0
const fields = Object.fromEntries([...document.querySelectorAll("[id]")].map(node => [node.id, node]));
const ticket = crypto.randomUUID();
const connections = new Map();
let tabId;
let draftType;
let proposals = [];
let composedDraft;
let request;
let applying = false;
let originalReady = false;
let previewRevision = 0;

function showStatus(message, error = false) {
  fields.status.textContent = message;
  fields.status.dataset.error = String(error);
}

async function editor(action, options = {}) {
  const answer = await browser.tabs.sendMessage(tabId, {tool: "schreibhilfe", ticket, action, ...options});
  if (answer.error) throw new Error(answer.error);
  return answer;
}

function clearProposal() {
  proposals = [];
  fields.proposalPanel.hidden = true;
  fields.anotherPanel.hidden = true;
  fields.proposalActions.hidden = true;
  fields.proposal.textContent = "";
  fields.anotherProposal.textContent = "";
}

function previewText(texts, parts, spacing) {
  return texts.map(({text}, index) => {
    const lineBreak = index && parts[index].line !== parts[index - 1].line ? "\n" : "";
    return lineBreak + spacing[index].prefix + text + spacing[index].suffix;
  }).join("");
}

function updateControls() {
  const busy = Boolean(request) || applying;
  const provider = connections.get(fields.provider.value);
  const writing = fields.mode.value === "draft";
  fields.generate.disabled = busy || !provider ||
    (writing ? !provider.account || !fields.instruction.value.trim() : !originalReady);
  fields.scope.disabled = busy;
  fields.mode.disabled = busy;
  fields.provider.disabled = busy;
  fields["account-model"].disabled = busy;
  fields.configure.disabled = busy;
  fields["account-settings"].disabled = busy;
  fields.apply.disabled = busy;
  fields.applyAnother.disabled = busy;
  fields["open-draft"].disabled = busy;
  fields.instruction.disabled = busy;
  fields["revision-instruction"].disabled = busy;
  fields.cancel.hidden = !request;
}

async function showOriginal() {
  const revision = ++previewRevision;
  originalReady = false;
  fields.preview.hidden = true;
  clearProposal();
  showStatus("");
  updateControls();
  try {
    const {parts, spacing} = await editor("read", {scope: fields.scope.value, type: draftType});
    if (revision !== previewRevision) return;
    fields.original.textContent = previewText(parts, parts, spacing);
    fields.preview.hidden = false;
    originalReady = true;
  } catch (error) {
    if (revision === previewRevision) showStatus(error.message, true);
  } finally {
    if (revision === previewRevision) updateControls();
  }
}

async function accountMessage(action, data = {}, requestId) {
  const result = await browser.runtime.sendMessage({tool: "chatgpt-account", action, data, requestId});
  if (result?.error) throw new Error(result.error);
  return result;
}

async function getAccount() {
  if (typeof browser.runtime.sendMessage !== "function") return;
  try {
    return await accountMessage("status");
  } catch (error) {
    return {unavailable: true, notice: error.message};
  }
}

async function loadConnections() {
  const [settings, session, account] = await Promise.all([
    browser.storage.local.get(["endpoint", "code"]),
    browser.storage.session?.get("openAIKey"),
    getAccount()
  ]);
  if (account?.selected && account.models?.length) {
    const profile = account.profiles.find(item => item.id === account.selected);
    connections.set("account", {
      label: profile?.label ? "ChatGPT · " + profile.label : "Verbundenes ChatGPT-Konto",
      notice: "Der ausgewählte eigene Text wird mit dem Kontingent deines ChatGPT-Kontos bei OpenAI geprüft.",
      account
    });
    fields["account-settings"].textContent = "ChatGPT-Konto verwalten";
    fields["account-model"].replaceChildren(...account.models.map(item => new Option(item.name, item.id)));
    fields["account-model"].value = account.suggestedModel || account.models[0].id;
  }
  if (Revision.isOpenAIKey(session?.openAIKey) &&
      await browser.permissions.contains({origins: [Revision.openAIPermission]})) {
    connections.set("openai", {
      label: "OpenAI-API",
      notice: "Der ausgewählte eigene Text geht direkt an OpenAI. Die API rechnet über dein API-Projekt ab.",
      key: session.openAIKey
    });
  }
  if (Revision.isAccessCode(settings.code)) {
    try {
      const url = Revision.serviceUrl(settings.endpoint);
      if (await browser.permissions.contains({origins: [Revision.permissionPattern(url)]})) {
        connections.set("relay", {
          label: "Eigener API-Dienst",
          notice: "Der ausgewählte eigene Text geht über " + url.host + " an die OpenAI-API.",
          endpoint: url.href,
          code: settings.code
        });
      }
    } catch {
      // The settings page lets the user replace a broken relay configuration.
    }
  }
  fields.provider.replaceChildren(...Array.from(connections, ([id, entry]) => new Option(entry.label, id)));
  fields.provider.value = connections.keys().next().value ?? "";
  fields.provider.hidden = fields["provider-label"].hidden = connections.size < 2;
  fields.connections.open = connections.size === 0;
  fields.disclosure.textContent = account?.notice || (account?.unavailable
    ? "Thunderbird hat die integrierte ChatGPT-Anmeldung nicht geladen. Andere Verbindungen lassen sich separat einrichten."
    : "Wähle „ChatGPT-Konto einrichten“, um dein vorhandenes Konto für die Textprüfung zu verbinden.");
  updateConnection();
}

function updateConnection() {
  const provider = connections.get(fields.provider.value);
  const usesAccount = fields.provider.value === "account";
  const writing = fields.mode.value === "draft";
  const alternatives = !writing && fields.mode.value !== "spelling";
  fields["scope-label"].hidden = fields.scope.hidden = fields["protected-content"].hidden = writing;
  fields["revision-input"].hidden = !alternatives;
  fields["draft-input"].hidden = !writing;
  fields.preview.hidden = writing || !originalReady;
  fields.generate.textContent = writing ? "E-Mail entwerfen" : alternatives ? "Vorschläge erstellen" : "Vorschlag erstellen";
  fields["account-model"].hidden = fields["account-model-label"].hidden = !usesAccount;
  if (writing) {
    fields.disclosure.textContent = usesAccount
      ? "Dein Schreibauftrag wird über dein ChatGPT-Konto verarbeitet."
      : "Zum Entwerfen einer E-Mail brauchst du ein verbundenes ChatGPT-Konto.";
  } else if (provider) {
    fields.disclosure.textContent = provider.notice + (usesAccount && alternatives
      ? " ChatGPT liest beide Vorschläge in einer zweiten Anfrage Korrektur."
      : "");
  }
  updateControls();
}

function clearDraft() {
  composedDraft = undefined;
  fields["draft-preview"].hidden = true;
  fields["draft-subject"].textContent = "";
  fields["draft-body"].textContent = "";
}

async function createDraft(provider, signal) {
  const id = crypto.randomUUID();
  signal.addEventListener("abort", () => void accountMessage("cancel", {target: id}).catch(() => {}), {once: true});
  const {draft} = await accountMessage("draft", {
    accountId: provider.account.selected, model: fields["account-model"].value, instruction: fields.instruction.value.trim()
  }, id);
  return Revision.verifyDraft(draft);
}

async function initialize() {
  const [tab] = await browser.tabs.query({active: true, currentWindow: true});
  if (tab?.type !== "messageCompose") throw new Error("Öffne die Schreibunterstützung mit ChatGPT in einem E-Mail-Entwurf.");
  tabId = tab.id;
  await browser.scripting.executeScript({target: {tabId}, files: ["revision.js", "editor.js", "compose.js"]});
  const result = await editor("open");
  ({type: draftType} = await browser.compose.getComposeDetails(tabId));
  fields.scope.options[1].disabled = !result.selection;
  fields.scope.value = result.selection ? "selection" : "all";
  await Promise.all([showOriginal(), loadConnections()]);
}

function showProposals(results, parts, spacing, multiple) {
  const seen = new Set([JSON.stringify(parts.map(part => part.text))]);
  proposals = results.filter(result => {
    const key = JSON.stringify(result.map(part => part.text));
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (!proposals.length) {
    showStatus("Für diesen Text wurden keine Änderungen vorgeschlagen.");
    return;
  }
  fields.original.textContent = previewText(parts, parts, spacing);
  fields.proposalTitle.textContent = proposals.length > 1 ? "Vorschlag 1" : "Vorschlag";
  fields.apply.textContent = proposals.length > 1 ? "Vorschlag 1 übernehmen" : "Vorschlag übernehmen";
  fields.proposal.textContent = previewText(proposals[0], parts, spacing);
  fields.proposalPanel.hidden = false;
  if (proposals.length > 1) {
    fields.anotherProposal.textContent = previewText(proposals[1], parts, spacing);
    fields.anotherPanel.hidden = false;
  }
  fields.proposalActions.hidden = false;
  showStatus(proposals.length > 1 ? "Wähle die passendere Fassung aus." :
    multiple ? "Für diesen Text ist eine eigenständige Fassung verfügbar." : "Prüfe den Vorschlag vor der Übernahme.");
}

async function createSuggestions(provider, parts, mode, instruction, signal) {
  const alternatives = mode !== "spelling";
  if (provider.account) {
    const id = crypto.randomUUID();
    signal.addEventListener("abort", () => void accountMessage("cancel", {target: id}).catch(() => {}), {once: true});
    const result = await accountMessage("revise", {
      mode, parts, instruction, alternatives, accountId: provider.account.selected, model: fields["account-model"].value
    }, id);
    const results = alternatives ? result?.suggestions : [result?.suggestion];
    if (!Array.isArray(results) || results.length !== (alternatives ? 2 : 1)) {
      throw new Error("OpenAI hat die Textvorschläge nicht vollständig geliefert.");
    }
    return results.map(suggestion => Revision.verifySuggestion(suggestion, parts));
  }
  const request = alternate => provider.key
    ? Revision.reviseOpenAI(parts, {mode, instruction, key: provider.key, signal, alternate})
    : Revision.revise(parts, {mode: alternate ? (mode === "polish" ? "rewrite" : "polish") : mode,
      instruction, endpoint: provider.endpoint, code: provider.code, signal});
  return Promise.all(alternatives ? [request(false), request(true)] : [request(false)]);
}

fields.review.onsubmit = async event => {
  event.preventDefault();
  const provider = connections.get(fields.provider.value);
  const mode = fields.mode.value;
  const writing = mode === "draft";
  if (!provider || request || applying ||
      (writing ? !provider.account || !fields.instruction.value.trim() : !originalReady)) return;
  clearProposal();
  clearDraft();
  const current = new AbortController();
  request = current;
  updateControls();
  showStatus(writing ? "E-Mail wird entworfen …" : mode === "spelling" ? "Vorschlag wird erstellt …" : "Vorschläge werden erstellt …");
  const timeout = setTimeout(() => current.abort("timeout"), 120_000);
  try {
    if (writing) {
      const draft = await createDraft(provider, current.signal);
      if (!current.signal.aborted) {
        composedDraft = draft;
        fields["draft-subject"].textContent = draft.subject;
        fields["draft-body"].textContent = draft.body;
        fields["draft-preview"].hidden = false;
        showStatus("Prüfe Betreff und Text. Ergänze die Empfängeradresse im neuen Entwurf.");
      }
      return;
    }
    const instruction = mode === "spelling" ? undefined :
      Revision.revisionInstruction(fields["revision-instruction"].value, mode);
    const {parts, spacing} = await editor("read", {scope: fields.scope.value, type: draftType});
    if (current.signal.aborted) return;
    const result = await createSuggestions(provider, parts, mode, instruction, current.signal);
    if (!current.signal.aborted) showProposals(result, parts, spacing, mode !== "spelling");
  } catch (error) {
    if (!current.signal.aborted) showStatus(error.message, true);
  } finally {
    clearTimeout(timeout);
    if (current.signal.aborted) {
      const timedOut = current.signal.reason === "timeout";
      showStatus(timedOut ? "Der Anbieter hat nicht rechtzeitig geantwortet." : "Prüfung abgebrochen.", timedOut);
    }
    request = undefined;
    updateControls();
  }
};

async function openSettings(page) {
  try {
    const [main] = await browser.windows.getAll({windowTypes: ["normal"]});
    if (!main) throw new Error("Hauptfenster fehlt");
    const url = browser.runtime.getURL(page) + (page === "accounts.html" ? "?draft=" + tabId : "");
    await browser.tabs.create({windowId: main.id, url});
    await browser.windows.update(main.id, {focused: true});
    window.close();
  } catch {
    showStatus("Die Einstellungen konnten nicht im Thunderbird-Hauptfenster geöffnet werden.", true);
  }
}

fields.configure.onclick = () => openSettings("settings.html");
fields["account-settings"].onclick = () => openSettings("accounts.html");
fields["support-development"].onclick = async event => {
  event.preventDefault();
  try {
    await browser.windows.openDefaultBrowser(event.currentTarget.href);
  } catch {
    showStatus("PayPal konnte nicht im Standardbrowser geöffnet werden.", true);
  }
};

fields.scope.onchange = showOriginal;
fields.mode.onchange = () => {
  clearProposal();
  clearDraft();
  showStatus("");
  updateConnection();
};
fields.provider.onchange = () => {
  clearProposal();
  clearDraft();
  showStatus("");
  updateConnection();
};
fields["account-model"].onchange = fields.mode.onchange;
fields["revision-instruction"].oninput = () => {
  clearProposal();
  showStatus("");
};
fields.instruction.oninput = () => {
  clearDraft();
  showStatus("");
  updateControls();
};
fields.cancel.onclick = () => request?.abort("cancel");
fields.discard.onclick = () => {
  clearProposal();
  showStatus("Vorschlag verworfen.");
};
async function applyProposal(index) {
  const proposal = proposals[index];
  if (!proposal || applying || request) return;
  applying = true;
  updateControls();
  try {
    await editor("apply", {suggestion: proposal});
    window.close();
  } catch (error) {
    clearProposal();
    showStatus(error.message, true);
  } finally {
    applying = false;
    updateControls();
  }
}
fields.apply.onclick = () => applyProposal(0);
fields.applyAnother.onclick = () => applyProposal(1);
fields["open-draft"].onclick = async () => {
  if (!composedDraft || applying || request) return;
  applying = true;
  updateControls();
  try {
    const {subject, body} = composedDraft;
    await browser.compose.beginNew({subject, plainTextBody: body, isPlainText: true});
    window.close();
  } catch {
    showStatus("Thunderbird konnte den neuen Entwurf nicht öffnen.", true);
  } finally {
    applying = false;
    updateControls();
  }
};
window.addEventListener("pagehide", () => {
  request?.abort("close");
  if (tabId !== undefined) editor("close").catch(() => {});
});
initialize().catch(error => showStatus(error.message, true));
