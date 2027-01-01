# 0ps im Terminal

[English](CLI.md) · [Quellcode und Paketvergleich](../README.de.md) · [Berechtigungen und Datenfluss](../SECURITY.de.md)

[Gerät koppeln](#eigenes-gerät-koppeln) · [Autostart](#autostart-unter-windows) · [Ordner und Rechte](#eigene-ordner-und-rechte) · [Updates](#meine-geräte-aktualisieren) · [Support](#support-erhalten) · [KI-Chat](#ki-chat-einrichten)

Verbinde einen Rechner mit 0ps und gib einem KI-Chat gezielt Zugriff auf Ordner.
Du brauchst Node.js ab Version 20. Für **Meine Geräte** und **Teamgeräte** brauchst du ein 0ps-Konto. Als Support-Gast brauchst du keines.

```sh
npx @0ps/mcp
```

**Windows** · In CMD und PowerShell funktioniert `npx.cmd @0ps/mcp`. Verwende diese Schreibweise auch dann, wenn PowerShell das Skript `npx.ps1` blockiert. Die Ausführungsrichtlinie kann unverändert bleiben. Mit `npx.cmd @0ps/mcp --logo=demo` prüfst du die Darstellung mit Beispieldaten.

Beim ersten Start wählst du **Eigene Geräte** (Enter), **Teamgeräte**, **Support** oder **Projekte**. Für einen einzelnen Projektordner wähle **Projekte** im Menü oder öffne die [Projekteinrichtung](#eigene-ordner-und-teamprojekte-im-browser-einrichten) mit `npx @0ps/mcp projects`.

`npx @0ps/mcp help` zeigt die wichtigsten Befehle. Mit `npx @0ps/mcp help run` bekommst du Startbeispiele, mit `npx @0ps/mcp help all` die vollständige Referenz.

### Weshalb taucht LocalBridge auf?

0ps hiess in der Entwicklung LocalBridge. Bestehende Installationen verwenden den Namen weiterhin für einzelne Konfigurationspfade, die geplante Aufgabe unter Windows und die technische Erkennung des Agenten. Der ältere Befehlsalias startet dasselbe Programm wie `0ps`. Du musst deine Dateien und Dienste nicht umbenennen.

### Menü und Anzeige

Mit `npx @0ps/mcp menu` wählst du im Terminal **Eigene Geräte**, **Teams**, **Support**, **Verbindung** oder **Einstellungen**. Im Untermenü führt dich eine Zahl zum gewählten Ablauf. Enter oder 0 geht zurück. Nach einer kurzen Aktion wie dem Anpassen der Anzeige landest du wieder im zugehörigen Untermenü. Beim Start eines Agenten übernimmt das laufende Programm das Terminal. Das Menü verwendet das Standardprofil.

Mit `npx @0ps/mcp display` speicherst du die Ansicht für künftige Starts unter deinem Benutzerkonto. Zur Auswahl stehen Protokoll (kompakt, Details, aus), Rahmen (automatisch oder ASCII), Hintergrund (automatisch, dunkel, hell) und Logo (automatisch, kompakt, Textgrafik). Die Hintergrundwahl passt die Farben an dein Terminal an. Nach einer Änderung siehst du die Vorschau direkt mit Beispieldaten. Die Einstellungen liegen getrennt von der Kopplung und der Bildauswahl für einzelne Terminalprogramme. Die Automatik berücksichtigt diese Bildauswahl wieder. Startoptionen und Umgebungsvariablen haben Vorrang.

### Eigenes Gerät koppeln

Wähle im Terminal **Eigene Geräte**. Im Browser findest du den Rechner unter **Meine Geräte**.

1. **Ordner wählen.** Mit Enter übernimmst du den angezeigten Ordner. Falls kein Ordner vorgeschlagen wird, gib einen vorhandenen Pfad ein.
2. **Rechte prüfen.** Beim ersten Start ist `ask` voreingestellt. Lesen ist erlaubt, Änderungen und Befehle brauchen eine lokale Bestätigung. Für einen reinen Lesezugriff wähle `read-only`.
3. **Im eigenen Browser bestätigen.** Melde dich bei 0ps an, vergleiche den Code und prüfe Gerätename, Ordner und Rechte. Behalte Code und Link für dich. Bei Abweichungen lehne ab.

Zum Kopieren kannst du die einzelne Codezeile im Terminal markieren und «Kopieren» wählen. Der Vergleichscode für dein eigenes Gerät bleibt privat.

Sobald **Online** erscheint, kannst du das Gerät unter [Geräte](https://gateway.0ps.ch/geraete) prüfen.
Lass das Terminal offen. Strg+C trennt die Verbindung. Derselbe Startbefehl verbindet ein gekoppeltes Gerät erneut.

**Windows** · Falls PowerShell die Datei `npx.ps1` blockiert, nutze `npx.cmd @0ps/mcp`. Du kannst die Ausführungsrichtlinie unverändert lassen. [Hilfe zu Logo, Codes und Windows-Befehlen](#windows-und-macos).

### Hinter einem Proxy verbinden

Lässt dein Netz nur einen Proxy nach aussen, gib seine Adresse vor dem Start an. Der Agent liest `HTTPS_PROXY` und `NO_PROXY` so wie curl und npm.

```sh
HTTPS_PROXY=http://proxy.example:3128 npx @0ps/mcp
```

In der Windows PowerShell setzt du zuerst `$env:HTTPS_PROXY = "http://proxy.example:3128"`. Die Verbindung zum Gateway bleibt im Tunnel des Proxys verschlüsselt, und der Agent prüft weiterhin das Zertifikat des Gateways. Untersucht dein Netz den HTTPS-Verkehr, verweise zusätzlich mit `NODE_EXTRA_CA_CERTS` auf die Zertifikatsdatei deiner Organisation. Verlangt der Proxy eine Anmeldung, gehören Benutzername und Passwort in die Adresse. `npx @0ps/mcp check` zeigt, ob das Gateway über den Proxy erreicht wurde. SOCKS-Proxys und die automatische Proxy-Konfiguration (PAC) werden nicht unterstützt.

Der Autostart kennt die Variablen deines Terminals nicht. Lege die Variable deshalb für dein Benutzerkonto an: unter Windows als Benutzer-Umgebungsvariable, unter Linux in `~/.config/environment.d/proxy.conf` mit der Zeile `HTTPS_PROXY=http://proxy.example:3128`, unter macOS nach jedem Neustart mit `launchctl setenv HTTPS_PROXY http://proxy.example:3128`.

### Live-Protokoll

Nach der Verbindung zeigt der Rahmen die bisherige Verbindungsdauer und offene Anfragen. Im Kopf siehst du, wie viele Aufrufe gerade laufen oder auf einen freien Platz warten. Ein direkt gestarteter Befehl bleibt bis zu seinem tatsächlichen Abschluss aktiv, auch wenn der Chat schon eine Aufgaben-ID erhalten hat. Pro Zeile siehst du die lokale Startzeit, das Werkzeug und den Status. Ab 55 Spalten erscheint die Dauer der Anfrage.

| Startbefehl | Anzeige für diese Sitzung |
| --- | --- |
| `npx @0ps/mcp` | Kompakt mit bis zu fünf Einträgen, in niedrigen Fenstern drei |
| `npx @0ps/mcp --live details` | Bis zu acht Einträge, ab 65 Spalten mit Kategorie und ab 74 mit laufender Nummer |
| `npx @0ps/mcp --live off` | Ohne Live-Protokoll, mit allen Freigabefragen |

Die Option gilt auch bei `run` und `team`. Mit `--live compact` gilt die kompakte Ansicht auch bei einer anderen Voreinstellung. Der Zähler umfasst alle Aufrufe einschliesslich zusammengefasster Statusabfragen. Der Rahmen zählt erfolgreiche und abgelehnte Aufrufe. Auf kleinen Bildschirmen haben Fehler, Ablehnungen und Teilerfolge Vorrang. Bei sehr wenig Platz steht ! für Fehler, abg für abgelehnt und tlw für teilweise. Offene Aufrufe zählen zur Gesamtzahl.

Während einer Freigabe hat deine Eingabe Vorrang. Danach erscheint der aktuelle Stand. Nach einer Unterbrechung beginnt die Zählung von vorn. Noch laufende Aufträge behalten ihre Startzeit. Die Anzeige führt keine zusätzliche Protokolldatei. Argumente, Pfade und Inhalte bleiben ausserhalb des Rahmens. Die normale Freigabefrage zeigt weiterhin die Aktion, über die du entscheidest.

Mit `OPS_LIVE=0` blendest du das Protokoll aus. Mit `OPS_LIVE=ascii` nutzt der Rahmen einfache ASCII-Zeichen. Unter 39 Spalten oder 14 Zeilen wechselt die Ansicht zu kurzen Zeilen ohne Rahmen. Sie braucht mindestens 20 Spalten und 5 Zeilen. Bei umgeleiteter Ausgabe, im Hintergrunddienst sowie mit `OPS_PLAIN=1` oder `NO_COLOR` bleibt das Fenster aus. Mit `npx @0ps/mcp --logo-status` prüfst du die aktuelle Darstellung ohne Verbindung zum Gateway.

Ping zeigt die Laufzeit der letzten eindeutig zuordenbaren Antwort des Gateways. Die Messung nutzt bestehende Verbindungsprüfungen. Bei einer Wiederholung lässt sich die Antwort nicht sicher zuordnen, deshalb bleibt der letzte gültige Wert stehen. Sobald die Verbindung abbricht, verwirft 0ps den Messwert. Nach der Wiederverbindung zählt der Rahmen die neuen Aufrufe und noch laufende Aufgaben. Die Schlussübersicht zählt jeden Aufruf der gesamten Sitzung einmal.

Das Protokoll zeigt Änderungen am Zugriffsmodus und gemeldete Update-Schritte. «Update wartet auf Aufgaben» bedeutet, dass der Agent beschäftigt ist. Der Hinweis löst weder eine Installation noch eine Zustimmung aus.

### Zweites Terminal öffnen

Starte auf demselben Gerät mit demselben Benutzerkonto `npx @0ps/mcp watch`. Die Ansicht zeigt auch die Aktivität eines Agenten im Autostart. Beide müssen die Live-Ansicht unterstützen. Bei einem eigenen Profil gibst du dieselbe Datei mit `--config` an. Mit `watch --live details` erhältst du mehr Zeilen. Strg+C im zweiten Fenster schliesst nur die Ansicht. Wenn der Agent beendet oder ausgetauscht wird, öffne die Ansicht bei Bedarf erneut.

In CMD und PowerShell öffnest du die zweite Ansicht mit `npx.cmd @0ps/mcp watch`. Läuft noch ein Agent vor 0.4.68, lass laufende Aufgaben zuerst fertig werden. Die neue Ansicht ist verfügbar, sobald auch der Hauptagent mit einer unterstützten Version läuft.

Bei einem normalen zweiten Start kannst du das Live-Protokoll direkt öffnen. Enter überspringt die Frage. Der laufende Agent und seine Rechte bleiben unverändert.

Die Tasten gelten nur im zweiten Fenster. Der Verlauf umfasst bis zu 100 Einträge im Arbeitsspeicher. Der Agent fasst zeitlich nahe, gleichartige Statusabfragen mit demselben Ergebnis zusammen. Laufende Hintergrundbefehle bleiben beim Blättern verfügbar. Bei einer neuen Verbindung bleiben die letzten Ereignisse bis zum Ende des Agenten erhalten.

| Taste | Funktion in watch |
| --- | --- |
| Leertaste | Anzeige anhalten oder fortsetzen. Der Agent arbeitet weiter. |
| ↑ und ↓ | Um eine Zeile zurück oder vor. Beim Zurückblättern friert die Ansicht ein. |
| D | Kompaktansicht und Details wechseln |
| F | Fehler, Ablehnungen, Teilerfolge, Zeitüberschreitungen, belegte oder gestoppte Aufrufe filtern |
| / | Nach Werkzeugnamen suchen, etwa read_file. Enter übernimmt die Suche. |
| H | Tastaturhilfe ein- oder ausblenden |
| Esc oder Ende | Suche und Filter zurücksetzen und zur Liveansicht wechseln |
| Q oder Strg+C | Nur die Ansicht schliessen. Während der Suche ist Q ein Suchzeichen. |

Die Ansicht empfängt den aktuellen Stand über einen lokalen Socket bzw. eine Windows-Pipe. Sie stellt keine zweite Gateway-Verbindung her. Eine ausgeblendete Ansicht im Hauptfenster hindert dich nicht daran, `watch` bewusst zu starten. Du kannst dort keine Freigaben erteilen. Erfordert eine Aktion eine Bestätigung am Gerät, gelten weiterhin die Regeln des laufenden Agenten. Weitere Beispiele findest du mit `npx @0ps/mcp help live` und `npx @0ps/mcp help logo`.

## 0ps lokal einrichten

Beim ersten interaktiven Start deines eigenen Geräts oder bei der Anmeldung kannst du den Befehl `0ps` einrichten. In einem passenden lokalen GNOME Terminal fragt 0ps separat nach fehlenden Schriften für Logo, Codes und Meldungen. Enter überspringt die jeweilige Option. Die Auswahl gilt für dein Benutzerkonto. Das Menü lässt sich unabhängig von der Kopplung erneut öffnen.

```sh
npx @0ps/mcp setup
```

Mit deiner Zustimmung legt 0ps eine lokale Programmkopie im Unterordner `cli-app` neben der Standardkonfiguration ab. Der Starter liegt in `~/.local/bin/0ps`, auf Windows in `%USERPROFILE%\\.local\\bin\\0ps.cmd`. Falls dieser Ordner im PATH fehlt, zeigt 0ps die nötigen Schritte. Dein Shell-Profil und der Autostart bleiben unverändert. Bereits vorhandene fremde Befehle bleiben erhalten. Die frühere npx-Kurzform lässt sich nach Bestätigung ersetzen.

Mit Node.js ab Version 20 und dem Starter im PATH kannst du die CLI auch nach dem Leeren des npm-Caches verwenden. Für die Verbindung zum Gateway brauchst du weiterhin Internet.

```sh
0ps check
0ps folders
0ps --logo=demo
```

Auf deinen gekoppelten Geräten übernimmt die [Geräteaktualisierung](#meine-geräte-aktualisieren) auch die lokale CLI. Um nur die lokale CLI zu aktualisieren, beende nach Abschluss deiner Aufgaben den laufenden Agenten und nutze `npx @0ps/mcp@latest setup`. Eine neuere Version ersetzt die lokale Kopie nach Bestätigung und Signaturprüfung. Für die normale Benutzung gibt es keinen stillen Paketwechsel.

Mit `npx @0ps/mcp setup remove` entfernst du den lokalen Befehl. Die Programmdateien entfernt 0ps nur bei Übereinstimmung mit einer unabhängigen Kopie derselben Version. Kopplung, Schriften und Autostart bleiben erhalten. Für die Schriften gibt es separat `npx @0ps/mcp --logo-remove`.

### Autostart unter Windows

Mit `npx.cmd @0ps/mcp install` richtest du den Start bei der Anmeldung ein. 0ps verwendet dein aktuelles Windows-Konto mit eingeschränkten Rechten. In der Aufgabenplanung heisst die Aufgabe aus Kompatibilitätsgründen weiterhin `LocalBridge`.

Ein zweites `install` startet, aktiviert oder ersetzt eine vorhandene Aufgabe nicht. Meldet 0ps, dass die zugehörige CLI-Aufgabe deaktiviert ist, öffne die **Aufgabenplanung** und wähle **LocalBridge**. Prüfe Konto, Anmeldeauslöser und Programmpfad. Wähle **Aktivieren** nur, wenn alle Angaben zu deiner Installation passen und 0ps bei der nächsten Anmeldung starten soll.

Ist die Zuordnung unklar, lass die Aufgabe unverändert. Bei älteren Aufgaben kann etwa die Benutzerangabe im Auslöser fehlen. Bis zur Klärung kannst du 0ps mit `npx.cmd @0ps/mcp` im Terminal starten.

## Laufende Terminalaufträge stoppen

Als Eigentümer eines persönlichen Geräts öffnest du **Geräte → Gerät bearbeiten → Laufende Aufträge**. Prüfe Programm, Startzeit und Auftrags-ID. Wähle **Stoppen** und bestätige den ausgewählten Auftrag. Andere Aufträge laufen weiter. Die Freigaben bleiben unverändert.

Mit **Not-Aus** schränkst du das ganze Gerät auf «Nur lesen» ein und forderst den Abbruch aller vom Agenten verwalteten Terminalaufträge an. Von deinen eigenen Rechten bleibt höchstens ein bereits vorhandenes Ordner-Leserecht. Für neue Schreib- und Terminalaufträge musst du die Rechte wieder erteilen.

Prüfe die Rückmeldung des Geräts. Bei einer fehlenden Bestätigung können Befehle noch laufen. Aktualisiere die Liste oder prüfe den Rechner direkt. Bereits ausgeführte Änderungen bleiben bestehen. Unabhängig gestartete Dienste sind vom Abbruch nicht erfasst.

### Wenn die Verbindung ausfällt

Der Agent versucht automatisch, die Verbindung wiederherzustellen. Zehn Sekunden nach der Anmeldung oder der letzten Antwort prüft er die Verbindung. Bleibt die Antwort aus, fragt er nach drei Sekunden erneut nach. Nach weiteren drei Sekunden ohne Antwort beendet er die Sitzung. Der erste neue Verbindungsversuch folgt etwa eine Sekunde später. Ist das Gateway weiterhin unerreichbar, folgen weitere Versuche mit wachsendem Abstand.

Nach dem Wiederverbinden übernimmt der Agent die aktuellen Rechte. Offene Rückfragen im Terminal aus der alten Sitzung verfallen. Ein bereits gestarteter Befehl kann weiterlaufen. Fehlt dir seine Antwort, prüfe zuerst die laufenden Aufträge und das Ergebnis auf dem Gerät, bevor du den Befehl erneut erteilst.

### Wenn der Agent ausfällt

Bei jedem verwalteten Terminalauftrag startet der Agent einen eigenen lokalen Prozesswächter. Endet der Agent, fordert der Wächter den Abbruch des zugehörigen Befehls und seiner erfassten Unterprozesse an. Das gilt auch, wenn du den Agenten mit Strg+C beendest. Ein reiner Verbindungsabbruch zum Gateway lässt laufende Aufträge bis zu ihrem Zeitlimit weiterlaufen. Ein am Gateway bestätigter Not-Aus wird bei der nächsten Verbindung erneut zugestellt, solange er noch offen ist.

Vor dem Start legt der Agent neben seiner Konfiguration eine leere Markierungsdatei an. Sie enthält weder Befehlszeile noch Ausgabe. Scheitert das Anlegen, startet der Befehl nicht. Ein Absturz des Wächters selbst oder ein fehlender Nachweis über das Prozessende kann einen unbestätigten Eintrag zurücklassen. Prüfe dann den Rechner direkt. Nach einem Neustart beendet der Agent keine Prozesse anhand alter Prozessnummern.

## Welcher Befehl hilft weiter?

### Meine Geräte

| Ziel | Befehl |
|---|---|
| Eigenes Gerät koppeln oder starten | `npx @0ps/mcp` |
| Einen einzelnen Ordner für dein Konto verbinden | `npx @0ps/mcp projects` und **Meine Geräte** wählen |
| Geräte und zugehörige Ordner mit Online-Status und Agent-Version ansehen | `npx @0ps/mcp open devices` |
| Kopplung, laufenden Agenten und Autostart prüfen | `npx @0ps/mcp status` |
| Laufende Aktivität in einem zweiten Fenster sehen | `npx @0ps/mcp watch` |
| Gateway und Terminal-Anmeldung testen | `npx @0ps/mcp check` |
| Eigene Ordner und lokale Teamfreigabe anzeigen | `npx @0ps/mcp folders list` |
| Aktive Rechte des eigenen Profils und des Teams prüfen | `npx @0ps/mcp folders check` |
| Nur den aktuellen Ordner prüfen | `npx @0ps/mcp folders check .` |
| Ordner mit Berechtigungsvorschau verwalten | `npx @0ps/mcp folders` |
| Einrichtung ohne Ausgabe von E-Mail-Adresse, Token oder Pfaden prüfen | `npx @0ps/mcp doctor` |

### Teams

| Ziel | Befehl |
|---|---|
| Projekte, Mitglieder und Freigaben verwalten | `npx @0ps/mcp open team` |
| Im Browser einen Projektordner einrichten | `npx @0ps/mcp projects` und **Teamgeräte** wählen |
| Ablauf mit Beispieldaten ansehen | `npx @0ps/mcp projects demo` |
| Team-Modus am Gerät im Terminal einrichten | `npx @0ps/mcp team` |
| Hilfe zum Team-Modus anzeigen | `npx @0ps/mcp team --help` oder `npx @0ps/mcp help team` |

**Dateien aus dem Teamchat übernehmen** · Öffne die Dateivorschau und wähle **Im Projekt speichern**. Wähle ein Projekt mit aktiver Schreibfreigabe und einen Ordner aus. Bestätige die neue Datei am Teamgerät. Bestehende Dateien bleiben unverändert. Für Bilder, PDF und unterstützte Medien brauchst du Agent 0.4.70 oder neuer. Die Grenze liegt bei 1 MB pro Datei. Ordnerabfragen und Speichern zählen zum Werkzeugkontingent. Wenn du die Nachricht löschst, bleibt die Kopie im Projekt erhalten.

**Der Agent läuft schon?** Wenn bereits ein Team-Ordner eingerichtet ist, öffnet `npx @0ps/mcp@latest team` den Assistenten zu deinem Gerät. Der laufende Agent bleibt verbunden. Mit `npx @0ps/mcp open team` gelangst du zur allgemeinen Teamübersicht. Bei `npx @0ps/mcp projects` kann der Agent für **Meine Geräte** weiterlaufen. Warte vor dem Wechsel in den Team-Modus, bis alle Aufgaben abgeschlossen sind.

- Beim Start im Terminal beendest du den Agenten dort mit **Strg+C**.
- Unter Linux prüft 0ps, ob die Prozessnummer zu einem bekannten systemd-Benutzerdienst gehört. Bei einem Treffer zeigt 0ps den passenden Stoppbefehl an. Du entscheidest, ob du ihn ausführst.
- Falls die Zuordnung unklar ist, prüfe mit `npx @0ps/mcp status`, wie der Agent gestartet wurde.

Starte anschliessend `npx @0ps/mcp team` und lass das Terminal für Rückfragen offen. Mit `npx @0ps/mcp team off` beendest du die lokale Freigabe bei gestopptem Agenten. Das Gerät bleibt mit deinem Konto gekoppelt. Bevor du den Hintergrunddienst wieder startest, beende einen im Terminal laufenden Agenten mit **Strg+C**.

Für eine abweichende Konfiguration ergänze bei weiteren Aufrufen wieder dieselbe Option `--config`. In den Beispielen werden keine persönlichen Pfade, Anmeldecodes oder Zugriffsoptionen wiederholt.

## Während der Bestätigung

Beim Koppeln und bei der Anmeldung im Browser zeigt das farbige Terminal die verbleibende Zeit. Bei einem kurzen Verbindungsproblem versucht 0ps es bis zum Ablauf der Anfrage automatisch erneut. Lass das Terminal offen. Wenn der Code abläuft, starte den angezeigten Befehl erneut und vergleiche den neuen Code.

## Was prüft 0ps?

`npx @0ps/mcp status` zeigt die lokal gespeicherten Einstellungen und ob der Agent läuft. Ob das Gerät mit dem Gateway verbunden ist, siehst du unter **Meine Geräte** mit `npx @0ps/mcp open devices`.

`npx @0ps/mcp check` prüft die Erreichbarkeit des Gateways und eine vorhandene Terminal-Anmeldung. Ist diese abgelaufen, bleibt dein Gerät gekoppelt. Mit `npx @0ps/mcp login` meldest du dich bei Bedarf erneut an.

## Eigene Ordner und Rechte

Mit `npx @0ps/mcp folders` verwaltest du die Ordner eines gekoppelten Geräts im Terminal. `npx @0ps/mcp folders list` zeigt nur den gespeicherten Stand. Auch bei umgeleiteter Ein- oder Ausgabe bleibt die Ansicht schreibgeschützt. Die Liste enthält deine lokalen Pfade.

1. Wähle **6** zum Durchsuchen. Mit **↑** und **↓** bewegst du die Auswahl. **→** öffnet einen Unterordner, **←** führt zum übergeordneten Ordner. **Enter** übernimmt die Auswahl in den Entwurf. **Esc** kehrt ins Menü zurück. Mit **1** kannst du auch direkt einen Pfad eingeben, etwa auf einem anderen Laufwerk oder bei einer gekürzten Liste.
2. **2** entfernt einen Eintrag aus der Liste. Alle Dateien bleiben auf dem Gerät. Mit **U** nimmst du jeweils die letzte Änderung im Entwurf zurück.
3. Mit **3** wählst du einen bereits gespeicherten Ordner fürs Team. Für einen Wechsel beendest du zuerst mit **4** die lokale Teamfreigabe. Der Ordner bleibt in deiner eigenen Liste.
4. **5** zeigt die Änderungen und die lokalen Rechte für Lesen, Schreiben und Shell. Läuft der Agent, warte laufende Aufgaben ab und beende ihn mit **Strg+C** im ursprünglichen Terminal oder stoppe den Dienst. Mit **0** verwirfst du den Entwurf.
5. Bestätige das Speichern. Für eine neue Teamfreigabe gibst du ausdrücklich `TEAM` ein. Starte danach mit `npx @0ps/mcp@latest`. Die Ordnerliste darf auch leer bleiben.

### Wer hat jetzt Zugriff?

Starte den Agenten nach dem Speichern. Wähle im Menü **7** oder öffne ein zweites Terminal und verwende `npx @0ps/mcp folders check`. Mit `npx @0ps/mcp folders check "./Mein Projekt"` prüfst du einen einzelnen Ordner. Im Menü gilt die Prüfung immer dem gespeicherten Profil, auch wenn du gerade einen Entwurf bearbeitest.

Für diese Abfrage brauchst du eine gültige Terminal-Anmeldung des Geräteeigentümers. Melde dich bei Bedarf mit `npx @0ps/mcp login` an. Die CLI sendet die Geräte-ID und die Terminal-Anmeldung an das gespeicherte Gateway. Der eingegebene Pfad bleibt auf dem Gerät. `folders list` funktioniert ohne Internet und ohne Anmeldung.

Die Anzeige ist eine Momentaufnahme der Regeln für dein Gerät und dessen Team-Ordner. Sie vergleicht die aktive Verbindung, Agent-Version, den Modus und die lokal geladenen Einstellungen mit den Gateway-Rechten. Bei Teammitgliedern zeigt sie gekürzte Kennungen und die Laufzeit der gültigen Freigaben. Die Prüfung öffnet keine Dateien und testet keine Schreibvorgänge. Dateisystemrechte, einzelne geschützte Dateien, andere Geräteprofile, direkte Freigaben an weitere Konten und separate Projekte sind damit nicht geprüft. Eine Shell-Freigabe bezieht sich hier nur auf das Startverzeichnis.

**Ungeprüft** kann etwa bei einer unterbrochenen Verbindung, einem älteren Agenten oder einem abweichenden Profil erscheinen. Der Befehl gibt bei einer unvollständigen Prüfung den Exitcode 1 zurück. Exitcode 0 bedeutet, dass die Prüfung abgeschlossen ist. Auch ein gesperrter Zugriff kann ein bestätigtes Ergebnis sein.

**Für die lokalen Ordnergrenzen brauchst du Agent 0.4.49 oder neuer.** Ältere Dienste können entfernte Ordner wieder freigeben. Aktualisiere einen vorhandenen Autostart-Dienst, bevor du ihn wieder verwendest. Prüfe die laufende Version mit `npx @0ps/mcp open devices`.

**Meine Geräte** kennzeichnet Ordner ohne Teamfreigabe in diesem Geräteprofil. **Teamgeräte** kennzeichnet den ausgewählten Projektordner. **Im Team** kennzeichnet dessen Unterordner. **Enthält Team** markiert einen übergeordneten Ordner, dessen übriger Inhalt in diesem Profil ohne Teamfreigabe bleibt. Entfernst du einen Unterordner aus der Liste, kann er über den Elternordner weiter erreichbar sein.

Projekte aus `npx @0ps/mcp projects` haben eigene Freigaben. Prüfe sie separat in der lokalen Browseransicht. Änderungen mit `folders` betreffen nur das ausgewählte Geräteprofil.

Die Vorschau verwendet den lokal gespeicherten Modus und die zuletzt gespeicherten Rechte. Prüfe die Mitglieder und ihre Freigaben mit `npx @0ps/mcp open team`. Der Teamzugriff braucht denselben Ordner im Gateway. Jede zulässige Teamänderung an Dateien erfordert deine lokale Bestätigung. Im Teammodus bleibt Not-Aus deaktiviert. Als Eigentümer kannst du [dein Gerät aktualisieren](#meine-geräte-aktualisieren), ohne den Team-Ordner neu freizugeben.

Für Ordnerzugriffe gilt der gemeinsame Bereich der lokalen Ordner und der vom Gateway freigegebenen Pfade. Ein neuer lokaler Eintrag erweitert die Gateway-Rechte nicht. Fehlt dort eine Freigabe, bestätige den Ordner beim nächsten Koppeln. Systemweite Rechte können Zugriffe ausserhalb der Ordner erlauben. Bei Shell-Befehlen begrenzt die Liste nur das Startverzeichnis.

### Ordner beim Start angeben

**`--allow` ersetzt beim Start die gesamte Ordnerliste.** Gib jeden Ordner, den du behalten möchtest, im selben Aufruf an. Ersetze `./A` und `./B` durch deine eigenen Ordner.

```sh
npx @0ps/mcp connect --allow ./A --allow ./B
```

`--scope` schlägt Rechte beim Koppeln vor. Bei einem bereits gekoppelten Gerät prüfst du die Rechte mit `npx @0ps/mcp open devices`. Mit `npx @0ps/mcp mode read-only` speicherst du den Lesemodus für den nächsten Agentenstart. Ein bereits laufender Agent behält bis dahin seinen bisherigen Modus. Die Option `--permission` gehört zu Support-Sitzungen.

## 0ps im Browser öffnen

Mit `npx @0ps/mcp open` öffnest du dein Dashboard. Der Befehl koppelt kein Gerät und ändert keine Freigaben. Wenn du nur den Link brauchst, verwende zum Beispiel `npx @0ps/mcp open team --no-browser`. Ohne interaktives Terminal gibt 0ps ebenfalls nur die Adresse aus.

| Befehl nach `npx @0ps/mcp` | Einstieg |
|---|---|
| `open console` | [Mein Konto](https://console.0ps.ch/) |
| `open team` | [Teams](https://team.0ps.ch/) |
| `open devices` | [Gekoppelte Geräte prüfen und entfernen](https://gateway.0ps.ch/geraete) |
| `open sessions` | [Terminal-Sitzungen prüfen und widerrufen](https://gateway.0ps.ch/einstellungen/sitzungen) |
| `open login` | [Im Browser anmelden](https://login.0ps.ch/) |
| `open admin` | [Verwaltung für berechtigte Konten](https://admin.0ps.ch/) |

Die Einstiege führen zu `gateway.0ps.ch`. Bei einem eigenen Gateway öffnet 0ps die entsprechende Seite direkt dort. Für die Anmeldung im Terminal bleibt `npx @0ps/mcp login` zuständig. Die lokale Projekteinrichtung startest du mit `npx @0ps/mcp projects`.

Bei einer neuen Terminal-Anmeldung mit eingerichtetem Passkey oder Authenticator bestätigst du nach Google oder dem E-Mail-Code zusätzlich im Browser. Vergleiche zuerst die Nummer mit deinem eigenen Terminal. Über **Andere Methode** kannst du zu einer bereits eingerichteten Authenticator-App oder einem einmaligen Backup-Code wechseln. Wenn deine Version diesen Schritt noch nicht unterstützt, starte `npx @0ps/mcp@latest login`.

Starte eine neue Anmeldung direkt im Terminal. Für eine neue Kopplung muss die Fehlerausgabe am Terminal bleiben, damit Vergleichscodes und private Links nicht in Protokolldateien geschrieben werden. Mit `--no-browser` öffnest du den Link selbst. Bereits gekoppelte Geräte können weiterhin im Hintergrund laufen.

**Rechte vergleichen** · Die Website zeigt dir vor der Kopplung die gewählten Ordner, Rechte und den Modus. Bei einem Bypass bestätigst du den Zugriff ohne einzelne Rückfrage ausdrücklich. Fügst du im Browser Ordner oder Rechte hinzu, fragt das Terminal vor der lokalen Aktivierung nochmals nach. Ohne Zustimmung startet keine Verbindung. Ein bereits angelegter Eintrag lässt sich mit `npx @0ps/mcp open devices` prüfen und entfernen.

**Widerruf prüfen** · `logout` löscht die lokale Anmeldung und behält die Gerätekopplung. Wenn das Gateway den Widerruf nicht bestätigt, prüfe mit `npx @0ps/mcp open sessions`, ob die Sitzung noch aktiv ist. Nach `unpair` prüfst du die Kopplung mit `npx @0ps/mcp open devices`. Bei ausstehender Bestätigung melden beide Befehle den Exitcode 1. Die lokale Änderung kann dann bereits erfolgt sein.

## Meine Geräte aktualisieren

Der Update-Hinweis in `check` und `status` bezieht sich auf die gerade aufgerufene CLI. Der laufende Agent kann eine andere Version verwenden. Prüfe seine Version mit `npx @0ps/mcp open devices`.

Öffne als Eigentümer **Meine Geräte → Aktualisieren** und bestätige deine Identität im Dashboard. Der Agent muss online sein. Ist er frei, sendet 0ps die Anfrage sofort. Ist er beschäftigt, erscheint **Update eingereiht**. 0ps wartet bis zu fünf Minuten, ohne laufende Aufgaben zu unterbrechen. Du kannst die Seite verlassen und den Status über die Gerätezeile wieder öffnen.

Sobald die Anfrage am Gerät erscheint, bleiben je nach Einstellung bis zu 45 Sekunden zum Bestätigen. Nach einem Verbindungswechsel, einer Ablehnung oder einem abgelaufenen Auftrag ist eine neue Bestätigung erforderlich. Erst die neu gemeldete Version bestätigt den erfolgreichen Wechsel. Teammitglieder und Support-Gäste können über ihre Freigabe kein Geräteupdate anfordern.

**Fernupdates** · Läuft auf dem dauerhaft gekoppelten Gerät bereits Version 0.4.64 oder neuer, kannst du ein Update standardmässig im Konto freigeben, auch im Teammodus. Jede Freigabe gilt nur für das gewählte Gerät und die angezeigte Version. Gespeicherte Einstellungen gelten weiter. Unter **Updates** kannst du für jede Installation eine zusätzliche Bestätigung am Gerät verlangen. Um diese Vorgabe zu lockern, musst du einmal am Gerät zustimmen. Bei vorübergehenden Projektverbindungen stehen diese Einstellungen nicht zur Verfügung.

**Automatische Updates** sind standardmässig ausgeschaltet. Du kannst sie unter **Einstellungen** für jedes deiner dauerhaft gekoppelten Geräte separat einschalten und dort wieder ausschalten. Falls du eine Bestätigung am Gerät verlangst, musst du diese zuerst unter **Updates** ändern. Die bisherige Freigabe für einmalige Fernupdates aktiviert keine Hintergrundupdates.

Mit eingeschalteten automatischen Updates prüft der Agent nach einer Minute Leerlauf und danach etwa alle sechs Stunden, ob 0ps eine neue Version freigegeben hat. Er prüft das signierte Paket und verbindet sich nach der Installation neu. Laufende Aufgaben haben Vorrang. Nach einer Änderung des Berechtigungsmodus oder einer neuen Kopplung prüfst du die Einstellung erneut.

**Umstieg von älteren Versionen** · Für das erste Update gelten noch die Regeln des laufenden Agenten. Bestätige die Installation auch am Gerät, falls er danach fragt. Ab Version 0.4.60 entfällt diese Rückfrage, wenn du die Installation nach der Kontobestätigung schon am Gerät zugelassen hast.

**Im Teammodus** bietet die Geräteansicht das Browser-Update an, sobald der laufende Agent diese Funktion für den Eigentümer meldet. Ältere Teamagenten benötigen einmalig den manuellen Wechsel unten. Der Start von `npx @0ps/mcp@latest team` allein ersetzt keinen laufenden Agenten. Lass die Teamfreigabe bestehen. Prüfe nach dem Wechsel die Agentenversion unter **Meine Geräte** und die Freigaben mit `npx @0ps/mcp@latest folders check`. Für Geräte ohne Team-Modus ist das Browser-Update ab Agent 0.4.35 verfügbar.

Für ein manuelles Update auf deinem eigenen, bereits gekoppelten Gerät warte, bis alle Aufgaben abgeschlossen sind. Führe im selben Benutzerkonto diesen Befehl ohne weitere Optionen aus.

```sh
npx @0ps/mcp@latest update
```

Der Befehl behält die Kopplung und die bisherigen Rechte. Er aktualisiert auch vorhandene, von 0ps verwaltete Autostart- und CLI-Kopien.

**Windows mit laufendem Agenten** · Öffne ein zweites Terminal für den Update-Befehl. Wähle **1** für die Geräteansicht im Browser. Bestätige dort das Update und bei Rückfrage auch am Gerät. Für ältere Versionen oder wenn die Schaltfläche fehlt, wähle **2**. Bestätige die Prüfung des Pakets. Erst wenn «Paket geprüft» erscheint und alle Aufgaben abgeschlossen sind, drücke im **bisherigen** Agentenfenster Strg+C. Bei Autostart beendest du stattdessen die Aufgabe «LocalBridge» in der Aufgabenplanung. Das zweite Fenster wartet bis zu drei Minuten und verbindet sich dann automatisch. Strg+C im zweiten Fenster bricht das Warten ab. Bei einem geänderten Profil oder einem zwischenzeitlichen Neustart prüfst du den Status erneut.

**Linux mit laufendem Agenten** · Öffne für den Update-Befehl ein zweites Terminal. Bestätige dort die Paketprüfung, sobald 0ps den laufenden Agenten erkannt hat. Lass den Agenten im bisherigen Terminal weiterlaufen, bis «Paket geprüft» erscheint und alle Aufgaben beendet sind. Dann beendest du ihn dort mit Strg+C. Das zweite Terminal wartet bis zu drei Minuten und verbindet sich automatisch. Bei einem verwalteten Dienst folgst du den Hinweisen für diesen Dienst.

Auf anderen Systemen beendest du den alten Agenten vor dem manuellen Update regulär. Bei einem manuell gestarteten Agenten drückst du dazu im bisherigen Terminal Strg+C.

Ein zweiter normaler Start lässt den laufenden Agenten unverändert. Die angezeigte CLI-Version gehört zu diesem Aufruf. Die zuletzt gemeldete Agentenversion findest du im Dashboard unter **Meine Geräte**.

Unter **Meine Geräte** öffnet die Versionsnummer die Funktionsübersicht. «Zuletzt gemeldet» bezeichnet den letzten bekannten Stand. Bei fehlenden Angaben kannst du auf einem verbundenen Gerät mit Lesefreigabe die Diagnose starten. Falls eine dort bestätigte Funktion im KI-Chat fehlt, aktualisiere die Toolliste im Chat.

Beim Update über das Dashboard prüft 0ps Signatur und Paketinhalt der freigegebenen Version von `@0ps/mcp` aus der npm-Registry. Anschliessend verbindet sich der Agent neu. Ohne Autostart startest du das Gerät mit dem eingerichteten Befehl `0ps` oder mit `npx @0ps/mcp@latest`.

## Änderungen prüfen und rückgängig machen

Bei eigenen Geräten zeigt der Agent vor einer lokalen Freigabe eine kurze Vorschau für Schreiben, Bearbeiten, Kopieren, Verschieben und Löschen. Im Bypass-Modus bleibt die gewählte Freigaberegel bestehen. Hat sich die Datei seit der Prüfung geändert, bricht 0ps ab. Lies sie dann neu und prüfe die Änderung nochmals.

**Sicherungen sind standardmässig aus.** Wenn noch kein RAW-Passwort eingerichtet ist, setze es auf dem Gerät mit `npx @0ps/mcp raw-passwort` und starte den Agenten neu. Bewahre dein bisheriges Passwort auf. Ältere Sicherungen benötigen weiterhin das ursprüngliche Passwort.

1. Wähle unter **Geräte → Wiederherstellung** dein eigenes verbundenes Gerät. Aktiviere die Sicherungen und bestätige die Einstellung am Gerät. Vorgeschlagen sind 7 Tage und 100 MiB. Einstellbar sind 1 bis 90 Tage und 1 bis 1024 MiB.
2. Entschlüssle die Liste im Browser mit dem RAW-Passwort. Wähle eine einzelne Änderung oder die verfügbaren Sicherungen einer Aufgabe. Kontrolliere die Vorschau.
3. Fordere die Wiederherstellung an und bestätige deine Identität im Dashboard. Vergleiche den Prüfcode mit der Anzeige im Terminal oder im lokalen Dialog. Nur bei Übereinstimmung bestätigen. Ohne Bestätigung am Gerät bleibt der Dateistand erhalten.

Der Agent sichert reguläre Dateien in freigegebenen Ordnern bis 8 MiB je Datei. Ordner, geschützte Pfade, Terminalbefehle, Team- und Supportaktionen sind ausgenommen. Die Vorschau kann sich bei grossen, binären oder vertraulichen Inhalten auf Metadaten beschränken. Dateien, die erst durch die zurückgenommene Aktion entstanden sind, kommen in den Papierkorb. Eine Gruppe kann höchstens 64 Dateipfade und 64 MiB an alten und aktuellen Dateiinhalten umfassen.

Maximal 100 Sicherungen bleiben verschlüsselt auf dem Gerät. Das Dashboard erhält die Liste und Vorschau verschlüsselt. Der Agent prüft Alter und Speicherverbrauch beim Sichern, beim Zugriff und bei aktiver Verbindung etwa jede Stunde. Deaktivieren beendet neue Sicherungen. Vorhandene Einträge unterliegen weiter den eingestellten Grenzen. Bei einem Geräteverlust sind auch die lokalen Sicherungen verloren.

## Support erhalten

```sh
npx @0ps/mcp diagnose
```

Lass das Terminal im Hintergrund offen. Der lokale Assistent öffnet sich im Browser. Dort kannst du den Support-Code kopieren, die helfende Person prüfen und Anfragen beantworten. Der Verlauf zeigt die letzten Entscheidungen in diesem Tab. Auch `npx @0ps/mcp support` öffnet diesen Assistenten.

1. **Anliegen wählen.** Du kannst 0ps einrichten, einen langsamen Rechner oder Internetprobleme untersuchen oder Hilfe mit Dateien anfordern. Für die Diagnose musst du keinen Ordner teilen.
2. **Freigabe festlegen.** Wähle nur die nötigen Ordner ohne vertrauliche Inhalte. Standardmässig ist nur Lesen erlaubt. Mit „Lesen und bearbeiten“ darf die helfende Person dort auch Ordner anlegen sowie Textdateien erstellen und ändern. Löschen und Terminalbefehle sind ausgeschlossen.
3. **Dauer und Bestätigung wählen.** Bei „Vor jeder Aktion“ kannst du 15, 30, 60 oder 120 Minuten wählen oder die Sitzung bis zum Beenden offen lassen. Jede Anfrage braucht innerhalb von 30 Sekunden dein Ja. Bei „Nur beim Start der Sitzung“ darf der Support die gewählten Aktionen nach deiner Freigabe bis zu 60 Minuten lang ohne weitere Rückfrage ausführen.
4. **Auswahl prüfen und Code erzeugen.** Gib den Einmalcode nur an die Person weiter, die du selbst kontaktiert hast. Sie meldet sich bei [Support](https://gateway.0ps.ch/support) an und gibt den Code ein. Vergleiche ihre E-Mail-Adresse und erlaube die Sitzung nur, wenn die Adresse stimmt. Der Code gilt fünf Minuten.
5. **Support beenden.** Nutze „Support beenden“ oder drücke Strg+C im Terminal. Ein Verbindungsabbruch beendet die Freigabe ebenfalls. Den Browser-Tab zu schliessen reicht dafür nicht aus. Bereits geteilte Daten können bei der helfenden Person oder ihrer KI verbleiben. Die Kopplung mit deinem Konto bleibt unverändert.

Ohne Browser startest du die Diagnose mit `npx @0ps/mcp diagnose --no-browser` oder die Dateifreigabe mit `npx @0ps/mcp support --no-browser`.

## Eigene Ordner und Teamprojekte im Browser einrichten

Starte auf dem Computer mit dem Ordner und einer grafischen Oberfläche. Du brauchst dafür keine Gerätekopplung. Lass das Terminal und die lokale Seite offen.

- **Mit Teamvorauswahl** öffnest du in 0ps **Teams → dein Team → Teamgeräte**. Führe den dort angezeigten Befehl aus. Die Option `--team` mit der Team-ID wählt das Team vor. Die Vorauswahl allein gewährt niemandem Zugriff.
- **Ohne Vorauswahl** verwendest du `npx @0ps/mcp projects`. Unter Windows funktioniert in PowerShell und CMD `npx.cmd @0ps/mcp projects`.

1. Melde dich bei Bedarf im Terminal mit Google oder E-Mail-Code an. **Ohne Konto** kannst du Ordner in einer getrennten lokalen Liste vorbereiten. Diese Liste wird später nicht automatisch übertragen.
2. Wähle den Ordner und gib einen Namen ein. Ohne Vorauswahl entscheidest du dich für **Meine Geräte** oder **Teamgeräte**. Hast du den Befehl aus **Teamgeräte** verwendet, prüfe das vorausgewählte Team. Fehlt es, kontrolliere die Anmeldung und wähle **Teams neu laden**.
3. Lege Rechte und Dauer fest. Prüfe unter **Auswahl prüfen** die Angaben und wähle **Lokal speichern**. Damit ist noch kein Zugriff aktiv.
4. Wähle **Mit Konto verbinden** und prüfe den Ordner im Terminal. Bestätige im Terminal mit **j** und **Enter**. Im Browser siehst du die verbleibende Zeit. Nach 60 Sekunden kannst du **Mit Konto verbinden** erneut wählen. Name und Ordnerpfad werden ans Konto übermittelt.
5. Bei einem neuen Teamprojekt öffne **Teamzuordnung im Konto prüfen**. Bestätige **Projekt hinzufügen** im richtigen Konto. Kehre zum lokalen Tab zurück. Die Ansicht prüft die Zuordnung. Bei Bedarf wählst du **Mit Konto abgleichen**.

Ordner ohne Teamfreigabe findest du unter **Meine Geräte**. Nur bei Teams gibt es den Bereich **Projekte**. Der Team-Modus eines Geräts gibt andere Ordner nicht automatisch frei.

**Vom eigenen Ordner zum Teamprojekt** · Öffne in der lokalen **Ordnerliste** den Ordner über **Ansehen → Für ein Team einrichten**. Wähle bei einer aktiven Verbindung **Ordnerverbindung trennen**. Die Ordnerauswahl bleibt erhalten. Lege die Teamrechte neu fest und bestätige im Terminal und im Konto wie oben beschrieben. Bis zur Bestätigung im Konto kannst du den Wechsel über **Änderung verwerfen** rückgängig machen. Eine zuvor getrennte Ordnerverbindung startest du bei Bedarf erneut.

Unter **Schritte** siehst du, was während der Sitzung passiert ist. **Verbindung trennen** beendet den Zugriff. Mit **Strg+C** beendest du die lokale Einrichtung. Beim nächsten Start öffnest du deinen gespeicherten Ordner über **Ordnerliste** und **Ansehen**.

## Gemeinsam an einem Projekt arbeiten

### Alternative für den Team-Modus im Terminal

Auf dem Rechner, der das Projekt bereitstellt, startet der Geräteinhaber einmal den Agenten.

```sh
npx @0ps/mcp team
```

1. Wähle einen eigenen Projektordner ohne Zugangsdaten und bestätige die Team-Freigabe lokal. Für ein bereits gekoppeltes Gerät stehen nur freigegebene Ordner zur Wahl. Home, Laufwerkswurzeln, versteckte Ordner und symbolische Links sind ausgeschlossen.
2. Bei einem neuen Gerät wähle **Nur lesen** (Standard) oder **Vor Änderungen fragen**. Bestätige die Kopplung mit deinem eigenen Konto. Bereits gekoppelte Geräte behalten die bisherigen Rechte für dein Konto.

**Weiter im Browser** – Die lokale Ordnerwahl allein erteilt noch keine Mitgliedsrechte. Öffnet sich der Browser nicht, kopiere den angezeigten Link.

1. **Team wählen** – Klicke bei einem eigenen Team auf **Auswählen** oder wähle **Team erstellen**.
2. **Projekt zuordnen** – Vergleiche Gerät und Ordner mit dem Terminal. Fehlt das passende Projekt, wähle **Projekt hinzufügen**. Verwende genau den lokal ausgewählten Ordner.
3. **Zugriff prüfen** – Lade unter **Mitglieder** Personen ein. Jedes Mitglied nutzt sein eigenes Konto und beantragt Zugriff. Prüfe die Rechte einzeln unter **Anfragen und Freigaben**. Gib niemals einen Kopplungscode weiter.

**Zurück im Terminal** – Lass das Agentenfenster offen. Prüfe die Mitgliedsrechte mit `npx @0ps/mcp folders check` in einem zweiten Terminal. Falls die Terminal-Anmeldung fehlt oder abgelaufen ist, führe dort vorher `npx @0ps/mcp login` aus. Läuft der Agent bereits und bist du im Terminal angemeldet, kannst du die Prüfung direkt im Assistenten mit **j** starten. Die Prüfung ändert keine Freigaben.

Jede Änderung durch ein Teammitglied braucht zusätzlich dein OK am Server. Ohne interaktives Terminal sind Team-Schreibzugriffe gesperrt. Teamzugriff umfasst keine Shell. Stoppe vor Änderungen der lokalen Freigabe den laufenden Agenten. Mit `npx @0ps/mcp team off` deaktivierst du den Teamordner und behältst die Kopplung mit deinem Konto. Widerrufe bestehende Freigaben im Gateway.

## KI-Chat einrichten

Öffne die [Anleitung](https://gateway.0ps.ch/anleitung). Prüfe, ob dein KI-Chat externe MCP-Server mit OAuth unterstützt. Nutze die MCP-Adresse
`https://gateway.0ps.ch/mcp` und OAuth mit demselben 0ps-Konto. Lass im Chat `list_devices` ausführen.

Für lokale Desktop-Apps kannst du in einem zweiten Terminal die Einrichtung starten.

```sh
npx @0ps/mcp bind
```

Prüfe vor der Bestätigung die erkannten Apps und die angezeigten Pfade. Mit `bind cursor`, `bind codex` oder `bind chatgpt` wählst du gezielt eine App.
ChatGPT Desktop und Codex teilen die lokale Konfiguration auf demselben Codex-Host.
Cursor verwendet eine eigene Datei. `bind claude` zeigt die manuelle Einrichtung.

Vor einer Änderung sichert 0ps bestehende Konfigurationsdateien im selben Ordner. Behandle diese Kopien vertraulich.
Die App übernimmt die Anmeldung. 0ps trägt dafür nur die Serveradresse ein.
Öffne die App erneut und melde dich über OAuth an.

## Terminal-Logo und Vergleichscodes

Mit `npx @0ps/mcp --logo` siehst du nur das Logo. Mit `npx @0ps/mcp --logo=demo` prüfst du zusätzlich die Darstellung von Vergleichsnummer, Gerätecode und Ergebnisanzeigen mit festen Beispieldaten. Der Agent startet dabei nicht. Die Vorschau braucht weder ein Konto noch eine Kopplung.

Beim Koppeln siehst du den Gerätecode in zwei Vierergruppen. Die Terminal-Anmeldung zeigt zwei Dreiergruppen, der Supportcode drei Vierergruppen. Violett und Türkis helfen beim Vergleich mit der Anzeige im Browser. Prüfe jede Gruppe und bestätige nur, wenn alle Zeichen übereinstimmen. Zum Kopieren kannst du die einzelne Codezeile markieren.

Wenn das System den Browserstart annimmt, bleibt der Anmeldelink im Terminal verborgen. Falls sich kein Fenster öffnet, brich mit Strg+C ab und wiederhole die Anmeldung mit `npx @0ps/mcp login --no-browser`. Der Link steht dann auf einer eigenen Zeile. Behalte ihn für dich.

### Automatische Anzeige und eigene Auswahl

0ps wählt die Darstellung für Logo, Vergleichsnummer, Gerätecode und Meldungen jeweils nach dem verfügbaren Platz. So kann ein kleines Fenster die Vergleichsnummer bereits als Bild zeigen, während das Logo noch als Schriftzug erscheint. Die automatische Erkennung stellt keine Rückfragen und speichert keine Einstellungen. So kann sich die Anzeige beim nächsten Aufruf an ein grösseres Fenster oder eine neuere Terminalversion anpassen.

| Was möchtest du tun? | Befehl |
| --- | --- |
| Anzeige testen, Raster wählen oder die Auswahl zurücksetzen | `npx @0ps/mcp --logo-setup` |
| Gespeicherte Auswahl und Hinweise für dieses Fenster prüfen | `npx @0ps/mcp --logo-status` |
| Beispiele ansehen, ohne etwas zu speichern | `npx @0ps/mcp --logo=demo` |

Im Menü öffnet **1** die Vorschau mit dem Beispielcode `A4HX-N27K`. Nur eine Bestätigung ändert die bisherige Wahl. **2** speichert das Raster. **3** stellt die automatische Auswahl für dieses Terminal wieder her. In der Windows-Eingabeaufforderung und in PowerShell funktioniert auch `npx.cmd` anstelle von `npx`.

Deine manuelle Auswahl bleibt lokal neben der Standardkonfiguration gespeichert, getrennt nach Betriebssystem und Terminaltyp. Windows Terminal und iTerm2 unterscheiden zusätzlich ihre Profile, sofern sie eine Profilkennung melden. Windows und WSL bleiben getrennt. Neue Tabs desselben Profils übernehmen die Auswahl. Die Datei enthält nur die Anzeigeoption. Kopplung, Shell-Profil und Autostart bleiben unverändert.

Wenn das Fenster zu klein ist, verwendet 0ps vorübergehend eine einfachere Darstellung. Ein gesetztes `OPS_LOGO` hat Vorrang, auch bei `auto`. Bei umgeleiteter Ausgabe, in CI, über SSH oder in tmux sendet die Automatik keine Bildsequenzen. 0ps sendet keine Abfragen an das Terminal. In GNOME Terminal genügt die aktive Logo-Schrift für das glatte Original. Für den Beispielcode wählt 0ps die Darstellung unabhängig davon.

| Terminal | Automatische Darstellung | Mindestgrösse |
| --- | --- | --- |
| Windows Terminal ab 1.22 unter Windows mit erkannter Version | SIXEL für das Logo, grosse Ergebnismeldungen ab 56 × 24 | 72 × 22 |
| GNOME Terminal ab VTE 0.68 mit 256 Farben und bestätigter Logo-Schrift | Glattes Original | 56 × 24 |
| GNOME Terminal ab VTE 0.68 mit 256 Farben ohne aktive Code-Schrift | Vergleichsnummer mit diagonalen Konturen | 56 × 18 |
| Klassische Windows-Konsole mit 24-Bit-Farben und Halbblockzeichen | Logo und Vergleichsnummer mit abgestuften Kanten | 63 × 24 |
| Kitty und Ghostty mit eigener TERM-Kennung | Transparentes PNG über das Kitty-Grafikprotokoll | 50 × 22 |
| iTerm2 und WezTerm | Transparentes PNG als Inline-Bild | 50 × 22 |
| foot und foot-direct | SIXEL-Grafik | 72 × 22 |

Wenn das Original nicht verfügbar ist, wählt die CLI nach der Fenstergrösse. In GNOME Terminal zeigt `--logo-status` die aktuelle Automatik-Auswahl. Das grosse Mosaik erscheint nur auf Wunsch mit `OPS_LOGO=mosaic`. Für die native Windows-Konsole gelten die Abstufungen im nächsten Abschnitt.

| Platz im Terminal | Anzeige |
| --- | --- |
| Ab 62 × 24 | Tornado und Schriftzug als Blockgrafik in der Vordergrundfarbe des Terminals mit violettem Farbverlauf |
| Ab 34 × 18 | Kompakter Schriftzug mit violettem Schrägstrich in der Null |
| Kleiner, ohne UTF-8 oder bei umgeleiteter Ausgabe | Nur `0ps` |

Bei SIXEL passt die Vergleichsnummer ab 42 × 18 als Bild ins Fenster. Für den Gerätecode sind es 54 × 21 und für den Supportcode 84 × 21. Darunter bleibt die kopierbare Codezeile erhalten. Die PNG-Ausgabe enthält ausschliesslich das öffentliche Logo.

### Windows und macOS

Die CLI nutzt die Fähigkeiten des Terminals automatisch. Du brauchst auf Windows und macOS keine zusätzliche Logo-Schrift. Die Befehle `--logo-install` und `--logo-remove` zeigen dort Hinweise an und verändern keine Dateien.

**Unter Windows entscheidet das Terminalfenster über die Grafik.** CMD und PowerShell lassen sich sowohl in der klassischen Windows-Konsole als auch in Windows Terminal öffnen.

1. Prüfe im betroffenen Fenster mit `npx.cmd @0ps/mcp --logo-status`, welche Darstellung 0ps gewählt hat.
2. Teste Logo, Vergleichscodes und Meldungen mit `npx.cmd @0ps/mcp --logo=demo`. Die Vorschau verwendet Beispieldaten. Unter den grossen Zeichen steht der kopierbare Code.
3. In der klassischen Konsole mit 24-Bit-Farben zeigt 0ps ab 63 × 24 feinere Konturen. Das grosse Logo passt ab 80 × 30. Für die Vergleichsnummer, Codes und Ergebnismeldungen berechnet 0ps die Farbabstufungen direkt aus den Zeichen des Bildmodus. Ab 78 × 24 passt auch der Gerätecode in dieser Darstellung ins Fenster, ab 119 × 24 der Supportcode. Wenn deine Konsole keine Halbblockzeichen darstellt, wähle mit `OPS_LOGO=blocks` volle Farbflächen.

Für das Originalbild muss das aktuelle Fenster in Windows Terminal laufen. Eine Installation allein ändert die Darstellung in der klassischen Konsole nicht. Öffne [Windows Terminal ab 1.22](https://devblogs.microsoft.com/commandline/windows-terminal-preview-1-23-release/) und darin eine Eingabeaufforderung oder PowerShell. Bei mindestens 72 Spalten und 22 Zeilen kannst du die Bildausgabe mit `npx.cmd @0ps/mcp --logo=sixel` testen. Bei automatischer Auswahl prüft 0ps die Version von Windows Terminal über die übergeordneten Prozesse der CLI. Dazu startet es bei Bedarf einmal pro Aufruf die lokale Windows PowerShell ohne Profil und liest Prozessname, Startzeit, Programmpfad und übergeordnete Prozess-ID. Wenn die Prüfung fehlschlägt oder zu lange dauert, bleibt das Raster aktiv. Der einmalige Test mit `--logo=sixel` speichert keine Einstellung. Mit `npx.cmd @0ps/mcp --logo-setup` kannst du die Darstellung für das aktuelle Profil speichern.

| Was möchtest du in diesem Fenster tun? | Eingabeaufforderung (CMD) | PowerShell |
| --- | --- | --- |
| Originalbild nach erfolgreicher Vorschau aktivieren | `set "OPS_LOGO=sixel"` | `$env:OPS_LOGO='sixel'` |
| Kästchen im Logo durch volle Farbflächen ersetzen | `set "OPS_LOGO=blocks"` | `$env:OPS_LOGO='blocks'` |
| Automatische Auswahl wiederherstellen | `set "OPS_LOGO="` | `Remove-Item Env:OPS_LOGO` |

**Der Befehl fehlt?** Wenn `0ps check` nach dem Einrichten fehlschlägt, öffne ein neues Fenster und prüfe mit `where.exe 0ps`, ob Windows den Starter findet. Fehlt er, zeigt `npx.cmd @0ps/mcp setup` den Pfad für deine Benutzervariablen. Bis dahin funktioniert `npx.cmd @0ps/mcp check`. Wenn auch `npx.cmd` fehlt, prüfe mit `node --version` und `where.exe npx.cmd` deine Node.js-Installation mit npm. In WSL verwendest du `npx` ohne `.cmd`.

**WSL** · Öffne deine Linux-Distribution direkt in Windows Terminal. Prüfe in WSL mit `node --version` und `command -v npx`, ob Node.js ab Version 20 und npm für Linux verfügbar sind. Mit `npx @0ps/mcp --logo-status` prüfst du das aktuelle Fenster. Verwende in WSL die Linux-Befehle. Die Windows-Kopplung bleibt getrennt.

In WSL belegt die Sitzungskennung von Windows Terminal allein keine Bildunterstützung. 0ps verwendet deshalb das Raster. Ab Windows Terminal 1.22 kannst du mit `npx @0ps/mcp --logo-setup` das Originalbild testen und deine Auswahl für WSL speichern. Siehst du es, zeigt `OPS_LOGO=sixel npx @0ps/mcp --logo=demo` auch die Codes und Ergebnistexte als Bild. Für die laufende Sitzung verwende `export OPS_LOGO=sixel`. Mit `unset OPS_LOGO` gilt wieder deine gespeicherte Auswahl oder die Automatik. Um eine gespeicherte Auswahl zurückzusetzen, wähle unter `npx @0ps/mcp --logo-setup` die Option **3**. In tmux, GNU Screen oder dem integrierten VS-Code-Terminal bleibt der Bildmodus aus.

**macOS** · Öffne die Vorschau mit `npx @0ps/mcp --logo`. In Apple Terminal siehst du eine Blockgrafik. iTerm2, WezTerm und Ghostty können das transparente PNG direkt anzeigen. Falls nur `0ps` erscheint, prüfe die Fenstergrösse und die UTF-8-Einstellung des Terminalprofils.

### Glatte Darstellung in GNOME Terminal unter Linux

GNOME Terminal zeichnet ab VTE 0.68 mit UTF-8 und mindestens 256 Farben die diagonalen Konturen auch ohne Zusatzschrift. Das funktioniert für die Vergleichsnummer ab 56 × 18, für den Gerätecode ab 76 × 21 und für den Supportcode ab 116 × 21. Der Punkt in der Null unterscheidet sie vom Buchstaben O.

Mit `--logo-install` installierst du die beiden optionalen 0ps-Schriften für dein Benutzerkonto. Hast du die Logo-Schrift schon, ergänzt derselbe Befehl nur die Schrift für Codes und abschliessende Meldungen. Mit `--logo-status` prüfst du, welche Schriften in deiner Sitzung bereit sind.

```sh
npx @0ps/mcp@latest --logo-install
npx @0ps/mcp@latest --logo-status
```

Beide Schriften verwenden ausschliesslich für diesen Zweck reservierte Zeichen. Deine normale Terminalschrift und dein Profil bleiben unverändert. Die CLI schreibt die Dateien nach deiner Bestätigung oder mit `--logo-install` nach `~/.local/share/fonts/0ps-terminal/` oder in den entsprechenden Ordner unter `$XDG_DATA_HOME`.

**Läuft GNOME Terminal schon während der Installation?** Du kannst in allen offenen Tabs weiterarbeiten. Neue Tabs und Fenster können denselben Schriftcache verwenden. Sobald deine Aufgaben abgeschlossen sind, beende GNOME Terminal vollständig und öffne es wieder. Prüfe die Vorschau mit `npx @0ps/mcp@latest --logo=demo`.

Die CLI nutzt die Schrift, wenn Fontconfig sie erkennt und der lokale GNOME-Terminalprozess nach der Installation gestartet wurde. Ab 56 Spalten und 24 Zeilen erscheint das kleine Logo, ab 80 Spalten und 25 Zeilen das grosse. In älteren oder nicht erkennbaren Sitzungen bleibt die Grössenauswahl für die Ersatzgrafik aktiv. Über SSH bleiben beide Schriften ausgeschaltet. Die glatte Vergleichsnummer benötigt mindestens 41 Spalten und 18 Zeilen. Für den Gerätecode sind es 55 Spalten und 21 Zeilen, für den Supportcode 85 Spalten und 21 Zeilen. In knappen Fenstern bleibt die kopierbare Textzeile erhalten.

Die Grafik ist auf Zeichenfelder von 10 × 20 Pixeln abgestimmt. Bei feinen horizontalen Streifen kannst du mit `OPS_LOGO_GRID=19 npx @0ps/mcp@latest --logo` die Variante für 10 × 19 Pixel testen. Bei hellem Hintergrund hilft `OPS_THEME=light`.

Mit `npx @0ps/mcp@latest --logo-remove` entfernst du die unveränderten 0ps-Schriften wieder. Fremde oder veränderte Dateien bleiben erhalten.

### Darstellung selbst wählen

Die folgenden Beispiele gelten für Bash und Zsh. Für CMD und PowerShell nutze die [Windows-Befehle](#windows-und-macos).

Wenn die Grafik fehlt oder Zeichen falsch erscheinen, kannst du die Ansicht für einen einzelnen Aufruf vorgeben.

```sh
OPS_LOGO=blocks npx @0ps/mcp --logo
OPS_LOGO=compact npx @0ps/mcp --logo
OPS_LOGO=text npx @0ps/mcp --logo
OPS_LOGO=mosaic npx @0ps/mcp --logo
OPS_LOGO=sixel OPS_THEME=dark npx @0ps/mcp --logo
```

`OPS_LOGO=auto` ist die Voreinstellung. Mit `blocks` siehst du die Blockgrafik und mit `compact` den Schriftzug. Die Mindestgrösse gilt auch für die Vorschau. Über `text` und `mosaic` kannst du die früheren Darstellungen weiterhin auswählen. Verwende `sixel`, `kitty` oder `iterm` nur, wenn dein Terminal das entsprechende Bildformat unterstützt. Bei xterm lässt sich der SIXEL-Modus nicht zuverlässig aus der Kennung erkennen. Mit `OPS_THEME=dark` oder `OPS_THEME=light` kannst du den Hintergrund vorgeben. `NO_COLOR=1` schaltet Farben und Bilder aus. `OPS_PLAIN=1` reduziert das Logo auf den Text `0ps`.

## Weitere Befehle

| Befehl nach `npx @0ps/mcp` | Funktion |
|---|---|
| `--no-browser` | Bei Support nur das Terminal verwenden, beim Koppeln den Link selbst öffnen |
| `support` | Hilfe für einen Ordner anfragen, jede Leseanfrage einzeln bestätigen |
| `projects` | Einzelnen Ordner im Browser mit deinem Konto verbinden oder als Teamprojekt einrichten |
| `team` | Team-Modus am Gerät im Terminal einrichten |
| `team off` | Lokale Team-Freigabe deaktivieren |
| `--allow ~/Projekte --mode read-only` | Ersten Ordner und Lesezugriff vorgeben |
| `status` | Lokale Kopplung und Dienststatus prüfen |
| `check` | Verbindung prüfen |
| `update` | [Eigenen Agenten aktualisieren](#meine-geräte-aktualisieren) mit `npx @0ps/mcp@latest update` |
| `doctor` | Lokale Einrichtung und Gateway diagnostizieren |
| `login` | Optional mit Google oder E-Mail-Code im Terminal anmelden |
| `logout` | Terminal-Sitzung beenden, Kopplung behalten |
| `unpair` | Kopplung entfernen. Für den Widerruf am Gateway zuerst anmelden |
| `setup` | [Lokalen Befehl und Schriften einrichten](#0ps-lokal-einrichten) |
| `install` | Autostart im Hintergrund einrichten |
| `raw-passwort` | Lokales Passwort für verschlüsselte Details einrichten |
| `help` | Alle Befehle und Optionen anzeigen |

## Berechtigungen

- **ask** fragt vor Änderungen und Befehlen.
- **read-only** blockiert Änderungen und Befehle lokal.
- **custom** trennt die Regeln für Lesen, Schreiben und Befehle.
- **folder-bypass** verzichtet innerhalb der freigegebenen Ordner auf lokale Rückfragen.
- **system-bypass** kann nach ausdrücklicher Freigabe von Systemrechten auf weitere Bereiche des Rechners zugreifen. Prüfe solche Freigaben besonders sorgfältig.

Befehle brauchen eine gesonderte Freigabe. Kontrolliere die wirksamen Rechte auf der Geräteseite.
Wenn ein Code abläuft, starte den Agenten erneut. Bei abgelehntem Gerätezugriff prüfe zuerst die Kopplung unter [Geräte](https://gateway.0ps.ch/geraete).

## Laufende Befehle über MCP prüfen

Wenn das Gateway `statusOnly` anbietet, rufe `get_task_status` mit der ursprünglichen `deviceId` und `taskId`, `statusOnly: true` und `waitMs: 5000` auf. Der Agent antwortet, sobald der Befehl endet oder die Wartezeit abläuft. Ältere Agenten können sofort antworten. Warte bei `running` mindestens `retryAfterMs` Millisekunden bis zur nächsten Abfrage. Nach dem Ende kannst du die Ausgabe bei Bedarf einmal ohne `statusOnly` abrufen. Starte den Befehl dafür nicht erneut.

Für die Ordnerübersicht auf eigenen Geräten und in Teamprojekten liefert `list_directory` mit `namesOnly: true` pro Eintrag nur Namen und Typ. Lasse die Option weg, wenn du Grösse und Änderungsdatum brauchst. Bei `reuse` erkennt die Kurzansicht keine reinen Inhaltsänderungen.

## Quelltextsuche und gezielte Ausschnitte mit `focus`

Die erweiterten Funktionen werden in `get_capabilities` als `features.sourceSearch` und
`features.scopedFocus` gemeldet. Ältere Agenten können `focus` ignorieren. Die normale
Inhaltssuche bleibt auf Dokumente beschränkt. Gib für Quelltext die gewünschten
Dateiendungen ausdrücklich in `extensions` an. Unterstützt werden `ts`, `tsx`, `js`,
`jsx`, `mjs`, `cjs`, `mts`, `cts`, `py`, `go`, `rs` und `css`. Quelltexte müssen gültiges
UTF-8 ohne Nullbytes sein. Prüfe `scanned`, `errors`, `total` und die Seitengrenze.
Der Suchlauf berücksichtigt Dateien bis 20’000’000 Byte.

Für eine Funktionsfrage kann `search_file_contents` etwa diese Argumente verwenden.

```json
{"deviceId":"<Gerät>","path":"/projekt/src","extensions":["ts"],"query":"runReadBundle","focus":["const deadline"],"limit":1}
```

Für eine Karte in einer Markdown-Datei eignet sich der genaue Titel als Suchbegriff.

```json
{"deviceId":"<Gerät>","path":"/projekt","extensions":["md"],"query":"Ticket 420","focus":["Team:","Status:"]}
```

- Bei `search_file_contents` ist `query` der Bezugspunkt. Mit `focus` gilt eine Zeile mit höchstens 96 Zeichen.
- `read_multiple_files` arbeitet mit bis zu 20 bekannten Pfaden. `search_files` liest bei gesetztem `focus` bis zu 20 passende Dateien. Bei beiden dient der erste Fokusbegriff als Bezugspunkt, beispielsweise `["Ticket 420","Team:","Status:"]`.
- Mit `features.bundleFocus` gelten dieselben Regeln für die einzelne Suche in `read_bundle`. Die Grössengrenzen pro Teilaufgabe bleiben bestehen.

`focus` akzeptiert 1–8 wörtliche Begriffe mit je bis zu 64 Zeichen. Die Suche ignoriert
Gross- und Kleinschreibung. Ein Ausschnitt enthält höchstens 1’024 Zeichen. Die
Zeilennummern in `lines` beginnen bei 1. Für `read_file` ist der entsprechende
`offset` um eins kleiner. Bei Dokumentparsern beziehen sich die Zeilen auf den extrahierten Text.

| Feld | Bedeutung |
| --- | --- |
| `scope: section` | Exakter Markdown-Titel mit einem bis sechs Rauten. Die nächste Überschrift beendet den Abschnitt. Für Feldnamen mit Doppelpunkt werden Wiederholungen geprüft. |
| `scope: definition` | JS-/TS-Funktion, Methode oder zugewiesene Funktion. Der TypeScript-Parser arbeitet nur mit der einzelnen Datei und wird beim ersten geeigneten Aufruf geladen. Die Grenze liegt bei 524’288 UTF-16-Einheiten je Datei. |
| `scope: literal` | Wörtliche Fundstellen, etwa bei Python, Go, Rust und CSS. Die Zugehörigkeit zu einem Datensatz oder Symbol ist offen. |
| `state: ok` | Die angeforderten Ausschnitte sind im angegebenen Bereich vorhanden. |
| `state: missing` | `missing` nennt fehlende Begriffe oder die fehlende Definition. Ein Aufruf kann auf eine andere Datei verweisen. |
| `state: ambiguous` | Mehrere Kandidaten oder Felder. `lines` nennt bis zu acht Fundstellen zur Prüfung. Es wird kein Wert ausgewählt. |
| `state: incomplete` | Beispielsweise unklarer Text, Parsergrenze oder gekürzte Zeile. Prüfe `truncated` und lies bei Bedarf gezielt nach. |

Bei einer fokussierten Suche nach einem einzelnen Bezeichner ausschliesslich in JS-/TS-Dateien
ordnet der Agent die ersten bis zu 32 passenden Dateien mit insgesamt höchstens
2’097’152 UTF-16-Einheiten vor der Seitenauswahl. Passende Definitionen kommen zuerst.
`rankedPrefix` zeigt an, wenn nur ein Teil sortiert wurde. `multipleDefinitions` warnt
bei mehreren erkannten Definitionen in verschiedenen Dateien dieses Teils. Für die
eindeutige Zuordnung über mehrere Dateien hinweg müssen die passenden Pfade geprüft werden.
Das Verfahren führt keinen Quelltext aus und löst keine Importe auf.

Bei der fokussierten Inhaltssuche auf Linux merkt sich der Agent bis zu 4’096 negative
Texttreffer als Prüfsummen im RAM. Einträge werden höchstens 30 Sekunden verwendet.
Schlüssel berücksichtigen Gerät, Nutzer, soweit vorhanden Sitzung, Freigaben,
Suchtext, Pfad und Dateimetadaten. Die Dateiliste wird neu ermittelt. Treffer werden
erneut gelesen. Ohne vertrauenswürdige Nutzerzuordnung, für sensible Pfade und für
Office-, PDF- oder OCR-Ergebnisse wird der Cache nicht verwendet. Bei einer Trennung
wird er geleert. Es gibt keinen vorab laufenden Indexer. Für eine Kontrollsuche bei ungenauen
Zeitstempeln die optionale adaptive Suche deaktivieren und `focus` weglassen.

### Tests im Quellprojekt

Verwende den öffentlichen Quellstand zur installierten Paketversion. Führe die Tests mit Node.js 22 im Verzeichnis `device-agent` aus.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm test
```

Die Tests verwenden temporäre Dateien und lokale Prozesse. Einige Tests benötigen lokale Netzwerkverbindungen. Für den Vergleich mit dem veröffentlichten Paket findest du die Anleitung im Stammverzeichnis des jeweiligen GitHub-Quellstands.
