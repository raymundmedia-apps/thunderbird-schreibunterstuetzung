# Schreibunterstützung mit ChatGPT

Open-Source-Add-on für Thunderbird 140 bis 162. Es korrigiert Rechtschreibung und Grammatik, verbessert die Lesbarkeit, formuliert eigene Texte um und erstellt E-Mail-Entwürfe aus einem Schreibauftrag.

[Projektseite und Downloads](https://apps.raymundmedia.de/ki-textunterstuetzung/)

## Texte in Thunderbird bearbeiten

1. Installiere die XPI-Datei über **Add-ons und Themes → Zahnrad → Add-on aus Datei installieren**.
2. Markiere deinen Text im Verfassen-Fenster und wähle per Rechtsklick **Mit KI überarbeiten …**. Über die Schaltfläche in Thunderbird kannst du auch den gesamten eigenen Nachrichtentext auswählen.
3. Wähle die Bearbeitungsart und starte die Prüfung. Bei mehreren Verbindungen kannst du auswählen, über welche Verbindung die Prüfung läuft.
4. Vergleiche das Original oben mit den Vorschlägen darunter. Erst wenn du einen Vorschlag übernimmst, ändert sich der Entwurf.

Alle Bearbeitungsarten prüfen Rechtschreibung, Grammatik und Zeichensetzung. Bei **Text verbessern** und **Text umformulieren** erstellt ChatGPT zwei Fassungen und liest sie in einer zweiten Anfrage Korrektur. Beide Anfragen nutzen dein Kontingent. Sind beide Fassungen gleich oder wiederholt eine nur das Original, wird nur die eigenständige Fassung angezeigt.

Mit **E-Mail entwerfen** kannst du ChatGPT kurz beschreiben, an wen du schreiben möchtest und was in der E-Mail stehen soll. Du siehst einen Betreffvorschlag und den vollständigen Text. **Als neuen Entwurf öffnen** setzt beides in eine neue Thunderbird-Nachricht ein. Die Empfängeradresse ergänzt du selbst und entscheidest anschließend über den Versand.

Das Kontextmenü erscheint bei einer Markierung im Nachrichtentext. Erkannte Zitate, Weiterleitungen und Signaturen bleiben auch bei einer gemischten Markierung unverändert. Enthält die Markierung ausschließlich geschützten Text, ist die Prüfung deaktiviert. Markiere bei manuell eingefügter Historie ohne erkennbare Zitatmarkierung gezielt deinen eigenen Text. Pro Prüfung sind bis zu 6.000 Zeichen in 100 Textabschnitten möglich.

Auch bei **Gesamte Nachricht** bleiben Thunderbird-Signaturen und als Signatur erkennbare Abschnitte außerhalb der Prüfung und Überarbeitung. Dazu zählen gekennzeichnete HTML-Signaturen und typische Grußformeln mit einem kurzen Signaturblock am Ende. Eine beliebige Fußzeile ohne solche Merkmale lässt sich nicht sicher vom übrigen Text unterscheiden.

Bei **Text verbessern** und **Text umformulieren** kannst du unter **Eigene Anweisung** mit bis zu 2.000 Zeichen beschreiben, was sich ändern soll. Du kannst einen Ton vorgeben oder gezielt eine Stelle im gewählten Textbereich ansprechen. Die Anweisung wird erst mit **Vorschläge erstellen** zusammen mit dem gewählten Text gesendet. Du siehst das Original und die Vorschläge vor der Übernahme. Ein eigener API-Dienst braucht dafür die aktuelle Version des mitgelieferten Gateways.

## Verbindung und Kosten

Die Schreibunterstützung mit ChatGPT hat keine Lizenzgebühr. Wähle unter **Verbindung verwalten** eine der folgenden Möglichkeiten.

- **Vorhandenes ChatGPT-Konto verbinden.** Dieser Weg erfordert ein kostenpflichtiges ChatGPT-Plus- oder Pro-Abo. Öffne **ChatGPT-Konto einrichten → Weiter mit ChatGPT im Browser** und bestätige bei OpenAI den Zugriff auf dein Kontingent. Das Add-on lädt nach einem Neustart oder Update den Zugang und die zuletzt gewählte Registrierung aus Thunderbirds Passwortverwaltung. Es verwendet einen gültigen Zugang weiter und erneuert ihn bei Bedarf. Eine Freigabe ist erneut nötig, wenn kein gespeicherter Zugang mehr vorhanden ist oder OpenAI ihn beendet hat.
- **OpenAI-API-Schlüssel hinterlegen.** Dieser Weg funktioniert ohne Zusatzsoftware und ohne eigenen Server. Der Schlüssel bleibt bis zum Beenden von Thunderbird im Arbeitsspeicher. OpenAI rechnet über das API-Projekt ab. [OpenAI-Abrechnung](https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform)
- **Eigenen HTTPS-API-Dienst verbinden.** Ein bereits eingerichteter Dienst lässt sich weiterverwenden. Der Betreiber trägt die Kosten für sein Hosting und sein API-Projekt. [Anleitung](gateway/README.md)

Thunderbird zeigt bei der Installation die Berechtigung **Vollständiger, uneingeschränkter Zugriff auf Thunderbird und deinen Computer** an. Das Add-on verwendet die zusätzlichen Schnittstellen für den lokalen Rückruf bei der Anmeldung und für den eigenen Kontoeintrag in Thunderbirds Passwortverwaltung. [Datenschutz](DATENSCHUTZ.md)

In den **Details** der Add-ons-Verwaltung zeigt Thunderbird den freiwilligen Button **Unterstützen**, sobald die Eintragsdaten von Thunderbird Add-ons geladen sind. Im Verfassen-Fenster findest du zusätzlich **Entwicklung über PayPal unterstützen**. Den Betrag legst du bei PayPal selbst fest.

## Build und Tests

Der Quellcode steht unter der [Mozilla Public License 2.0](LICENSE). Der reproduzierbare Build benötigt Python 3.9 oder neuer.

```sh
python3 build.py --source
node --test tests/*.test.js
python3 -B -m unittest discover -s tests -p test_gateway.py
```

Der Build erzeugt XPI und Quellcode-ZIP unter `dist/`. `tests/editor.html` enthält weitere Editor-Fälle. Für die automatisierten Tests werden keine echten Konten verwendet. [Datenschutz](DATENSCHUTZ.md) · [Hinweise für die Thunderbird-Add-on-Prüfung](ATN_Review_Notes.md)
