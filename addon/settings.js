// SPDX-License-Identifier: MPL-2.0
const fields = Object.fromEntries([...document.querySelectorAll("[id]")].map(node => [node.id, node]));
let connection;
let busy = false;

const apiSession = browser.storage.session;
const apiKeyField = fields["openai-key"];
const apiSave = fields["openai-save"];
const apiRemove = fields["openai-remove"];
const apiStatus = fields["openai-status"];

function showApiKey(hasKey) {
  apiKeyField.value = "";
  apiKeyField.placeholder = hasKey ? "Schlüssel für diese Sitzung hinterlegt" : "sk-…";
  apiRemove.hidden = !hasKey;
}

fields["openai-settings"].onsubmit = async event => {
  event.preventDefault();
  const key = apiKeyField.value.trim();
  if (!Revision.isOpenAIKey(key)) {
    apiStatus.textContent = "Gib einen OpenAI-API-Schlüssel ein. Er beginnt mit sk-.";
    return;
  }
  apiSave.disabled = apiRemove.disabled = true;
  try {
    if (!await browser.permissions.request({origins: [Revision.openAIPermission]})) {
      apiStatus.textContent = "Thunderbird hat die Verbindung zu OpenAI nicht freigegeben.";
      return;
    }
    await apiSession.set({openAIKey: key});
    showApiKey(true);
    apiStatus.textContent = "Schlüssel hinterlegt. Öffne die Schreibunterstützung mit ChatGPT erneut im Entwurf.";
  } catch {
    apiStatus.textContent = "Der Schlüssel konnte nicht für diese Sitzung hinterlegt werden.";
  } finally {
    apiSave.disabled = apiRemove.disabled = false;
  }
};

apiRemove.onclick = async () => {
  try {
    await apiSession.remove("openAIKey");
    showApiKey(false);
    apiStatus.textContent = "Schlüssel aus dieser Sitzung entfernt.";
  } catch {
    apiStatus.textContent = "Der Schlüssel konnte nicht entfernt werden.";
  }
};

if (apiSession) {
  apiSession.get("openAIKey").then(result => showApiKey(Revision.isOpenAIKey(result.openAIKey)))
    .catch(() => { apiStatus.textContent = "Die Sitzungseinstellungen konnten nicht gelesen werden."; });
} else {
  apiSave.disabled = true;
  apiStatus.textContent = "Diese Thunderbird-Version unterstützt keine sitzungsbezogene Speicherung.";
}

function showStatus(message, error = false) {
  fields.status.textContent = message;
  fields.status.dataset.error = String(error);
}

function showConnection() {
  fields.endpoint.value = connection?.endpoint ?? "";
  fields.code.value = "";
  fields.code.required = !connection;
  fields.code.placeholder = connection ? "Zugangscode gespeichert" : "";
  fields.remove.hidden = !connection;
}

function setBusy(value) {
  busy = value;
  for (const field of [fields.endpoint, fields.code, fields.save, fields.remove]) {
    field.disabled = value;
  }
}

fields.settings.addEventListener("submit", async event => {
  event.preventDefault();
  if (busy) {
    return;
  }
  let url;
  try {
    url = Revision.serviceUrl(fields.endpoint.value.trim());
  } catch {
    showStatus("Gib die HTTPS-Adresse des API-Dienstes ein. Sie endet auf /v1/revise.", true);
    return;
  }
  const code = fields.code.value.trim() || (connection?.endpoint === url.href ? connection.code : "");
  if (!Revision.isAccessCode(code)) {
    showStatus("Gib den Zugangscode des API-Dienstes ein. Er beginnt mit sh_.", true);
    return;
  }
  const previously = connection;
  setBusy(true);
  showStatus("Thunderbird-Freigabe wird geprüft …");
  try {
    const granted = await browser.permissions.request({origins: [Revision.permissionPattern(url)]});
    if (!granted) {
      showStatus("Thunderbird hat die Verbindung zum Dienst nicht freigegeben.", true);
      return;
    }
    await browser.storage.local.set({endpoint: url.href, code});
    connection = {endpoint: url.href, code};
    if (previously && new URL(previously.endpoint).origin !== url.origin) {
      await browser.permissions.remove({origins: [Revision.permissionPattern(new URL(previously.endpoint))]});
    }
    showConnection();
    showStatus("Verbindung gespeichert.");
  } catch {
    showStatus("Die Verbindung konnte nicht gespeichert werden. Prüfe die Dienstadresse.", true);
  } finally {
    setBusy(false);
  }
});

fields.remove.onclick = async () => {
  if (!connection || busy) {
    return;
  }
  const url = new URL(connection.endpoint);
  setBusy(true);
  try {
    await browser.storage.local.remove(["endpoint", "code"]);
    connection = undefined;
    showConnection();
    await browser.permissions.remove({origins: [Revision.permissionPattern(url)]});
    showStatus("Verbindung entfernt.");
  } catch {
    showStatus("Die Verbindung konnte nicht vollständig entfernt werden.", true);
  } finally {
    setBusy(false);
  }
};

async function initialize() {
  const settings = await browser.storage.local.get(["endpoint", "code"]);
  if (Revision.isAccessCode(settings.code)) {
    const url = Revision.serviceUrl(settings.endpoint);
    connection = {endpoint: url.href, code: settings.code};
  }
  showConnection();
}
initialize()
  .catch(() => showStatus("Die bisherigen Verbindungseinstellungen konnten nicht gelesen werden.", true))
  .finally(() => setBusy(false));
