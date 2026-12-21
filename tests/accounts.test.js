// SPDX-License-Identifier: MPL-2.0
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {runInNewContext} = require("node:vm");
const {test} = require("node:test");

const script = readFileSync(join(__dirname, "../addon/accounts.js"), "utf8");
const html = readFileSync(join(__dirname, "../addon/accounts.html"), "utf8");

async function loadAccountPage(steps) {
  const actions = [];
  const controls = Object.fromEntries([...html.matchAll(/\bid="([^"]+)"/g)].map(([, id]) =>
    [id, {id, dataset: {}, replaceChildren() {}}]
  ));
  await runInNewContext(script, {
    browser: {
      runtime: {async sendMessage({action}) {
        actions.push(action);
        assert.ok(steps.length, "Unexpected account action");
        return steps.shift();
      }},
      permissions: {async request() {
        actions.push("permission");
        return true;
      }},
      tabs: {async get(id) {
        assert.equal(id, 42);
        return {type: "messageCompose", windowId: 7};
      }},
      windows: {async update(id, options) {
        assert.equal(id, 7);
        assert.equal(options.focused, true);
        actions.push("return");
      }}
    },
    document: {querySelectorAll: () => Object.values(controls)},
    location: {search: "?draft=42"},
    window: {addEventListener() {}},
    URLSearchParams, Option: function() {}, clearTimeout, setTimeout: () => 1
  });
  return {controls, actions, signIn: () => controls.signin.onsubmit({preventDefault() {}})};
}

test("an unavailable integrated callback never initiates browser sign-in", async () => {
  const notice = "Thunderbird hat die integrierte ChatGPT-Anmeldung nicht geladen.";
  const {controls, actions, signIn} = await loadAccountPage([{unavailable: true, notice}]);
  assert.equal(controls.login.hidden, true);
  assert.equal(controls.usage.hidden, true);
  await signIn();
  assert.equal(controls.status.textContent, notice);
  assert.deepEqual(actions, ["status"]);
});

test("an available integrated callback requires an explicit sign-in and offers a route back to the draft", async () => {
  const {controls, actions, signIn} = await loadAccountPage([{profiles: []}, {pending: true}]);
  assert.equal(controls.login.hidden, false);
  assert.deepEqual(actions, ["status"]);
  await signIn();
  assert.equal(controls.cancel.hidden, false);
  assert.match(controls.status.textContent, /wartet auf deine Freigabe/);
  assert.equal(controls["back-to-draft"].hidden, false);
  await controls["back-to-draft"].onclick();
  assert.deepEqual(actions, ["status", "sign-in", "return"]);
});
