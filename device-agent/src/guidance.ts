import { CliError, UPDATE_COMMAND, type CliLang, type Command } from "./cli.js";
import { errorBlock, type ColorOpts, type Instruction } from "./format.js";
import { LoginError } from "./login.js";
import { PairingError } from "./pairing.js";
import { SYSTEMD_UNIT_CANDIDATES, SYSTEMD_UNIT } from "./service.js";

const run = "npx @0ps/mcp";
const status = run + " status";
const check = run + " check";
const login = run + " login";
const help = run + " help";

export function runningAdvice(
  goal: "team" | "team off" | "switch" | "update", pid: number, unit: string | undefined,
  lang: CliLang, os = process.platform, opts: ColorOpts & {canWebUpdate?:boolean} = {},
): string {
  const de = lang === "de";
  const update = goal === "update";
  const service = unit && SYSTEMD_UNIT_CANDIDATES.includes(unit) ? unit : undefined;
  const cause = (de ? "Der Agent läuft bereits" : "The agent is already running") +
    " (PID " + pid + "). " + (update
      ? (de ? "Update nicht gestartet." : "Update not started.")
      : (de ? "Team-Freigabe unverändert." : "Team access unchanged."));
  const options: Instruction[] = update && opts.canWebUpdate===false ? [] : [update ? {
    title: de ? "Im Dashboard aktualisieren" : "Update in your dashboard",
    body: (de ? "Wähle unter «Meine Geräte» die Aktion «Aktualisieren». Fehlt sie, folge der Anleitung fürs Terminal." :
      "Choose Update in My devices. If unavailable, follow the terminal instructions.") + "\n" + run + " open devices",
  } : {
    title: de ? "Teams im Browser verwalten" : "Manage teams in your browser",
    body: (de ? "Freigaben prüfen oder widerrufen. Der Agent läuft weiter." :
      "Review or revoke access while the agent keeps running.") + "\n" + run + " open team",
  }];
  if(goal==="team")options.push({
    title: de ? "Teamprojekt im Browser einrichten" : "Set up a team project in the browser",
    body: (de ? "Dein Agent kann weiterlaufen. Wähle den Ordner und «Team». Bestätige die Zuordnung im Konto." :
      "Keep the agent running. Choose the folder and select Team. Confirm the project in your account.") + "\n" + run + " projects",
  });
  const local = update ? (de ? "Manuell aktualisieren" : "Update manually") :
    goal === "switch" ? (de ? "Team-Ordner wechseln" : "Change the team folder") :
    goal === "team off" ? (de ? "Lokale Freigabe beenden" : "Disable local sharing") :
    (de ? "Team-Modus im Terminal einrichten" : "Set up team mode in the terminal");
  const steps: string[] = [];
  if (service) {
    steps.push(de ? "Der Stopp trennt die Verbindung. Schliesse vorher laufende Aufgaben ab." :
      "Stopping the service disconnects this device. Finish active tasks first.",
      "systemctl --user stop " + service);
  } else {
    steps.push(de ? "Nach Abschluss der Aufgaben im ursprünglichen Terminal Strg+C drücken." :
      "When tasks finish, press Ctrl+C in the terminal that started the agent.");
    steps.push(os === "win32" ? (de ? "Bei Autostart die 0ps-Aufgabe «LocalBridge» in der Aufgabenplanung prüfen und beenden."
      : "For autostart, check and end the 0ps task “LocalBridge” in Task Scheduler.") :
      os === "darwin" ? (de ? "Bei Autostart den 0ps-Dienst in launchd prüfen und anhalten." :
        "For autostart, check and stop the 0ps launchd job.") :
      (de ? "Bei einem Hintergrunddienst zuerst den Dienstnamen prüfen." : "For a background service, first check the service name."),
      status, de ? "Sobald der Agent beendet ist" : "Once the agent has stopped");
  }
  if (goal === "switch") {
    steps.push(de ? "Beende die bisherige Freigabe und wähle den neuen Ordner." :
      "End the previous share and choose the new folder.", run + " team off", run + " team");
  } else steps.push(update ? UPDATE_COMMAND : run + " " + goal);
  options.push({title: local, body: steps.join("\n")});
  if (service === SYSTEMD_UNIT) {
    const stop = de ? "Beende zuerst den Agenten im Terminal mit Strg+C." : "Press Ctrl+C in the agent terminal first.";
    options.push({
      title: de ? "Zurück zum Hintergrunddienst" : "Return to the background service",
      body: (goal === "team off" ? "" : stop + "\n") + "systemctl --user start " + service,
    });
  }
  return errorBlock(cause, options, lang, opts).trimEnd();
}

// Account errors can contain text from the network. Translate known codes
// locally and never print response bodies, arguments or exception stacks.
export function failureText(error: unknown, command: Command, lang: CliLang, opts: ColorOpts = {}): string {
  const de = lang === "de";
  const show = (reason: string, action: string) => errorBlock(reason, action, lang, opts);
  const retry = command === "team" ? run + " team" : command === "install" ? run + " install" : run;
  const verify = (de ? "Prüfe die Gateway-Adresse und die Verbindung." :
    "Check the gateway address and your connection.") + "\n" + check;
  if (error instanceof CliError) {
    const fallback = (command === "support" || command === "gast" || command === "diagnose") ?
      run + " " + command + " --no-browser" : command === "team" ? retry : help;
    return show(error.message, error.next ?? fallback);
  }
  if (error instanceof LoginError || error instanceof PairingError) {
    if (error.code === "STORAGE_UNAVAILABLE")
      return show(de ? "Gateway-Speicher vorübergehend nicht verfügbar." : "Gateway storage is temporarily unavailable.",
        (de ? "Warte einige Minuten und prüfe die Verbindung." : "Wait a few minutes, then check the connection.") + "\n" + check);
    if (error.code === "rate_limit" || (error instanceof LoginError && error.status === 429))
      return show(de ? "Zu viele Versuche." : "Too many attempts.",
        (de ? "Warte einige Minuten und versuche es dann erneut." : "Wait a few minutes before trying again.") +
        "\n" + (error instanceof LoginError ? login : retry));
    if (error.code === "redirect" || error.code === "gateway")
      return show(de ? "Die Gateway-Adresse ist ungültig oder leitet die Anfrage um." :
        "The gateway address is invalid or redirected the request.", verify);
    if (error instanceof LoginError) {
      switch (error.code) {
        case "otp_invalid":
          return show(de ? "Der E-Mail-Code ist ungültig oder abgelaufen." : "The email code is invalid or expired.",
            (de ? "Fordere einen neuen Code an und nutze die neueste E-Mail." : "Request a new code and use the latest email.") + "\n" + login);
        case "expired": case "session_expired":
          return show(de ? "Die Anmeldung ist abgelaufen." : "Your sign-in expired.", login);
        case "consumed": case "factor_required":
          return show(de ? "Die Browser-Bestätigung ist noch offen oder nicht mehr gültig." :
            "Browser confirmation is pending or no longer valid.",
            (de ? "Starte die Anmeldung neu und vergleiche die Nummer im Browser." :
              "Start a new sign-in and compare the number in your browser.") + "\n" + login);
        case "conflict":
          return show(de ? "Dieses Gerät ist mit einem anderen Konto gekoppelt." : "This device is paired with another account.",
            (de ? "Prüfe dein Konto und «Meine Geräte» im Browser." : "Check your account and My devices in the browser.") + "\n" + run + " open devices");
        case "not_enabled":
          return show(de ? "Das Gateway unterstützt keine Terminal-Anmeldung." : "This gateway does not support terminal sign-in.",
            (de ? "Zum Koppeln den Browser verwenden." : "Pair in your browser.") + "\n" + run);
        default:
          return show((de ? "Die Anmeldung konnte nicht bestätigt werden" : "Could not confirm sign-in") +
            (error.status ? " (HTTP " + error.status + ")." : "."), verify);
      }
    }
    switch (error.code) {
      case "denied":
        return show(de ? "Kopplung im Browser abgelehnt." : "Pairing declined in the browser.",
          (de ? "Nur bei Bedarf neu starten und Rechte prüfen." : "If needed, start again and review access.") + "\n" + retry);
      case "expired": case "consumed":
        return show(de ? "Der Kopplungscode ist abgelaufen oder wurde bereits verwendet." : "The pairing code expired or was already used.",
          (de ? "Neuen Code anfordern" : "Request a new code") + "\n" + retry);
      case "revoked":
        return show(de ? "Die Kopplung wurde widerrufen." : "Pairing was revoked.",
          (de ? "Prüfe «Meine Geräte» im Browser." : "Check My devices in your browser.") + "\n" + run + " open devices");
      case "unsupported":
        return show(de ? "Dieses Gateway unterstützt die Browser-Kopplung nicht." : "This gateway does not support browser pairing.", verify);
      default:
        return show(de ? "Das Gateway konnte die Kopplung nicht bestätigen." : "The gateway could not confirm pairing.", verify);
    }
  }
  const err = error as NodeJS.ErrnoException;
  const code = err?.code ?? (err?.cause as NodeJS.ErrnoException)?.code;
  if (code === "EACCES" || code === "EPERM" || code === "EROFS")
    return show(de ? "Der Zugriff auf eine lokale Datei wurde verweigert." : "Access to a local file was denied.",
      (de ? "Prüfe die Zugriffsrechte deines Benutzerkontos für die angezeigten Pfade." :
        "Check your user account's permissions for the listed paths.") + "\n" + status);
  if (code === "ENOSPC" || code === "EDQUOT")
    return show(de ? "Zu wenig Speicherplatz zum Speichern." : "Not enough disk space to save changes.",
      (de ? "Schaffe Platz und prüfe den gespeicherten Stand." : "Free up space and check the saved settings.") + "\n" + status);
  if (err?.name === "TimeoutError" || err?.message === "fetch failed" ||
      /^(?:ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ECONNREFUSED|ECONNRESET|UND_ERR_CONNECT_TIMEOUT)$/.test(code ?? ""))
    return show(de ? "Das Gateway ist nicht erreichbar." : "Cannot reach the gateway.", verify);
  return show(de ? "0ps konnte den Vorgang nicht abschliessen." : "0ps could not complete the operation.",
    (de ? "Lokale Einstellungen und Gateway prüfen" : "Check local settings and gateway health") + "\n" +
    (command === "doctor" ? status : run + " doctor"));
}
