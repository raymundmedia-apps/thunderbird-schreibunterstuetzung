// SPDX-License-Identifier: MPL-2.0
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const {test} = require("node:test");
require("../addon/revision.js");
const source = fs.readFileSync(path.join(__dirname, "../addon/compose.js"), "utf8");

function composer() {
  const body = {innerHTML: "<p>Ein Testt.</p>"};
  let messageListener;
  const updates = [];
  const popupUrl = "moz-extension://satzlotse/popup.html";
  vm.runInNewContext(source, {
    Revision,
    document: {body, getSelection: () => ({rangeCount: 0})},
    browser: {runtime: {getURL: () => popupUrl, onMessage: {addListener: listener => { messageListener = listener; }}}},
    DraftEditor: {
      messageChanged: "Entwurf geändert",
      capture: () => ({html: body.innerHTML, parts: [{id: 0, line: 0, text: "Ein Testt."}], spacing: []}),
      isCurrent: snapshot => snapshot.html === body.innerHTML,
      apply: (original, updatesToApply) => {
        if (original.html !== body.innerHTML) throw new Error("Entwurf geändert");
        updates.push({original, updatesToApply});
        return 1;
      }
    }
  });
  const call = (action, options = {}, ticket = "first") =>
    messageListener({tool: "schreibhilfe", action, ticket, ...options}, {url: popupUrl});
  return {body, updates, call};
}

test("selected editor snapshot can be applied only by the popup that opened it", async () => {
  const {call, updates} = composer();
  assert.equal((await call("open")).selection, false);
  await call("read", {scope: "all", type: "new"});
  const suggestion = [{id: 0, text: "Ein Test."}];
  assert.equal((await call("apply", {suggestion}, "old")).error, "Entwurf geändert");
  assert.equal(updates.length, 0);
  assert.equal((await call("apply", {suggestion})).applied, 1);
  assert.equal(updates.length, 1);
});

test("changed drafts invalidate outstanding corrections", async () => {
  const {body, call, updates} = composer();
  await call("open");
  await call("read", {scope: "all", type: "new"});
  body.innerHTML = "<p>Neuer Entwurf.</p>";
  const old = await call("apply", {suggestion: [{id: 0, text: "Ein Test."}]});
  assert.equal(old.error, "Entwurf geändert");
  assert.equal(updates.length, 0);
});

test("apply requires an existing revision rather than reporting false success", async () => {
  const {call, updates} = composer();
  await call("open");
  const result = await call("apply", {suggestion: []});
  assert.equal(result.error, "Entwurf geändert");
  assert.equal(updates.length, 0);
});
