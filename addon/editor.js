// SPDX-License-Identifier: MPL-2.0
(() => {
  const historicalSelector = [
    "blockquote", ".moz-cite-prefix", ".moz-forward-container", ".moz-email-headers-table",
    ".moz-quote-pre", ".gmail_quote", ".yahoo_quoted", "#divRplyFwdMsg", "#appendonsend"
  ].join(", ");
  const signatureSelector = ".moz-signature, .signature, .email-signature, [id='signature'], [data-signature], footer";
  const protectedSelector = historicalSelector +
    ", " + signatureSelector + ", [contenteditable='false'], script, style, [hidden]";
  const lineContainers = new Set([
    "ADDRESS", "ARTICLE", "ASIDE", "DD", "DIV", "DL", "DT", "FIGCAPTION", "FIGURE",
    "FOOTER", "H1", "H2", "H3", "H4", "H5", "H6", "HEADER", "HR", "LI", "MAIN",
    "OL", "P", "PRE", "SECTION", "TABLE", "TBODY", "TD", "TH", "TR", "UL"
  ]);
  const forwardMarker = /^(?:[-–—]{2,}\s*)?(?:forwarded message|original message|weitergeleitete nachricht|ursprüngliche nachricht|originalnachricht|message transféré|message d.origine|mensaje reenviado|mensaje original)(?:\s*[-–—]{2,}|\s*:|$)/iu;
  const attribution = /^(?:am\s+.+\s+schrieb(?:\s+.+)?|on\s+.+\s+wrote|le\s+.+\s+a écrit|el\s+.+\s+escribió)\s*:\s*$/iu;
  const headerLabel = /^(?:von|from|gesendet|sent|datum|date|an|to|cc|betreff|subject|absender)\s*:/iu;
  const closing = /^(?:mit freundlichen grüßen|freundliche grüße|beste grüße|viele grüße|liebe grüße|herzliche grüße|kind regards|best regards|regards|sincerely)[,!]?$/iu;
  const messageChanged = "Der Entwurf hat sich geändert. Öffne die Schreibunterstützung mit ChatGPT erneut und erstelle einen neuen Vorschlag.";

  function textLines(body) {
    const lines = [];
    let line = [];
    let lineNumber = 0;
    let hasHistory = false;
    const structuredQuote = hasStructuredQuote(body);

    function finishLine() {
      if (line.length) {
        lines.push(line);
        line = [];
      }
      lineNumber++;
    }

    function walk(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        let start = 0;
        for (const value of node.data.split(/(\r\n|\n|\r)/)) {
          if (/^[\r\n]/.test(value)) {
            finishLine();
          } else if (value) {
            line.push({node, start, end: start + value.length, value, line: lineNumber});
          }
          start += value.length;
        }
        return;
      }

      if (node.nodeType !== Node.ELEMENT_NODE) {
        return;
      }
      if (node.matches(protectedSelector)) {
        finishLine();
        hasHistory ||= node.matches(historicalSelector);

        // These Outlook markers may precede the forwarded text as a sibling.
        if (node.matches("#divRplyFwdMsg, #appendonsend, .moz-email-headers-table")) {
          lines.push(null);
        }
        return;
      }
      if (node.tagName === "BR") {
        finishLine();
        return;
      }
      const block = lineContainers.has(node.tagName);
      if (block && line.length) {
        finishLine();
      }
      for (const child of node.childNodes) {
        walk(child);
      }
      if (block && line.length) {
        finishLine();
      }
    }

    for (const child of body.childNodes) {
      walk(child);
    }
    finishLine();

    const visible = lines.map(fragments => fragments?.map(part => part.value).join("").trim() ?? "");
    const editable = [];
    let protectTail = false;
    for (let index = 0; index < lines.length; index++) {
      const current = visible[index];
      const isSignature = /^--[ \u00a0]*$/.test(current);
      const isForward = lines[index] === null || forwardMarker.test(current) ||
        (headerLabel.test(current) && visible.slice(index + 1, index + 5).filter(next => headerLabel.test(next)).length >= 2);
      const isAttribution = attribution.test(current);
      const isQuote = /^>/.test(current);
      hasHistory ||= isForward || isAttribution || isQuote;
      if (isAttribution && !structuredQuote && !visible[index + 1]?.startsWith(">")) {
        protectTail = true;
      }
      protectTail ||= isForward || isSignature;

      if (protectTail || isAttribution || isQuote) {
        continue;
      }
      editable.push(...lines[index]);
    }
    // A manually typed sign-off can lack Thunderbird's signature markup. Only
    // infer a signature at the end of the editable text, with short footer lines.
    const editableLines = new Set(editable.map(part => part.line));
    const signOff = lines.findLastIndex((fragments, index) => {
      if (!fragments || !closing.test(visible[index]) || !editableLines.has(fragments[0].line)) return false;
      const tail = lines.slice(index + 1).filter(parts => parts && editableLines.has(parts[0].line));
      return tail.length > 0 && tail.length <= 10 && tail.every((parts, n) => {
        const text = parts.map(part => part.value).join("").trim();
        return text.length <= 100 && (n !== 0 || !/[.!?]$/.test(text));
      });
    });
    return {editable: signOff < 0 ? editable : editable.filter(part => part.line < lines[signOff][0].line), hasHistory};
  }

  function hasStructuredQuote(body) {
    return Boolean(body.querySelector("blockquote, .moz-forward-container, .moz-quote-pre"));
  }

  function overlaps(first, second) {
    return first.compareBoundaryPoints(Range.END_TO_START, second) < 0 &&
      first.compareBoundaryPoints(Range.START_TO_END, second) > 0;
  }

  function clippedPart(part, selection) {
    let {start, end} = part;
    if (selection) {
      const range = document.createRange();
      range.setStart(part.node, start);
      range.setEnd(part.node, end);
      if (!overlaps(range, selection)) {
        return null;
      }
      if (selection.startContainer === part.node) {
        start = Math.max(start, selection.startOffset);
      }
      if (selection.endContainer === part.node) {
        end = Math.min(end, selection.endOffset);
      }
    }

    const raw = part.node.data.slice(start, end);
    const text = raw.trim();
    if (!text) {
      return null;
    }
    start += raw.length - raw.trimStart().length;
    return {
      node: part.node, start, end: start + text.length, text, line: part.line,
      prefix: raw.slice(0, raw.length - raw.trimStart().length),
      suffix: raw.slice(raw.trimEnd().length)
    };
  }

  function capture(body, selection, type) {
    if (type === "redirect") {
      throw new Error("Bei einer Umleitung ist der Originaltext geschützt.");
    }

    if (!["new", "draft", "reply", "forward"].includes(type)) {
      throw new Error("Thunderbird hat die Art des Entwurfs nicht erkannt.");
    }

    const {editable, hasHistory} = textLines(body);
    if ((type === "reply" || type === "forward") && !hasHistory) {
      throw new Error("In diesem Entwurf ist der eigene Text nicht sicher vom Original zu trennen.");
    }
    const anchors = editable.map(part => clippedPart(part, selection)).filter(Boolean);
    if (!anchors.length) {
      throw new Error(selection ? "Die Markierung enthält keinen bearbeitbaren eigenen Text." : "Der Entwurf enthält keinen bearbeitbaren Text.");
    }
    const parts = anchors.map(({text, line}, id) => ({id, line, text}));
    if (parts.length > Revision.maxParts ||
        parts.reduce((total, part) => total + part.text.length, 0) > Revision.maxCharacters) {
      throw new Error("Wähle einen kürzeren Text (höchstens 6.000 Zeichen in 100 Textabschnitten).");
    }
    return {
      body, html: body.innerHTML, anchors, parts,
      spacing: anchors.map(({prefix, suffix}) => ({prefix, suffix}))
    };
  }

  function smallestEdit(before, after) {
    const original = Array.from(before);
    const replacement = Array.from(after);
    let commonStart = 0;
    let commonEnd = 0;
    while (commonStart < original.length && original[commonStart] === replacement[commonStart]) {
      commonStart++;
    }
    while (commonEnd < original.length - commonStart && commonEnd < replacement.length - commonStart &&
           original[original.length - commonEnd - 1] === replacement[replacement.length - commonEnd - 1]) {
      commonEnd++;
    }
    return {
      offset: original.slice(0, commonStart).join("").length,
      remove: original.slice(commonStart, original.length - commonEnd).join("").length,
      insert: replacement.slice(commonStart, replacement.length - commonEnd).join("")
    };
  }

  function isCurrent(snapshot) {
    return document.body === snapshot.body && snapshot.body.innerHTML === snapshot.html &&
      snapshot.anchors.every(anchor => anchor.node.isConnected &&
        anchor.node.data.slice(anchor.start, anchor.end) === anchor.text);
  }

  function apply(snapshot, proposed) {
    const suggestions = Revision.verifySuggestion(proposed, snapshot.parts);
    if (!isCurrent(snapshot)) {
      throw new Error(messageChanged);
    }
    const selection = document.getSelection();
    const changes = suggestions.filter(({id, text}) => text !== snapshot.parts[id].text);
    let applied = 0;
    for (const {id, text} of changes.reverse()) {
      const anchor = snapshot.anchors[id];
      if (!anchor.node.isConnected || anchor.node.data.slice(anchor.start, anchor.end) !== anchor.text) {
        break;
      }
      const edit = smallestEdit(anchor.text, text);
      const range = document.createRange();
      range.setStart(anchor.node, anchor.start + edit.offset);
      range.setEnd(anchor.node, anchor.start + edit.offset + edit.remove);
      selection.removeAllRanges();
      selection.addRange(range);
      const changed = edit.insert ? document.execCommand("insertText", false, edit.insert) :
        document.execCommand("delete", false);
      if (!changed) {
        break;
      }
      applied++;
    }
    if (applied !== changes.length) {
      const details = applied ? " Ein Teil wurde übernommen. Prüfe den Entwurf und nutze bei Bedarf Rückgängig." : "";
      throw new Error("Thunderbird konnte den Vorschlag nicht vollständig übernehmen." + details);
    }
    return applied;
  }

  globalThis.DraftEditor = {capture, apply, isCurrent, smallestEdit, messageChanged};
})();
