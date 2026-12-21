// SPDX-License-Identifier: MPL-2.0
/* global ExtensionAPI, ChromeUtils, Cu */
Cu.importGlobalProperties(["URLSearchParams"]);
const {HttpServer} = ChromeUtils.importESModule("chrome://remote/content/server/httpd.sys.mjs");
const {setTimeout, clearTimeout} = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
const callbackPath = "/auth/callback";

function respond(request, response, status, message, html = false) {
  response.setStatusLine(request.httpVersion, status, status === 200 ? "OK" : "Not Found");
  response.setHeader("Content-Type", (html ? "text/html" : "text/plain") + "; charset=utf-8", false);
  response.setHeader("Cache-Control", "no-store", false);
  response.setHeader("Referrer-Policy", "no-referrer", false);
  response.setHeader("Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'", false);
  response.setHeader("X-Content-Type-Options", "nosniff", false);
  response.bodyOutputStream.write(message, message.length);
}

function returnPage(approved) {
  const heading = approved ? "Zur&uuml;ck zu Thunderbird" : "Anmeldung nicht abgeschlossen";
  const instruction = approved
    ? 'Sobald dort <strong>ChatGPT-Konto verbunden</strong> steht, klicke auf <strong>Zur&uuml;ck zum Entwurf</strong>.'
    : 'Im Tab <strong>ChatGPT-Konto</strong> kannst du die Meldung ansehen und die Anmeldung erneut starten.';
  return `<!doctype html>
<html lang="de">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${heading} | Schreibunterst&uuml;tzung mit ChatGPT</title>
  <style>
    :root { color-scheme: light dark; background: Canvas; color: CanvasText; font: 16px/1.6 system-ui, sans-serif; }
    main { max-width: 38rem; margin: clamp(2rem, 12vh, 7rem) auto; padding: 0 1.25rem; }
    h1 { font-size: clamp(1.7rem, 5vw, 2.4rem); line-height: 1.2; margin-bottom: 1rem; }
  </style>
</head>
<body>
  <main>
    <h1>${heading}</h1>
    <p>Wechsle zu <strong>Mozilla Thunderbird</strong> und &ouml;ffne den Tab <strong>ChatGPT-Konto</strong> des Add-ons <strong>Schreibunterst&uuml;tzung mit ChatGPT</strong>.</p>
    <p>${instruction}</p>
    <p>Du kannst diesen Browser-Tab schlie&szlig;en.</p>
  </main>
</body>
</html>`;
}

this.chatgptCallback = class extends ExtensionAPI {
  operation;

  start(state) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(state) || (this.operation && !this.operation.settled)) {
      throw new Error("Die ChatGPT-Anmeldung läuft bereits oder ist ungültig.");
    }

    const server = new HttpServer();
    const operation = {state, settled: false};
    operation.result = new Promise(resolve => {
      operation.finish = url => {
        if (operation.settled) return;
        operation.settled = true;
        clearTimeout(operation.timer);
        server.stop(() => {});
        resolve(url);
      };
    });

    server.registerPathHandler(callbackPath, (request, response) => {
      const query = request.queryString;
      const host = request.hasHeader("Host") ? request.getHeader("Host") : "";
      const parameters = new URLSearchParams(query.length <= 10_000 ? query : "");
      const states = parameters.getAll("state");
      if (operation.settled || request.method !== "GET" || host !== operation.host ||
          states.length !== 1 || states[0] !== state) {
        respond(request, response, 404, "Kein passender Anmeldevorgang.");
        return;
      }

      const approved = !parameters.has("error") && Boolean(parameters.get("code"));
      respond(request, response, 200, returnPage(approved), true);
      operation.finish("http://" + operation.host + callbackPath + "?" + query);
    });

    // Gecko binds start() to loopback. Its IPv4 mode accepts 127.0.0.1 as a secondary identity.
    server.start(-1);
    operation.host = "127.0.0.1:" + server.identity.primaryPort;
    operation.timer = setTimeout(() => operation.finish(null), 300_000);
    this.operation = operation;
    return "http://" + operation.host + callbackPath;
  }

  getAPI(context) {
    if (context.extension.id !== "schreibhilfe@raymundmedia.de") return {};
    return {chatgptCallback: {
      start: async state => this.start(state),
      wait: async state => this.operation?.state === state ? this.operation.result : null,
      close: async state => {
        if (this.operation?.state === state) this.close();
      }
    }};
  }

  close() {
    this.operation?.finish(null);
    this.operation = undefined;
  }

  onShutdown() {
    this.close();
  }
};
