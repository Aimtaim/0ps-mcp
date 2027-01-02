# 0ps · Lokale Ausführung prüfen

[English](SECURITY.md) · **Deutsch**

Diese Hinweise gelten für den Geräteagenten `@0ps/mcp@0.4.76`. Der [Paketvergleich](README.de.md) beantwortet die Frage, ob die veröffentlichten Dateien mit dem lokalen Build übereinstimmen. Für die Bewertung der Zugriffsrechte ist zusätzlich wichtig, wie du dein Gerät einrichtest.

## Vor der ersten Freigabe

1. Lege einen leeren Testordner mit einer unkritischen Beispieldatei an. Belasse Schlüssel, vertrauliche Dokumente und Konfigurationsdateien ausserhalb dieses Ordners.
2. Wähle **Nur lesen** und kontrolliere bei der Kopplung Ordner, Gerät, Konto und die angeforderten Rechte. Behalte den Kopplungscode für dich.
3. Bitte den verbundenen Chat, ausschliesslich die Beispieldatei zu lesen. Prüfe die angezeigte Aktivität im Terminal. Trenne die Verbindung nach dem Test und entferne nicht mehr benötigte Freigaben im Konto.

## Vom Auftrag bis zur Antwort

- **Verbindung.** Der Agent verbindet sich ausgehend mit dem konfigurierten Gateway. Bei der Standardadresse nutzt er TLS. Zur Anmeldung am Gateway sendet er unter anderem eine Gerätekennung, das Gerätetoken, die Version und den Berechtigungsmodus. [Verbindungsaufbau](device-agent/src/ws.ts) · [Anmeldung und Antworten](device-agent/src/agent.ts)
- **Zugriff.** Freigaben am Gateway, lokale Regeln und der jeweilige Werkzeugtyp bestimmen zusammen, was zulässig ist. Für normale Dateioperationen prüft der Agent die tatsächlichen Pfade und behandelt bestimmte sensible Dateinamen gesondert. Ein Dateiname allein sagt wenig über den Inhalt aus. [Pfadprüfung](device-agent/src/guard.ts) · [Werkzeuge](device-agent/src/tools.ts)
- **Datenübertragung.** Antworten gehen über das Gateway an den anfragenden Client. Eine gelesene Datei kann daher mit ihrem Inhalt im KI-Chat ankommen. Die optionale Verschlüsselung des Verlaufs ist ein getrennter Vorgang. Ein späterer Widerruf kann bereits übermittelte Daten beim Empfänger belassen. [Verlaufsdaten](device-agent/src/verlauf-crypto.ts)
- **Lokale Browseransichten.** Die Projektverwaltung und die Supportansicht können zeitweise einen lokalen HTTP-Server auf `127.0.0.1` öffnen. Gib die lokalen Startlinks nicht weiter. [Projekte](device-agent/src/project-browser.ts) · [Support](device-agent/src/support-browser.ts)

## Was erlauben die Modi?

| Modus für das eigene Gerät | Verhalten bei vorhandener Freigabe |
| --- | --- |
| `read-only` | Leseanfragen sind möglich. Das Schreiben und die Shell sind gesperrt. |
| `ask` | Der Agent fragt vor Änderungen und Befehlen nach. Lesen ist ohne Einzelbestätigung möglich. |
| `custom` | Du legst die Entscheidung für Lesen, Schreiben und Shell getrennt fest. |
| `folder-bypass` | Freigegebene Aktionen können ohne Einzelbestätigung laufen. Die Ordnerprüfung gilt für die Dateiwerkzeuge. |
| `system-bypass` | Zusätzliche Systemfreigaben können Zugriffe ausserhalb der Ordner erlauben. Für bestimmte sensible Dateien gibt es ein weiteres Recht. |

**Das Gerät prüft jede Anfrage selbst.** Das Gateway schickt mit jeder Anfrage die Freigaben und den Modus mit, die es für das Gerät gespeichert hat. Der Agent prüft, ob diese Freigaben abdecken, wofür die Anfrage ist: Lesen, Ändern oder ein Befehl. Nennt eine Anfrage einen anderen Modus als den, in dem das Gerät läuft, gilt der strengere von beiden. Zugriffe ausserhalb der Ordner setzen `system-bypass` auf dem Gerät und in der Anfrage voraus.

**Shell-Zugriff ist weitreichend.** Ein freigegebener Befehl startet Prozesse mit den Rechten deines lokalen Benutzerkontos. Die Prüfung des Arbeitsordners und der Befehlseingabe bietet keine Isolation durch das Betriebssystem. Wenn du nur Dateien lesen möchtest, lasse die Shell deaktiviert. Auch lokale Hilfsprogramme wie Git oder PDF- und OCR-Werkzeuge können bei passenden Anfragen starten.

[Regeln](device-agent/src/permissions.ts) · [Befehlsausführung](device-agent/src/command-tree.ts) · [Prozessüberwachung](device-agent/src/command-watchdog.ts) · [Dokumente](device-agent/src/documents.ts)

## Lokale Änderungen und Updates

Ein gespeichertes Profil kann Anmeldedaten enthalten. Behandle es vertraulich. Autostart, die lokale CLI, optionale Terminalschriften und automatische Updates haben eigene Einstellungen. Ein bereits eingerichteter Hintergrunddienst kann weiterlaufen, wenn du ein anderes Terminalfenster schliesst.

Die [Updateprüfung](device-agent/src/update-release.ts) kontrolliert unter anderem Versionsnummer, npm-Signatur und Paketinhalt. Den Austausch der lokalen Kopie kannst du in [managed-updates.ts](device-agent/src/managed-updates.ts) nachvollziehen. Nach einem Update ist der Quellstand der neuen Version massgeblich.

## Kontakt

Melde Sicherheitsprobleme zunächst vertraulich an [support@0ps.ch](mailto:support@0ps.ch). Nenne die Agentenversion, das Betriebssystem, die erwartete Wirkung und das beobachtete Verhalten mit anonymisierten Beispieldaten. Sende keine vollständigen Profile, Zugangsdaten, Codes oder ungekürzten Protokolle.
