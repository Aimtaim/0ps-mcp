# 0ps · Lokaler MCP-Agent

[English](README.md) · **Deutsch**

[![npm-Vergleich auf main](https://github.com/Aimtaim/0ps-mcp/actions/workflows/verify.yml/badge.svg?branch=main)](https://github.com/Aimtaim/0ps-mcp/actions/workflows/verify.yml?query=branch%3Amain)

Mit 0ps gibst du einem KI-Chat Zugriff auf ausgewählte Ordner deines Rechners. Hier kannst du den lokalen Agenten prüfen und mit dem veröffentlichten npm-Paket vergleichen, bevor du ein Gerät verbindest.

[Quellcode](device-agent/src/) · [Berechtigungen und Datenfluss](SECURITY.de.md) · [Bedienung](docs/CLI.de.md) · [@0ps/mcp 0.4.74 auf npm](https://www.npmjs.com/package/@0ps/mcp/v/0.4.74) · [Apache-2.0](LICENSE)

## 0ps im Terminal

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/media/0ps-terminal.png">
  <img src="docs/media/0ps-terminal.gif" width="100%" alt="Im Beispielprofil Studio sind Film und Intern freigegeben. Nach der Vorschau wird nur noch Film in der lokalen Freigabeliste gespeichert.">
</picture>

[**Erste Schritte** · MP4 · 25 s](docs/media/0ps-einstieg.mp4?raw=true) · [**Eine Freigabe entfernen** · MP4 · 41 s](docs/media/0ps-ordner.mp4?raw=true)

Das zweite Video zeigt den optionalen Befehl `0ps`. Mit `npx @0ps/mcp folders` öffnest du dasselbe Menü. Beende den Agenten vor dem Speichern. Wähle `2` und dann den Ordner `Intern`, um ihn aus der lokalen Freigabeliste zu entfernen. Mit `5` öffnest du die Vorschau und mit `j` speicherst du die Änderung. Sie gilt ab dem nächsten Start des Agenten. Beide Ordner und ihre Dateien bleiben auf dem Rechner.

Die Aufnahmen zeigen Version `0.4.68` mit fiktiven Daten. `npx @0ps/mcp folders list` zeigt die lokal gespeicherten Ordner. Die aktiven Rechte prüfst du bei bestehender Anmeldung mit `npx @0ps/mcp folders check`.

## Was läuft auf meinem Rechner?

Wenn du etwa um den Inhalt einer Datei bittest, empfängt der Agent den Auftrag vom Gateway. Er prüft die Freigabe und den Pfad, liest die Datei lokal und schickt das Ergebnis über das Gateway an den anfragenden Client. Im Modus `ask` kann ein erlaubter Lesezugriff ohne weitere Rückfrage erfolgen. Shell-Befehle benötigen eine eigene Freigabe und laufen mit den Rechten deines Benutzerkontos.

| Das möchtest du prüfen | Einstieg in den Code |
| --- | --- |
| Wie wird mein Rechner gekoppelt? | [Anmeldung](device-agent/src/login.ts) · [Kopplung](device-agent/src/pairing.ts) · [Verbindung](device-agent/src/ws.ts) |
| Wer entscheidet, ob ein Zugriff erlaubt ist? | [Modi und Rechte](device-agent/src/permissions.ts) · [Ordnergrenzen](device-agent/src/guard.ts) · [Bestätigung](device-agent/src/confirmation.ts) |
| Wo werden Aufträge ausgeführt und Antworten verschickt? | [Agent](device-agent/src/agent.ts) · [Werkzeuge](device-agent/src/tools.ts) · [Prozesse](device-agent/src/command-tree.ts) |
| Was wird dauerhaft installiert? | [Lokaler Befehl](device-agent/src/local-command.ts) · [Autostart](device-agent/src/service.ts) · [Updates](device-agent/src/update-release.ts) |

## Stimmt der Quellcode mit npm überein?

Nutze für die Prüfung einen frischen Checkout von Version 0.4.74. Für die Version aus den Videos findest du [Quellcode und Prüfskript unter dem Tag v0.4.68](https://github.com/Aimtaim/0ps-mcp/tree/v0.4.68).

Getestet wurde mit Node.js 22.19.0, npm 11.6.0 und Python 3. Ein 0ps-Konto ist dafür nicht erforderlich. Lies zuerst [package.json](device-agent/package.json), [package-lock.json](device-agent/package-lock.json) und [verify.py](verify.py).

Führe im Stammverzeichnis des Repositorys folgende Befehle aus.

```sh
npm ci --prefix device-agent --ignore-scripts --no-audit --no-fund
npm pack --ignore-scripts --registry=https://registry.npmjs.org/ @0ps/mcp@0.4.74
python3 verify.py 0ps-mcp-0.4.74.tgz
```

Unter Windows kannst du `npm.cmd` und `py -3` verwenden. Der Vergleich prüft die SHA-512-Prüfsumme des Archivs, kompiliert die Quellen in ein leeres temporäres Verzeichnis und vergleicht jede der 91 JavaScript-Dateien sowie `package.json`, `README.md` und `LICENSE` byteweise. Ein Unterschied beendet die Prüfung mit einem Fehler. Der Agent wird dabei nicht gestartet.

Die erwartete Prüfsumme kannst du unabhängig im Feld `dist.integrity` der [npm-Metadaten](https://registry.npmjs.org/@0ps%2Fmcp/0.4.74) nachsehen.

```text
sha512-wT9rYxKhddI8+sanWUKWYaQR+ubgk27PaaF83igmjJi6RAL81NE373NuSPKq9Fo7HOTKxuk0EMB2cgLzvs6VFA==
```

Die Übereinstimmung gilt für die Inhalte dieses einen npm-Pakets. Die Prüfung bewertet weder die separat installierten Abhängigkeiten noch das Verhalten des gehosteten Gateways. Sie ersetzt keine Sicherheitsprüfung. Neuere Versionen müssen getrennt verglichen werden.

**Du prüfst 0.4.70?** Die deutsche und die englische README dieses Tags zeigen die Prüfsumme der Vorgängerversion. Das [Prüfskript von v0.4.70](https://github.com/Aimtaim/0ps-mcp/blob/v0.4.70/verify.py) enthält die richtige Prüfsumme für diese Version.

## Tests ausführen

```sh
cd device-agent
npm run build
npm test
```

Die Tests erzeugen temporäre Dateien, starten lokale Prozesse und öffnen für einige Fälle lokale Verbindungen. Der Befehl `test:gateway` im originalen npm-Manifest benötigt zusätzlich die interne Serverumgebung. Er gehört nicht zu dieser Testsuite.

Der [GitHub-Workflow](.github/workflows/verify.yml) prüft Änderungen auf `main` und neue stabile Versions-Tags. Das Statussymbol zeigt das Ergebnis für `main`. Für eine bestimmte Version findest du den zugehörigen Commit in den [Prüfläufen](https://github.com/Aimtaim/0ps-mcp/actions/workflows/verify.yml). Für ältere Tags kannst du den lokalen Vergleich oben verwenden.

Der Workflow hat nur Lesezugriff auf das Repository. Er [durchsucht das Paket](release/privacy.py) nach typischen Mustern für persönliche E-Mail-Adressen, lokale Pfade und Zugangsdaten. Das öffentliche Protokoll nennt den fehlgeschlagenen Schritt. Testausgaben und Treffer bleiben ausgeblendet.

Du kannst auch den [npm-Versand lokal prüfen](release/README.md). Der Test vergleicht das Paket und die ausgehenden Metadaten mit einer Test-Registry auf deinem Rechner. Die öffentliche Registry ergänzt die Angaben zum Herausgeber separat.

## Umfang dieser Version

Die Quellen unter `device-agent/src` enthalten auch die eingebetteten Terminalgrafiken und Schriftdaten. Die Testdaten verwenden fiktive Namen. Das Gateway, die Weboberfläche, der Cloud-Betrieb und interne Entwicklungswerkzeuge liegen ausserhalb dieses Repositorys.

**Warum steht im Code noch LocalBridge?** Das ist der frühere Projektname. Unter anderem verwenden der ältere Befehlsalias, gespeicherte Profile, Autostart-Dienste und die Erkennung bestehender Installationen weiterhin diese Kennung. Beide Befehlsnamen im npm-Paket starten dieselbe Datei.

[Probleme vertraulich melden](SECURITY.de.md#kontakt) · [0ps-Anleitung](https://gateway.0ps.ch/anleitung)
