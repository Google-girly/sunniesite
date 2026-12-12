import path from "node:path/posix";
import JSZip from "jszip";
import { readEntry } from "@/lib/xlsxPatch";

// Pictures inside exported .xlsx files (Dec 2026) — two jobs:
//
// 1. Cloned sheets keep the template's crest. A worksheet's picture
//    lives in a separate drawing part, linked from the sheet through its
//    own xl/worksheets/_rels/sheetN.xml.rels. lib/xlsxSheetClone.ts used
//    to copy only the sheet XML, so every clone still said
//    <drawing r:id="rId1"/> with no rels file behind it, and Excel
//    "repaired" the file by throwing the crest away. cloneSheetDrawing()
//    gives each clone its own copy of the drawing part (two sheets can't
//    share one) pointing at the same crest image.
//
// 2. A drawn signature can be placed on a sheet (see
//    lib/xlsxSignatures.ts) — addImageToSheet() appends a picture anchor
//    to the sheet's drawing, creating one if the sheet has none.

const DRAWING_REL_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing";
const IMAGE_REL_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image";
const DRAWING_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.drawing+xml";
const RELS_HEADER =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">';
const EMPTY_DRAWING =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"></xdr:wsDr>';

export const EMU_PER_INCH = 914400;
export const EMU_PER_POINT = 12700;

function relsPathFor(partPath: string): string {
  return path.join(path.dirname(partPath), "_rels", `${path.basename(partPath)}.rels`);
}

function resolveTarget(fromPart: string, target: string): string {
  return target.startsWith("/") ? target.slice(1) : path.normalize(path.join(path.dirname(fromPart), target));
}

function relativeTarget(fromPart: string, toPart: string): string {
  return path.relative(path.dirname(fromPart), toPart);
}

function nextFreePart(zip: JSZip, prefix: string, ext: string): string {
  let n = 1;
  while (zip.file(`${prefix}${n}.${ext}`)) n++;
  return `${prefix}${n}.${ext}`;
}

function nextRelId(relsXml: string, base: string): string {
  let n = 1;
  while (relsXml.includes(`Id="${base}${n}"`)) n++;
  return `${base}${n}`;
}

async function addContentTypeOverride(zip: JSZip, partPath: string, contentType: string): Promise<void> {
  let xml = await readEntry(zip, "[Content_Types].xml");
  if (xml.includes(`PartName="/${partPath}"`)) return;
  xml = xml.replace("</Types>", `<Override ContentType="${contentType}" PartName="/${partPath}"/></Types>`);
  zip.file("[Content_Types].xml", xml);
}

async function ensureDefaultContentType(zip: JSZip, extension: string, contentType: string): Promise<void> {
  let xml = await readEntry(zip, "[Content_Types].xml");
  if (new RegExp(`Extension="${extension}"`, "i").test(xml)) return;
  xml = xml.replace("</Types>", `<Default ContentType="${contentType}" Extension="${extension}"/></Types>`);
  zip.file("[Content_Types].xml", xml);
}

function findRelationship(relsXml: string, id: string): string | null {
  const tag = new RegExp(`<Relationship\\b[^>]*\\bId="${id}"[^>]*/>`).exec(relsXml)?.[0];
  return tag ? (/Target="([^"]+)"/.exec(tag)?.[1] ?? null) : null;
}

// Gives `newSheetPath` (whose XML is `sheetXml`, cloned from
// `sourceSheetPath`) its own copy of the source sheet's drawing. Only
// the drawing relationship is carried over — that's the only kind any of
// the app's templates use — and a sheet XML that references nothing is
// returned untouched.
export async function cloneSheetDrawing(
  zip: JSZip,
  sourceSheetPath: string,
  newSheetPath: string,
  sheetXml: string
): Promise<string> {
  const drawingRelId = /<drawing r:id="([^"]+)"\s*\/>/.exec(sheetXml)?.[1];
  if (!drawingRelId) return sheetXml;

  const sourceRels = zip.file(relsPathFor(sourceSheetPath));
  const target = sourceRels ? findRelationship(await sourceRels.async("string"), drawingRelId) : null;
  const sourceDrawingPath = target ? resolveTarget(sourceSheetPath, target) : null;
  const sourceDrawing = sourceDrawingPath ? zip.file(sourceDrawingPath) : null;
  if (!sourceDrawingPath || !sourceDrawing) {
    // Nothing to copy — drop the dangling reference rather than ship a
    // file Excel has to repair.
    return sheetXml.replace(/<drawing r:id="[^"]+"\s*\/>/, "");
  }

  const newDrawingPath = nextFreePart(zip, "xl/drawings/drawing", "xml");
  zip.file(newDrawingPath, await sourceDrawing.async("string"));
  const sourceDrawingRels = zip.file(relsPathFor(sourceDrawingPath));
  if (sourceDrawingRels) {
    // Same folder as the source drawing, so its relative image targets
    // ("../media/image1.jpg") stay valid as-is.
    zip.file(relsPathFor(newDrawingPath), await sourceDrawingRels.async("string"));
  }
  await addContentTypeOverride(zip, newDrawingPath, DRAWING_CONTENT_TYPE);

  zip.file(
    relsPathFor(newSheetPath),
    `${RELS_HEADER}<Relationship Id="${drawingRelId}" Type="${DRAWING_REL_TYPE}" Target="${relativeTarget(
      newSheetPath,
      newDrawingPath
    )}"/></Relationships>`
  );
  return sheetXml;
}

// Returns the drawing part for `sheetPath`, creating one (and wiring it
// into the sheet) if the sheet has none yet.
async function ensureSheetDrawing(zip: JSZip, sheetPath: string): Promise<string> {
  let sheetXml = await readEntry(zip, sheetPath);
  const sheetRelsPath = relsPathFor(sheetPath);
  const sheetRelsFile = zip.file(sheetRelsPath);
  let sheetRels = sheetRelsFile ? await sheetRelsFile.async("string") : `${RELS_HEADER}</Relationships>`;

  const existingId = /<drawing r:id="([^"]+)"\s*\/>/.exec(sheetXml)?.[1];
  if (existingId) {
    const target = findRelationship(sheetRels, existingId);
    if (target) {
      const drawingPath = resolveTarget(sheetPath, target);
      if (zip.file(drawingPath)) return drawingPath;
    }
  }

  const drawingPath = nextFreePart(zip, "xl/drawings/drawing", "xml");
  zip.file(drawingPath, EMPTY_DRAWING);
  await addContentTypeOverride(zip, drawingPath, DRAWING_CONTENT_TYPE);
  const relId = nextRelId(sheetRels, "rIdDrawing");
  sheetRels = sheetRels.replace(
    "</Relationships>",
    `<Relationship Id="${relId}" Type="${DRAWING_REL_TYPE}" Target="${relativeTarget(sheetPath, drawingPath)}"/></Relationships>`
  );
  zip.file(sheetRelsPath, sheetRels);

  const drawingTag = `<drawing r:id="${relId}"/>`;
  sheetXml = sheetXml.replace(/<drawing r:id="[^"]+"\s*\/>/, "");
  // <drawing> has to sit before these in a worksheet's element order.
  const before = /<(legacyDrawing|legacyDrawingHF|picture|oleObjects|controls|webPublishItems|tableParts|extLst)\b/.exec(sheetXml);
  sheetXml = before
    ? sheetXml.slice(0, before.index) + drawingTag + sheetXml.slice(before.index)
    : sheetXml.replace("</worksheet>", `${drawingTag}</worksheet>`);
  if (!/xmlns:r=/.test(sheetXml.slice(0, sheetXml.indexOf(">", sheetXml.indexOf("<worksheet"))))) {
    sheetXml = sheetXml.replace(
      "<worksheet",
      '<worksheet xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
    );
  }
  zip.file(sheetPath, sheetXml);
  return drawingPath;
}

export interface ImageAnchor {
  col: number; // 0-based
  row: number; // 0-based
  colOffEmu?: number;
  rowOffEmu?: number;
  widthEmu: number;
  heightEmu: number;
}

// Column widths (in EMU) from the sheet's <cols>, so a picture can be
// pinned with a two-cell anchor — every viewer (Excel, Google Sheets,
// Numbers, Quick Look) places those correctly, where a one-cell anchor
// sometimes lands at A1. Excel's width unit is "characters"; at the
// default font that's ~7px each plus 5px padding, 9525 EMU per px.
function columnWidthEmu(sheetXml: string, col: number): number {
  const defaultWidth = Number(/<sheetFormatPr\b[^>]*\bdefaultColWidth="([\d.]+)"/.exec(sheetXml)?.[1] ?? "8.43");
  let width = defaultWidth;
  for (const m of sheetXml.matchAll(/<col\b[^>]*\/>/g)) {
    const min = Number(/\bmin="(\d+)"/.exec(m[0])?.[1]);
    const max = Number(/\bmax="(\d+)"/.exec(m[0])?.[1]);
    const w = /\bwidth="([\d.]+)"/.exec(m[0])?.[1];
    if (w && col + 1 >= min && col + 1 <= max) width = Number(w);
  }
  return Math.round((width * 7 + 5) * 9525);
}

function endColumn(sheetXml: string, startCol: number, startOff: number, widthEmu: number): { col: number; off: number } {
  let col = startCol;
  let remaining = startOff + widthEmu;
  for (let guard = 0; guard < 50; guard++) {
    const w = columnWidthEmu(sheetXml, col);
    if (remaining <= w) return { col, off: remaining };
    remaining -= w;
    col++;
  }
  return { col, off: 0 };
}

let pictureId = 1000;

// Adds a PNG picture to a sheet at `anchor`, alongside anything already
// in its drawing (e.g. the crest).
export async function addImageToSheet(
  zip: JSZip,
  sheetPath: string,
  png: Buffer,
  anchor: ImageAnchor,
  name = "Signature"
): Promise<void> {
  const drawingPath = await ensureSheetDrawing(zip, sheetPath);

  const mediaPath = nextFreePart(zip, "xl/media/signature", "png");
  zip.file(mediaPath, png);
  await ensureDefaultContentType(zip, "png", "image/png");

  const drawingRelsPath = relsPathFor(drawingPath);
  const drawingRelsFile = zip.file(drawingRelsPath);
  let drawingRels = drawingRelsFile ? await drawingRelsFile.async("string") : `${RELS_HEADER}</Relationships>`;
  const relId = nextRelId(drawingRels, "rIdImg");
  drawingRels = drawingRels.replace(
    "</Relationships>",
    `<Relationship Id="${relId}" Type="${IMAGE_REL_TYPE}" Target="${relativeTarget(drawingPath, mediaPath)}"/></Relationships>`
  );
  zip.file(drawingRelsPath, drawingRels);

  const id = pictureId++;
  const sheetXml = await readEntry(zip, sheetPath);
  const colOff = Math.round(anchor.colOffEmu ?? 0);
  const rowOff = Math.round(anchor.rowOffEmu ?? 0);
  const w = Math.round(anchor.widthEmu);
  const h = Math.round(anchor.heightEmu);
  const end = endColumn(sheetXml, anchor.col, colOff, w);
  // The picture stays inside one row (callers size it to fit), so the
  // bottom edge is the same row, further down.
  const anchorXml =
    `<xdr:twoCellAnchor editAs="oneCell">` +
    `<xdr:from><xdr:col>${anchor.col}</xdr:col><xdr:colOff>${colOff}</xdr:colOff><xdr:row>${anchor.row}</xdr:row><xdr:rowOff>${rowOff}</xdr:rowOff></xdr:from>` +
    `<xdr:to><xdr:col>${end.col}</xdr:col><xdr:colOff>${end.off}</xdr:colOff><xdr:row>${anchor.row}</xdr:row><xdr:rowOff>${rowOff + h}</xdr:rowOff></xdr:to>` +
    `<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${id}" name="${name} ${id}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>` +
    `<xdr:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>` +
    `<xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr>` +
    `</xdr:pic><xdr:clientData/></xdr:twoCellAnchor>`;

  let drawingXml = await readEntry(zip, drawingPath);
  if (!drawingXml.includes("xmlns:a=")) {
    drawingXml = drawingXml.replace("<xdr:wsDr", '<xdr:wsDr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"');
  }
  drawingXml = drawingXml.replace("</xdr:wsDr>", `${anchorXml}</xdr:wsDr>`);
  zip.file(drawingPath, drawingXml);
}
