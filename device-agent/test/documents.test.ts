import { test } from "node:test";
import assert from "node:assert";
import { mkdtemp, readFile, stat, symlink, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTool } from "../src/tools.js";
import { extractText, parserStatus, resolveTool } from "../src/documents.js";
import { buildOverview, classifyDocument } from "../src/classify.js";

// --- Synthetische Fixtures (keine echten Dokumente) ---
function minimalPdf(text: string): Buffer {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((body, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) pdf += `${String(o).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf);
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc32(buf: Buffer): number { let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function zipStore(entries: Record<string, string>): Buffer {
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const data = Buffer.from(content), nameBuf = Buffer.from(name), crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28); central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const centralSize = centrals.reduce((a, b) => a + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(entries).length, 8); eocd.writeUInt16LE(Object.keys(entries).length, 10);
  eocd.writeUInt32LE(centralSize, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

async function fixtureDir() {
  const root = await mkdtemp(join(tmpdir(), "lb-docs-"));
  await writeFile(join(root, "invoice-sample-2026-11.pdf"), minimalPdf("Invoice total synthetisch"));
  await writeFile(join(root, "receipt-2027.txt"), "Receipt 2027 synthetisch\n");
  await writeFile(join(root, "contract-example.docx"), zipStore({ "word/document.xml": "<w:document><w:p><w:r><w:t>Contract 2027 sample synthetisch</w:t></w:r></w:p></w:document>" }));
  await writeFile(join(root, "report-november.odt"), zipStore({ "content.xml": "<office><text:p>Report November synthetisch</text:p></office>" }));
  await writeFile(join(root, "scan.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47])); // kein echtes Bild, OCR-Status zählt
  await writeFile(join(root, "notiz.md"), "Letter November synthetisch\n");
  return root;
}

test("extraction pdf/docx/odt/text and ocr status honest", async () => {
  const root = await fixtureDir();
  const pdf = await extractText(join(root, "invoice-sample-2026-11.pdf"));
  const parsers = await parserStatus();
  // With pdftotext or, on a device without it, through the built-in reader.
  assert.equal(pdf.status, "ok");
  assert.match(pdf.text, /Invoice/);
  assert.equal(pdf.method, parsers.pdftotext ? "pdftotext" : "pdf-builtin");
  assert.match((await extractText(join(root, "contract-example.docx"))).text, /Contract/);
  assert.match((await extractText(join(root, "report-november.odt"))).text, /Report/);
  const img = await extractText(join(root, "scan.png"));
  if (!parsers.tesseract) assert.equal(img.status, "ocr_unavailable");
});

test("search contents, read multiple, classify, overview", async () => {
  const root = await fixtureDir();
  const search = await runTool("search_file_contents", { path: root, query: "synthetisch", limit: 2 }, [root]) as { total: number; hits: { snippet: string }[]; truncated: boolean };
  assert.ok(search.total >= 4);
  assert.equal(search.hits.length, 2);
  assert.equal(search.truncated, true);
  const filtered = await runTool("search_file_contents", { path: root, query: "contract", extensions: [".docx"] }, [root]) as { total: number };
  assert.equal(filtered.total, 1);
  const multi = await runTool("read_multiple_files", { paths: [join(root, "receipt-2027.txt"), "/etc/passwd"] }, [root]) as { files: { excerpt?: string; error?: string }[] };
  assert.match(multi.files[0].excerpt ?? "", /Receipt/);
  assert.equal(multi.files[1].error, "FORBIDDEN");
  assert.equal(classifyDocument("invoice-sample.pdf", "")?.category, "invoice");
  assert.equal(classifyDocument("x.pdf", "Contract draft")?.category, "contract");
  const overview = await runTool("document_overview", { path: root }, [root]) as { found: { category: string }[]; missing: { category: string }[]; markdown: string };
  const foundCats = overview.found.map(f => f.category);
  for (const c of ["invoice", "receipt", "contract", "report", "letter"]) assert.ok(foundCats.includes(c), c);
  assert.deepEqual(overview.missing, []);
  assert.doesNotMatch(overview.markdown, /Fehlend/);
  assert.ok(!overview.markdown.includes("total synthetisch")); // keine Inhalte in Übersicht
  const direct = buildOverview([]);
  assert.deepEqual(direct.missing, []);
});

test("copy/create with manifest, overwrite and escape protection, original unchanged", async () => {
  const root = await fixtureDir();
  const before = await readFile(join(root, "receipt-2027.txt"));
  const created = await runTool("create_directory", { path: join(root, "ziel") }, [root]) as { created: boolean };
  assert.equal(created.created, true);
  const copy = await runTool("copy_file", { source: join(root, "receipt-2027.txt"), destination: join(root, "ziel", "receipt.txt") }, [root]) as { verified: boolean; sha256: string; bytes: number };
  assert.equal(copy.verified, true);
  assert.equal(copy.sha256.length, 64);
  await assert.rejects(runTool("copy_file", { source: join(root, "receipt-2027.txt"), destination: join(root, "ziel", "receipt.txt") }, [root]), /exists/);
  const ow = await runTool("copy_file", { source: join(root, "receipt-2027.txt"), destination: join(root, "ziel", "receipt.txt"), overwrite: true }, [root]) as { overwritten: boolean };
  assert.equal(ow.overwritten, true);
  assert.deepEqual(await readFile(join(root, "receipt-2027.txt")), before);
  await assert.rejects(runTool("copy_file", { source: join(root, "receipt-2027.txt"), destination: "/tmp/escape.txt" }, [root]), /outside/);
  await mkdir(join(root, "real"));
  await symlink("/tmp", join(root, "link-out"));
  await assert.rejects(runTool("create_directory", { path: join(root, "link-out", "x") }, [root]), /outside/);
  await assert.rejects(runTool("copy_file", { source: "/etc/passwd", destination: join(root, "ziel", "p") }, [root]), /outside/);
  const bulk = await runTool("copy_documents", { path: root, destinationDir: join(root, "paket"), categories: ["invoice", "receipt"] }, [root]) as { copied: number; manifest: { sha256: string }[]; skipped: unknown[] };
  assert.ok(bulk.copied >= 2); // inkl. bereits kopierter receipt.txt unter ziel/
  assert.ok(bulk.manifest.every(m => m.sha256.length === 64));
  assert.ok((await stat(join(root, "paket", "invoice-sample-2026-11.pdf"))).isFile());
});

test("resolveTool: env override wins, PATH fallback otherwise", async () => {
  const prev = process.env.LOCALBRIDGE_TESSERACT;
  try {
    process.env.LOCALBRIDGE_TESSERACT = "/tmp/fake-tesseract";
    assert.equal(resolveTool("tesseract"), "/tmp/fake-tesseract");
    delete process.env.LOCALBRIDGE_TESSERACT;
    // Ohne Env: User-Installation oder PATH-Name, nie leer.
    assert.ok(resolveTool("tesseract").endsWith("tesseract"));
    assert.equal(resolveTool("pdftotext"), "pdftotext");
  } finally {
    if (prev === undefined) delete process.env.LOCALBRIDGE_TESSERACT;
    else process.env.LOCALBRIDGE_TESSERACT = prev;
  }
});
test("private document rules require trusted local context for all three tools", async () => {
  const root = await mkdtemp(join(tmpdir(),"lb-private-docs-"));
  const rules = [
    {id:"first",label:"SampleRule",owner:"FixtureOwner",patterns:[/example42/i]},
    {id:"second",label:"OtherRule",owner:"SecondOwner",patterns:[/nothing13/i]},
  ];
  const file = join(root,"example42.txt");
  await writeFile(file,"fictional");
  const untrusted = {localDocumentRules:rules,profile:"private",categories:["first"]};
  const base = {path:root,...untrusted};
  const ctx = {localDocumentRules:rules,scopes:["read","write"]};
  const local = await runTool("document_overview",{path:root},[root],ctx) as any;
  assert.equal(local.found[0].category,"first");
  assert.equal(local.missing[0].category,"second");
  const online = await runTool("document_overview",base,[root]) as any;
  assert.deepEqual(online.missing,[]);
  assert.deepEqual(online.found,[]);
  assert.doesNotMatch(JSON.stringify(online),/SampleRule|FixtureOwner|OtherRule|SecondOwner/);
  const classify = {path:file,...untrusted};
  assert.equal((await runTool("classify_document",classify,[root]) as any).classification,null);
  assert.equal((await runTool("classify_document",classify,[root],ctx) as any).classification.owner,"FixtureOwner");
  const isolated = await runTool("copy_documents",{...base,destinationDir:join(root,"no-match")},[root],{scopes:["write"]}) as any;
  assert.equal(isolated.copied,0);
  await assert.rejects(runTool("copy_documents",{...base,destinationDir:join(root,"match")},[root],ctx),{code:"ENOENT"});
  await mkdir(join(root,"match"));
  const selected = await runTool("copy_documents",{...base,destinationDir:join(root,"match")},[root],ctx) as any;
  assert.equal(selected.copied,1);
  assert.equal(selected.manifest[0].category,"first");
  const standard = await runTool("document_overview",{path:root},[root]) as any;
  assert.deepEqual(standard.missing,[]);
  assert.doesNotMatch(JSON.stringify(standard),/FixtureOwner|OtherRule/);
  await assert.rejects(runTool("classify_document",{path:file},[join(root,"match")],ctx),/outside/);
});

test("a local profile is excluded from ordinary document and file tools", async () => {
  const root = await mkdtemp(join(tmpdir(),"lb-profile-"));
  const path = join(root,"document-categories.secret.json");
  await writeFile(path,'{"name":"do-not-list"}');
  await assert.rejects(runTool("read_file",{path},[root]), /secret/i);
  for(const tool of ["document_overview","list_directory","search_files","search_file_contents"]){
    const result=await runTool(tool,{path:root,pattern:"*",query:"name"},[root]);
    assert.doesNotMatch(JSON.stringify(result),/do-not-list|document-categories/);
  }
});
