// SPDX-License-Identifier: MPL-2.0
const results = [];

function equal(actual, expected) {
  if (actual !== expected) {
    throw new Error(JSON.stringify(actual) + " instead of " + JSON.stringify(expected));
  }
}

function rejects(operation, expected) {
  try {
    operation();
  } catch (error) {
    if (expected.test(error.message)) {
      return;
    }
    throw error;
  }
  throw new Error("Expected operation to fail");
}

function test(name, html, sample) {
  document.body.innerHTML = html;
  document.designMode = "on";
  try {
    sample();
    results.push("PASS " + name);
  } catch (error) {
    results.push("FAIL " + name + " " + error.message);
  } finally {
    document.getSelection().removeAllRanges();
    document.designMode = "off";
  }
}

function selection(start, from, end, to) {
  const range = document.createRange();
  range.setStart(start, from);
  range.setEnd(end, to);
  return range;
}

function source(snapshot) {
  return snapshot.parts.map(part => part.text).join("|");
}

function apply(snapshot, edits) {
  return DraftEditor.apply(snapshot, snapshot.parts.map(({id, text}) => ({id, text: edits[id] ?? text})));
}

test("selection in the middle of a text node", "<p>Ein gutes Testt heute.</p>", () => {
  const text = document.querySelector("p").firstChild;
  const snapshot = DraftEditor.capture(document.body, selection(text, 10, text, 15), "new");
  equal(source(snapshot), "Testt");
  equal(apply(snapshot, ["Test"]), 1);
  equal(document.body.textContent, "Ein gutes Test heute.");
});

test("HTML reply excludes quoted history and signature", "<p>Testt <b>Beispeil</b>.</p><div class='moz-cite-prefix'>Am Samstag schrieb A:</div><blockquote type='cite'><p>Historie &amp; Ü</p></blockquote><div class='moz-signature'>Signatur</div>", () => {
  const protectedBefore = [...document.querySelectorAll(".moz-cite-prefix,blockquote,.moz-signature")].map(node => node.outerHTML).join();
  const snapshot = DraftEditor.capture(document.body, null, "reply");
  equal(source(snapshot), "Testt|Beispeil|.");
  equal(apply(snapshot, ["Test", "Beispiel", "."]), 2);
  equal(document.querySelector("p").textContent, "Test Beispiel.");
  equal(document.querySelector("b").textContent, "Beispiel");
  equal([...document.querySelectorAll(".moz-cite-prefix,blockquote,.moz-signature")].map(node => node.outerHTML).join(), protectedBefore);
});

test("mixed selection edits only the selected own text on both sides of a quote", "<p>Mein Testt</p><blockquote type='cite'><b>Historie</b></blockquote><p>Beispeil heute</p>", () => {
  const a = document.querySelector("p").firstChild;
  const b = document.querySelector("p:last-child").firstChild;
  const quote = document.querySelector("blockquote");
  const snapshot = DraftEditor.capture(document.body, selection(a, 5, b, 8), "reply");
  equal(source(snapshot), "Testt|Beispeil");
  const quoteBefore = quote.outerHTML;
  equal(apply(snapshot, ["Test", "Beispiel"]), 2);
  equal(document.querySelector("p").textContent, "Mein Test");
  equal(document.querySelector("p:last-child").textContent, "Beispiel heute");
  equal(quote.isConnected, true);
  equal(quote.outerHTML, quoteBefore);
});

test("selecting only quoted content has no editable text", "<p>Eigener Text</p><blockquote type='cite'><p>Historie</p></blockquote>", () => {
  const text = document.querySelector("blockquote p").firstChild;
  rejects(() => DraftEditor.capture(document.body, selection(text, 0, text, 8), "reply"), /keinen bearbeitbaren eigenen Text/);
});

test("plain text reply retains bottom posting and citation tags", "<pre>On Saturday A wrote:\n&gt; Historie\n\nEigener Testt\n-- \nSignatur</pre>", () => {
  const old = document.body.textContent;
  const snapshot = DraftEditor.capture(document.body, null, "reply");
  equal(source(snapshot), "Eigener Testt");
  equal(apply(snapshot, ["Eigener Test"]), 1);
  equal(document.body.textContent, old.replace("Testt", "Test"));
});

test("selection spanning a plain text quote and signature clips only the chosen own words", "<pre>Mein Testt\n&gt; Historie\nBeispeil heute\n-- \nSignatur</pre>", () => {
  const text = document.querySelector("pre").firstChild;
  const snapshot = DraftEditor.capture(document.body, selection(text, 5, text, text.length), "reply");
  equal(source(snapshot), "Testt|Beispeil heute");
  const before = document.body.textContent;
  equal(apply(snapshot, ["Test", "Beispiel heute"]), 2);
  equal(document.body.textContent, before.replace("Testt", "Test").replace("Beispeil", "Beispiel"));
});

test("plain text forward protects all lines after its separator", "<div>Eigener Entwurf</div><div>-------- Weitergeleitete Nachricht --------</div><div>Von: Person</div><div>Früherer Text</div>", () => {
  equal(source(DraftEditor.capture(document.body, null, "forward")), "Eigener Entwurf");
  const mixed = document.createRange();
  mixed.selectNodeContents(document.body);
  equal(source(DraftEditor.capture(document.body, mixed, "forward")), "Eigener Entwurf");
});

test("full-message editing excludes a signature pasted from an HTML template", "<p>Textt</p><div class='email-signature'><a href='mailto:test@example.test'>Beispiel Name</a><br><b>Muster GmbH</b></div>", () => {
  const signature = document.querySelector(".email-signature");
  const before = signature.outerHTML;
  const snapshot = DraftEditor.capture(document.body, null, "new");
  equal(source(snapshot), "Textt");
  equal(apply(snapshot, ["Text"]), 1);
  equal(signature.outerHTML, before);
  equal(signature.isConnected, true);
});

test("full-message editing leaves a manually typed sign-off and contact lines intact", "<pre>Mein Testt\n\nMit freundlichen Grüßen\nBeispiel Name\nMuster GmbH\nTelefon 01234</pre>", () => {
  const before = document.body.textContent;
  const snapshot = DraftEditor.capture(document.body, null, "new");
  equal(source(snapshot), "Mein Testt");
  equal(apply(snapshot, ["Mein Test"]), 1);
  equal(document.body.textContent, before.replace("Testt", "Test"));
});

test("a phrase followed by a complete sentence is not treated as a signature block", "<div>Mit freundlichen Grüßen</div><div>Damit möchte ich meinen Brief abschließen.</div>", () => {
  equal(source(DraftEditor.capture(document.body, null, "new")), "Mit freundlichen Grüßen|Damit möchte ich meinen Brief abschließen.");
});

test("unwrapped forward headers protect following text", "<p>Eigener Entwurf</p><table class='moz-email-headers-table'><tr><td>From: A</td></tr></table><p>Früherer Text</p>", () => {
  equal(source(DraftEditor.capture(document.body, null, "forward")), "Eigener Entwurf");
});

test("changed draft invalidates a reviewed suggestion", "<p>Testt</p>", () => {
  const snapshot = DraftEditor.capture(document.body, null, "draft");
  document.querySelector("p").append("!");
  rejects(() => apply(snapshot, ["Test"]), /geändert/);
  equal(document.body.textContent, "Testt!");
});

test("HTML from a model inserts plain text", "<p>Testt</p>", () => {
  const snapshot = DraftEditor.capture(document.body, null, "new");
  equal(apply(snapshot, ["<b>Test</b>"]), 1);
  equal(document.querySelector("p").textContent, "<b>Test</b>");
  equal(document.querySelector("p b"), null);
});

test("unidentified history is rejected", "<p>Unklarer Ursprung</p>", () => {
  for (const type of ["reply", "forward"]) {
    rejects(() => DraftEditor.capture(document.body, null, type), /nicht sicher/);
  }
});

const summary = document.createElement("pre");
summary.id = "test-results";
summary.textContent = results.join("\n");
document.body.replaceChildren(summary);
