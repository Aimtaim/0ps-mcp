# 0ps · Local MCP agent

**English** · [Deutsch](#deutsch)

Give an AI chat access to folders you select on your computer. The agent checks each request locally. Tool results travel through the 0ps gateway and may include file contents.

[CLI guide](https://github.com/Aimtaim/0ps-mcp/blob/main/docs/CLI.md) · [Terminal demo](https://github.com/Aimtaim/0ps-mcp#terminal-demo) · [Source and package verification](https://github.com/Aimtaim/0ps-mcp#verify-the-npm-package) · [Permissions and data flow](https://github.com/Aimtaim/0ps-mcp/blob/main/SECURITY.md)

## Connect a device

You need Node.js 20 or later, npm and a 0ps account. Start with a folder containing one harmless test file.

```sh
npx @0ps/mcp
```

On Windows, use `npx.cmd @0ps/mcp` in Command Prompt or PowerShell.

1. Choose **My devices**, check the folder path and select **Read only**.
2. Sign in to 0ps in your browser. Compare the complete pairing code and check the device, folders and permissions. Decline if anything differs. Keep the code and link private.
3. When the terminal shows **Online**, [connect your AI chat](https://gateway.0ps.ch/anleitung). Ask it to read your test file. Watch the terminal for the request and check the result.

Leave the terminal open during this session. **Ctrl+C** stops the foreground agent. Run the same command to reconnect.

## Review access

```sh
npx @0ps/mcp folders list
npx @0ps/mcp folders check
npx @0ps/mcp help
```

`folders list` shows saved folders offline. `folders check` compares the running connection and account grants after sign-in. Keep shell access off unless you need it. Shell commands run with your local user privileges.

For **Team devices**, **Projects** and **Support**, see the [CLI guide](https://github.com/Aimtaim/0ps-mcp/blob/main/docs/CLI.md). Windows Task Scheduler and older installations may still use the name `LocalBridge`.

To check a specific release, select the [GitHub tag](https://github.com/Aimtaim/0ps-mcp/tags) matching your installed version and follow its verification steps.

---

## Deutsch

[English](#connect-a-device) · **Deutsch**

Gib einem KI-Chat Zugriff auf ausgewählte Ordner deines Rechners. 0ps prüft jede Anfrage lokal. Die Ergebnisse können Dateiinhalte enthalten und werden über das 0ps-Gateway übertragen.

[Komplette Anleitung](https://github.com/Aimtaim/0ps-mcp/blob/main/docs/CLI.de.md) · [Terminal-Demo](https://github.com/Aimtaim/0ps-mcp/blob/main/README.de.md) · [Quellcode und Paketvergleich](https://github.com/Aimtaim/0ps-mcp) · [Berechtigungen und Datenfluss](https://github.com/Aimtaim/0ps-mcp/blob/main/SECURITY.de.md)

### Gerät verbinden

Du brauchst Node.js ab Version 20, npm und ein 0ps-Konto. Lege für den ersten Versuch einen Ordner mit einer unverfänglichen Testdatei an.

```sh
npx @0ps/mcp
```

Verwende unter Windows in CMD oder PowerShell `npx.cmd @0ps/mcp`.

1. Wähle **Eigene Geräte**, prüfe den Ordnerpfad und wähle **Nur lesen**.
2. Melde dich im Browser an. Vergleiche den vollständigen Kopplungscode und prüfe Gerät, Ordner und Rechte. Lehne bei Abweichungen ab. Behalte Code und Link für dich.
3. Sobald **Online** erscheint, [verbinde deinen KI-Chat](https://gateway.0ps.ch/anleitung). Bitte ihn, deine Testdatei zu lesen. Prüfe den Aufruf im Terminal und die Antwort im Chat.

Lass das Terminal während der Sitzung offen. **Strg+C** beendet den Agenten im Vordergrund. Derselbe Befehl verbindet ihn erneut.

### Freigaben prüfen

```sh
npx @0ps/mcp folders list
npx @0ps/mcp folders check
npx @0ps/mcp help
```

`folders list` zeigt die gespeicherten Ordner offline. `folders check` vergleicht nach der Anmeldung die aktive Verbindung mit den Freigaben im Konto. Erlaube Shell-Befehle nur bei Bedarf. Sie laufen mit den Rechten deines lokalen Benutzerkontos.

Die [deutsche Anleitung](https://github.com/Aimtaim/0ps-mcp/blob/main/docs/CLI.de.md) erklärt **Teamgeräte**, **Projekte**, **Support** und den Windows-Autostart. In der Aufgabenplanung und bei älteren Installationen kann weiterhin der Name `LocalBridge` stehen.

Zum Prüfen einer bestimmten Version öffnest du den passenden [GitHub-Tag](https://github.com/Aimtaim/0ps-mcp/tags) und folgst dort der Anleitung zum Paketvergleich.
