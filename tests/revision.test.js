// SPDX-License-Identifier: MPL-2.0
const assert = require("node:assert/strict");
const {test} = require("node:test");
require("../addon/revision.js");
require("../addon/editor.js");

const original = [{id: 0, line: 1, text: "Das ist ein Testt."}, {id: 1, line: 2, text: "Viele Grüße"}];
const corrected = [{id: 0, text: "Das ist ein Test."}, {id: 1, text: "Viele Grüße"}];
const endpoint = "https://schreibhilfe.example.test/v1/revise";
const code = "sh_" + "c".repeat(43);

test("smallest edit respects Unicode characters", () => {
  assert.deepEqual(DraftEditor.smallestEdit("😀 Testt.", "😀 Test."), {offset: 7, remove: 1, insert: ""});
  assert.deepEqual(DraftEditor.smallestEdit("😀 x", "😃 x"), {offset: 0, remove: 2, insert: "😃"});
});

test("proposal preserves numbered text boundaries and treats markup as literal", () => {
  assert.deepEqual(Revision.verifySuggestion(corrected, original), corrected);
  assert.deepEqual(Revision.verifySuggestion([{id: 0, text: "<b>Inhalt</b>"}], original.slice(0, 1)),
    [{id: 0, text: "<b>Inhalt</b>"}]);
  for (const invalid of [[], [corrected[1], corrected[0]], [{id: 0, text: "A\nB"}, corrected[1]],
    [{id: 0, text: ""}, corrected[1]], [{id: 0, text: "A\u2028B"}, corrected[1]]]) {
    assert.throws(() => Revision.verifySuggestion(invalid, original));
  }
});

test("service URL excludes credentials, redirects via query and insecure schemes", () => {
  assert.equal(Revision.serviceUrl(endpoint).href, endpoint);
  for (const value of ["http://localhost/v1/revise", "https://user:pass@example.test/v1/revise",
    endpoint + "?secret=1", endpoint + "#x", "https://example.test:444/v1/revise", "https://example.test/other"]) {
    assert.throws(() => Revision.serviceUrl(value));
  }
});

test("all modes send only chosen sections to the configured endpoint", async () => {
  for (const mode of ["spelling", "polish", "rewrite"]) {
    const calls = [];
    globalThis.fetch = async (url, options) => {
      calls.push({url, options});
      return Response.json({parts: corrected});
    };
    const signal = AbortSignal.timeout(1000);
    assert.deepEqual(await Revision.revise(original, {mode, endpoint, code, signal}), corrected);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, endpoint);
    const {options} = calls[0];
    assert.deepEqual(JSON.parse(options.body), {mode, parts: original});
    assert.equal(options.headers.Authorization, "Bearer " + code);
    assert.equal(options.redirect, "error");
    assert.equal(options.credentials, "omit");
  }
});

test("invalid settings never send a request and service quota errors are shown", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return Response.json({}, {status: 429});
  };
  await assert.rejects(Revision.revise(original, {mode: "rewrite", endpoint, code: "short", signal: AbortSignal.timeout(1000)}));
  assert.equal(Revision.isAccessCode("sk-proj-" + "x".repeat(50)), false);
  assert.equal(calls, 0);
  await assert.rejects(Revision.revise(original, {mode: "rewrite", endpoint, code, signal: AbortSignal.timeout(1000)}), /Tageslimit/);
  assert.equal(calls, 1);
});


test("direct OpenAI responses carry only the selected sections and validate returned IDs", async () => {
  const signal = AbortSignal.timeout(1000);
  const key = "sk-proj-" + "a".repeat(60);
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "https://api.openai.com/v1/responses");
    assert.equal(options.headers.Authorization, "Bearer " + key);
    assert.equal(options.redirect, "error");
    const payload = JSON.parse(options.body);
    assert.deepEqual(JSON.parse(payload.input), {parts: original});
    assert.equal(payload.store, false);
    assert.equal(payload.text.format.type, "json_schema");
    return Response.json({status: "completed", output: [{type: "message", content: [
      {type: "output_text", text: JSON.stringify({parts: corrected})}
    ]}]});
  };
  assert.deepEqual(await Revision.reviseOpenAI(original, {mode: "rewrite", key, signal}), corrected);
  globalThis.fetch = async () => Response.json({
    status: "completed", output: [{type: "message", content: [{type: "refusal", refusal: "Refused"}]}]
  });
  await assert.rejects(Revision.reviseOpenAI(original, {mode: "polish", key, signal}), /keinen vollständigen Vorschlag/);
});

test("the API routes send custom instructions separately and a relay must acknowledge support", async () => {
  const instruction = "Bitte die Einleitung kürzen.";
  const signal = AbortSignal.timeout(1000);
  const key = "sk-proj-" + "a".repeat(60);
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    assert.deepEqual(JSON.parse(body.input), {parts: original, anweisung: instruction});
    assert.match(body.instructions, /Feld anweisung/);
    return Response.json({status: "completed", output: [{type: "message", content: [
      {type: "output_text", text: JSON.stringify({parts: corrected})}
    ]}]});
  };
  assert.deepEqual(await Revision.reviseOpenAI(original, {mode: "polish", key, signal, instruction}), corrected);
  let supported = false;
  globalThis.fetch = async (url, options) => {
    assert.deepEqual(JSON.parse(options.body), {mode: "polish", parts: original, instruction});
    return Response.json({parts: corrected, instruction_applied: supported});
  };
  await assert.rejects(Revision.revise(original, {mode: "polish", endpoint, code, signal, instruction}), /nicht bestätigt/);
  supported = true;
  assert.deepEqual(await Revision.revise(original, {mode: "polish", endpoint, code, signal, instruction}), corrected);
  assert.throws(() => Revision.revisionInstruction("a".repeat(2001), "rewrite"), /2.000/);
  assert.throws(() => Revision.revisionInstruction(instruction, "spelling"), /Text verbessern/);
});
