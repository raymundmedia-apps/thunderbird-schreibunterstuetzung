# Datenschutz bei der Schreibunterstützung mit ChatGPT

Das Add-on verarbeitet einen Entwurf erst, wenn du es im Verfassen-Fenster öffnest. Mit **Vorschläge erstellen** sendest du den gewählten eigenen Text und die Bearbeitungsanweisung direkt an OpenAI oder deinen eingerichteten API-Dienst. Wenn du eine eigene Anweisung eingibst, wird sie mitgesendet. Betreff, Empfänger, Anhänge sowie erkannte Zitate, Weiterleitungen und Signaturen gehören nicht zur Anfrage. Die Auswahl, die eigene Anweisung und die Vorschläge bleiben bis zum Schließen des Fensters im Arbeitsspeicher. Thunderbird speichert einen übernommenen Vorschlag nach seinen Entwurfsregeln.

Bei **Text verbessern** und **Text umformulieren** über das ChatGPT-Konto prüft eine zweite Anfrage die beiden Vorschläge. OpenAI erhält dabei erneut den zulässigen Originaltext und zusätzlich die Vorschläge.

Bei **E-Mail entwerfen** sendet das Add-on den von dir eingegebenen Schreibauftrag an OpenAI. Die vorhandene E-Mail gehört nicht zu dieser Anfrage. **Als neuen Entwurf öffnen** erstellt eine neue Nachricht mit dem vorgeschlagenen Betreff und Text. Das Add-on setzt keine Empfängeradresse und versendet keine Nachrichten.

Das Add-on erzeugt keinen Eintrag im ChatGPT-Verlauf. Die Nutzung des ChatGPT-Kontingents kann im Konto unter **Nutzung** erscheinen. Die OpenAI-Anfragen verwenden `store: false`. Nach OpenAIs API-Dokumentation können Inhalte und Metadaten in Protokollen zur Missbrauchsüberwachung landen. Diese werden im Regelfall bis zu 30 Tage aufbewahrt. [OpenAI-Datenkontrollen](https://developers.openai.com/api/docs/guides/your-data) · [Nutzung des ChatGPT-Abos in anderen Apps](https://help.openai.com/articles/20001542)

## Verbindungen

- **ChatGPT-Konto.** Das Add-on öffnet die offizielle OpenAI-Anmeldung im Standardbrowser. Eine mitgelieferte Thunderbird-Schnittstelle nimmt die Rückmeldung über einen vorübergehenden HTTP-Listener an `127.0.0.1` entgegen. Der Listener endet nach Rückruf, Abbruch oder spätestens fünf Minuten. Die Host-ID und bestätigte Kontoregistrierungen liegen im lokalen Thunderbird-Profil. Die Passwortverwaltung von Thunderbird speichert den Erneuerungstoken, den kurzlebigen Zugriffstoken und die zuletzt gewählte Registrierung verschlüsselt. Damit kann das Add-on einen gültigen Zugang nach einem Neustart oder Update weiterverwenden. **Abmelden** entfernt den gespeicherten Zugang und versucht, den Token bei OpenAI zu widerrufen.
- **OpenAI-API.** Der gewählte Text geht direkt an OpenAI. Die Anfrage verwendet `store: false`. Der API-Schlüssel bleibt bis zum Beenden von Thunderbird oder bis zum Entfernen im Arbeitsspeicher der Erweiterung. [OpenAI-Datenkontrollen](https://developers.openai.com/api/docs/guides/your-data)
- **Eigener API-Dienst.** Die Erweiterung speichert die HTTPS-Adresse und den Zugangscode des eingerichteten Dienstes im Thunderbird-Profil. Der mitgelieferte Beispielserver bewahrt keine Entwürfe auf. Er speichert Datum, Hash des Zugangscodes und Anfragezahl für die Anfragelimits. Seine OpenAI-Anfragen verwenden `store: false`.

Die Schreibunterstützung mit ChatGPT protokolliert keine Entwurfsinhalte. Der freiwillige PayPal-Link öffnet den Standardbrowser mit Empfängeradresse, Währung und Projektname.

## Berechtigungen

- `compose` liest den ausgewählten eigenen Text und ermöglicht es, einen bestätigten Vorschlag einzusetzen.
- `menus` zeigt den Rechtsklick-Eintrag im Nachrichtentext an.
- `scripting` bindet das Add-on an den geöffneten Nachrichteneditor.
- `storage` speichert Verbindungseinstellungen und hält den API-Schlüssel für die laufende Sitzung im Arbeitsspeicher.
- Die HTTPS-Adressen von OpenAI sind im Add-on fest hinterlegt. Bei einem eigenen API-Dienst fragt Thunderbird nach einer Freigabe für dessen HTTPS-Adresse.
- Die mitgelieferten Experiment-APIs öffnen den lokalen Rückruf für die ChatGPT-Anmeldung und verwalten den zum Add-on gehörenden Eintrag in Thunderbirds Passwortverwaltung. Für Experiment-APIs zeigt Thunderbird beim Installieren die Berechtigung **Vollständiger, uneingeschränkter Zugriff auf Thunderbird und deinen Computer** an.
