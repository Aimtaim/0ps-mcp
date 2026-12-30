import { on } from "node:events";
import { opendir } from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import { clearScreenDown, cursorTo, emitKeypressEvents, moveCursor, type Key } from "node:readline";
import type { CliLang } from "./cli.js";
import { paintHeading, type ColorOpts } from "./format.js";
import { canonicalFolder, isPrivateStorage, isSecretPath } from "./guard.js";

const unsafe = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\uFFFD]/u;
function visible(path: string): boolean {
  return path.length <= 1024 && !unsafe.test(path) && !path.split(sep).some(part => part.startsWith(".")) &&
    !isSecretPath(path) && !isPrivateStorage(path);
}

// Only enumerate the open directory. Cap both retained names and work in
// folders with a very large number of files, including hidden entries.
async function listing(path: string) {
  const root = await canonicalFolder(path);
  if (!root || !visible(root)) return;
  const names: string[] = [];
  let scanned = 0, limited = false;
  try {
    for await (const entry of await opendir(root)) {
      if (++scanned > 4096 || names.length >= 512) { limited = true; break; }
      if (entry.isDirectory() && entry.name.trim() === entry.name && visible(join(root, entry.name)))
        names.push(entry.name);
    }
  } catch { return; }
  names.sort(new Intl.Collator(undefined, { numeric: true }).compare);
  return { root, names, limited };
}

// Keep every row on one terminal line even for wide glyphs. Preserve the
// end of a deep path. Never use a shortened label as a filesystem path.
function fit(text: string, width: number, tail = false) {
  const chars = Array.from(text);
  if (tail) chars.reverse();
  let cells = 0;
  const values: string[] = [];
  for (const char of chars) {
    cells += char.charCodeAt(0) < 256 ? 1 : 2;
    if (cells > width) {
      values.splice(Math.max(0, values.length - 3), 3, "...");
      break;
    }
    values.push(char);
  }
  return (tail ? values.reverse() : values).join("");
}

// Returns a candidate only. The editor applies the same checks and explicit
// save confirmation as for a typed path. Call between readline questions.
export async function pickFolder(lang: CliLang, style: ColorOpts,
  {input = process.stdin, output = process.stderr, start = () => process.cwd()} = {}): Promise<string | undefined> {
  const t = (de: string, en: string) => lang === "de" ? de : en;
  const env = style.env ?? process.env;
  if (style.isTty === false || !input.isTTY || !output.isTTY) return;
  const fallback = () => output.write(t("Mit 1 kannst du den Ordnerpfad eingeben.\n", "Use 1 to enter the folder path manually.\n"));
  const width = Math.min(96, (output.columns || style.columns || 78) - 1);
  const count = Math.min(10, (output.rows || style.rows || 24) - 5);
  if (!input.setRawMode || env.TERM === "dumb" || env.OPS_PLAIN === "1" || width < 23 || count < 2) {
    fallback();
    return;
  }

  const wasRaw = input.isRaw, paused = input.readableFlowing !== true;
  const stop = new AbortController();
  const end = () => stop.abort();
  let height = 0;
  function erase() {
    if (!height) return;
    cursorTo(output, 0);
    moveCursor(output, 0, 1 - height);
    clearScreenDown(output);
    height = 0;
  }
  try {
    let view = await listing(start());
    if (!view) { fallback(); return; }
    emitKeypressEvents(input);
    input.setRawMode(true);
    input.once("end", end).once("close", end).once("error", end);
    output.once("resize", end);
    const keys = on(input, "keypress", { signal: stop.signal });
    input.resume();
    let index = 0, warning = "";
    function draw() {
      erase();
      const { root, names, limited } = view;
      const first = Math.max(0, index - count + 1);
      const rows = [fit(root, width, true)];
      for (let i = first; i <= Math.min(names.length, first + count - 1); i++) {
        const name = i ? names[i-1] : t("Diesen Ordner", "This folder");
        const label = fit((i === index ? "> " : "  ") + name, width);
        rows.push(i === index ? paintHeading(label, style) : label);
      }
      const status = limited ? t("Liste gekürzt", "Partial list") : t("Auswahl", "Selection");
      rows.push(fit(warning || `${index + 1}/${names.length + 1}  ${status}`, width),
        width >= 46 ? t("↑↓ Blättern   ← Eine Ebene hoch   → Öffnen", "↑↓ Move   ← Parent folder   → Open")
          : t("↑↓ Wahl  ← hoch  → auf", "↑↓ move  ← up  → open"),
        width >= 32 ? t("Enter wählen   Esc abbrechen", "Enter pick   Esc cancel")
          : t("Enter wählen Esc zurück", "Enter pick  Esc back"));
      output.write(rows.join("\n"));
      height = rows.length;
    }
    draw();
    for await (const [, key] of keys as AsyncIterable<[string, Key]>) {
      if (key.name === "escape" || key.name === "q" || (key.ctrl && /^(c|d)$/.test(key.name))) return;
      warning = "";
      if (key.name === "down") index = Math.min(view.names.length, index + 1);
      else if (key.name === "up") index = Math.max(0, index - 1);
      else if (key.name === "home") index = 0;
      else if (key.name === "end") index = view.names.length;
      else if (key.name === "pagedown") index = Math.min(view.names.length, index + count);
      else if (key.name === "pageup") index = Math.max(0, index - count);
      else {
        const target = index ? join(view.root, view.names[index-1]) : view.root;
        const parent = key.name === "left" || key.name === "backspace";
        if (key.name === "return" || key.name === "enter") {
          if (await canonicalFolder(target) === target && !stop.signal.aborted) return target;
          warning = t("Ordner nicht verfügbar", "Folder unavailable");
        } else if (parent || (key.name === "right" && index)) {
          const next = await listing(parent ? dirname(view.root) : target);
          if (next) {
            index = parent ? next.names.indexOf(basename(view.root)) + 1 : 0;
            view = next;
          } else warning = t("Ordner nicht lesbar", "Cannot open folder");
        } else continue;
      }
      draw();
    }
  } catch {
    erase();
    if (!stop.signal.aborted) fallback();
  } finally {
    stop.abort();
    input.off("end", end).off("close", end).off("error", end);
    output.off("resize", end);
    if (paused) input.pause();
    if (input.isRaw !== wasRaw) input.setRawMode(wasRaw);
    erase();
  }
}
