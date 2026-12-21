// SPDX-License-Identifier: MPL-2.0
(() => {
  if (globalThis.schreibhilfeAttached) {
    return;
  }
  globalThis.schreibhilfeAttached = true;

  let opening;
  let active;
  const popupUrl = browser.runtime.getURL("popup.html");

  function describe(snapshot) {
    return {parts: snapshot.parts, spacing: snapshot.spacing};
  }

  function read(scope, type) {
    if (document.body !== opening.body || document.body.innerHTML !== opening.html) {
      throw new Error(DraftEditor.messageChanged);
    }
    if (scope === "selection" && (!opening.range || opening.range.collapsed)) {
      throw new Error("Markiere zuerst einen Teil des eigenen E-Mail-Texts.");
    }
    return DraftEditor.capture(document.body, scope === "selection" ? opening.range : null, type);
  }

  browser.runtime.onMessage.addListener((message, sender) => {
    if (sender.url !== popupUrl || message?.tool !== "schreibhilfe") {
      return undefined;
    }
    try {
      if (message.action === "open") {
        const selection = document.getSelection();
        const range = selection?.rangeCount === 1 && !selection.isCollapsed &&
          document.body.contains(selection.getRangeAt(0).commonAncestorContainer)
          ? selection.getRangeAt(0).cloneRange() : null;
        opening = {ticket: message.ticket, range, body: document.body, html: document.body.innerHTML};
        active = undefined;
        return Promise.resolve({selection: Boolean(range)});
      }

      if (opening?.ticket !== message.ticket) {
        throw new Error(DraftEditor.messageChanged);
      }
      switch (message.action) {
        case "read":
          active = read(message.scope, message.type);
          return Promise.resolve(describe(active));
        case "apply": {
          const snapshot = active;
          if (!snapshot) {
            throw new Error(DraftEditor.messageChanged);
          }
          active = undefined;
          const applied = DraftEditor.apply(snapshot, message.suggestion);
          opening = undefined;
          return Promise.resolve({applied});
        }
        case "close":
          opening = undefined;
          active = undefined;
          return Promise.resolve({});
        default:
          return Promise.resolve({});
      }
    } catch (error) {
      return Promise.resolve({error: error.message});
    }
  });
})();
