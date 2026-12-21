# Schreibhilfe-Dienst betreiben

Der Dienst nimmt nur strukturierte Korrekturanfragen für die drei Bearbeitungsarten entgegen und nutzt dafür das Modell GPT‑6 Luna über die OpenAI Responses API. Der OpenAI-Schlüssel bleibt als Secret im Hosting. Nutzer geben im Add-on je einen separaten, widerrufbaren Zugangscode ein. Der Zugangscode gewährt nur Zugriff auf die Korrekturfunktion und deren begrenztes Tageskontingent.

## Hosting

- Python 3.9 oder neuer und ein produktiver WSGI-Server mit persistentem, privat beschreibbarem Datenverzeichnis. Innerhalb des Repository-Ordners startet beispielsweise Gunicorn mit dem Befehl `gunicorn 'gateway.service:create_app_from_env()' --timeout 100`. Gunicorn ist separat im Hosting zu installieren.
- Ein HTTPS-Reverse-Proxy mit gültigem Zertifikat stellt `POST /v1/revise` öffentlich bereit. Er lässt `Authorization` und Thunderbird-Anfragen an den WSGI-Dienst durch. Das Backend bleibt hinter dem Proxy. Richte eine Eingangsgrenze von 48.000 Byte sowie Zeit- und Verbindungsgrenzen im Proxy ein und deaktiviere das Protokollieren von Anfrage- und Antwortinhalten einschließlich Authorization-Headern.
- Setze im Hosting `OPENAI_API_KEY` als Secret für ein OpenAI-API-Projekt mit aktivierter API-Abrechnung. Die Abrechnung erfolgt über dieses Projekt.
- Setze `SCHREIBHILFE_DB` auf die SQLite-Datei in einem persistenten Verzeichnis. Verwende für alle Worker dieselbe Datei auf demselben Server, damit die Limits gemeinsam gelten.
- Erzeuge je Nutzer einen Zugangscode mit `python3 -c 'import secrets; print("sh_" + secrets.token_urlsafe(32))'`. Trage die ausgegebenen Codes kommasepariert als Secret `SCHREIBHILFE_CODES` ein. Zum Widerrufen entfernst du den betreffenden Code und startest den WSGI-Dienst neu.
- Übergebe jedem Nutzer die tatsächliche, öffentlich erreichbare HTTPS-Adresse mit dem Pfad `/v1/revise` sowie seinen Zugangscode. Beide Angaben gehören in die Einstellungen der Schreibhilfe. Übermittle Zugangscodes getrennt von öffentlicher Projektdokumentation.

`SCHREIBHILFE_PER_CODE` begrenzt standardmäßig auf 20 Anfragen je Code und UTC-Tag. `SCHREIBHILFE_DAILY_TOTAL` begrenzt gemeinsam auf 200 Anfragen je UTC-Tag. Vor der Weitergabe an OpenAI verbraucht eine akzeptierte Anfrage eine Einheit, auch wenn der Dienst später einen Fehler meldet. Es gibt keine automatischen Wiederholungen. Die Anwendung speichert im SQLite-Kontingent ausschließlich den Tag, einen Hash des Zugangscodes und den Zähler. Host- und OpenAI-Protokollierung hängen von der jeweiligen Konfiguration ab.

Der Betreiber muss den Hosting-Dienst sowie seine Datenschutzinformationen für die eigenen Nutzer bereitstellen. API- und Hosting-Kosten trägt der Betreiber des jeweiligen Dienstes.
