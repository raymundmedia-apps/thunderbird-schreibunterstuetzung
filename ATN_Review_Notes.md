# Reviewer notes · Schreibunterstützung mit ChatGPT 1.0

Version 1.0 includes the optional custom instruction introduced in Beta 0.7.9 for polishing or rewriting selected draft text. The instruction is sent to the configured provider only when creating suggestions and remains separate from the draft content. Recognized signatures and quotes are excluded before the request. The spellcheck and new-draft modes keep their own workflows.

The mail drafting action sends the typed brief. The user can preview the subject and body and open them in a separate Thunderbird compose window. The user adds recipients and sends the message manually. The add-on restores valid access tokens from its existing Thunderbird Login Manager record and excludes recognized signature blocks when editing the whole message. The manifest supports Thunderbird 140 through 162.

Version 0.7.4 added two reviewable alternatives with the original above them, clearer privacy disclosures, and restoration of the selected account. The Login Manager Experiment reads, writes, and removes only the add-on's dedicated entry. The current version stores access and refresh tokens in that protected entry. Sign-out removes the credential. The add-on asks ChatGPT to proofread both alternatives with the selected original as reference, including proper names where the spelling is identifiable.

Version 0.7.3 uses the display name Schreibunterstützung mit ChatGPT throughout the add-on. The add-on ID and permissions remain the same.

Version 0.7.1 updated the browser page that leads users back to Thunderbird after authorization. All editing modes request spelling, grammar, and punctuation corrections. Improvement and rewrite requests using a ChatGPT account include a second proofreading call with the original selected text and the generated draft.

Version 0.7.0 integrates the documented open-source ChatGPT account sign-in into the XPI. It removes Native Messaging and the separate account helper. The narrow Experiment API starts a short-lived IPv4 loopback callback on the user's explicit sign-in request and stops on callback, cancellation, timeout, or add-on shutdown.

This Manifest V3 MailExtension adds a compose action and a context-menu entry for selected text under **Mit KI überarbeiten …**. The menu is available in the compose body. Readable scripts are bundled locally. The Experiments require broad privileges at installation and implement the loopback callback and Login Manager access described above. The add-on does not request individual mailbox, clipboard, or send APIs. Build the XPI and matching source ZIP with `python3 build.py --source`.

No inference is triggered until the user chooses **Vorschlag erstellen**. The selected editable draft sections are sent to the configured connection. The response is previewed inside Thunderbird. The editor changes only after **Vorschlag übernehmen** and rejects changes if the draft has been edited since the request.

- **Direct OpenAI API**. The user supplies an API key in the settings tab. The key stays in the extension's session storage. The request goes directly to the OpenAI Responses API (`gpt-4.1-mini`, `store: false`).
- **Eligible ChatGPT account**. OpenAI's documented sign-in uses an HTTP loopback callback, state, PKCE, and an ID token verified with Web Crypto against OpenAI's configured JWKS URL. The extension stores validated registrations locally and keeps OAuth credentials in Thunderbird's Login Manager. Sign-in opens OpenAI in the default browser. Inference uses the signed-in user's authorized quota and displays the suggestion in Thunderbird.
- **Own API service**. Optional HTTPS relay chosen by the user. The origin permission is requested in its settings, only after the user enters the relay address. The example relay is shipped in source form and is not included in the XPI.

The voluntary **Entwicklung über PayPal unterstützen** link opens PayPal in the system browser when clicked. The link only contains the developer's recipient address, the currency, and the project name.

For testing, select text before and after a quotation in a synthetic draft. The preview and outgoing request contain only the selected own text. Applying the correction preserves the quotation and markup. A selection containing only the quotation disables the request button.

[Data handling and permissions](DATENSCHUTZ.md)
