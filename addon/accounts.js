// SPDX-License-Identifier: MPL-2.0
const fields = Object.fromEntries([...document.querySelectorAll("[id]")].map(node => [node.id, node]));
let busy = false;
let timer;
let state = {};
let selected;
const draftId = new URLSearchParams(location.search).get("draft");
fields["back-to-draft"].hidden = !draftId || !/^\d+$/.test(draftId);

function say(text, error = false) {
  fields.status.textContent = text;
  fields.status.dataset.error = String(error);
}

async function accountMessage(action, data = {}) {
  const result = await browser.runtime.sendMessage({tool: "chatgpt-account", action, data});
  if (result?.error) throw new Error(result.error);
  return result;
}

function update(next) {
  clearTimeout(timer);
  state = next ?? {};
  const profiles = state.profiles ?? [];
  const previous = selected ?? state.selected ?? state.preferred;
  fields.profile.replaceChildren(
    new Option("Anderes vorhandenes ChatGPT-Konto verknüpfen", ""),
    ...profiles.map(({label, id}) => new Option(label + " · " + id.slice(-6), id))
  );
  fields.profile.value = profiles.some(profile => profile.id === previous) ? previous : "";
  const ready = !state.unavailable;
  fields["api-settings"].hidden = Boolean(state.selected);
  fields["profile-label"].hidden = fields.profile.hidden = !ready || !profiles.length;
  fields.login.hidden = !ready || Boolean(state.pending);
  fields.select.hidden = !ready || !profiles.length;
  const canSignOut = state.canSignOut || Boolean(state.selected);
  fields.logout.hidden = !canSignOut;
  fields.usage.hidden = !state.selected;
  fields.profile.disabled = Boolean(state.pending);
  fields.login.disabled = Boolean(state.pending);
  fields.logout.disabled = !canSignOut || state.pending;
  fields.select.disabled = !profiles.some(profile => profile.id === fields.profile.value && profile.signedIn) ||
    fields.profile.value === state.selected || state.pending;
  fields.cancel.hidden = !state.pending;

  if (state.pending) {
    say("Die Anmeldung wartet auf deine Freigabe im Standardbrowser. Hier erscheint das Ergebnis automatisch.");
    timer = setTimeout(refresh, 1200);
  } else if (state.notice) {
    say(state.notice, true);
  } else if (state.selected) {
    const active = profiles.find(profile => profile.id === state.selected);
    const account = active?.label && active.label !== "ChatGPT-Konto" ? " (" + active.label + ")" : "";
    say("ChatGPT-Konto verbunden" + account + ". Du kannst im Entwurf jetzt Vorschläge erstellen.");
  } else {
    say("Melde dich mit deinem vorhandenen ChatGPT-Konto an und erlaube dem Add-on, dein Kontingent zu nutzen.");
  }
}

async function refresh() {
  try {
    update(await accountMessage("status"));
  } catch (error) {
    update({unavailable: true, notice: error.message});
  }
}

async function run(action, data) {
  if (busy) return;
  busy = true;
  try {
    const result = await accountMessage(action, data);
    update(action === "sign-in" && result.pending ? {...state, ...result} : result);
  } catch (error) {
    say(error.message, true);
  } finally {
    busy = false;
  }
}

fields.signin.onsubmit = async event => {
  event.preventDefault();
  if (busy || state.pending || state.unavailable || fields.login.hidden) return;
  const accountId = fields.profile.value || undefined;
  selected = undefined;
  await run("sign-in", {accountId});
};

fields.profile.onchange = () => {
  selected = fields.profile.value;
  fields.select.disabled = !(state.profiles ?? []).some(profile => profile.id === selected && profile.signedIn) ||
    selected === state.selected || state.pending;
};
fields.select.onclick = () => run("select", {accountId: fields.profile.value});
fields.logout.onclick = () => run("sign-out", {accountId: state.selected ?? state.preferred});
fields.cancel.onclick = () => run("cancel-sign-in");
fields.usage.onclick = () => browser.windows.openDefaultBrowser("https://chatgpt.com/#settings/usage").catch(error => say(error.message, true));
fields["back-to-draft"].onclick = async () => {
  try {
    const tab = await browser.tabs.get(Number(draftId));
    if (tab.type !== "messageCompose") throw new Error("Kein Entwurf");
    await browser.windows.update(tab.windowId, {focused: true});
  } catch {
    fields["back-to-draft"].hidden = true;
    say("Der ursprüngliche Entwurf ist geschlossen.", true);
  }
};
window.addEventListener("pagehide", () => clearTimeout(timer));
refresh();
