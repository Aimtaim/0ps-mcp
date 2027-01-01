// Built-in PDF text reader for devices without pdftotext.
//
// It reads what a text search needs from an ordinary PDF: the objects (also
// inside object streams), the page tree, compressed content streams, and
// fonts that carry a ToUnicode map or use a standard encoding. Files that are
// encrypted with an empty user password are opened. Nothing is rendered: a
// scan has no text here, and characters of a font without Unicode information
// are counted as unmapped instead of guessed.
import { createCipheriv, createDecipheriv, createHash } from "node:crypto";
import { constants as zlibConstants, inflateRawSync, inflateSync } from "node:zlib";

export interface PdfText {
  text: string;
  pages: number;
  /** Characters of fonts without Unicode information. They are not in the text. */
  unmapped: number;
  encrypted: boolean;
}

const MAX_PAGES = 5000;
const MAX_TEXT = 8_000_000;
const MAX_STREAM = 64 * 1024 * 1024;
const MAX_OPERATORS = 200_000_000;
// All streams of one file together. A small file can unpack to a very large one.
const MAX_DECODED = 1024 * 1024 * 1024;
const timeout = () => Object.assign(new Error("Document timeout"), { code: "TIMEOUT" });

// --- Objects ---
// A name is a string with its leading slash, a PDF string keeps its bytes as
// one character each, a dictionary is a Map without the slashes of its keys.
type Dict = Map<string, Value>;
interface Ref { r: number; g: number }
interface Str { s: string }
interface Op { op: string }
type Value = number | boolean | null | string | Str | Ref | Op | Value[] | Dict;

const isDict = (v: unknown): v is Dict => v instanceof Map;
const isRef = (v: unknown): v is Ref => typeof v === "object" && v !== null && "r" in v;
const isStr = (v: unknown): v is Str => typeof v === "object" && v !== null && "s" in v;
const isOp = (v: unknown): v is Op => typeof v === "object" && v !== null && "op" in v;

const isSpace = (c: number) => c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0;
const isDelimiter = (c: number) => c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 ||
  c === 123 || c === 125 || c === 47 || c === 37;
const NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
const REF_RE = /^[ \t\r\n\f\0]+(\d{1,5})[ \t\r\n\f\0]+R(?![^\s\0()<>\[\]{}\/%])/;

class Reader {
  pos: number;
  /** refs is off for content streams, which hold no references. */
  constructor(readonly s: string, pos = 0, readonly end = s.length, private refs = true) { this.pos = pos; }

  skip(): void {
    const { s, end } = this;
    while (this.pos < end) {
      const c = s.charCodeAt(this.pos);
      if (c === 37) { while (this.pos < end && s.charCodeAt(this.pos) !== 10 && s.charCodeAt(this.pos) !== 13) this.pos++; }
      else if (isSpace(c)) this.pos++;
      else return;
    }
  }

  /** The next object or operator, undefined at the end of the input. */
  read(depth = 0): Value | undefined {
    if (depth > 64) throw new Error("PDF objects are nested too deeply");
    this.skip();
    const { s, end } = this;
    if (this.pos >= end) return undefined;
    const c = s.charCodeAt(this.pos);
    if (c === 47) return "/" + this.name();
    if (c === 40) return { s: this.literal() };
    if (c === 60) {
      if (s.charCodeAt(this.pos + 1) === 60) { this.pos += 2; return this.dict(depth); }
      return { s: this.hex() };
    }
    if (c === 91) {
      this.pos++;
      const items: Value[] = [];
      for (;;) {
        this.skip();
        if (this.pos >= end) break;
        if (s.charCodeAt(this.pos) === 93) { this.pos++; break; }
        const item = this.read(depth + 1);
        if (item === undefined) break;
        items.push(item);
      }
      return items;
    }
    if (c === 62 && s.charCodeAt(this.pos + 1) === 62) { this.pos += 2; return { op: ">>" }; }
    if (c === 41 || c === 62 || c === 93 || c === 123 || c === 125) { this.pos++; return { op: s[this.pos - 1] }; }
    const start = this.pos;
    while (this.pos < end && !isSpace(s.charCodeAt(this.pos)) && !isDelimiter(s.charCodeAt(this.pos))) this.pos++;
    const word = s.slice(start, this.pos);
    if (NUMBER_RE.test(word)) {
      const value = Number(word);
      if (this.refs && Number.isInteger(value) && value >= 0) {
        const ref = REF_RE.exec(s.slice(this.pos, Math.min(end, this.pos + 24)));
        if (ref) { this.pos += ref[0].length; return { r: value, g: Number(ref[1]) }; }
      }
      return value;
    }
    if (word === "true") return true;
    if (word === "false") return false;
    if (word === "null") return null;
    return { op: word };
  }

  private name(): string {
    const { s, end } = this;
    const start = ++this.pos;
    while (this.pos < end && !isSpace(s.charCodeAt(this.pos)) && !isDelimiter(s.charCodeAt(this.pos))) this.pos++;
    const raw = s.slice(start, this.pos);
    return raw.includes("#") ? raw.replace(/#([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))) : raw;
  }

  private literal(): string {
    const { s, end } = this;
    let out = "", depth = 1, from = ++this.pos;
    while (this.pos < end) {
      const c = s.charCodeAt(this.pos);
      if (c === 92) {
        out += s.slice(from, this.pos);
        const next = s.charCodeAt(++this.pos);
        if (next >= 48 && next <= 55) {
          let code = 0;
          for (let digits = 0; digits < 3 && s.charCodeAt(this.pos) >= 48 && s.charCodeAt(this.pos) <= 55; digits++) {
            code = code * 8 + s.charCodeAt(this.pos++) - 48;
          }
          out += String.fromCharCode(code & 255);
        } else {
          this.pos++;
          if (next === 110) out += "\n";
          else if (next === 114) out += "\r";
          else if (next === 116) out += "\t";
          else if (next === 98) out += "\b";
          else if (next === 102) out += "\f";
          else if (next === 13) { if (s.charCodeAt(this.pos) === 10) this.pos++; }  // a backslash at the line end joins lines
          else if (next !== 10 && !Number.isNaN(next)) out += String.fromCharCode(next);
        }
        from = this.pos;
      } else if (c === 40) { depth++; this.pos++; }
      else if (c === 41) { if (--depth === 0) break; this.pos++; }
      else this.pos++;
    }
    out += s.slice(from, Math.min(this.pos, end));
    this.pos++;
    return out;
  }

  private hex(): string {
    const { s, end } = this;
    let out = "", high = -1;
    this.pos++;
    while (this.pos < end) {
      const c = s.charCodeAt(this.pos++);
      if (c === 62) break;
      const digit = c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1;
      if (digit < 0) continue;
      if (high < 0) high = digit;
      else { out += String.fromCharCode(high * 16 + digit); high = -1; }
    }
    return high < 0 ? out : out + String.fromCharCode(high * 16);
  }

  private dict(depth: number): Dict {
    const map: Dict = new Map();
    for (;;) {
      const key = this.read(depth + 1);
      if (key === undefined || (isOp(key) && key.op === ">>")) break;
      if (typeof key !== "string") continue;
      const value = this.read(depth + 1);
      if (value === undefined) break;
      if (isOp(value)) {
        if (value.op === ">>") break;
        map.set(key.slice(1), null);
      } else map.set(key.slice(1), value);
    }
    return map;
  }
}

// --- Stream filters ---
class Bytes {
  private buf = Buffer.alloc(4096);
  length = 0;
  push(byte: number): void {
    if (this.length === this.buf.length) {
      if (this.length >= MAX_STREAM) throw new Error("PDF stream is too large");
      const grown = Buffer.alloc(this.buf.length * 2);
      this.buf.copy(grown);
      this.buf = grown;
    }
    this.buf[this.length++] = byte;
  }
  done(): Buffer { return this.buf.subarray(0, this.length); }
}

function inflate(data: Buffer): Buffer {
  // Z_SYNC_FLUSH accepts a stream that was cut off and keeps what it held.
  const options = { finishFlush: zlibConstants.Z_SYNC_FLUSH, maxOutputLength: MAX_STREAM };
  try { return inflateSync(data, options); }
  catch {
    // Some writers damage the two header bytes or the checksum.
    try { return inflateRawSync(data.subarray(2), options); } catch { return Buffer.alloc(0); }
  }
}

function lzw(data: Buffer, early: boolean): Buffer {
  const prefix = new Int16Array(4096), suffix = new Uint8Array(4096), stack = new Uint8Array(4098);
  const out = new Bytes();
  let width = 9, next = 258, previous = -1, bits = 0, acc = 0, first = 0;
  for (let i = 0; i < data.length || bits >= width; ) {
    while (bits < width && i < data.length) { acc = (acc << 8) | data[i++]; bits += 8; }
    if (bits < width) break;
    const code = (acc >> (bits - width)) & ((1 << width) - 1);
    bits -= width;
    acc &= (1 << bits) - 1;
    if (code === 256) { width = 9; next = 258; previous = -1; continue; }
    if (code === 257) break;
    let current = code, depth = 0;
    if (code >= next) {
      // The code that is being defined right now: the last text plus its first byte.
      if (previous < 0 || code > next) break;
      stack[depth++] = first;
      current = previous;
    }
    while (current >= 258 && depth < 4097) { stack[depth++] = suffix[current]; current = prefix[current]; }
    first = current;
    stack[depth++] = current;
    while (depth) out.push(stack[--depth]);
    if (previous >= 0 && next < 4096) { prefix[next] = previous; suffix[next] = first; next++; }
    previous = code;
    if (next + (early ? 1 : 0) >= (1 << width) && width < 12) width++;
  }
  return out.done();
}

function ascii85(data: Buffer): Buffer {
  const out = new Bytes();
  let tuple = 0, count = 0;
  for (let i = data[0] === 60 && data[1] === 126 ? 2 : 0; i < data.length; i++) {
    const c = data[i];
    if (c === 126) break;
    if (c === 122 && count === 0) { for (let k = 0; k < 4; k++) out.push(0); continue; }
    if (c < 33 || c > 117) continue;
    tuple = tuple * 85 + (c - 33);
    if (++count === 5) {
      for (let shift = 24; shift >= 0; shift -= 8) out.push((tuple >>> shift) & 255);
      tuple = 0;
      count = 0;
    }
  }
  if (count > 1) {
    for (let k = count; k < 5; k++) tuple = tuple * 85 + 84;
    for (let k = 0; k < count - 1; k++) out.push((tuple >>> (24 - 8 * k)) & 255);
  }
  return out.done();
}

function asciiHex(data: Buffer): Buffer {
  const out = new Bytes();
  let high = -1;
  for (const c of data) {
    if (c === 62) break;
    const digit = c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1;
    if (digit < 0) continue;
    if (high < 0) high = digit;
    else { out.push(high * 16 + digit); high = -1; }
  }
  if (high >= 0) out.push(high * 16);
  return out.done();
}

function runLength(data: Buffer): Buffer {
  const out = new Bytes();
  for (let i = 0; i < data.length; ) {
    const n = data[i++];
    if (n === 128) break;
    if (n < 128) for (let k = 0; k <= n && i < data.length; k++) out.push(data[i++]);
    else { const byte = data[i++] ?? 0; for (let k = 0; k < 257 - n; k++) out.push(byte); }
  }
  return out.done();
}

/** Undo the PNG row filters that some writers put in front of Flate and LZW data. */
function unpredict(data: Buffer, predictor: number, columns: number, colors: number, bits: number): Buffer {
  if (predictor < 10) return data;
  const pixel = Math.max(1, (colors * bits + 7) >> 3), row = (columns * colors * bits + 7) >> 3;
  if (row <= 0) return data;
  const out = Buffer.alloc(Math.floor(data.length / (row + 1)) * row);
  for (let i = 0, o = 0; i + row < data.length; i += row + 1, o += row) {
    const type = data[i];
    for (let x = 0; x < row; x++) {
      const left = x >= pixel ? out[o + x - pixel] : 0, up = o >= row ? out[o - row + x] : 0;
      const corner = x >= pixel && o >= row ? out[o - row + x - pixel] : 0;
      let value = data[i + 1 + x];
      if (type === 1) value += left;
      else if (type === 2) value += up;
      else if (type === 3) value += (left + up) >> 1;
      else if (type === 4) {
        const p = left + up - corner, a = Math.abs(p - left), b = Math.abs(p - up), c = Math.abs(p - corner);
        value += a <= b && a <= c ? left : b <= c ? up : corner;
      }
      out[o + x] = value & 255;
    }
  }
  return out;
}

// --- Encryption (standard security handler, empty user password) ---
const PASSWORD_PAD = Buffer.from("28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a", "hex");
const md5 = (...parts: Buffer[]) => { const hash = createHash("md5"); for (const part of parts) hash.update(part); return hash.digest(); };

function rc4(key: Buffer, data: Buffer): Buffer {
  const box = new Uint8Array(256);
  for (let i = 0; i < 256; i++) box[i] = i;
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + box[i] + key[i % key.length]) & 255;
    const t = box[i]; box[i] = box[j]; box[j] = t;
  }
  const out = Buffer.alloc(data.length);
  for (let k = 0, i = 0, j = 0; k < data.length; k++) {
    i = (i + 1) & 255;
    j = (j + box[i]) & 255;
    const t = box[i]; box[i] = box[j]; box[j] = t;
    out[k] = data[k] ^ box[(box[i] + box[j]) & 255];
  }
  return out;
}

function aesCbc(cipher: "aes-128-cbc" | "aes-256-cbc", key: Buffer, data: Buffer): Buffer {
  if (data.length < 32) return Buffer.alloc(0);
  const body = data.subarray(16, 16 + ((data.length - 16) & ~15));
  try {
    const d = createDecipheriv(cipher, key, data.subarray(0, 16));
    return Buffer.concat([d.update(body), d.final()]);
  } catch {
    // Wrong padding at the end: keep the blocks as they are.
    const d = createDecipheriv(cipher, key, data.subarray(0, 16));
    d.setAutoPadding(false);
    return Buffer.concat([d.update(body), d.final()]);
  }
}

/** The key hash of PDF 2.0 (ISO 32000-2, algorithm 2.B) for a user password. */
function hash2B(password: Buffer, salt: Buffer): Buffer {
  let k = createHash("sha256").update(password).update(salt).digest();
  let last = 0;
  for (let round = 0; round < 64 || last > round - 32; round++) {
    const block = Buffer.concat([password, k]);
    const cipher = createCipheriv("aes-128-cbc", k.subarray(0, 16), k.subarray(16, 32));
    cipher.setAutoPadding(false);
    const e = Buffer.concat([cipher.update(Buffer.concat(Array<Buffer>(64).fill(block))), cipher.final()]);
    let mod = 0;
    for (let i = 0; i < 16; i++) mod = (mod + e[i]) % 3;
    k = createHash(mod === 0 ? "sha256" : mod === 1 ? "sha384" : "sha512").update(e).digest();
    last = e[e.length - 1];
  }
  return k.subarray(0, 32);
}

class Crypt {
  private constructor(private key: Buffer, private method: "none" | "rc4" | "aes128" | "aes256") {}

  /** Throws when the file needs a password or uses another scheme. */
  static open(doc: Doc, trailer: Dict): Crypt | undefined {
    const enc = doc.dict(trailer.get("Encrypt"));
    if (!enc) return undefined;
    const bytes = (name: string) => { const v = doc.get(enc.get(name)); return Buffer.from(isStr(v) ? v.s : "", "latin1"); };
    const number = (name: string, fallback: number) => { const v = doc.get(enc.get(name)); return typeof v === "number" ? v : fallback; };
    if (doc.get(enc.get("Filter")) !== "/Standard") throw new Error("PDF is protected in a way this reader does not know");
    const version = number("V", 0), revision = number("R", 2), user = bytes("U");
    let method: "none" | "rc4" | "aes128" | "aes256" = version >= 5 ? "aes256" : "rc4";
    if (version >= 4) {
      const name = doc.get(enc.get("StmF"));
      const filter = typeof name === "string" ? doc.dict(doc.dict(enc.get("CF"))?.get(name.slice(1))) : undefined;
      const mode = doc.get(filter?.get("CFM"));
      method = !filter || mode === "/None" ? "none" : mode === "/AESV3" ? "aes256" : mode === "/AESV2" ? "aes128" : "rc4";
    }
    const locked = () => new Error("PDF is password-protected");
    if (version >= 5) {
      const empty = Buffer.alloc(0);
      const hash = (salt: Buffer) => revision >= 6 ? hash2B(empty, salt) : createHash("sha256").update(salt).digest();
      if (user.length < 48 || !hash(user.subarray(32, 40)).equals(user.subarray(0, 32))) throw locked();
      const d = createDecipheriv("aes-256-cbc", hash(user.subarray(40, 48)), Buffer.alloc(16));
      d.setAutoPadding(false);
      return new Crypt(Buffer.concat([d.update(bytes("UE").subarray(0, 32)), d.final()]), method);
    }
    const id = doc.get(trailer.get("ID"));
    const first = Array.isArray(id) ? doc.get(id[0]) : undefined;
    const fileId = Buffer.from(isStr(first) ? first.s : "", "latin1");
    const length = revision === 2 ? 5 : Math.min(16, Math.max(5, number("Length", version === 4 ? 128 : 40) >> 3));
    const permissions = Buffer.alloc(4);
    permissions.writeInt32LE(number("P", 0) | 0);
    const plainMetadata = revision >= 4 && doc.get(enc.get("EncryptMetadata")) === false;
    let key = md5(PASSWORD_PAD, bytes("O").subarray(0, 32), permissions, fileId, plainMetadata ? Buffer.alloc(4, 255) : Buffer.alloc(0));
    if (revision >= 3) for (let i = 0; i < 50; i++) key = md5(key.subarray(0, length));
    key = key.subarray(0, length);
    // The key from the empty password must reproduce /U, otherwise a password is needed.
    if (revision === 2) {
      if (!rc4(key, PASSWORD_PAD).equals(user.subarray(0, 32))) throw locked();
    } else {
      let check = rc4(key, md5(PASSWORD_PAD, fileId));
      for (let i = 1; i <= 19; i++) check = rc4(Buffer.from(key.map(byte => byte ^ i)), check);
      if (!check.equals(user.subarray(0, 16))) throw locked();
    }
    return new Crypt(key, method);
  }

  stream(num: number, gen: number, data: Buffer): Buffer {
    if (this.method === "none") return data;
    if (this.method === "aes256") return aesCbc("aes-256-cbc", this.key, data);
    const salt = Buffer.from([num & 255, (num >> 8) & 255, (num >> 16) & 255, gen & 255, (gen >> 8) & 255]);
    const key = md5(this.key, salt, this.method === "aes128" ? Buffer.from("sAlT") : Buffer.alloc(0))
      .subarray(0, Math.min(16, this.key.length + 5));
    return this.method === "aes128" ? aesCbc("aes-128-cbc", key, data) : rc4(key, data);
  }
}

// --- Document ---
interface Obj { pos: number; gen: number; value: Value; stream?: [number, number] }

class Doc {
  readonly s: string;
  readonly objects = new Map<number, Obj>();
  readonly crypt?: Crypt;
  private readonly catalog?: Dict;
  private readonly small = new Map<number, Buffer>();
  private decoded = 0;

  constructor(private readonly buf: Buffer) {
    this.s = buf.toString("latin1");
    this.scan();
    const trailer = this.trailer();
    if (trailer) this.crypt = Crypt.open(this, trailer);
    this.unpack();
    this.catalog = this.dict(trailer?.get("Root")) ??
      [...this.objects.values()].map(o => o.value).find((v): v is Dict => isDict(v) && v.get("Type") === "/Catalog");
  }

  /** Follows references. undefined for a missing object. */
  get(value: Value | undefined): Value | undefined {
    for (let i = 0; i < 32 && isRef(value); i++) value = this.objects.get(value.r)?.value;
    return isRef(value) ? undefined : value;
  }
  dict(value: Value | undefined): Dict | undefined { const v = this.get(value); return isDict(v) ? v : undefined; }
  number(value: Value | undefined, fallback: number): number { const v = this.get(value); return typeof v === "number" ? v : fallback; }

  /** The decoded data of the stream a reference points to. */
  data(value: Value | undefined): Buffer | undefined {
    let obj: Obj | undefined, num = -1;
    for (let i = 0; i < 32 && isRef(value); i++) { num = value.r; obj = this.objects.get(num); value = obj?.value; }
    if (!obj?.stream || !isDict(obj.value)) return undefined;
    // Small streams are kept: a letterhead form is drawn on every page.
    const kept = this.small.get(num);
    if (kept) return kept;
    const data = this.decode(obj, num);
    if (data) {
      if ((this.decoded += data.length) > MAX_DECODED) throw new Error("PDF unpacks to more data than this reader handles");
      if (data.length <= 131_072 && this.small.size < 128) this.small.set(num, data);
    }
    return data;
  }

  private decode(obj: Obj, num: number): Buffer | undefined {
    const dict = obj.value as Dict;
    let data: Buffer = this.buf.subarray(obj.stream![0], obj.stream![1]);
    if (this.crypt && dict.get("Type") !== "/XRef") data = this.crypt.stream(num, obj.gen, data);
    const filter = this.get(dict.get("Filter"));
    const filters = filter === undefined || filter === null ? [] : Array.isArray(filter) ? filter : [filter];
    const parms = this.get(dict.get("DecodeParms"));
    for (let i = 0; i < filters.length; i++) {
      const name = this.get(filters[i]), parm = this.dict(Array.isArray(parms) ? parms[i] : parms);
      const rows = (decoded: Buffer) => unpredict(decoded, this.number(parm?.get("Predictor"), 1),
        this.number(parm?.get("Columns"), 1), this.number(parm?.get("Colors"), 1), this.number(parm?.get("BitsPerComponent"), 8));
      if (name === "/FlateDecode" || name === "/Fl") data = rows(inflate(data));
      else if (name === "/LZWDecode" || name === "/LZW") data = rows(lzw(data, this.number(parm?.get("EarlyChange"), 1) !== 0));
      else if (name === "/ASCII85Decode" || name === "/A85") data = ascii85(data);
      else if (name === "/ASCIIHexDecode" || name === "/AHx") data = asciiHex(data);
      else if (name === "/RunLengthDecode" || name === "/RL") data = runLength(data);
      else if (name !== "/Crypt") return undefined;   // an image or another format without text
    }
    return data;
  }

  /** Pages in reading order, each with the resources it inherits. */
  pages(): { page: Dict; resources?: Dict }[] {
    const out: { page: Dict; resources?: Dict }[] = [], seen = new Set<Dict>();
    const walk = (node: Dict | undefined, inherited: Dict | undefined, depth: number) => {
      if (!node || seen.has(node) || depth > 64 || out.length >= MAX_PAGES) return;
      seen.add(node);
      const resources = this.dict(node.get("Resources")) ?? inherited;
      const kids = this.get(node.get("Kids"));
      if (Array.isArray(kids)) for (const kid of kids) walk(this.dict(kid), resources, depth + 1);
      else if (node.has("Contents") || node.get("Type") === "/Page") out.push({ page: node, resources });
    };
    walk(this.dict(this.catalog?.get("Pages")), undefined, 0);
    if (!out.length) {
      // No usable page tree: take the page objects in file order.
      for (const obj of [...this.objects.values()].sort((a, b) => a.pos - b.pos)) {
        if (isDict(obj.value) && obj.value.get("Type") === "/Page" && out.length < MAX_PAGES) {
          out.push({ page: obj.value, resources: this.dict(obj.value.get("Resources")) });
        }
      }
    }
    return out;
  }

  // The cross-reference table is not used. Every "n g obj" in the file is
  // read in order and a later one replaces an earlier one, which is also how
  // appended updates work. That reads files with a damaged table as well.
  private scan(): void {
    const { s } = this;
    const header = /(\d{1,10})[ \t\r\n\f\0]+(\d{1,5})[ \t\r\n\f\0]+obj(?![A-Za-z0-9])/g;
    for (let m: RegExpExecArray | null; (m = header.exec(s)); ) {
      const reader = new Reader(s, header.lastIndex);
      let value: Value | undefined;
      try { value = reader.read(); } catch { continue; }
      if (value === undefined) break;
      const obj: Obj = { pos: m.index, gen: Number(m[2]), value };
      if (isDict(value)) {
        reader.skip();
        if (s.startsWith("stream", reader.pos)) {
          let start = reader.pos + 6;
          if (s.charCodeAt(start) === 13) start++;
          if (s.charCodeAt(start) === 10) start++;
          const length = value.get("Length");
          let end = -1;
          if (typeof length === "number" && length >= 0 &&
              /^[\r\n \t]{0,3}endstream/.test(s.slice(start + length, start + length + 12))) end = start + length;
          if (end < 0) {
            // The length is a reference or wrong: the keyword ends the data.
            end = s.indexOf("endstream", start);
            if (end < 0) end = s.length;
            else {
              if (s.charCodeAt(end - 1) === 10) end--;
              if (s.charCodeAt(end - 1) === 13) end--;
            }
          }
          obj.stream = [start, Math.max(start, end)];
          header.lastIndex = obj.stream[1];
        }
      }
      this.objects.set(Number(m[1]), obj);
    }
  }

  /** Objects that are stored inside object streams. */
  private unpack(): void {
    for (const [num, container] of [...this.objects]) {
      const dict = container.value;
      if (!isDict(dict) || dict.get("Type") !== "/ObjStm" || !container.stream) continue;
      const data = this.data({ r: num, g: container.gen })?.toString("latin1");
      if (!data) continue;
      const count = this.number(dict.get("N"), 0), first = this.number(dict.get("First"), 0);
      const index = new Reader(data, 0, Math.min(first, data.length));
      for (let i = 0; i < count; i++) {
        const id = index.read(), offset = index.read();
        if (typeof id !== "number" || typeof offset !== "number") break;
        const existing = this.objects.get(id);
        if (existing && existing.pos > container.pos) continue;
        try {
          const value = new Reader(data, first + offset).read();
          if (value !== undefined && !isOp(value)) this.objects.set(id, { pos: container.pos, gen: 0, value });
        } catch { /* one damaged object does not hide the others */ }
      }
    }
  }

  private trailer(): Dict | undefined {
    let best: Dict | undefined, at = -1;
    const keyword = /trailer[\s\0]*<</g;
    for (let m: RegExpExecArray | null; (m = keyword.exec(this.s)); ) {
      try {
        const dict = new Reader(this.s, keyword.lastIndex - 2).read();
        if (isDict(dict) && dict.has("Root") && m.index > at) { best = dict; at = m.index; }
      } catch { /* not a dictionary */ }
    }
    for (const obj of this.objects.values()) {
      if (isDict(obj.value) && obj.value.get("Type") === "/XRef" && obj.value.has("Root") && obj.pos > at) { best = obj.value; at = obj.pos; }
    }
    return best;
  }
}

// --- Fonts ---
// The text encodings of the PDF standard, one entry per code. The upper
// halves are listed, the lower half is ASCII.
const encodingTable = (upper: string, curlyQuotes = false): string[] => {
  const table: string[] = [];
  for (let code = 0; code < 256; code++) {
    const ch = code < 128 ? String.fromCharCode(code) : upper[code - 128];
    table.push(code < 32 || code === 127 || ch === "\0" ? "" : ch);
  }
  if (curlyQuotes) { table[0x27] = "\u2019"; table[0x60] = "\u2018"; }
  return table;
};
const STANDARD_ENCODING = encodingTable(
  "\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\u00a1\u00a2\u00a3\u2044\u00a5\u0192\u00a7\u00a4\u0027\u201c\u00ab\u2039\u203a\ufb01\ufb02\0\u2013\u2020\u2021\u00b7\0\u00b6\u2022\u201a\u201e\u201d\u00bb\u2026\u2030\0\u00bf\0\u0060\u00b4\u02c6\u02dc\u00af\u02d8\u02d9\u00a8\0\u02da\u00b8\0\u02dd\u02db\u02c7\u2014\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\u00c6\0\u00aa\0\0\0\0\u0141\u00d8\u0152\u00ba\0\0\0\0\0\u00e6\0\0\0\u0131\0\0\u0142\u00f8\u0153\u00df\0\0\0\0", true);
const WIN_ENCODING = encodingTable(
  "\u20ac\0\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\0\u017d\0\0\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\0\u017e\u0178\u0020\u00a1\u00a2\u00a3\u00a4\u00a5\u00a6\u00a7\u00a8\u00a9\u00aa\u00ab\u00ac\u002d\u00ae\u00af\u00b0\u00b1\u00b2\u00b3\u00b4\u00b5\u00b6\u00b7\u00b8\u00b9\u00ba\u00bb\u00bc\u00bd\u00be\u00bf\u00c0\u00c1\u00c2\u00c3\u00c4\u00c5\u00c6\u00c7\u00c8\u00c9\u00ca\u00cb\u00cc\u00cd\u00ce\u00cf\u00d0\u00d1\u00d2\u00d3\u00d4\u00d5\u00d6\u00d7\u00d8\u00d9\u00da\u00db\u00dc\u00dd\u00de\u00df\u00e0\u00e1\u00e2\u00e3\u00e4\u00e5\u00e6\u00e7\u00e8\u00e9\u00ea\u00eb\u00ec\u00ed\u00ee\u00ef\u00f0\u00f1\u00f2\u00f3\u00f4\u00f5\u00f6\u00f7\u00f8\u00f9\u00fa\u00fb\u00fc\u00fd\u00fe\u00ff");
const MAC_ENCODING = encodingTable(
  "\u00c4\u00c5\u00c7\u00c9\u00d1\u00d6\u00dc\u00e1\u00e0\u00e2\u00e4\u00e3\u00e5\u00e7\u00e9\u00e8\u00ea\u00eb\u00ed\u00ec\u00ee\u00ef\u00f1\u00f3\u00f2\u00f4\u00f6\u00f5\u00fa\u00f9\u00fb\u00fc\u2020\u00b0\u00a2\u00a3\u00a7\u2022\u00b6\u00df\u00ae\u00a9\u2122\u00b4\u00a8\u2260\u00c6\u00d8\u221e\u00b1\u2264\u2265\u00a5\u00b5\u2202\u2211\u220f\u03c0\u222b\u00aa\u00ba\u03a9\u00e6\u00f8\u00bf\u00a1\u00ac\u221a\u0192\u2248\u2206\u00ab\u00bb\u2026\u0020\u00c0\u00c3\u00d5\u0152\u0153\u2013\u2014\u201c\u201d\u2018\u2019\u00f7\u25ca\u00ff\u0178\u2044\u00a4\u2039\u203a\ufb01\ufb02\u2021\u00b7\u201a\u201e\u2030\u00c2\u00ca\u00c1\u00cb\u00c8\u00cd\u00ce\u00cf\u00cc\u00d3\u00d4\0\u00d2\u00da\u00db\u00d9\u0131\u02c6\u02dc\u00af\u02d8\u02d9\u02da\u00b8\u02dd\u02db\u02c7");
const EMPTY_ENCODING: string[] = Array<string>(256).fill("");

// Glyph names of the standard Latin character set and common additions.
// Accented letters are composed from their parts (Aacute, ccedilla).
const GLYPH_NAMES: Record<string, string> = {};
for (const pair of ("space:20 exclam:21 quotedbl:22 numbersign:23 dollar:24 percent:25 ampersand:26 quotesingle:27 " +
  "parenleft:28 parenright:29 asterisk:2a plus:2b comma:2c hyphen:2d period:2e slash:2f zero:30 one:31 two:32 three:33 " +
  "four:34 five:35 six:36 seven:37 eight:38 nine:39 colon:3a semicolon:3b less:3c equal:3d greater:3e question:3f at:40 " +
  "bracketleft:5b backslash:5c bracketright:5d asciicircum:5e underscore:5f grave:60 braceleft:7b bar:7c braceright:7d " +
  "asciitilde:7e nbspace:20 nonbreakingspace:20 exclamdown:a1 cent:a2 sterling:a3 currency:a4 yen:a5 brokenbar:a6 " +
  "section:a7 dieresis:a8 copyright:a9 ordfeminine:aa guillemotleft:ab logicalnot:ac sfthyphen:2d softhyphen:2d " +
  "registered:ae macron:af degree:b0 plusminus:b1 twosuperior:b2 threesuperior:b3 acute:b4 mu:b5 paragraph:b6 " +
  "periodcentered:b7 middot:b7 cedilla:b8 onesuperior:b9 ordmasculine:ba guillemotright:bb onequarter:bc onehalf:bd " +
  "threequarters:be questiondown:bf AE:c6 Eth:d0 multiply:d7 Oslash:d8 Thorn:de germandbls:df ae:e6 eth:f0 divide:f7 " +
  "oslash:f8 thorn:fe Dcroat:110 dcroat:111 Hbar:126 hbar:127 dotlessi:131 IJ:132 ij:133 kgreenlandic:138 Ldot:13f " +
  "ldot:140 Lslash:141 lslash:142 napostrophe:149 Eng:14a eng:14b OE:152 oe:153 Tbar:166 tbar:167 longs:17f florin:192 " +
  "dotlessj:237 circumflex:2c6 caron:2c7 breve:2d8 dotaccent:2d9 ring:2da ogonek:2db tilde:2dc hungarumlaut:2dd " +
  "endash:2013 emdash:2014 quoteleft:2018 quoteright:2019 quotesinglbase:201a quotedblleft:201c quotedblright:201d " +
  "quotedblbase:201e dagger:2020 daggerdbl:2021 bullet:2022 ellipsis:2026 perthousand:2030 guilsinglleft:2039 " +
  "guilsinglright:203a fraction:2044 Euro:20ac euro:20ac trademark:2122 Omega:2126 arrowleft:2190 arrowup:2191 " +
  "arrowright:2192 arrowdown:2193 arrowboth:2194 partialdiff:2202 Delta:2206 product:220f summation:2211 minus:2212 " +
  "radical:221a infinity:221e integral:222b approxequal:2248 notequal:2260 lessequal:2264 greaterequal:2265 " +
  "lozenge:25ca spade:2660 club:2663 heart:2665 diamond:2666").split(" ")) {
  const [name, hex] = pair.split(":");
  GLYPH_NAMES[name] = String.fromCharCode(parseInt(hex, 16));
}
Object.assign(GLYPH_NAMES, { ff: "ff", fi: "fi", fl: "fl", ffi: "ffi", ffl: "ffl" });
// Greek, in the order of the alphabet from U+0391 and U+03B1. Delta, Omega and
// mu keep the code points above, as in the Adobe list.
"Alpha Beta Gamma - Epsilon Zeta Eta Theta Iota Kappa Lambda Mu Nu Xi Omicron Pi Rho - Sigma Tau Upsilon Phi Chi Psi"
  .split(" ").forEach((name, i) => { if (name !== "-") GLYPH_NAMES[name] = String.fromCharCode(0x391 + i); });
"alpha beta gamma delta epsilon zeta eta theta iota kappa lambda - nu xi omicron pi rho sigma1 sigma tau upsilon phi chi psi omega"
  .split(" ").forEach((name, i) => { if (name !== "-") GLYPH_NAMES[name] = String.fromCharCode(0x3b1 + i); });

const ACCENTS: Record<string, number> = {
  grave: 0x300, acute: 0x301, circumflex: 0x302, tilde: 0x303, macron: 0x304, breve: 0x306, dotaccent: 0x307,
  dieresis: 0x308, ring: 0x30a, hungarumlaut: 0x30b, caron: 0x30c, cedilla: 0x327, ogonek: 0x328,
};
const ACCENTED_RE = new RegExp("^([A-Za-z])(" + Object.keys(ACCENTS).join("|") + "|commaaccent)$");

/** The text of a glyph name, "" when the name says nothing about it. */
export function glyphText(name: string): string {
  const known = GLYPH_NAMES[name];
  if (known !== undefined) return known;
  if (name.length === 1) return /[A-Za-z]/.test(name) ? name : "";
  const dot = name.indexOf(".");
  if (dot > 0) return glyphText(name.slice(0, dot));               // a.sc, one.oldstyle
  if (name.includes("_")) return name.split("_").map(glyphText).join("");  // f_f_i
  let m = /^uni((?:[0-9A-Fa-f]{4})+)$/.exec(name);
  if (m) return m[1].match(/.{4}/g)!.map(hex => String.fromCharCode(parseInt(hex, 16))).join("");
  m = /^u([0-9A-Fa-f]{4,6})$/.exec(name);
  if (m) { const code = parseInt(m[1], 16); return code <= 0x10ffff ? String.fromCodePoint(code) : ""; }
  m = /^afii100(\d\d)$/.exec(name);
  if (m) {
    // Cyrillic: 17 to 49 are the capitals from U+0410, 65 to 97 the small letters, 23 and 71 are Io.
    const n = Number(m[1]);
    if (n === 23) return "\u0401";
    if (n === 71) return "\u0451";
    if (n >= 17 && n <= 49) return String.fromCharCode(0x410 + n - 17 - (n > 23 ? 1 : 0));
    if (n >= 65 && n <= 97) return String.fromCharCode(0x430 + n - 65 - (n > 71 ? 1 : 0));
    return "";
  }
  m = ACCENTED_RE.exec(name);
  if (m) {
    // "commaaccent" is a cedilla in Unicode except below S and s.
    const mark = m[2] === "commaaccent" ? (/[Ss]/.test(m[1]) ? 0x326 : 0x327) : ACCENTS[m[2]];
    const text = (m[1] + String.fromCharCode(mark)).normalize("NFC");
    return text.length === 1 ? text : "";
  }
  return "";
}

const NO_TEXT = "\uffff\uffff";

class CMap {
  private chars = new Map<number, string>();
  private ranges: { lo: number; hi: number; base: string }[] = [];

  constructor(data: string) {
    const code = (bytes: string) => { let n = 0; for (let i = 0; i < bytes.length && i < 4; i++) n = n * 256 + bytes.charCodeAt(i); return n; };
    const text = (bytes: string) => {
      if (bytes.length === 1) return bytes;
      let out = "";
      for (let i = 0; i + 1 < bytes.length; i += 2) out += String.fromCharCode(bytes.charCodeAt(i) * 256 + bytes.charCodeAt(i + 1));
      return out;
    };
    const reader = new Reader(data, 0, data.length, false);
    for (let token: Value | undefined; (token = reader.read()) !== undefined; ) {
      if (!isOp(token)) continue;
      if (token.op === "beginbfchar") {
        for (;;) {
          const source = reader.read();
          if (!isStr(source)) break;
          const target = reader.read();
          if (isStr(target)) this.chars.set(code(source.s), text(target.s));
          else if (typeof target === "string") this.chars.set(code(source.s), glyphText(target.slice(1)));
          else break;
        }
      } else if (token.op === "beginbfrange") {
        for (;;) {
          const low = reader.read();
          if (!isStr(low)) break;
          const high = reader.read(), target = reader.read();
          if (!isStr(high) || target === undefined) break;
          const lo = code(low.s), hi = code(high.s);
          if (hi < lo || hi - lo > 0xffff) continue;
          if (Array.isArray(target)) target.forEach((item, i) => { if (isStr(item) && lo + i <= hi) this.chars.set(lo + i, text(item.s)); });
          else if (isStr(target) && target.s && this.ranges.length < 4096) this.ranges.push({ lo, hi, base: text(target.s) });
        }
      }
    }
  }

  get(code: number): string | undefined {
    const hit = this.chars.get(code);
    if (hit !== undefined) return hit === NO_TEXT ? undefined : hit;
    let found: string | undefined;
    for (const range of this.ranges) {
      if (code >= range.lo && code <= range.hi) {
        const base = range.base, last = base.length - 1;
        found = base.slice(0, last) + String.fromCharCode((base.charCodeAt(last) + code - range.lo) & 0xffff);
        break;
      }
    }
    // Each code walks the ranges once.
    if (this.chars.size < 0x20000) this.chars.set(code, found ?? NO_TEXT);
    return found;
  }
}

interface Font {
  /** Two bytes per character (composite fonts). */
  wide: boolean;
  /** No width table: advances are estimates. */
  rough: boolean;
  text(code: number): string | undefined;
  /** Advance in thousandths of the font size. */
  width(code: number): number;
}

// Without a width table the advance is estimated from the shape of the letter.
function roughWidth(code: number): number {
  if (code === 32) return 280;
  const ch = String.fromCharCode(code);
  if ("iljtfI.,;:'|!()[]".includes(ch)) return 280;
  if ("mwMW@%".includes(ch)) return 860;
  return code >= 65 && code <= 90 ? 680 : 530;
}

function makeFont(doc: Doc, dict: Dict): Font {
  const subtype = doc.get(dict.get("Subtype"));
  const mapData = doc.data(dict.get("ToUnicode"));
  const cmap = mapData ? new CMap(mapData.toString("latin1")) : undefined;
  if (subtype === "/Type0") {
    const descendants = doc.get(dict.get("DescendantFonts"));
    const cid = doc.dict(Array.isArray(descendants) ? descendants[0] : dict.get("DescendantFonts"));
    const standard = doc.number(cid?.get("DW"), 1000), widths = new Map<number, number>();
    let filled = 0;
    const list = doc.get(cid?.get("W"));
    if (Array.isArray(list)) {
      for (let i = 0; i < list.length; ) {
        const first = doc.get(list[i]), second = doc.get(list[i + 1]);
        if (typeof first !== "number") break;
        if (Array.isArray(second)) {
          second.forEach((item, k) => { const w = doc.get(item); if (typeof w === "number") widths.set(first + k, w); });
          i += 2;
        } else {
          const w = doc.get(list[i + 2]);
          if (typeof second === "number" && typeof w === "number" && second - first < 0x10000 && (filled += second - first + 1) < 0x40000) {
            for (let c = first; c <= second; c++) widths.set(c, w);
          }
          i += 3;
        }
      }
    }
    // Without a ToUnicode map only encodings whose codes are Unicode can be read.
    const encoding = doc.get(dict.get("Encoding"));
    const unicode = typeof encoding === "string" && /UCS2|UTF16/.test(encoding);
    return {
      wide: true, rough: false,
      text: code => cmap?.get(code) ?? (unicode ? String.fromCharCode(code) : undefined),
      width: code => widths.get(code) ?? standard,
    };
  }

  const baseFont = String(doc.get(dict.get("BaseFont")) ?? "");
  const encoding = doc.get(dict.get("Encoding"));
  // The built-in encoding of a symbol font is not text.
  const symbols = /Symbol|Dingbats|Wingdings|Webdings/i.test(baseFont) && !isDict(encoding);
  let table = subtype === "/Type3" || symbols ? EMPTY_ENCODING : subtype === "/TrueType" ? WIN_ENCODING : STANDARD_ENCODING;
  const named = (name: Value | undefined) => name === "/WinAnsiEncoding" ? WIN_ENCODING : name === "/MacRomanEncoding" ? MAC_ENCODING :
    name === "/StandardEncoding" ? STANDARD_ENCODING : undefined;
  // Bitmap fonts from TeX name their glyphs after the character code (a65).
  const numbered = (name: string) => {
    const code = subtype === "/Type3" ? Number(/^\/a(\d{1,3})$/.exec(name)?.[1] ?? -1) : -1;
    return (code >= 32 && code < 127) || (code >= 160 && code < 256) ? String.fromCharCode(code) : "";
  };
  if (typeof encoding === "string") table = named(encoding) ?? table;
  else if (isDict(encoding)) {
    table = (named(doc.get(encoding.get("BaseEncoding"))) ?? table).slice();
    const differences = doc.get(encoding.get("Differences"));
    let code = 0;
    if (Array.isArray(differences)) {
      for (const item of differences) {
        const entry = doc.get(item);
        if (typeof entry === "number") code = entry;
        else if (typeof entry === "string") { if (code >= 0 && code < 256) table[code] = glyphText(entry.slice(1)) || numbered(entry); code++; }
      }
    }
  }

  const first = doc.number(dict.get("FirstChar"), 0), list = doc.get(dict.get("Widths"));
  const missing = doc.number(doc.dict(dict.get("FontDescriptor"))?.get("MissingWidth"), 0);
  const matrix = doc.get(dict.get("FontMatrix"));
  const scale = subtype === "/Type3" && Array.isArray(matrix) && typeof matrix[0] === "number" ? matrix[0] * 1000 : 1;
  const widths = Array.isArray(list) ? list.map(item => { const w = doc.get(item); return typeof w === "number" ? w * scale : undefined; }) : undefined;
  const estimate = /Courier|Mono/i.test(baseFont) ? () => 600 : roughWidth;
  return {
    wide: false, rough: !widths,
    text: code => cmap?.get(code) ?? (table[code] || undefined),
    width: code => widths ? widths[code - first] ?? (missing || 500) : estimate(code),
  };
}

// --- Page text ---
type Matrix = [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5],
];

interface Piece { from: number; to: number; text: string; size: number; moved: boolean; rough: boolean }

// Free-standing accents and the combining marks they stand for.
const ACCENT_MARKS: Record<string, string> = {
  "`": "\u0300", "\u00b4": "\u0301", "\u02c6": "\u0302", "\u02dc": "\u0303", "\u00af": "\u0304", "\u02d8": "\u0306",
  "\u02d9": "\u0307", "\u00a8": "\u0308", "\u02da": "\u030a", "\u02dd": "\u030b", "\u02c7": "\u030c", "\u00b8": "\u0327",
  "\u02db": "\u0328",
};

// Text arrives as pieces with a start and an end point. Pieces on one
// baseline form a line, in the order of their position, and a gap wider than
// a fraction of the font size becomes a space.
class Lines {
  readonly lines: string[] = [];
  private pieces: Piece[] = [];
  private base?: { x: number; y: number; ux: number; uy: number; size: number; end: number };

  add(text: string, x0: number, y0: number, x1: number, y1: number, size: number, ux: number, uy: number,
      moved: boolean, rough: boolean): void {
    let base = this.base;
    if (base) {
      const dx = x0 - base.x, dy = y0 - base.y;
      const off = Math.abs(dy * base.ux - dx * base.uy), along = dx * base.ux + dy * base.uy;
      const unit = Math.max(size, base.size) || 1;
      const turned = ux * base.ux + uy * base.uy < 0.9;
      // A raised or lowered piece right behind the line stays on it: exponents, footnote marks.
      const near = off < 0.35 * unit || (off < 0.8 * unit && along > base.end - 0.6 * unit && along < base.end + 1.5 * unit);
      if (turned || !near) {
        this.flush(!turned && off > 1.9 * unit);
        base = undefined;
      }
    }
    if (!base) base = this.base = { x: x0, y: y0, ux, uy, size, end: 0 };
    const from = (x0 - base.x) * base.ux + (y0 - base.y) * base.uy;
    const to = (x1 - base.x) * base.ux + (y1 - base.y) * base.uy;
    base.size = Math.max(base.size, size);
    base.end = to;
    if (text) this.pieces.push({ from, to, text, size, moved, rough });
  }

  flush(blankAfter = false): void {
    const sorted = this.pieces.sort((a, b) => a.from - b.from), pieces: Piece[] = [];
    this.pieces = [];
    this.base = undefined;
    // An accent that is printed on top of a letter (TeX does this) joins it.
    for (let i = 0; i < sorted.length; i++) {
      const piece = sorted[i], mark = piece.text.length === 1 ? ACCENT_MARKS[piece.text] : undefined;
      const before = pieces[pieces.length - 1], after = sorted[i + 1];
      const join = (letter: string) => ((letter === "\u0131" ? "i" : letter === "\u0237" ? "j" : letter) + mark).normalize("NFC");
      if (mark && after && after.text && after.from - piece.from < 0.5 * piece.size && !ACCENT_MARKS[after.text[0]]) {
        after.text = join(after.text[0]) + after.text.slice(1);
      } else if (mark && before && Math.abs(piece.from - before.from) < 0.5 * piece.size && before.text.length === 1) {
        before.text = join(before.text);
      } else if (mark && before && piece.from < before.to - 0.05 * piece.size && piece.from > before.to - piece.size) {
        before.text = before.text.slice(0, -1) + join(before.text.slice(-1));
      } else pieces.push(piece);
    }
    let line = "", end = 0, previous: Piece | undefined;
    for (const piece of pieces) {
      if (previous) {
        const unit = Math.max(piece.size, previous.size) || 1, gap = piece.from - end;
        // The same text printed twice at one place imitates bold type.
        if (piece.text === previous.text && Math.abs(piece.from - previous.from) < 0.12 * unit) continue;
        // Kerning stays below a tenth of the font size, the narrowest word
        // spaces of justified lines are wider. With estimated widths the gap
        // is unreliable: a piece placed on its own further right starts a word.
        const apart = gap > 0.1 * unit || (piece.rough && piece.moved && piece.from > previous.from + 0.3 * unit);
        if (apart && !/\s$/.test(line) && !/^\s/.test(piece.text)) line += gap > 3 * unit ? "\t" : " ";
      }
      line += piece.text;
      end = previous ? Math.max(end, piece.to) : piece.to;
      previous = piece;
    }
    line = line.replace(/[ \t]+$/, "");
    if (line.trim()) {
      this.lines.push(line);
      if (blankAfter) this.lines.push("");
    }
  }
}

interface State { ctm: Matrix; font?: Font; size: number; tc: number; tw: number; th: number; tl: number; rise: number }
type Placed = [x0: number, y0: number, x1: number, y1: number, size: number, ux: number, uy: number, moved: boolean, rough: boolean];
interface Span { text: string; at?: Placed }

/** A text string of a dictionary: UTF-16 or UTF-8 with a byte order mark, else one byte per character. */
function textString(bytes: string): string {
  if (bytes.startsWith("\u00fe\u00ff")) {
    let out = "";
    for (let i = 2; i + 1 < bytes.length; i += 2) out += String.fromCharCode(bytes.charCodeAt(i) * 256 + bytes.charCodeAt(i + 1));
    return out;
  }
  if (bytes.startsWith("\u00ef\u00bb\u00bf")) return Buffer.from(bytes.slice(3), "latin1").toString("utf8");
  return bytes;
}

class Interpreter {
  lines = new Lines();
  unmapped = 0;
  private fonts = new Map<Dict, Font>();
  private active = new Set<Dict>();
  private operators = 0;

  constructor(private doc: Doc, private deadline: number) {}

  run(data: string, resources: Dict | undefined, base: Matrix, depth: number): void {
    const doc = this.doc, reader = new Reader(data, 0, data.length, false);
    const fonts = doc.dict(resources?.get("Font")), xobjects = doc.dict(resources?.get("XObject"));
    const saved: State[] = [], operands: Value[] = [];
    // Marked content can carry the text that its glyphs stand for (/ActualText).
    const marks: (Span | undefined)[] = [];
    let span: Span | undefined;
    let st: State = { ctm: base, size: 0, tc: 0, tw: 0, th: 1, tl: 0, rise: 0 };
    let tm = IDENTITY, tlm = IDENTITY, moved = true;
    const num = (i: number) => { const v = operands[i]; return typeof v === "number" ? v : 0; };
    const move = (tx: number, ty: number) => { tlm = multiply([1, 0, 0, 1, tx, ty], tlm); tm = tlm; moved = true; };
    const show = (value: Value | undefined) => {
      if (!isStr(value)) return;
      const font = st.font, bytes = value.s;
      if (!font) { this.unmapped += bytes.length; return; }
      const m = multiply(tm, st.ctm);
      let text = "", advance = 0;
      for (let i = 0; i < bytes.length; ) {
        let code = bytes.charCodeAt(i++);
        if (font.wide && i < bytes.length) code = code * 256 + bytes.charCodeAt(i++);
        const glyph = font.text(code);
        if (glyph !== undefined) text += glyph;
        else if (!span) this.unmapped++;
        advance += (font.width(code) / 1000 * st.size + st.tc + (code === 32 && !font.wide ? st.tw : 0)) * st.th;
      }
      const x0 = st.rise * m[2] + m[4], y0 = st.rise * m[3] + m[5], scale = Math.hypot(m[0], m[1]) || 1;
      const piece: Placed = [x0, y0, x0 + advance * m[0], y0 + advance * m[1], Math.abs(st.size) * Math.hypot(m[2], m[3]),
        m[0] / scale, m[1] / scale, moved, font.rough];
      if (!span) this.lines.add(text, ...piece);
      else if (!span.at) span.at = piece;
      else { span.at[2] = piece[2]; span.at[3] = piece[3]; }
      tm = multiply([1, 0, 0, 1, advance, 0], tm);
      moved = false;
    };

    for (;;) {
      const token = reader.read();
      if (token === undefined) break;
      if (!isOp(token)) {
        if (operands.length > 256) operands.splice(0, 128);
        operands.push(token);
        continue;
      }
      switch (token.op) {
        case "q": saved.push({ ...st }); break;
        case "Q": st = saved.pop() ?? st; break;
        case "cm": st.ctm = multiply([num(0), num(1), num(2), num(3), num(4), num(5)], st.ctm); break;
        case "BT": tm = tlm = IDENTITY; moved = true; break;
        case "Tf": {
          const name = operands[0], dict = typeof name === "string" ? doc.dict(fonts?.get(name.slice(1))) : undefined;
          st.font = dict && (this.fonts.get(dict) ?? this.fonts.set(dict, makeFont(doc, dict)).get(dict));
          st.size = num(1);
          break;
        }
        case "Tc": st.tc = num(0); break;
        case "Tw": st.tw = num(0); break;
        case "Tz": st.th = num(0) / 100; break;
        case "TL": st.tl = num(0); break;
        case "Ts": st.rise = num(0); break;
        case "Td": move(num(0), num(1)); break;
        case "TD": st.tl = -num(1); move(num(0), num(1)); break;
        case "Tm": tm = tlm = [num(0), num(1), num(2), num(3), num(4), num(5)]; moved = true; break;
        case "T*": move(0, -st.tl); break;
        case "Tj": show(operands[0]); break;
        case "'": move(0, -st.tl); show(operands[0]); break;
        case '"': st.tw = num(0); st.tc = num(1); move(0, -st.tl); show(operands[2]); break;
        case "TJ": {
          const items = operands[0];
          if (Array.isArray(items)) {
            for (const item of items) {
              if (typeof item === "number") tm = multiply([1, 0, 0, 1, -item / 1000 * st.size * st.th, 0], tm);
              else show(item);
            }
          }
          break;
        }
        case "Do": {
          // A form holds page content of its own, often a header or the whole page.
          const name = operands[0], target = typeof name === "string" ? xobjects?.get(name.slice(1)) : undefined;
          const form = doc.dict(target);
          if (form && doc.get(form.get("Subtype")) === "/Form" && depth < 12 && !this.active.has(form)) {
            const content = doc.data(target), matrix = doc.get(form.get("Matrix"));
            const local = Array.isArray(matrix) && matrix.length === 6 && matrix.every(n => typeof n === "number") ? matrix as Matrix : IDENTITY;
            this.active.add(form);
            try {
              if (content) this.run(content.toString("latin1"), doc.dict(form.get("Resources")) ?? resources, multiply(local, st.ctm), depth + 1);
            } finally { this.active.delete(form); }
          }
          break;
        }
        case "BMC": marks.push(undefined); break;
        case "BDC": {
          const given = operands[1];
          const properties = typeof given === "string" ? doc.dict(doc.dict(resources?.get("Properties"))?.get(given.slice(1))) : doc.dict(given);
          const actual = doc.get(properties?.get("ActualText"));
          marks.push(isStr(actual) && !span ? span = { text: textString(actual.s) } : undefined);
          break;
        }
        case "EMC": {
          const ended = marks.pop();
          if (ended && ended === span) {
            if (ended.at && ended.text) this.lines.add(ended.text, ...ended.at);
            span = undefined;
          }
          break;
        }
        case "BI": {
          // An image inside the content: skip its data up to the EI keyword.
          const start = /\sID\s/g, stop = /\sEI(?!\S)/g;
          start.lastIndex = reader.pos;
          stop.lastIndex = start.exec(data) ? start.lastIndex : data.length;
          reader.pos = stop.exec(data) ? stop.lastIndex : data.length;
          break;
        }
      }
      operands.length = 0;
      // Counted across forms, which can draw each other many times over.
      if ((++this.operators & 0x3fff) === 0 && (Date.now() > this.deadline || this.operators > MAX_OPERATORS)) throw timeout();
    }
  }
}

const LIGATURES = ["ff", "fi", "fl", "ffi", "ffl", "st", "st"];

/** The text of a PDF, page after page. Throws for a file it cannot open. */
export async function readPdfText(buf: Buffer, deadline = Infinity): Promise<PdfText> {
  if (buf.subarray(0, 1024).indexOf("%PDF-") < 0) throw new Error("Not a PDF file");
  const doc = new Doc(buf), pages = doc.pages(), interpreter = new Interpreter(doc, deadline);
  const texts: string[] = [];
  let length = 0, tick = Date.now();
  for (const { page, resources } of pages) {
    const contents = page.get("Contents"), direct = doc.get(contents);
    const parts = Array.isArray(direct) ? direct : [contents];
    interpreter.lines = new Lines();
    try {
      interpreter.run(parts.map(part => doc.data(part)?.toString("latin1") ?? "").join("\n"), resources, IDENTITY, 0);
    } catch (e) {
      if ((e as { code?: string }).code === "TIMEOUT") throw e;
      // A damaged page does not hide the others.
    }
    interpreter.lines.flush();
    const text = interpreter.lines.lines.join("\n");
    texts.push(text);
    if ((length += text.length) > MAX_TEXT) break;
    // Reading runs in the agent's own process: let other work in between.
    if (Date.now() - tick > 20) {
      await new Promise<void>(resolve => setImmediate(resolve));
      if (Date.now() > deadline) throw timeout();
      tick = Date.now();
    }
  }
  const text = texts.join("\n\f")
    .replace(/[\ufb00-\ufb06]/g, ch => LIGATURES[ch.charCodeAt(0) - 0xfb00])
    // Radical and compatibility forms of CJK characters stand for the ordinary ones.
    .replace(/[\u2f00-\u2fdf\uf900-\ufaff]/g, ch => ch.normalize("NFKC"))
    .replace(/[\u0000-\u0008\u000b\u000e-\u001f]/g, "");
  return { text, pages: pages.length, unmapped: interpreter.unmapped, encrypted: !!doc.crypt };
}
