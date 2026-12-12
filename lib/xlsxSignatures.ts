import JSZip from "jszip";
import { pngDimensions } from "@/lib/docxLetterhead";
import { parseRoles } from "@/lib/roster";
import { patchCell, readEntry, resolveSheetPath } from "@/lib/xlsxPatch";
import { addImageToSheet, EMU_PER_INCH, EMU_PER_POINT } from "@/lib/xlsxImages";

// Drawn signatures on exported Chapter Standards spreadsheets (Dec 2026).
// Chapter Standards §I.3 only accepts wet or digital signatures — typed
// names get no credit — and every official sheet already has a signing
// space with a "Signature, <Officer>" caption under it. When the officer
// who signs a sheet exports it, her saved drawn signature (the same one
// Event Reports and letters use, see MemberSignature) is placed in that
// space. Sheets that belong to a different officer are left blank for
// that officer to sign, so nobody's signature lands on a sheet she
// didn't export herself.

export interface ExportSigner {
  positions: string[];
  png: Buffer;
}

// Who signs each official sheet, per "Chapter Standards Approved
// 08-2026". Matched against the sheet's tab name by prefix, so B5's
// per-event clones ("Section B5 - <event>") are covered too.
//
// D4's template caption says "Signature, Vice President" but the
// Standards themselves (§D.4) say the Sergeant at Arms signs it, so the
// caption is corrected on export to match whose signature is there.
const STANDARDS_SHEET_SIGNERS: { prefix: string; position: string; caption?: string }[] = [
  { prefix: "Section B", position: "Vice President" },
  { prefix: "Section C", position: "Commissioner of Community Service" },
  { prefix: "Section D4", position: "Sergeant-At-Arms", caption: "Signature, Sergeant at Arms" },
  { prefix: "Section D9", position: "Sergeant-At-Arms" },
  { prefix: "Section D10", position: "Commissioner of Cultura and Sisterhood" },
  { prefix: "Section D11", position: "Sergeant-At-Arms" },
];

// Turns a stored signature (a "data:image/png;base64,..." URL) and the
// exporting member's role string into a signer, or null if she has no
// saved PNG signature.
export function toExportSigner(
  member: { role: string | null },
  signatureDataUrl: string | null | undefined
): ExportSigner | null {
  const match = /^data:image\/png;base64,(.+)$/.exec(signatureDataUrl ?? "");
  if (!match) return null;
  const png = Buffer.from(match[1], "base64");
  if (png.length < 24 || png.readUInt32BE(0) !== 0x89504e47) return null;
  return { positions: parseRoles(member.role), png };
}

async function sheetEntries(zip: JSZip): Promise<{ name: string; path: string }[]> {
  const workbookXml = await readEntry(zip, "xl/workbook.xml");
  const names = [...workbookXml.matchAll(/<sheet\b[^>]*\bname="([^"]+)"/g)].map((m) =>
    m[1].replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  );
  const out: { name: string; path: string }[] = [];
  for (const name of names) out.push({ name, path: await resolveSheetPath(zip, name) });
  return out;
}

async function sharedStrings(zip: JSZip): Promise<string[]> {
  const file = zip.file("xl/sharedStrings.xml");
  if (!file) return [];
  const xml = await file.async("string");
  return [...xml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) =>
    [...m[1].matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((t) => t[1]).join("")
  );
}

// The 1-based row of the sheet's "Signature, ..." caption in column A.
function findCaptionRow(sheetXml: string, strings: string[]): number | null {
  for (const cell of sheetXml.matchAll(/<c r="A(\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const attrs = cell[2];
    const body = cell[3] ?? "";
    let text = "";
    if (/t="s"/.test(attrs)) {
      const idx = /<v>(\d+)<\/v>/.exec(body)?.[1];
      text = idx != null ? (strings[Number(idx)] ?? "") : "";
    } else if (/t="inlineStr"/.test(attrs)) {
      text = [...body.matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((t) => t[1]).join("");
    }
    if (/^\s*Signature\b/i.test(text)) return Number(cell[1]);
  }
  return null;
}

function rowHeightPoints(sheetXml: string, row: number): number {
  const rowTag = new RegExp(`<row\\b[^>]*\\br="${row}"[^>]*>`).exec(sheetXml)?.[0];
  const ht = rowTag ? /\bht="([\d.]+)"/.exec(rowTag)?.[1] : undefined;
  if (ht) return Number(ht);
  const def = /<sheetFormatPr\b[^>]*\bdefaultRowHeight="([\d.]+)"/.exec(sheetXml)?.[1];
  return def ? Number(def) : 15;
}

// Places `png` in the signing space directly above the caption row,
// sitting on the bottom edge of that space (the signature line).
export async function placeSignatureAboveRow(
  zip: JSZip,
  sheetPath: string,
  captionRow: number,
  png: Buffer
): Promise<void> {
  const sheetXml = await readEntry(zip, sheetPath);
  const spaceRow = captionRow - 1;
  const spaceHeightEmu = rowHeightPoints(sheetXml, spaceRow) * EMU_PER_POINT;

  const { width, height } = pngDimensions(png);
  const maxH = Math.min(0.6 * EMU_PER_INCH, spaceHeightEmu * 0.92);
  const maxW = 2.5 * EMU_PER_INCH;
  let h = maxH;
  let w = (width / height) * h;
  if (w > maxW) {
    w = maxW;
    h = (height / width) * w;
  }

  await addImageToSheet(zip, sheetPath, png, {
    col: 0,
    row: spaceRow - 1, // 0-based
    colOffEmu: 0.1 * EMU_PER_INCH,
    rowOffEmu: Math.max(0, spaceHeightEmu - h - 0.03 * EMU_PER_INCH),
    widthEmu: w,
    heightEmu: h,
  });
}

// Signs every official Chapter Standards sheet in `zip` that the
// signer's position is responsible for. Also applies the caption
// corrections above whether or not anything gets signed.
export async function signStandardsSheets(zip: JSZip, signer: ExportSigner | null): Promise<void> {
  const strings = await sharedStrings(zip);
  for (const sheet of await sheetEntries(zip)) {
    const rule = STANDARDS_SHEET_SIGNERS.filter((r) => sheet.name.startsWith(r.prefix)).sort(
      (a, b) => b.prefix.length - a.prefix.length
    )[0];
    if (!rule) continue;

    let sheetXml = await readEntry(zip, sheet.path);
    const captionRow = findCaptionRow(sheetXml, strings);
    if (captionRow == null) continue;

    if (rule.caption) {
      sheetXml = patchCell(sheetXml, `A${captionRow}`, rule.caption);
      zip.file(sheet.path, sheetXml);
    }
    if (signer && signer.positions.includes(rule.position)) {
      await placeSignatureAboveRow(zip, sheet.path, captionRow, signer.png);
    }
  }
}
