import type { CliLang } from "./cli.js";
import { statusBadge, styledTerminal, type ColorOpts } from "./format.js";

// The display never receives an account, code, URL, server response or token.
export type WaitState = "pending" | "network" | "slow";
export type WaitProgress = (state: WaitState, deadline: number) => void;
type Flow = "pair" | "login";
type Output = Pick<NodeJS.WriteStream, "isTTY" | "columns" | "write">;

function clock(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, "0")).join(":");
}

export function confirmationLine(flow: Flow, state: WaitState, remaining: number, lang: CliLang, opts: ColorOpts): string {
  const de = lang === "de";
  const warn = remaining <= 60_000 || state !== "pending";
  const label = state === "network" ? (de ? "Netzproblem" : "Network issue")
    : state === "slow" ? (de ? "Wartezeit" : "Backoff")
    : flow === "pair" ? (de ? "Kopplung" : "Pairing") : (de ? "Anmeldung" : "Sign-in");
  const action = state === "network" ? (de ? "0ps versucht es automatisch erneut" : "Retrying automatically")
    : state === "slow" ? (de ? "Gateway bittet um Geduld" : "Gateway requested a longer wait")
    : de ? "Im Browser bestätigen" : "Confirm in your browser";
  const time = clock(remaining);
  const cancel = de ? "Strg+C" : "Ctrl+C";
  const width = (opts.columns ?? 78) - 1; // leave the last cell empty to prevent a line wrap
  const badge = statusBadge(warn ? "warn" : "info",label,opts);
  // Keep the clock in the same column when the connection changes.
  const padding = " ".repeat(Math.max(0, (de ? 15 : 17) - badge.width));
  const hints = [action + "  ·  " + cancel + (de ? " bricht ab" : " to cancel"),
    action + "  ·  " + cancel, action, cancel, ""];
  for (const hint of hints) {
    const suffix = padding + "  " + time + (hint ? "  " + hint : "");
    if (badge.width + suffix.length <= width) return badge.text + suffix;
  }
  return time.length <= width ? time : "";
}

/** Only redraw one interactive line. Polling owns the deadline and retry schedule.
 * With pipes and plain output, write a stable message and state transitions only. */
export async function withConfirmation<T>(
  flow: Flow, lang: CliLang, run: (progress: WaitProgress) => Promise<T>,
  out: Output = process.stderr, env: NodeJS.ProcessEnv = process.env,
): Promise<T> {
  const de = lang === "de";
  const interactive = styledTerminal({isTty:Boolean(out.isTTY),env}) && out.columns >= 32;
  let state: WaitState | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let last = "";
  const progress: WaitProgress = (next, deadline) => {
    if (next === state) return;
    state = next;
    if (!interactive) {
      const message = next === "network" ? (de ? "Verbindung unterbrochen. Neuer Versuch erfolgt automatisch." : "Connection interrupted. Retrying automatically.")
        : next === "slow" ? (de ? "Gateway bittet um Geduld. Die Abfrage läuft weiter." : "Gateway requested a longer wait. Checking again automatically.")
        : flow === "pair" ? (de ? "Warte auf Bestätigung … (Strg+C bricht ab)" : "Waiting for confirmation … (Ctrl+C cancels)")
        : (de ? "Warte auf Anmeldung … (Strg+C bricht ab)" : "Waiting for sign-in … (Ctrl+C cancels)");
      out.write(message + "\n");
      return;
    }
    const draw = () => {
      const line = confirmationLine(flow,next,deadline - Date.now(),lang,{isTty:true,columns:out.columns,env});
      if (last !== line) out.write("\r\x1b[2K" + line);
      last = line;
    };
    clearInterval(timer);
    draw();
    timer = setInterval(draw,1000);
    timer.unref();
  };
  try {
    return await run(progress);
  } finally {
    clearInterval(timer);
    if (last) out.write("\r\x1b[2K");
  }
}
