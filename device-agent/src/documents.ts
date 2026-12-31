// Lokale Dokumenten-Textextraktion. Inhalte bleiben auf dem Gerät;
// zurückgegeben werden nur begrenzte Ausschnitte/Treffer (siehe tools.ts).
// Keine neue Dependency: PDF via pdftotext (falls vorhanden), sonst über den
// eingebauten Leser in pdf-text.ts, Office/OpenDocument via Zip/XML-Parser auf
// node:zlib, OCR via tesseract (falls vorhanden).
import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { readPdfText } from "./pdf-text.js";

export interface ExtractResult {
  text: string;
  method: string; // text|pdftotext|pdf-builtin|docx|xlsx|odt|ocr|none
  status: "ok" | "empty" | "parser_unavailable" | "ocr_unavailable" | "unsupported" | "error";
  detail?: string;
}

export const TEXT_EXT = new Set([".txt", ".md", ".csv", ".tsv", ".json", ".log", ".xml", ".html", ".htm"]);
export const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp", ".webp"]);
export const DOC_EXT = new Set([".pdf", ".docx", ".xlsx", ".odt", ".ods", ...TEXT_EXT, ...IMAGE_EXT]);

// Tool-Aufloesung: Env-Override (LOCALBRIDGE_TESSERACT) vor sudo-freier
// User-Installation (~/.local/share/localbridge-ocr, apt-get download +
// dpkg -x, Wrapper setzt LD_LIBRARY_PATH/TESSDATA_PREFIX) vor PATH.
// So findet der Agent OCR auch ohne System-Installation und ohne
// ~/.local/bin im PATH des Agent-Prozesses.
export function resolveTool(cmd: string): string {
  const env = process.env[`LOCALBRIDGE_${cmd.toUpperCase()}`];
  if (env) return env;
  if (cmd === "tesseract") {
    const user = join(homedir(), ".local", "share", "localbridge-ocr", "bin", "tesseract");
    try { accessSync(user, constants.X_OK); return user; } catch { /* PATH-Fallback */ }
  }
  return cmd;
}

function run(cmd: string, args: string[], maxBuffer = 8_000_000, deadline = Infinity): Promise<string> {
  return new Promise((resolveP, rejectP) => {
    const timeout = Math.min(60_000, deadline - Date.now());
    if (timeout <= 0) return rejectP(Object.assign(new Error("Document timeout"), {code:"TIMEOUT"}));
    execFile(resolveTool(cmd), args, { timeout, maxBuffer }, (err, stdout) => {
      if (err) rejectP(Object.assign(err, { code: (err as NodeJS.ErrnoException).code }));
      else resolveP(stdout.toString());
    });
  });
}

export async function toolAvailable(cmd: string, deadline?: number): Promise<boolean> {
  try { await run(cmd, ["--version"], 100_000, deadline); return true; }
  catch (e) { return (e as { code?: string }).code !== "ENOENT"; }
}

export async function parserStatus(deadline?: number): Promise<Record<string, boolean>> {
  const [pdftotext, pdftoppm, tesseract] = await Promise.all([
    toolAvailable("pdftotext", deadline), toolAvailable("pdftoppm", deadline), toolAvailable("tesseract", deadline),
  ]);
  // pdfBuiltin: PDF text is readable without pdftotext. Scans still need the other two.
  return { pdftotext, pdftoppm, tesseract, officeZipXml: true, pdfBuiltin: true };
}

// --- Minimaler Zip-Leser (Stored + Deflate), nur für Office/OpenDocument ---
export function unzipEntries(buf: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  // End-of-Central-Directory suchen
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("invalid zip: no central directory");
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.subarray(off + 46, off + 46 + nameLen).toString("utf8");
    // Lokalen Header überspringen
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const comp = buf.subarray(dataStart, dataStart + compSize);
    try {
      out.set(name, method === 0 ? Buffer.from(comp) : method === 8 ? inflateRawSync(comp) : Buffer.alloc(0));
    } catch { /* defekter Eintrag wird übersprungen */ }
    off += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

const decodeEntities = (s: string) => s
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&amp;/g, "&");

export function xmlToText(xml: string): string {
  return decodeEntities(
    xml.replace(/<\/(w:p|text:p|text:h|row|si)>/g, "\n")
       .replace(/<[^>]+>/g, " "),
  ).replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
}

async function extractOffice(path: string, ext: string): Promise<ExtractResult> {
  const entries = unzipEntries(await readFile(path));
  const get = (name: string) => entries.get(name)?.toString("utf8") ?? "";
  let text = "";
  if (ext === ".docx") text = xmlToText(get("word/document.xml"));
  else if (ext === ".odt" || ext === ".ods") text = xmlToText(get("content.xml"));
  else if (ext === ".xlsx") {
    const shared = xmlToText(get("xl/sharedStrings.xml"));
    const sheets = [...entries.keys()].filter(k => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort();
    const inline = sheets.map(k => xmlToText(get(k))).join("\n");
    text = [shared, inline].filter(Boolean).join("\n");
  }
  return { text, method: ext.slice(1), status: text ? "ok" : "empty" };
}

async function ocrImage(path: string, deadline?: number): Promise<ExtractResult> {
  if (!(await toolAvailable("tesseract", deadline))) {
    return { text: "", method: "none", status: "ocr_unavailable", detail: "tesseract not installed on device" };
  }
  try {
    const text = await run("tesseract", [path, "stdout", "-l", "deu+eng"], undefined, deadline);
    return { text: text.trim(), method: "ocr", status: text.trim() ? "ok" : "empty" };
  } catch (e) {
    return { text: "", method: "ocr", status: "error", detail: String((e as Error).message).slice(0, 200) };
  }
}

// The built-in reader holds the whole file in memory.
const BUILTIN_PDF_MAX = 64 * 1024 * 1024;

async function extractPdf(path: string, deadline?: number): Promise<ExtractResult> {
  // Starting the extractor is also the availability check. A separate
  // --version process on every miss would double the number of launches.
  let text = "", method = "pdftotext", note: string | undefined;
  try { text = (await run("pdftotext", ["-layout", path, "-"], undefined, deadline)).trim(); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      return { text: "", method: "pdftotext", status: "error", detail: String((e as Error).message).slice(0, 200) };
    // No pdftotext on this device (usual on Windows and macOS): read the text here.
    method = "pdf-builtin";
    try {
      if ((await stat(path)).size > BUILTIN_PDF_MAX)
        return { text: "", method: "none", status: "parser_unavailable", detail: "PDF is too large for the built-in reader, and pdftotext is not installed on device" };
      // The same minute that an external parser gets.
      const read = await readPdfText(await readFile(path), Math.min(deadline ?? Infinity, Date.now() + 60_000));
      text = read.text.trim();
      if (read.unmapped) note = `${read.unmapped} characters of fonts without Unicode information are left out (pdftotext is not installed on device)`;
      if (text.replace(/\s/g, "").length < 20 && read.unmapped >= 20)
        return { text: "", method: "none", status: "parser_unavailable", detail: "the fonts of this PDF carry no Unicode information; reading it needs pdftotext, which is not installed on device" };
    } catch (inner) {
      const reason = String((inner as Error).message).slice(0, 160);
      // A password or a timeout is final. Anything else pdftotext may still read.
      if ((inner as { code?: string }).code === "TIMEOUT" || /password/.test(reason)) return { text: "", method, status: "error", detail: reason };
      return { text: "", method: "none", status: "parser_unavailable", detail: `built-in PDF reader: ${reason}; pdftotext is not installed on device` };
    }
  }
  if (text.replace(/\s/g, "").length >= 20) return { text, method, status: "ok", ...(note ? { detail: note } : {}) };
  // Vermutlich Scan: OCR nur wenn tesseract + pdftoppm vorhanden, sonst ehrlicher Status.
  if ((await toolAvailable("tesseract", deadline)) && (await toolAvailable("pdftoppm", deadline))) {
    const { mkdtemp, readdir, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = await mkdtemp(join(tmpdir(), "lb-ocr-"));
    try {
      await run("pdftoppm", ["-png", "-r", "200", "-f", "1", "-l", "5", path, join(dir, "page")], undefined, deadline);
      const pages = (await readdir(dir)).sort();
      const parts: string[] = [];
      for (const p of pages) parts.push(await run("tesseract", [join(dir, p), "stdout", "-l", "deu+eng"], undefined, deadline));
      const ocr = parts.join("\n").trim();
      return { text: ocr, method: "ocr", status: ocr ? "ok" : "empty" };
    } catch (e) {
      return { text: "", method: "ocr", status: "error", detail: String((e as Error).message).slice(0, 200) };
    } finally { await rm(dir, { recursive: true, force: true }).catch(() => {}); }
  }
  return { text, method, status: "ocr_unavailable", detail: method === "pdftotext"
    ? "PDF has no embedded text (scan?) and tesseract is not installed"
    : "PDF has no embedded text (scan?); OCR needs pdftoppm and tesseract on the device" };
}

export async function extractText(path: string, deadline?: number): Promise<ExtractResult> {
  const ext = extname(path).toLowerCase();
  try {
    if (TEXT_EXT.has(ext)) {
      const text = await readFile(path, "utf8");
      return { text, method: "text", status: text.trim() ? "ok" : "empty" };
    }
    if (ext === ".pdf") return await extractPdf(path, deadline);
    if ([".docx", ".xlsx", ".odt", ".ods"].includes(ext)) return await extractOffice(path, ext);
    if (IMAGE_EXT.has(ext)) return await ocrImage(path, deadline);
    return { text: "", method: "none", status: "unsupported", detail: `extension ${ext || "(none)"} not supported` };
  } catch (e) {
    return { text: "", method: "none", status: "error", detail: String((e as Error).message).slice(0, 200) };
  }
}
