// SPDX-License-Identifier: MPL-2.0
const assert = require("node:assert/strict");
const {test} = require("node:test");
const {randomUUID} = require("node:crypto");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {runInNewContext} = require("node:vm");
require("../addon/revision.js");

test("OAuth URL uses the documented dynamic client and exact localhost redirect", async () => {
  const {transaction, authorizeUrl, parseCallback, resource} = await import("../addon/account-protocol.mjs");
  const flow = transaction("urn:uuid:" + randomUUID());
  flow.redirectUri = "http://127.0.0.1:49100/auth/callback";
  const request = new URL(await authorizeUrl(flow));
  assert.equal(request.origin, "https://auth.openai.com");
  assert.equal(request.searchParams.get("agent_name_hint"), "Schreibunterstützung mit ChatGPT");
  assert.equal(request.searchParams.get("client_id"), "dynamic_agent_client");
  assert.equal(request.searchParams.get("redirect_uri"), flow.redirectUri);
  assert.equal(request.searchParams.get("resource"), resource);
  assert.equal(request.searchParams.get("code_challenge_method"), "S256");
  assert.ok(request.searchParams.get("scope").includes("chatgpt.tokens.use.direct"));
  assert.equal(request.searchParams.has("code_verifier"), false);
  assert.equal(parseCallback(new URL(flow.redirectUri + "?state=wrong&code=x&client_id=oaiapp_123"), flow), null);
  const success = new URL(flow.redirectUri + "?state=" + flow.state + "&code=x&client_id=oaiapp_123");
  assert.equal(parseCallback(success, flow).clientId, "oaiapp_123");
  const unexpected = {...flow, profile: {clientId: "oaiapp_other"}};
  assert.throws(() => parseCallback(success, unexpected), /passenden/);
  assert.throws(() => parseCallback(new URL(flow.redirectUri + "?state=" + flow.state + "&error=access_denied"), flow), /freigegeben/);
});

test("profile storage keeps a stable host ID and independent registrations without tokens", async () => {
  const {accountStorage} = await import("../addon/account-background.mjs");
  let fields = {};
  const local = {
    get: async () => structuredClone(fields),
    set: async value => { fields = structuredClone(value); }
  };
  const storage = accountStorage(local);
  const host = (await storage.read()).hostId;
  assert.equal((await accountStorage(local).read()).hostId, host);
  await Promise.all([
    storage.update({clientId: "oaiapp_first", subject: "subject-1", email: "person@example.test"}),
    storage.update({clientId: "oaiapp_second", subject: "subject-2", email: "person@example.test"})
  ]);
  await storage.update({clientId: "oaiapp_first"});
  assert.equal((await storage.read()).profiles.length, 2);
  assert.equal((await storage.read()).profiles.find(p => p.clientId === "oaiapp_first").subject, "subject-1");
  await assert.rejects(storage.update({clientId: "oaiapp_first", subject: "wrong"}), /anderen/);
});

test("stream handles frame splits and rejects incomplete or failed replies", async () => {
  const {processStream} = await import("../addon/account-protocol.mjs");
  const events = [
    'data: {"type":"response.output_text.delta","delta":"Te',
    'st"}\r\n\r\ndata: {"type":"response.completed"}\r\n\r\n'
  ];
  const encoder = new TextEncoder();
  const stream = new ReadableStream({start(controller) {
    for (const event of events) controller.enqueue(encoder.encode(event));
    controller.close();
  }});
  assert.equal(await processStream(new Response(stream)), "Test");
  await assert.rejects(processStream(new Response('data: {"type":"response.output_text.delta","delta":"Test"}\n\n')), /kein vollständiger/);
  await assert.rejects(processStream(new Response('data: {"type":"response.incomplete"}\n\n')), /nicht abgeschlossen/);
});

async function harness({approved = true, sessionStorage, vault, replies = ["Ein Test."], refreshResponse} = {}) {
  const {accountService} = await import("../addon/account-service.mjs");
  const profiles = new Map();
  const calls = [];
  let inference = 0;
  let started;
  const options = {
    revision: Revision,
    sessionStorage,
    vault,
    storage: {
      read: async () => ({hostId: "urn:uuid:" + "6d2fbf79-f409-4b54-94b6-e611297599b4", profiles: [...profiles.values()]}),
      update: async profile => profiles.set(profile.clientId, {...profiles.get(profile.clientId), ...profile})
    },
    verify: async (jwt, clientId, nonce) => {
      assert.equal(jwt, "test-id");
      assert.match(nonce, /^[A-Za-z0-9_-]{43}$/);
      return {sub: clientId + "-subject", email: "person@example.test", email_verified: true};
    },
    startCallback: async (flow, handlers) => {
      started = handlers;
      flow.redirectUri = "http://127.0.0.1:49100/auth/callback";
      return {url: "https://auth.openai.com/api/accounts/authorize", close() {}};
    },
    fetcher: async (url, options) => {
      url = String(url);
      calls.push({url, options});
      if (url.endsWith("/token") && options.body.get("grant_type") === "refresh_token" && refreshResponse) {
        return refreshResponse();
      }
      if (url.endsWith("/token")) return Response.json({
        id_token: "test-id", access_token: "test-access", refresh_token: "test-refresh",
        token_type: "Bearer", expires_in: 3600,
        scope: approved ? "openid chatgpt.tokens.use.direct" : "openid"
      });
      if (url.endsWith("/models")) return Response.json({models: [
        {visibility: "hidden", slug: "hidden-model"}, {visibility: "list", slug: "test-model", display_name: "Test"}
      ]});
      if (url.endsWith("/responses")) {
        const body = JSON.parse(options.body);
        const prompt = body.input[0].content;
        const request = JSON.parse(prompt.slice(prompt.lastIndexOf("\n\n") + 2));
        const answer = replies[inference++] ?? replies.at(-1);
        const reply = request.teile === undefined ? {
          auftrag: request.auftrag, betreff: "Termin bestätigen", nachricht: "Guten Tag,\n\nbitte bestätigen Sie den Termin."
        } : Array.isArray(answer)
          ? {auftrag: request.auftrag, vorschlaege: answer.map(text => [{id: 0, text}])}
          : {auftrag: request.auftrag, teile: [{id: 0, text: answer}]};
        return new Response("data: " + JSON.stringify({type: "response.output_text.delta", delta: JSON.stringify(reply)}) +
          "\n\ndata: " + JSON.stringify({type: "response.completed"}) + "\n\n");
      }
      if (url.endsWith("openid-configuration")) return Response.json({
        issuer: "https://auth.openai.com", revocation_endpoint: "https://auth.openai.com/api/accounts/revoke"
      });
      if (url.endsWith("/revoke")) return new Response("");
      throw new Error("unexpected URL");
    }
  };
  const service = accountService(options);
  return {
    service, calls,
    restartBackground: () => accountService(options),
    complete: clientId => started.complete({clientId, code: "synthetic-code"}, AbortSignal.timeout(1000))
  };
}

test("approved user's session lists models and requests a correction without a developer API key", async () => {
  const {service, calls, complete} = await harness();
  await service.signIn();
  assert.equal((await service.status()).pending, true);
  await complete("oaiapp_test");
  const account = await service.status();
  assert.equal(account.selected, "oaiapp_test");
  assert.deepEqual(account.models.map(item => item.id), ["test-model"]);
  await assert.rejects(service.revise({
    accountId: "wrong", model: "test-model", parts: [{id: 0, line: 0, text: "Ein Testt."}], mode: "spelling"
  }, AbortSignal.timeout(1000)), /Konto hat sich geändert/);
  const answer = await service.revise({
    accountId: account.selected, model: "test-model", parts: [{id: 0, line: 0, text: "Ein Testt."}], mode: "spelling"
  }, AbortSignal.timeout(1000));
  assert.deepEqual(answer.suggestion, [{id: 0, text: "Ein Test."}]);
  const transaction = calls[0];
  assert.equal(transaction.options.body.get("client_id"), "oaiapp_test");
  assert.equal(transaction.options.body.has("client_secret"), false);
  const inference = calls.find(call => call.url.endsWith("/responses"));
  assert.equal(inference.options.headers.Authorization, "Bearer test-access");
  assert.equal(inference.options.redirect, "error");
  assert.equal(JSON.parse(inference.options.body).stream, true);
  assert.equal(JSON.parse(inference.options.body).store, false);
  const signedOut = await service.signOut(account.selected);
  assert.equal(signedOut.selected, undefined);
  assert.equal(signedOut.profiles[0].id, account.selected);
  assert.equal(calls.find(call => call.url.endsWith("/revoke")).options.body.get("token"), "test-refresh");
});

test("missing plan permission prevents model discovery and inference", async () => {
  const {service, calls, complete} = await harness({approved: false});
  await service.signIn();
  await assert.rejects(complete("oaiapp_test"), /kein ChatGPT-Kontingent/);
  assert.equal((await service.status()).selected, undefined);
  assert.deepEqual(calls.map(call => call.url.split("/").pop()), ["token"]);
});

test("improvement and rewrite correct remaining errors before returning a proposal", async () => {
  for (const mode of ["polish", "rewrite"]) {
    const {service, calls, complete} = await harness({
      replies: ["Ich habe die Unterlagen versendent.", "Ich habe die Unterlagen versendet."]
    });
    await service.signIn();
    await complete("oaiapp_test");
    const original = [{id: 0, line: 1, text: "Ich habe die unterlagen verschickt gehabt."}];
    const result = await service.revise({
      accountId: "oaiapp_test", model: "test-model", mode, parts: original
    }, AbortSignal.timeout(1000));
    const requests = calls.filter(call => call.url.endsWith("/responses"));
    assert.equal(requests.length, 2);
    const [first, second] = requests.map(call => JSON.parse(call.options.body).input[0].content);
    assert.match(first, /Rechtschreibung, Grammatik und Zeichensetzung/);
    assert.match(second, /Lies den überarbeiteten Vorschlag Korrektur/);
    const [firstJob, secondJob] = [first, second].map(prompt => JSON.parse(prompt.split("\n\n").at(-1)));
    assert.notEqual(firstJob.auftrag, secondJob.auftrag);
    assert.deepEqual(secondJob.teile, [{
      id: 0, line: 1, original: original[0].text, text: "Ich habe die Unterlagen versendent."
    }]);
    assert.deepEqual(result.suggestion, [{id: 0, text: "Ich habe die Unterlagen versendet."}]);
  }
});

test("the connected account survives background reload within one Thunderbird session", async () => {
  let state = {};
  const sessionStorage = {
    get: async () => structuredClone(state),
    set: async next => { state = structuredClone(next); }
  };
  const {service, complete, restartBackground} = await harness({sessionStorage});
  await service.signIn();
  await complete("oaiapp_test");
  const restarted = restartBackground();
  assert.equal((await restarted.status()).selected, "oaiapp_test");
  assert.equal((await restarted.status()).profiles[0].signedIn, true);
  await restarted.signOut("oaiapp_test");
  assert.equal((await restartBackground().status()).selected, undefined);
  assert.deepEqual(state.chatGPTSession.accounts, []);
});

test("the last selected account keeps its valid access across a full restart without refreshing", async () => {
  let protectedCredentials = "";
  const vault = {
    read: async () => protectedCredentials,
    save: async value => { protectedCredentials = value; }
  };
  const {service, calls, complete, restartBackground} = await harness({vault});
  await service.signIn();
  await complete("oaiapp_first");
  await service.signIn();
  await complete("oaiapp_second");
  await service.useProfile("oaiapp_first");
  assert.ok(protectedCredentials.includes("test-refresh"));
  assert.ok(protectedCredentials.includes("test-access"));
  calls.length = 0;
  const restarted = restartBackground();
  const restored = await restarted.status();
  assert.equal(restored.selected, "oaiapp_first");
  assert.deepEqual(restored.models.map(model => model.id), ["test-model"]);
  assert.deepEqual(calls.map(call => call.url.split("/").at(-1)), ["models"]);
  await restarted.signOut("oaiapp_first");
  await restarted.signOut("oaiapp_second");
  assert.equal(protectedCredentials, "");
  assert.equal((await restartBackground().status()).selected, undefined);
});

test("legacy password-manager entries renew once and preserve replacements across restarts", async () => {
  let protectedCredentials;
  const vault = {
    read: async () => protectedCredentials,
    save: async value => { protectedCredentials = value; }
  };
  let retry = false;
  const {service, calls, complete, restartBackground} = await harness({vault,
    refreshResponse: () => retry ? Response.json({
      access_token: "renewed-access", refresh_token: "renewed-refresh", token_type: "Bearer", expires_in: 3600,
      earliest_refresh_at: Math.floor(Date.now() / 1000) + 60
    }) : Response.json({error: "temporarily_unavailable"}, {status: 503})
  });
  await service.signIn();
  await complete("oaiapp_test");
  const legacy = JSON.parse(protectedCredentials);
  legacy.accounts = legacy.accounts.map(([id, {refresh, granted}]) => [id, {refresh, granted}]);
  protectedCredentials = JSON.stringify(legacy);
  const restarted = restartBackground();
  const temporarilyUnavailable = await restarted.status();
  assert.equal(temporarilyUnavailable.preferred, "oaiapp_test");
  assert.equal(temporarilyUnavailable.profiles[0].signedIn, true);
  assert.match(temporarilyUnavailable.notice, /später erneut/);
  retry = true;
  calls.length = 0;
  const statuses = await Promise.all([restarted.status(), restarted.status()]);
  assert.ok(statuses.every(status => status.selected === "oaiapp_test"));
  assert.equal(calls.filter(call => call.url.endsWith("/token")).length, 1);
  assert.equal(calls[0].options.body.get("refresh_token"), "test-refresh");
  assert.equal(calls[0].options.body.get("client_id"), "oaiapp_test");
  assert.ok(protectedCredentials.includes("renewed-refresh"));
  assert.ok(protectedCredentials.includes("renewed-access"));
  calls.length = 0;
  assert.equal((await restartBackground().status()).selected, "oaiapp_test");
  assert.deepEqual(calls.map(call => call.url.split("/").at(-1)), ["models"]);
});

test("an update migrates live session storage to the password manager without retaining the cache", async () => {
  let protectedCredentials = "";
  let cached = {};
  const sessionStorage = {
    get: async () => structuredClone(cached),
    set: async () => assert.fail("Tokens must not be cached by the new add-on"),
    remove: async key => { delete cached[key]; }
  };
  const vault = {read: async () => protectedCredentials, save: async value => { protectedCredentials = value; }};
  const {service, calls, complete, restartBackground} = await harness({vault, sessionStorage});
  await service.signIn();
  await complete("oaiapp_test");
  const saved = JSON.parse(protectedCredentials);
  cached = {chatGPTSession: saved};
  protectedCredentials = "";
  calls.length = 0;
  assert.equal((await restartBackground().status()).selected, "oaiapp_test");
  assert.equal(cached.chatGPTSession, undefined);
  assert.ok(protectedCredentials.includes("test-refresh"));
  assert.deepEqual(calls.map(call => call.url.split("/").at(-1)), ["models"]);
});

test("confirmed token revocation requires reauthorization and preserves the account registration", async () => {
  let protectedCredentials;
  const vault = {read: async () => protectedCredentials, save: async value => { protectedCredentials = value; }};
  const {service, complete, restartBackground} = await harness({vault,
    refreshResponse: () => Response.json({error: {code: "refresh_token_invalidated"}}, {status: 401})
  });
  await service.signIn();
  await complete("oaiapp_test");
  const expired = JSON.parse(protectedCredentials);
  expired.accounts[0][1].expiry = 0;
  protectedCredentials = JSON.stringify(expired);
  const result = await restartBackground().status();
  assert.equal(result.selected, undefined);
  assert.equal(result.profiles[0].id, "oaiapp_test");
  assert.equal(result.profiles[0].signedIn, false);
  assert.match(result.notice, /Melde dich erneut an/);
  assert.equal(protectedCredentials, "");
});

test("ChatGPT checks both independent revisions for language and proper names before showing them", async () => {
  const {service, calls, complete} = await harness({
    replies: [["Danke an beispielmarke.", "Vielen Dank an beispielmarke."],
      ["Danke an BeispielMarke.", "Vielen Dank an BeispielMarke."]]
  });
  await service.signIn();
  await complete("oaiapp_test");
  const result = await service.revise({
    accountId: "oaiapp_test", model: "test-model", mode: "polish", alternatives: true,
    instruction: "Formuliere den Dank in der Sie-Form.",
    parts: [{id: 0, line: 1, text: "Danke an BeispielMarke!"}]
  }, AbortSignal.timeout(1000));
  assert.deepEqual(result.suggestions, [
    [{id: 0, text: "Danke an BeispielMarke."}], [{id: 0, text: "Vielen Dank an BeispielMarke."}]
  ]);
  const requests = calls.filter(call => call.url.endsWith("/responses"));
  assert.equal(requests.length, 2);
  const prompt = JSON.parse(requests[1].options.body).input[0].content;
  for (const request of requests) {
    const text = JSON.parse(request.options.body).input[0].content;
    assert.equal(JSON.parse(text.split("\n\n").at(-1)).anweisung, "Formuliere den Dank in der Sie-Form.");
  }
  assert.match(prompt, /Eigennamen und Fakten/);
  assert.match(prompt, /beispielmarke/);
  assert.match(prompt, /BeispielMarke/);
});

test("draft generation sends only the brief to OpenAI and validates the subject and paragraphs", async () => {
  const {service, calls, complete} = await harness();
  await service.signIn();
  await complete("oaiapp_test");
  const draft = await service.draft({
    accountId: "oaiapp_test", model: "test-model", instruction: "Bitte um Bestätigung eines Termins."
  }, AbortSignal.timeout(1000));
  assert.deepEqual(draft, {draft: {
    subject: "Termin bestätigen", body: "Guten Tag,\n\nbitte bestätigen Sie den Termin."
  }});
  const request = JSON.parse(calls.find(call => call.url.endsWith("/responses")).options.body);
  assert.equal(request.store, false);
  const payload = JSON.parse(request.input[0].content.split("\n\n").at(-1));
  assert.equal(payload.anweisung, "Bitte um Bestätigung eines Termins.");
  assert.equal(payload.teile, undefined);
  assert.throws(() => Revision.verifyDraft({subject: "Termin\nBcc: other@invalid.test", body: "Hallo"}));
});

test("the background accepts its own account tab with a draft argument only", async () => {
  const {registerAccountMessages} = await import("../addon/account-background.mjs");
  let handler;
  const browser = {
    storage: {local: {get: async () => ({}), set: async () => {}}},
    chatgptCallback: {},
    chatgptVault: {read: async () => ""},
    runtime: {
      getURL: name => "moz-extension://test/" + name,
      onMessage: {addListener: listener => { handler = listener; }}
    }
  };
  registerAccountMessages(browser, Revision);
  const message = {tool: "chatgpt-account", action: "status"};
  assert.equal((await handler(message, {url: "moz-extension://test/accounts.html?draft=23"})).pending, false);
  assert.equal(handler(message, {url: "https://example.test/accounts.html?draft=23"}), undefined);
  assert.equal(handler({...message, action: "sign-in"}, {url: "moz-extension://test/popup.html"}), undefined);
  assert.equal(handler({...message, action: "revise"}, {url: "moz-extension://test/accounts.html?draft=23"}), undefined);
});

test("callback exchange waits for a verified local response and closes after success", async () => {
  const {beginCallback} = await import("../addon/account-background.mjs");
  const {transaction} = await import("../addon/account-protocol.mjs");
  const flow = transaction("urn:uuid:" + randomUUID());
  const uri = "http://127.0.0.1:49100/auth/callback";
  const events = [];
  let receive;
  let finish;
  const finished = new Promise(resolve => { finish = resolve; });
  const api = {
    start: async state => {
      assert.equal(state, flow.state);
      events.push("start");
      return uri;
    },
    wait: () => new Promise(resolve => { receive = resolve; }),
    close: async () => {
      events.push("close");
      finish();
    }
  };
  const listener = await beginCallback(api, flow, {
    complete: async result => { events.push(result.clientId); },
    failed: assert.fail
  });
  assert.equal(new URL(listener.url).searchParams.get("redirect_uri"), uri);
  assert.deepEqual(events, ["start"]);
  receive(uri + "?state=" + flow.state + "&client_id=oaiapp_test&code=sample");
  await finished;
  assert.deepEqual(events, ["start", "oaiapp_test", "close"]);
});

test("the loopback experiment rejects unrelated requests and closes on the first valid callback", async () => {
  let server;
  const globals = {
    URLSearchParams, Cu: {importGlobalProperties() {}}, ExtensionAPI: class {},
    ChromeUtils: {
      importESModule(uri) {
        return uri.includes("Timer") ? {setTimeout, clearTimeout} : {HttpServer: class {
          constructor() {
            server = this;
            this.identity = {primaryPort: 49100};
            this.stops = 0;
          }
          registerPathHandler(path, handler) {
            assert.equal(path, "/auth/callback");
            this.handler = handler;
          }
          start(port) { assert.equal(port, -1); }
          stop() { this.stops++; }
        }};
      }
    }
  };
  runInNewContext(readFileSync(join(__dirname, "../addon/chatgpt-callback.js"), "utf8"), globals);
  const experiment = new globals.chatgptCallback();
  const {chatgptCallback: api} = experiment.getAPI({extension: {id: "schreibhilfe@raymundmedia.de"}});
  assert.deepEqual(Object.keys(experiment.getAPI({extension: {id: "another@test.invalid"}})), []);
  const state = "a".repeat(43);
  const uri = await api.start(state);
  const wait = api.wait(state);
  assert.equal(uri, "http://127.0.0.1:49100/auth/callback");
  let document;
  const callback = (queryString, host = "127.0.0.1:49100") => {
    const request = {method: "GET", queryString, hasHeader: () => true, getHeader: () => host};
    let status;
    server.handler(request, {setStatusLine(_, code) { status = code; }, setHeader() {},
      bodyOutputStream: {write(contents) { document = contents; }}});
    return status;
  };
  const query = "state=" + state + "&code=sample";
  assert.equal(callback(query, "other.test"), 404);
  assert.equal(callback(query + "&state=another"), 404);
  assert.equal(server.stops, 0);
  assert.equal(callback(query), 200);
  assert.match(document, /Mozilla Thunderbird/);
  assert.match(document, /Schreibunterst&uuml;tzung mit ChatGPT/);
  assert.match(document, /ChatGPT-Konto verbunden/);
  assert.equal(await wait, uri + "?" + query);
  assert.equal(callback(query), 404);
  assert.equal(server.stops, 1);
  await api.close(state);
  await api.start(state);
  assert.equal(callback("state=" + state + "&error=access_denied"), 200);
  assert.match(document, /Anmeldung nicht abgeschlossen/);
  await api.close(state);
});

test("the OpenAI ID token enforces signature, issuer, recipient and nonce", async () => {
  const {verifyAccountToken} = await import("../addon/account-identity.mjs");
  const pair = await crypto.subtle.generateKey({
    name: "RSASSA-PKCS1-v1_5", modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256"
  }, true, ["sign", "verify"]);
  const jwk = {...await crypto.subtle.exportKey("jwk", pair.publicKey), alg: "RS256", kid: "test-key"};
  const client = "oaiapp_test";
  const nonce = "test-nonce";
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const claims = {iss: "https://auth.openai.com", aud: client, nonce, sub: "test-user", iat: now, exp: now + 60};
  const header = encode({alg: "RS256", kid: jwk.kid});
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey,
    Buffer.from(header + "." + encode(claims)));
  const signed = Buffer.from(signature).toString("base64url");
  const token = header + "." + encode(claims) + "." + signed;
  const fetcher = async url => {
    assert.equal(url, "https://auth.openai.com/.well-known/jwks.json");
    return Response.json({keys: [jwk]});
  };
  const verify = (jwt, recipient, expectedNonce) =>
    verifyAccountToken(jwt, recipient, expectedNonce, AbortSignal.timeout(1000), fetcher);
  assert.equal((await verify(token, client, nonce)).sub, "test-user");
  await assert.rejects(verify(token, "oaiapp_other", nonce), /Identität/);
  await assert.rejects(verify(token, client, "wrong-nonce"), /Identität/);
  const modified = header + "." + encode({...claims, sub: "other"}) + "." + signed;
  await assert.rejects(verify(modified, client, nonce), /Identität/);
});

