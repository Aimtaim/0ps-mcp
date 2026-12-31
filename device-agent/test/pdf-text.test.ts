import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { glyphText, readPdfText } from "../src/pdf-text.js";
import { extractText, parserStatus } from "../src/documents.js";

// Small PDFs written by hand. The reader does not use the cross-reference
// table, so the files only hold the objects and a trailer.
const latin = (text: string) => Buffer.from(text, "latin1");
const stream = (data: Buffer | string, dict = "") => {
  const body = typeof data === "string" ? latin(data) : data;
  return Buffer.concat([latin(`<< ${dict} /Length ${body.length} >>\nstream\n`), body, latin("\nendstream")]);
};
function build(objects: (string | Buffer)[], trailer = ""): Buffer {
  const parts: Buffer[] = [latin("%PDF-1.7\n")];
  objects.forEach((body, i) => parts.push(latin(`${i + 1} 0 obj\n`), typeof body === "string" ? latin(body) : body, latin("\nendobj\n")));
  parts.push(latin(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${trailer}>>\n%%EOF\n`));
  return Buffer.concat(parts);
}
const WIDTHS = "/FirstChar 32 /LastChar 255 /Widths [" + Array(224).fill(500).join(" ") + "]";
const HELVETICA = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding ${WIDTHS} >>`;
/** One page per content stream, all with the same fonts. */
function pages(contents: (string | Buffer)[], fonts: Record<string, string>, extra: (string | Buffer)[] = [], resources = ""): Buffer {
  const fontNumber = 3 + 2 * contents.length, names = Object.keys(fonts);
  const fontDict = names.map((name, i) => `/${name} ${fontNumber + i} 0 R`).join(" ");
  const objects: (string | Buffer)[] = ["<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${contents.length} /Kids [${contents.map((_, i) => `${3 + 2 * i} 0 R`).join(" ")}] /Resources << /Font << ${fontDict} >> ${resources} >> >>`];
  contents.forEach((content, i) => objects.push(`<< /Type /Page /Parent 2 0 R /Contents ${4 + 2 * i} 0 R >>`, typeof content === "string" ? stream(content) : content));
  return build([...objects, ...names.map(name => fonts[name]), ...extra]);
}
const text = async (pdf: Buffer) => (await readPdfText(pdf)).text;

test("pdf text: lines, words, kerning and the order on a line", async () => {
  const read = await readPdfText(pages([
    "BT /F1 12 Tf 14 TL 72 720 Td (Hello) Tj ( World) Tj T* [(Sec) -20 (ond) -300 (line)] TJ " +
    "0 -14 Td (Z\\374rich \\(CH\\) costs 12'480.50) Tj 0 -80 Td (Far below) Tj ET " +
    // Printed right to left, and one word printed twice to look bold.
    "BT /F1 12 Tf 1 0 0 1 200 500 Tm (world) Tj 1 0 0 1 72 500 Tm (Hello,) Tj 1 0 0 1 72.3 500 Tm (Hello,) Tj ET " +
    // A raised footnote mark stays on its line.
    "BT /F1 12 Tf 72 400 Td (Note) Tj /F1 7 Tf 4 Ts (1) Tj 0 Ts /F1 12 Tf ( follows) Tj ET",
  ], { F1: HELVETICA }));
  assert.deepEqual(read.text.split("\n"),
    ["Hello World", "Second line", "Zürich (CH) costs 12'480.50", "", "Far below", "", "Hello,\tworld", "", "Note1 follows"]);
  assert.deepEqual([read.pages, read.unmapped, read.encrypted], [1, 0, false]);
});

test("pdf text: compressed content, composite font with a ToUnicode map, pages", async () => {
  const cmap = "/CIDInit /ProcSet findresource begin 12 dict begin begincmap 1 begincodespacerange <0000> <FFFF> endcodespacerange\n" +
    "3 beginbfchar <0001> <0047> <0002> <00FC> <0009> <00660069> endbfchar\n" +
    "2 beginbfrange <0003> <0005> <0061> <0010> <0012> [<0032> <0030> <0036>] endbfrange endcmap end end";
  const type0 = "<< /Type /Font /Subtype /Type0 /BaseFont /Test /Encoding /Identity-H /DescendantFonts [8 0 R] /ToUnicode 9 0 R >>";
  const content = (codes: string) => stream(deflateSync(latin(`BT /F1 10 Tf 50 700 Td <${codes}> Tj ET`)), "/Filter /FlateDecode");
  const pdf = pages([content("0001000200030004000500090010001100100012"), content("00090001")], { F1: type0 }, [
    "<< /Type /Font /Subtype /CIDFontType2 /DW 500 /W [1 [600 500] 16 18 500] >>", stream(cmap)]);
  const read = await readPdfText(pdf);
  assert.equal(read.text, "Güabcfi2026\n\ffiG");
  assert.equal(read.pages, 2);

  // The same text when the page tree and the font live in an object stream.
  const packed = ["<< /Type /Pages /Count 1 /Kids [3 0 R] >>", "<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>", HELVETICA];
  let offset = 0;
  const index = packed.map((body, i) => { const entry = `${[2, 3, 5][i]} ${offset}`; offset += body.length + 1; return entry; }).join(" ") + " ";
  const objectStream = stream(deflateSync(latin(index + packed.join(" "))), `/Type /ObjStm /N 3 /First ${index.length} /Filter /FlateDecode`);
  assert.equal(await text(build(["<< /Type /Catalog /Pages 2 0 R >>", "null", "null", stream("BT /F1 12 Tf 72 720 Td (Packed objects) Tj ET"), "null", objectStream])),
    "Packed objects");
});

test("pdf text: encodings, glyph names, marked content and forms", async () => {
  const named = "<< /Type /Font /Subtype /Type1 /BaseFont /Custom " + WIDTHS +
    " /Encoding << /Type /Encoding /Differences [65 /Aacute /germandbls /fi /uni20AC /afii10017 /a.sc /f_f /Zcaron /Gcommaaccent /unknownglyph] >> >>";
  const mac = `<< /Type /Font /Subtype /TrueType /BaseFont /Mac /Encoding /MacRomanEncoding ${WIDTHS} >>`;
  const bitmap = "<< /Type /Font /Subtype /Type3 /FontMatrix [0.001 0 0 0.001 0 0] /FirstChar 65 /LastChar 66 /Widths [500 500]" +
    " /Encoding << /Differences [65 /a72 /a105] >> >>";
  const form = stream("BT /F1 12 Tf 0 0 Td (inside a form) Tj ET", "/Type /XObject /Subtype /Form /BBox [0 0 200 20] /Matrix [1 0 0 1 72 600]");
  const pdf = pages([
    "BT /F2 12 Tf 72 720 Td (ABCDEFGHIJ) Tj 0 -14 Td /F3 12 Tf (\\212 \\247 \\320) Tj 0 -14 Td /F4 12 Tf (AB) Tj ET " +
    // The glyph stands for a colon: the marked content says so.
    "BT /F1 12 Tf 72 660 Td (10) Tj /Span << /ActualText <FEFF003A> >> BDC (X) Tj EMC (56) Tj ET /Fm1 Do",
  ], { F1: HELVETICA, F2: named, F3: mac, F4: bitmap }, [form], "/XObject << /Fm1 9 0 R >>");
  const read = await readPdfText(pdf);
  assert.deepEqual(read.text.split("\n"), ["Áßfi€АaffŽĢ", "ä ß –", "Hi", "", "10:56", "", "inside a form"]);
  assert.equal(read.unmapped, 1);   // /unknownglyph
  for (const [name, expected] of [["Odieresis", "Ö"], ["scedilla", "ş"], ["Scommaaccent", "Ș"], ["dotlessi", "ı"], ["quotedblbase", "„"],
    ["Euro", "€"], ["alpha", "α"], ["afii10071", "ё"], ["u1F600", "\u{1F600}"], ["f_f_i", "ffi"], ["g123", ""], ["", ""]]) {
    assert.equal(glyphText(name), expected, name);
  }
});

test("pdf text: accents printed over letters, narrow word spaces", async () => {
  // TeX prints the accent first and the letter on top of it, and it sets word
  // spaces as distances between pieces.
  const read = await readPdfText(pages([
    "BT /F1 10 Tf 72 720 Td [(Schr) 0 (\\250) 500 (odinger) -150 (and) -110 (M) 0 (\\264) 500 (ery) 60 (!)] TJ ET",
  ], { F1: HELVETICA }));
  assert.equal(read.text, "Schrödinger and Méry!");
});

test("pdf text: the older stream filters", async () => {
  const ascii85 = (data: Buffer) => {
    let out = "";
    for (let i = 0; i < data.length; i += 4) {
      const group = data.subarray(i, i + 4), padded = Buffer.concat([group, Buffer.alloc(4 - group.length)]);
      let value = padded.readUInt32BE(0), digits = "";
      for (let k = 0; k < 5; k++) { digits = String.fromCharCode(33 + value % 85) + digits; value = Math.floor(value / 85); }
      out += digits.slice(0, group.length + 1);
    }
    return latin(out + "~>");
  };
  // Nine-bit codes with a table reset every 200 bytes never use the table.
  const lzw = (data: Buffer) => {
    const codes: number[] = [];
    data.forEach((byte, i) => { if (i % 200 === 0) codes.push(256); codes.push(byte); });
    codes.push(257);
    const out = Buffer.alloc(Math.ceil(codes.length * 9 / 8));
    codes.forEach((code, i) => { for (let bit = 0; bit < 9; bit++) if (code & (256 >> bit)) out[(i * 9 + bit) >> 3] |= 128 >> ((i * 9 + bit) & 7); });
    return out;
  };
  const runLength = (data: Buffer) => Buffer.concat([...Array(Math.ceil(data.length / 100))].map((_, i) => {
    const part = data.subarray(i * 100, i * 100 + 100);
    return Buffer.concat([Buffer.from([part.length - 1]), part]);
  }).concat(Buffer.from([4, 32, 32, 32, 32, 32, 254, 32, 128])));
  const content = (label: string) => latin(`BT /F1 12 Tf 72 720 Td (${label} ${"filter text ".repeat(40)}end) Tj ET`);
  const pdf = pages([
    stream(ascii85(deflateSync(content("first"))), "/Filter [/ASCII85Decode /FlateDecode]"),
    stream(lzw(content("second")), "/Filter /LZWDecode"),
    stream(runLength(content("third")), "/Filter /RunLengthDecode"),
    stream(content("fourth").toString("hex") + ">", "/Filter /ASCIIHexDecode"),
  ], { F1: HELVETICA });
  const got = (await text(pdf)).split("\n\f");
  assert.deepEqual(got.map(page => page.split(" ")[0]), ["first", "second", "third", "fourth"]);
  for (const page of got) assert.ok(page.endsWith("filter text end") && page.length > 480, page.slice(0, 40));
});

test("pdf text: files encrypted with an empty user password open, others say so", async () => {
  // Made with qpdf from one page: RC4 with 40 and 128 bits, AES with 128 and 256 bits.
  const files: Record<string, string> = {
    r2:
      "JVBERi0xLjQKJb/3ov4KMSAwIG9iago8PCAvUGFnZXMgMiAwIFIgL1R5cGUgL0NhdGFsb2cgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL0NvdW50IDEgL0tpZHMgWyAzIDAgUiBdIC9UeXBlIC9QYWdlcyA+PgplbmRv" +
      "YmoKMyAwIG9iago8PCAvQ29udGVudHMgNCAwIFIgL01lZGlhQm94IFsgMCAwIDYxMiA3OTIgXSAvUGFyZW50IDIgMCBSIC9SZXNvdXJjZXMgPDwgL0ZvbnQgPDwgL0YxIDUgMCBSID4+ID4+IC9UeXBlIC9QYWdl" +
      "ID4+CmVuZG9iago0IDAgb2JqCjw8IC9MZW5ndGggNzcgL0ZpbHRlciAvRmxhdGVEZWNvZGUgPj4Kc3RyZWFtCmd7wQdhRZMkzJSkyywBLEMXvn4yDV9ilgtzvNkV5Dn8ANGqksK5NgTUPOlPeIBIpBtOG7pI3pTe" +
      "jtkILA9lLaa3I5el1bTPjVEpqR9IZW5kc3RyZWFtCmVuZG9iago1IDAgb2JqCjw8IC9CYXNlRm9udCAvSGVsdmV0aWNhIC9TdWJ0eXBlIC9UeXBlMSAvVHlwZSAvRm9udCA+PgplbmRvYmoKNiAwIG9iago8PCAv" +
      "RmlsdGVyIC9TdGFuZGFyZCAvTGVuZ3RoIDQwIC9PIDxjOTI0MjI2ODdmYWNlZTY4NmUzNzNmMTBiNWM3ZDA0NzM4MDUzMTUyZjdlMmVlMzBlMTFjNjllYzQ0MjU3NmFiPiAvUCAtNCAvUiAyIC9VIDxiM2Q5ZmEz" +
      "NjY5MDZlZjQyZjM1NGM2ZGViNzRjNTkwNzVlYWYzMzRlYjdjMDQzNTZiYTBkN2YzZGQ4YjUxZDBhPiAvViAxID4+CmVuZG9iagp4cmVmCjAgNwowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMTUgMDAwMDAg" +
      "biAKMDAwMDAwMDA2NCAwMDAwMCBuIAowMDAwMDAwMTIzIDAwMDAwIG4gCjAwMDAwMDAyNTEgMDAwMDAgbiAKMDAwMDAwMDM5OCAwMDAwMCBuIAowMDAwMDAwNDY4IDAwMDAwIG4gCnRyYWlsZXIgPDwgL1Jvb3Qg" +
      "MSAwIFIgL1NpemUgNyAvSUQgWzwzMTQxNTkyNjUzNTg5NzkzMjM4NDYyNjQzMzgzMjc5NT48MzE0MTU5MjY1MzU4OTc5MzIzODQ2MjY0MzM4MzI3OTU+XSAvRW5jcnlwdCA2IDAgUiA+PgpzdGFydHhyZWYKNjc0" +
      "CiUlRU9GCg==",
    r3:
      "JVBERi0xLjQKJb/3ov4KMSAwIG9iago8PCAvUGFnZXMgMiAwIFIgL1R5cGUgL0NhdGFsb2cgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL0NvdW50IDEgL0tpZHMgWyAzIDAgUiBdIC9UeXBlIC9QYWdlcyA+PgplbmRv" +
      "YmoKMyAwIG9iago8PCAvQ29udGVudHMgNCAwIFIgL01lZGlhQm94IFsgMCAwIDYxMiA3OTIgXSAvUGFyZW50IDIgMCBSIC9SZXNvdXJjZXMgPDwgL0ZvbnQgPDwgL0YxIDUgMCBSID4+ID4+IC9UeXBlIC9QYWdl" +
      "ID4+CmVuZG9iago0IDAgb2JqCjw8IC9MZW5ndGggNzcgL0ZpbHRlciAvRmxhdGVEZWNvZGUgPj4Kc3RyZWFtCrv7FqfiFOdpBEeHhmLdasRW56PzJIIOWTaykhQG+76VdLwa42eQbR9LgU+KWipxViNGq2Ic7fUQ" +
      "PYO35/dzKlA9Yh+vxMaxxZT3LmlJZW5kc3RyZWFtCmVuZG9iago1IDAgb2JqCjw8IC9CYXNlRm9udCAvSGVsdmV0aWNhIC9TdWJ0eXBlIC9UeXBlMSAvVHlwZSAvRm9udCA+PgplbmRvYmoKNiAwIG9iago8PCAv" +
      "RmlsdGVyIC9TdGFuZGFyZCAvTGVuZ3RoIDEyOCAvTyA8NTY2ZmE4NzNlZTMzYzc5N2NkM2I5MDRmZGFkZjgxNGFmYTM0ZGY5YTM4ZjZlZDQxYjk4NGUyYzZkYTJhYTZmNT4gL1AgLTQgL1IgMyAvVSA8ZTIxY2Mz" +
      "ZDEzYjBmYWE5OTM0ZGI3ZDIwZjExZTMzM2UwMDIxNDQ2OTkwYjllNDExNDA3MWE0ZDkxMDQ5ODRjMT4gL1YgMiA+PgplbmRvYmoKeHJlZgowIDcKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDE1IDAwMDAw" +
      "IG4gCjAwMDAwMDAwNjQgMDAwMDAgbiAKMDAwMDAwMDEyMyAwMDAwMCBuIAowMDAwMDAwMjUxIDAwMDAwIG4gCjAwMDAwMDAzOTggMDAwMDAgbiAKMDAwMDAwMDQ2OCAwMDAwMCBuIAp0cmFpbGVyIDw8IC9Sb290" +
      "IDEgMCBSIC9TaXplIDcgL0lEIFs8MzE0MTU5MjY1MzU4OTc5MzIzODQ2MjY0MzM4MzI3OTU+PDMxNDE1OTI2NTM1ODk3OTMyMzg0NjI2NDMzODMyNzk1Pl0gL0VuY3J5cHQgNiAwIFIgPj4Kc3RhcnR4cmVmCjY3" +
      "NQolJUVPRgo=",
    r4:
      "JVBERi0xLjYKJb/3ov4KMSAwIG9iago8PCAvUGFnZXMgMiAwIFIgL1R5cGUgL0NhdGFsb2cgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL0NvdW50IDEgL0tpZHMgWyAzIDAgUiBdIC9UeXBlIC9QYWdlcyA+PgplbmRv" +
      "YmoKMyAwIG9iago8PCAvQ29udGVudHMgNCAwIFIgL01lZGlhQm94IFsgMCAwIDYxMiA3OTIgXSAvUGFyZW50IDIgMCBSIC9SZXNvdXJjZXMgPDwgL0ZvbnQgPDwgL0YxIDUgMCBSID4+ID4+IC9UeXBlIC9QYWdl" +
      "ID4+CmVuZG9iago0IDAgb2JqCjw8IC9MZW5ndGggOTYgL0ZpbHRlciAvRmxhdGVEZWNvZGUgPj4Kc3RyZWFtChcN/gq7RMLOw+SLu4BJvKMrsEs30KlyxpCQG1yI747nWXXQJiVhptzfQ8WLL2ns6B1KBV8hhM5k" +
      "XrNBdh4pjqdJvyGk5GPOqGekDQyK2DJlSIt/95gSSeUIV6MPBhrHwmVuZHN0cmVhbQplbmRvYmoKNSAwIG9iago8PCAvQmFzZUZvbnQgL0hlbHZldGljYSAvU3VidHlwZSAvVHlwZTEgL1R5cGUgL0ZvbnQgPj4K" +
      "ZW5kb2JqCjYgMCBvYmoKPDwgL0NGIDw8IC9TdGRDRiA8PCAvQXV0aEV2ZW50IC9Eb2NPcGVuIC9DRk0gL0FFU1YyIC9MZW5ndGggMTYgPj4gPj4gL0ZpbHRlciAvU3RhbmRhcmQgL0xlbmd0aCAxMjggL08gPDU2" +
      "NmZhODczZWUzM2M3OTdjZDNiOTA0ZmRhZGY4MTRhZmEzNGRmOWEzOGY2ZWQ0MWI5ODRlMmM2ZGEyYWE2ZjU+IC9PRSA8PiAvUCAtNCAvUiA0IC9TdG1GIC9TdGRDRiAvU3RyRiAvU3RkQ0YgL1UgPGUyMWNjM2Qx" +
      "M2IwZmFhOTkzNGRiN2QyMGYxMWUzMzNlMDAyMTQ0Njk5MGI5ZTQxMTQwNzFhNGQ5MTA0OTg0YzE+IC9VRSA8PiAvViA0ID4+CmVuZG9iagp4cmVmCjAgNwowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMTUg" +
      "MDAwMDAgbiAKMDAwMDAwMDA2NCAwMDAwMCBuIAowMDAwMDAwMTIzIDAwMDAwIG4gCjAwMDAwMDAyNTEgMDAwMDAgbiAKMDAwMDAwMDQxNyAwMDAwMCBuIAowMDAwMDAwNDg3IDAwMDAwIG4gCnRyYWlsZXIgPDwg" +
      "L1Jvb3QgMSAwIFIgL1NpemUgNyAvSUQgWzwzMTQxNTkyNjUzNTg5NzkzMjM4NDYyNjQzMzgzMjc5NT48MzE0MTU5MjY1MzU4OTc5MzIzODQ2MjY0MzM4MzI3OTU+XSAvRW5jcnlwdCA2IDAgUiA+PgpzdGFydHhy" +
      "ZWYKODAwCiUlRU9GCg==",
    r6:
      "JVBERi0xLjcKJb/3ov4KMSAwIG9iago8PCAvRXh0ZW5zaW9ucyA8PCAvQURCRSA8PCAvQmFzZVZlcnNpb24gLzEuNyAvRXh0ZW5zaW9uTGV2ZWwgOCA+PiA+PiAvUGFnZXMgMiAwIFIgL1R5cGUgL0NhdGFsb2cg" +
      "Pj4KZW5kb2JqCjIgMCBvYmoKPDwgL0NvdW50IDEgL0tpZHMgWyAzIDAgUiBdIC9UeXBlIC9QYWdlcyA+PgplbmRvYmoKMyAwIG9iago8PCAvQ29udGVudHMgNCAwIFIgL01lZGlhQm94IFsgMCAwIDYxMiA3OTIg" +
      "XSAvUGFyZW50IDIgMCBSIC9SZXNvdXJjZXMgPDwgL0ZvbnQgPDwgL0YxIDUgMCBSID4+ID4+IC9UeXBlIC9QYWdlID4+CmVuZG9iago0IDAgb2JqCjw8IC9MZW5ndGggOTYgL0ZpbHRlciAvRmxhdGVEZWNvZGUg" +
      "Pj4Kc3RyZWFtCrbCfVPF1xhhTHEha0MuvWVO02pPnKLfKK/pUTkToTlKA0DbErc0MZtAP6uxlhHyXGymJfiQQholWBlAGMDqyRQZvr/CciKT/9Bznw2pnWNPcsu0d3+0yoGYJmNxiUmnLWVuZHN0cmVhbQplbmRv" +
      "YmoKNSAwIG9iago8PCAvQmFzZUZvbnQgL0hlbHZldGljYSAvU3VidHlwZSAvVHlwZTEgL1R5cGUgL0ZvbnQgPj4KZW5kb2JqCjYgMCBvYmoKPDwgL0NGIDw8IC9TdGRDRiA8PCAvQXV0aEV2ZW50IC9Eb2NPcGVu" +
      "IC9DRk0gL0FFU1YzIC9MZW5ndGggMzIgPj4gPj4gL0ZpbHRlciAvU3RhbmRhcmQgL0xlbmd0aCAyNTYgL08gPGJiMmEyYTA5OGQ5ZWE4NGJlMmQ1YTRmMGFiNzJkOTBiOTM1ODQ1MThjOTE5NTU1YThmNmU1MGQ5" +
      "MmQ5MzRlZjI3MmUzNzMzZTQxNTU3MTJkNjUzNmQyODQ2ODE4N2Q0Nj4gL09FIDw4M2QxZTkwZWFmOTBhMThmYTM0ODE1Y2QxZGI2ZjBjYmZjMGIwOTBkMDgxMjkwMjJmMzM0Y2MxYjBjMjg3YzQ0PiAvUCAtNCAv" +
      "UGVybXMgPDZiN2Q0YTE0ZmE0MWQ4NDFhZjNmNjQ4ZmNhOGRlOTU3PiAvUiA2IC9TdG1GIC9TdGRDRiAvU3RyRiAvU3RkQ0YgL1UgPGQ2ZWVmMTY5NGY5MWQ2OGFiOWY3YWM3OThhMTQxZGU4OWJhMzIzZGQ1NTAx" +
      "NzYwNzkxMDQzYTE4MTU2NjQyNzVlOTQ1ZDRiZDIyZWZiMzIwODM5N2JiYjM5MTEwNmUwNT4gL1VFIDxiNGM0OGU3MTkzNTAzNTNiNjZlMDgzNjM1MTg4ZjA1NGU1YjZkOGFhYmQ2ZGQxMmM3YWUxNzdjOWZiN2Qw" +
      "ZDM1PiAvViA1ID4+CmVuZG9iagp4cmVmCjAgNwowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMTUgMDAwMDAgbiAKMDAwMDAwMDEzMCAwMDAwMCBuIAowMDAwMDAwMTg5IDAwMDAwIG4gCjAwMDAwMDAzMTcg" +
      "MDAwMDAgbiAKMDAwMDAwMDQ4MyAwMDAwMCBuIAowMDAwMDAwNTUzIDAwMDAwIG4gCnRyYWlsZXIgPDwgL1Jvb3QgMSAwIFIgL1NpemUgNyAvSUQgWzwzMTQxNTkyNjUzNTg5NzkzMjM4NDYyNjQzMzgzMjc5NT48" +
      "MzE0MTU5MjY1MzU4OTc5MzIzODQ2MjY0MzM4MzI3OTU+XSAvRW5jcnlwdCA2IDAgUiA+PgpzdGFydHhyZWYKMTEwMAolJUVPRgo=",
    locked:
      "JVBERi0xLjcKJb/3ov4KMSAwIG9iago8PCAvRXh0ZW5zaW9ucyA8PCAvQURCRSA8PCAvQmFzZVZlcnNpb24gLzEuNyAvRXh0ZW5zaW9uTGV2ZWwgOCA+PiA+PiAvUGFnZXMgMiAwIFIgL1R5cGUgL0NhdGFsb2cg" +
      "Pj4KZW5kb2JqCjIgMCBvYmoKPDwgL0NvdW50IDEgL0tpZHMgWyAzIDAgUiBdIC9UeXBlIC9QYWdlcyA+PgplbmRvYmoKMyAwIG9iago8PCAvQ29udGVudHMgNCAwIFIgL01lZGlhQm94IFsgMCAwIDYxMiA3OTIg" +
      "XSAvUGFyZW50IDIgMCBSIC9SZXNvdXJjZXMgPDwgL0ZvbnQgPDwgL0YxIDUgMCBSID4+ID4+IC9UeXBlIC9QYWdlID4+CmVuZG9iago0IDAgb2JqCjw8IC9MZW5ndGggOTYgL0ZpbHRlciAvRmxhdGVEZWNvZGUg" +
      "Pj4Kc3RyZWFtCjvPt2J/jRvS9QHP0bGrB2wLoYWq8ICoC1u0+2C6uZy1LbSznQy6pyfh627NnH3GiKQHlCMOuDJix90nED8IuwhCEAw1HAy6IeS6c0JZunw73kP03eRT9gXr3KNUr2ZIr2VuZHN0cmVhbQplbmRv" +
      "YmoKNSAwIG9iago8PCAvQmFzZUZvbnQgL0hlbHZldGljYSAvU3VidHlwZSAvVHlwZTEgL1R5cGUgL0ZvbnQgPj4KZW5kb2JqCjYgMCBvYmoKPDwgL0NGIDw8IC9TdGRDRiA8PCAvQXV0aEV2ZW50IC9Eb2NPcGVu" +
      "IC9DRk0gL0FFU1YzIC9MZW5ndGggMzIgPj4gPj4gL0ZpbHRlciAvU3RhbmRhcmQgL0xlbmd0aCAyNTYgL08gPGRmYTgzNjkxMGNkZjNiMjMwYjEwYjFiNzg0OTg2MTUzY2ZlZmFlNGRmMjFhMTI5MjA3MzExMTE3" +
      "Y2ZiNzg1MmVjNjFiNjZkNDNmZTVlYzI1Mjc2YjViOGNlMTFjNjRmZT4gL09FIDw4YTI0YzliNTI0YjlkNzRjMTJkYTdjMmY5MzE2MWYxMGQyZTYxMWFjZTlhZmIzNDkxMmFhNzE3NDNiOWJjYTA2PiAvUCAtNCAv" +
      "UGVybXMgPGYyMzgwZWQ3NWIxODFiNzk1MWJjZjgyNmIyMGQ0NGFkPiAvUiA2IC9TdG1GIC9TdGRDRiAvU3RyRiAvU3RkQ0YgL1UgPGVkOTkyODNmODUwOTk4YjhkY2IxODZhODJiNTdjYzA3NmUyYjZmMmQ4MDVj" +
      "MzBkNGI2OTYyYWQyZTdkNzI5YmYyNDY2ZTEwNjhkMWQ5Y2RkZmFmNzc3Yzc4YTAzZTQ0OD4gL1VFIDxlOTBmYmExMDIwMjlkNTMzYWNkYzgxNzE0MDk2NjZjYTNhMzA5YjIzZGNhNDUyYzRmZWM1MWNmOTM3ZjMw" +
      "NDA3PiAvViA1ID4+CmVuZG9iagp4cmVmCjAgNwowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMTUgMDAwMDAgbiAKMDAwMDAwMDEzMCAwMDAwMCBuIAowMDAwMDAwMTg5IDAwMDAwIG4gCjAwMDAwMDAzMTcg" +
      "MDAwMDAgbiAKMDAwMDAwMDQ4MyAwMDAwMCBuIAowMDAwMDAwNTUzIDAwMDAwIG4gCnRyYWlsZXIgPDwgL1Jvb3QgMSAwIFIgL1NpemUgNyAvSUQgWzwzMTQxNTkyNjUzNTg5NzkzMjM4NDYyNjQzMzgzMjc5NT48" +
      "MzE0MTU5MjY1MzU4OTc5MzIzODQ2MjY0MzM4MzI3OTU+XSAvRW5jcnlwdCA2IDAgUiA+PgpzdGFydHhyZWYKMTEwMAolJUVPRgo="
  };
  for (const name of ["r2", "r3", "r4", "r6"]) {
    const read = await readPdfText(Buffer.from(files[name], "base64"));
    assert.equal(read.text, "Locked box 4711 opens without a password", name);
    assert.equal(read.encrypted, true, name);
  }
  await assert.rejects(readPdfText(Buffer.from(files.locked, "base64")), /password-protected/);
});

test("pdf text: damaged files, files without text and the time limit", async () => {
  await assert.rejects(readPdfText(Buffer.from("fixture")), /Not a PDF/);
  // Cut in the middle of a compressed stream: what is there is read, nothing throws.
  const whole = pages([stream(deflateSync(latin("BT /F1 12 Tf 72 720 Td (" + "Whole words ".repeat(300) + ") Tj ET")), "/Filter /FlateDecode")], { F1: HELVETICA });
  for (const size of [whole.length - 400, 300, 40]) await readPdfText(whole.subarray(0, size));
  // Nonsense as page content and a page tree that points to itself.
  assert.equal(await text(pages(["BT /F1 12 Tf (ok) Tj ET ) ] >> 12 0 R (( \\"], { F1: HELVETICA })), "ok");
  assert.equal(await text(build(["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [2 0 R 2 0 R] >>"])), "");
  // A page that only draws: no text, no unmapped characters.
  const drawn = await readPdfText(pages(["q 1 0 0 1 10 10 cm 0 0 100 100 re f Q BI /W 1 /H 1 /BPC 8 /CS /G ID \\377 EI"], { F1: HELVETICA }));
  assert.deepEqual([drawn.text, drawn.unmapped, drawn.pages], ["", 0, 1]);
  const long = pages(["BT /F1 12 Tf " + "(x) Tj ".repeat(40_000) + "ET"], { F1: HELVETICA });
  await assert.rejects(readPdfText(long, Date.now() - 1), { code: "TIMEOUT" });
});

test("documents: PDFs are read without pdftotext, and the status says what is missing", async t => {
  const dir = await mkdtemp(join(tmpdir(), "0ps-pdf-"));
  const saved = { pdftotext: process.env.LOCALBRIDGE_PDFTOTEXT, tesseract: process.env.LOCALBRIDGE_TESSERACT };
  t.after(async () => {
    for (const [key, value] of [["LOCALBRIDGE_PDFTOTEXT", saved.pdftotext], ["LOCALBRIDGE_TESSERACT", saved.tesseract]] as const)
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    await rm(dir, { recursive: true, force: true });
  });
  // A device without Poppler and without OCR, as on a fresh Windows or macOS.
  process.env.LOCALBRIDGE_PDFTOTEXT = join(dir, "no-pdftotext");
  process.env.LOCALBRIDGE_TESSERACT = join(dir, "no-tesseract");
  const file = async (name: string, data: Buffer) => { await writeFile(join(dir, name), data); return join(dir, name); };

  const invoice = await extractText(await file("invoice.pdf", pages(["BT /F1 12 Tf 72 720 Td (Invoice 2026-1042 total CHF 1'280.50) Tj ET"], { F1: HELVETICA })));
  assert.deepEqual(invoice, { text: "Invoice 2026-1042 total CHF 1'280.50", method: "pdf-builtin", status: "ok" });

  const scan = await extractText(await file("scan.pdf", pages(["q 0 0 100 100 re f Q"], { F1: HELVETICA })));
  assert.deepEqual([scan.method, scan.status], ["pdf-builtin", "ocr_unavailable"]);
  assert.match(scan.detail ?? "", /pdftoppm and tesseract/);

  // A composite font without any Unicode information: nothing is guessed.
  const opaque = "<< /Type /Font /Subtype /Type0 /BaseFont /Opaque /Encoding /Identity-H /DescendantFonts [6 0 R] >>";
  const unreadable = await extractText(await file("opaque.pdf", pages(["BT /F1 12 Tf 72 720 Td <" + "0041".repeat(30) + "> Tj ET"], { F1: opaque },
    ["<< /Type /Font /Subtype /CIDFontType2 >>"])));
  assert.deepEqual([unreadable.text, unreadable.method, unreadable.status], ["", "none", "parser_unavailable"]);
  assert.match(unreadable.detail ?? "", /Unicode.*pdftotext/);

  const broken = await extractText(await file("broken.pdf", Buffer.from("fixture")));
  assert.deepEqual([broken.method, broken.status], ["none", "parser_unavailable"]);
  assert.match(broken.detail ?? "", /Not a PDF file; pdftotext is not installed/);

  const files: Record<string, string> = {
    locked:
      "JVBERi0xLjcKJb/3ov4KMSAwIG9iago8PCAvRXh0ZW5zaW9ucyA8PCAvQURCRSA8PCAvQmFzZVZlcnNpb24gLzEuNyAvRXh0ZW5zaW9uTGV2ZWwgOCA+PiA+PiAvUGFnZXMgMiAwIFIgL1R5cGUgL0NhdGFsb2cg" +
      "Pj4KZW5kb2JqCjIgMCBvYmoKPDwgL0NvdW50IDEgL0tpZHMgWyAzIDAgUiBdIC9UeXBlIC9QYWdlcyA+PgplbmRvYmoKMyAwIG9iago8PCAvQ29udGVudHMgNCAwIFIgL01lZGlhQm94IFsgMCAwIDYxMiA3OTIg" +
      "XSAvUGFyZW50IDIgMCBSIC9SZXNvdXJjZXMgPDwgL0ZvbnQgPDwgL0YxIDUgMCBSID4+ID4+IC9UeXBlIC9QYWdlID4+CmVuZG9iago0IDAgb2JqCjw8IC9MZW5ndGggOTYgL0ZpbHRlciAvRmxhdGVEZWNvZGUg" +
      "Pj4Kc3RyZWFtCjvPt2J/jRvS9QHP0bGrB2wLoYWq8ICoC1u0+2C6uZy1LbSznQy6pyfh627NnH3GiKQHlCMOuDJix90nED8IuwhCEAw1HAy6IeS6c0JZunw73kP03eRT9gXr3KNUr2ZIr2VuZHN0cmVhbQplbmRv" +
      "YmoKNSAwIG9iago8PCAvQmFzZUZvbnQgL0hlbHZldGljYSAvU3VidHlwZSAvVHlwZTEgL1R5cGUgL0ZvbnQgPj4KZW5kb2JqCjYgMCBvYmoKPDwgL0NGIDw8IC9TdGRDRiA8PCAvQXV0aEV2ZW50IC9Eb2NPcGVu" +
      "IC9DRk0gL0FFU1YzIC9MZW5ndGggMzIgPj4gPj4gL0ZpbHRlciAvU3RhbmRhcmQgL0xlbmd0aCAyNTYgL08gPGRmYTgzNjkxMGNkZjNiMjMwYjEwYjFiNzg0OTg2MTUzY2ZlZmFlNGRmMjFhMTI5MjA3MzExMTE3" +
      "Y2ZiNzg1MmVjNjFiNjZkNDNmZTVlYzI1Mjc2YjViOGNlMTFjNjRmZT4gL09FIDw4YTI0YzliNTI0YjlkNzRjMTJkYTdjMmY5MzE2MWYxMGQyZTYxMWFjZTlhZmIzNDkxMmFhNzE3NDNiOWJjYTA2PiAvUCAtNCAv" +
      "UGVybXMgPGYyMzgwZWQ3NWIxODFiNzk1MWJjZjgyNmIyMGQ0NGFkPiAvUiA2IC9TdG1GIC9TdGRDRiAvU3RyRiAvU3RkQ0YgL1UgPGVkOTkyODNmODUwOTk4YjhkY2IxODZhODJiNTdjYzA3NmUyYjZmMmQ4MDVj" +
      "MzBkNGI2OTYyYWQyZTdkNzI5YmYyNDY2ZTEwNjhkMWQ5Y2RkZmFmNzc3Yzc4YTAzZTQ0OD4gL1VFIDxlOTBmYmExMDIwMjlkNTMzYWNkYzgxNzE0MDk2NjZjYTNhMzA5YjIzZGNhNDUyYzRmZWM1MWNmOTM3ZjMw" +
      "NDA3PiAvViA1ID4+CmVuZG9iagp4cmVmCjAgNwowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMTUgMDAwMDAgbiAKMDAwMDAwMDEzMCAwMDAwMCBuIAowMDAwMDAwMTg5IDAwMDAwIG4gCjAwMDAwMDAzMTcg" +
      "MDAwMDAgbiAKMDAwMDAwMDQ4MyAwMDAwMCBuIAowMDAwMDAwNTUzIDAwMDAwIG4gCnRyYWlsZXIgPDwgL1Jvb3QgMSAwIFIgL1NpemUgNyAvSUQgWzwzMTQxNTkyNjUzNTg5NzkzMjM4NDYyNjQzMzgzMjc5NT48" +
      "MzE0MTU5MjY1MzU4OTc5MzIzODQ2MjY0MzM4MzI3OTU+XSAvRW5jcnlwdCA2IDAgUiA+PgpzdGFydHhyZWYKMTEwMAolJUVPRgo="
  };
  const locked = await extractText(await file("locked.pdf", Buffer.from(files.locked, "base64")));
  assert.deepEqual([locked.method, locked.status, locked.detail], ["pdf-builtin", "error", "PDF is password-protected"]);

  assert.equal((await parserStatus()).pdfBuiltin, true);
});
