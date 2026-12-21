// SPDX-License-Identifier: MPL-2.0
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const {randomUUID} = require("node:crypto");
const {test} = require("node:test");
require("../addon/revision.js");

const popupScript = fs.readFileSync(path.join(__dirname, "../addon/popup.js"), "utf8");
const popupHtml = fs.readFileSync(path.join(__dirname, "../addon/popup.html"), "utf8");
const idList = [...popupHtml.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);

async function openPopup({relay = true, quoteOnly = false, account = false, openAIKey} = {}) {
  const events = [];
  const controls = Object.fromEntries(idList.map(id => [id, {
    id, value: "", hidden: false, textContent: "", options: [{}, {}], dataset: {},
    replaceChildren(...options) { this.options = options; }
  }]));
  controls.mode.value = "polish";
  const storage = relay ? {endpoint: "https://schreibhilfe.example.test/v1/revise", code: "sh_" + "q".repeat(43)} : {};
  const browser = {
    tabs: {
      query: async () => [{id: 42, type: "messageCompose"}],
      create: async options => events.push({action: "create-tab", options}),
      sendMessage: async (id, message) => {
        assert.equal(id, 42);
        events.push(message);
        if (message.action === "open") return {selection: true};
        if (message.action === "read") {
          if (message.scope === "selection" && quoteOnly) {
            return {error: "Die Markierung enthält keinen bearbeitbaren eigenen Text."};
          }
          return {parts: [{id: 0, line: 1, text: message.scope === "selection" ? "Testt" : "Ein Testt."}],
            spacing: [{prefix: "", suffix: ""}]};
        }
        return {};
      }
    },
    windows: {
      getAll: async ({windowTypes}) => windowTypes.includes("normal") ? [{id: 7}] : [],
      update: async () => events.push({action: "focus-window"}),
      openDefaultBrowser: async url => events.push({action: "open-browser", url})
    },
    runtime: {getURL: file => "moz-extension://schreibhilfe/" + file},
    scripting: {executeScript: async () => {}},
    compose: {
      getComposeDetails: async () => ({type: "new"}),
      beginNew: async details => events.push({action: "new-draft", details})
    },
    storage: {local: {get: async () => storage}, session: {get: async () => ({openAIKey})}},
    permissions: {contains: async () => true}
  };
  if (account) {
    browser.runtime.sendMessage = async message => {
      events.push({action: "native-" + message.action, data: message.data});
      if (message.action === "status") {
        return {selected: "oaiapp_person", profiles: [{id: "oaiapp_person", label: "Testkonto"}],
          models: [{id: "test-model", name: "Testmodell"}], suggestedModel: "test-model"};
      }
      if (message.action === "draft") {
        return {draft: {subject: "Termin bestätigen", body: "Guten Tag Frau Berger,\n\nbitte bestätigen Sie den Termin."}};
      }
      return message.data.alternatives
        ? {suggestions: [[{id: 0, text: "Test"}], [{id: 0, text: "Ein Test"}]]}
        : {suggestion: [{id: 0, text: "Test"}]};
    };
  }
  const revise = route => async (parts, {mode, instruction}) => {
    events.push({action: route, parts, mode, instruction});
    return parts.map(({id, text}) => ({id, text: text.replace("Testt", "Test")}));
  };
  const globals = {
    Option: function(text, value) { this.text = text; this.value = value; },
    browser, URL, AbortController, setTimeout, clearTimeout, crypto: {randomUUID},
    document: {querySelectorAll: () => Object.values(controls)},
    window: {close: () => events.push({action: "window-close"}), addEventListener() {}},
    Revision: {...Revision, revise: revise("relay"), reviseOpenAI: revise("openai")}
  };
  await vm.runInNewContext(popupScript, globals);
  const submit = () => controls.review.onsubmit({preventDefault() {}});
  const actions = () => events.map(event => event.action);
  return {controls, events, submit, actions};
}

test("a writing brief creates a draft preview and opens an unsent message without recipients on request", async () => {
  const {controls, actions, events, submit} = await openPopup({account: true, quoteOnly: true});
  controls.mode.value = "draft";
  controls.mode.onchange();
  controls.instruction.value = "Bitte Frau Berger, den Termin zu bestätigen.";
  controls.instruction.oninput();
  assert.equal(controls.generate.disabled, false);
  await submit();
  const request = events.find(event => event.action === "native-draft").data;
  assert.equal(request.instruction, controls.instruction.value);
  assert.equal(request.parts, undefined);
  assert.equal(controls["draft-preview"].hidden, false);
  assert.equal(controls["draft-subject"].textContent, "Termin bestätigen");
  assert.ok(!actions().includes("new-draft"));
  await controls["open-draft"].onclick();
  const opened = events.find(event => event.action === "new-draft").details;
  assert.equal(opened.subject, "Termin bestätigen");
  assert.match(opened.plainTextBody, /Guten Tag Frau Berger/);
  assert.equal(opened.to, undefined);
  assert.equal(opened.isPlainText, true);
});

test("opens straight to the marked own text and makes no request before the user clicks", async () => {
  const {controls, actions, submit} = await openPopup({relay: false});
  assert.equal(controls.scope.value, "selection");
  assert.equal(controls.original.textContent, "Testt");
  assert.equal(controls.preview.hidden, false);
  assert.equal(controls.generate.disabled, true);
  await submit();
  assert.deepEqual(actions(), ["open", "read"]);
});

test("shows original and proposal before applying and does not open a browser", async () => {
  const {controls, events, submit, actions} = await openPopup();
  assert.equal(controls.generate.disabled, false);
  await submit();
  assert.equal(controls.original.textContent, "Testt");
  assert.equal(controls.proposal.textContent, "Test");
  assert.equal(controls.proposalPanel.hidden, false);
  assert.ok(!actions().includes("apply"));
  assert.equal(events.find(event => event.action === "relay").parts[0].text, "Testt");
  controls.discard.onclick();
  assert.equal(controls.original.textContent, "Testt");
  assert.equal(controls.proposalPanel.hidden, true);
  assert.ok(!actions().includes("apply"));
  await submit();
  await controls.apply.onclick();
  assert.deepEqual(actions().slice(-2), ["apply", "window-close"]);
  assert.ok(!actions().includes("open-browser"));
});

test("a quote-only selection stays offline until the user explicitly chooses the entire own text", async () => {
  const {controls, actions, submit} = await openPopup({quoteOnly: true});
  assert.equal(controls.generate.disabled, true);
  assert.match(controls.status.textContent, /keinen bearbeitbaren eigenen Text/);
  await submit();
  assert.ok(!actions().includes("relay"));
  controls.scope.value = "all";
  await controls.scope.onchange();
  assert.equal(controls.original.textContent, "Ein Testt.");
  assert.equal(controls.generate.disabled, false);
});

test("connection setup opens a normal Thunderbird tab", async () => {
  const {controls, actions, events} = await openPopup({relay: false});
  await controls.configure.onclick();
  assert.deepEqual(actions().slice(-3), ["create-tab", "focus-window", "window-close"]);
  assert.equal(events.at(-3).options.windowId, 7);
  assert.equal(events.at(-3).options.url, "moz-extension://schreibhilfe/settings.html");
  await controls["account-settings"].onclick();
  assert.equal(events.at(-3).options.url, "moz-extension://schreibhilfe/accounts.html?draft=42");
  assert.ok(!actions().includes("open-browser"));
});

test("voluntary support opens only the fixed PayPal link after the user clicks", async () => {
  const {controls, actions, events} = await openPopup({relay: false});
  const href = popupHtml.match(/<a id="support-development" href="([^"]+)"/)[1].replaceAll("&amp;", "&");
  const url = new URL(href);
  assert.equal(url.origin, "https://www.paypal.com");
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    cmd: "_donations", business: "renee@raymund.de", currency_code: "EUR", item_name: "Schreibunterstützung mit ChatGPT"
  });
  assert.ok(!actions().includes("open-browser"));
  let defaultPrevented = false;
  await controls["support-development"].onclick({currentTarget: {href}, preventDefault() { defaultPrevented = true; }});
  assert.ok(defaultPrevented);
  assert.deepEqual(events.at(-1), {action: "open-browser", url: href});
});

test("direct ChatGPT review uses the selected existing account and keeps the response in Thunderbird", async () => {
  const {controls, actions, events, submit} = await openPopup({relay: true, account: true});
  assert.equal(controls.provider.value, "account");
  await submit();
  const nativeCall = events.find(event => event.action === "native-revise");
  assert.equal(nativeCall.data.accountId, "oaiapp_person");
  assert.equal(nativeCall.data.model, "test-model");
  assert.equal(nativeCall.data.parts[0].text, "Testt");
  assert.equal(controls.proposal.textContent, "Test");
  assert.equal(controls.anotherProposal.textContent, "Ein Test");
  assert.equal(controls.original.textContent, "Testt");
  assert.ok(popupHtml.indexOf('id="original"') < popupHtml.indexOf('id="proposal"'));
  assert.ok(!actions().includes("relay"));
  assert.ok(!actions().includes("apply"));
  assert.ok(!actions().includes("open-browser"));
});

test("the session API key provides direct review without an account helper or relay", async () => {
  const {controls, events, actions, submit} = await openPopup({relay: false, openAIKey: "sk-proj-" + "x".repeat(60)});
  assert.equal(controls.provider.value, "openai");
  controls.mode.value = "rewrite";
  await submit();
  assert.equal(events.find(item => item.action === "openai").mode, "rewrite");
  assert.equal(controls.proposal.textContent, "Test");
  assert.ok(!actions().includes("open-browser"));
});

test("an optional editing instruction follows the text scope and is never sent with spelling-only requests", async () => {
  const {controls, actions, events, submit} = await openPopup({account: true});
  const instruction = controls["revision-instruction"];
  assert.equal(controls["revision-input"].hidden, false);
  instruction.value = "  Kürze den ersten Satz.\nÄndere die Anrede.  ";
  instruction.oninput();
  assert.ok(!actions().includes("native-revise"));
  await submit();
  let request = events.findLast(event => event.action === "native-revise").data;
  assert.equal(request.instruction, "Kürze den ersten Satz.\nÄndere die Anrede.");
  assert.equal(request.parts[0].text, "Testt");
  assert.equal(controls.original.textContent, "Testt");
  controls.mode.value = "spelling";
  controls.mode.onchange();
  assert.equal(controls["revision-input"].hidden, true);
  await submit();
  request = events.findLast(event => event.action === "native-revise").data;
  assert.equal(request.instruction, undefined);
});
