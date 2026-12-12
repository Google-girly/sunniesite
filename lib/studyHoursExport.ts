import path from "node:path";
import fs from "node:fs/promises";
import JSZip from "jszip";
import { byScrollNumber } from "@/lib/roster";
import type { Member, StudyHourEntry } from "@/app/generated/prisma/client";
import { calculateWeeklyCompletion, currentTermLabel } from "@/lib/studyHours";
import {
  isoDateToExcelSerial,
  patchCell,
  patchCells,
  readEntry,
  renumberRow,
  rowXml,
  type CellEdit,
  resolveSheetPath,
  forceFullCalcOnLoad,
} from "@/lib/xlsxPatch";
import { addClonedSheet, initialWorkbookState, removeSheet } from "@/lib/xlsxSheetClone";
import { signStandardsSheets, type ExportSigner } from "@/lib/xlsxSignatures";

type MemberWithStudyHours = Member & { studyHours: StudyHourEntry[] };

const TEMPLATE_PATH = path.join(process.cwd(), "lib/templates/study-hours-template.xlsx");
const STANDARDS_TEMPLATE_PATH = path.join(
  process.cwd(),
  "lib/templates/standards-forms-template.xlsx"
);

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function hhmmToExcelFraction(hhmm: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return (hours * 60 + minutes) / 1440;
}

// The "Library Hours" log is split into month sections — a merged
// header row (row 9: "January") followed by its date rows (row 10 is the
// data-row pattern), then a spacer (36) and the "Total Time" row (37).
// The template ships a fixed Jan-May layout, which used to be filled
// top to bottom regardless of date, so a September session could land
// under "January" (Dec 2026 — "make sure the study hours are in their
// respective sections, example, september is in september"). Now the
// sections are rebuilt per member: one per month of the term (Fall is
// August-December, Spring January-May), plus any other month she
// actually logged in, each with every one of that month's sessions —
// at least MIN_MONTH_ROWS rows, one per week — so nothing is dropped.
const HEADER_ROW = 9;
const DATA_ROW = 10;
const SPACER_ROW = 36;
const TOTAL_ROW = 37;
const MIN_MONTH_ROWS = 4;
const FILLER_ROWS = 40;
const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

// "Fall 2026" -> ["2026-08", ..., "2026-12"]
function termMonths(term: string): string[] {
  const m = /^(Fall|Spring|Summer)\s+(\d{4})$/.exec(term.trim());
  if (!m) return [];
  const [first, last] = m[1] === "Fall" ? [8, 12] : m[1] === "Spring" ? [1, 5] : [6, 7];
  const months: string[] = [];
  for (let mo = first; mo <= last; mo++) months.push(`${m[2]}-${String(mo).padStart(2, "0")}`);
  return months;
}

function layoutMonthSections(xml: string, term: string, entries: StudyHourEntry[]): string {
  const headerTpl = rowXml(xml, HEADER_ROW);
  const dataTpl = rowXml(xml, DATA_ROW);
  const spacerTpl = rowXml(xml, SPACER_ROW);
  const totalTpl = rowXml(xml, TOTAL_ROW);
  const fillerTpl = rowXml(xml, TOTAL_ROW + 1);

  const byMonth = new Map<string, StudyHourEntry[]>();
  for (const month of termMonths(term)) byMonth.set(month, []);
  for (const entry of entries) {
    const month = entry.date.slice(0, 7);
    if (!byMonth.has(month)) byMonth.set(month, []);
    byMonth.get(month)!.push(entry);
  }
  const months = [...byMonth.keys()].sort();

  let out = xml.replace(/<row [^>]*\br="(\d+)"[^>]*?(?:\/>|>[\s\S]*?<\/row>)/g, (m, r: string) =>
    Number(r) >= HEADER_ROW ? "" : m
  );
  out = out.replace(/<mergeCell ref="[A-Z]+(\d+):[A-Z]+\d+"\/>/g, (m, r1: string) =>
    Number(r1) >= HEADER_ROW ? "" : m
  );

  const rows: string[] = [];
  const merges: string[] = [];
  const edits: CellEdit[] = [];
  let r = HEADER_ROW;
  let total = 0;
  for (const month of months) {
    const monthEntries = byMonth.get(month)!.sort((a, b) => a.date.localeCompare(b.date));
    rows.push(renumberRow(headerTpl, r));
    merges.push(`A${r}:F${r}`);
    edits.push({ ref: `A${r}`, value: MONTH_NAMES[Number(month.slice(5, 7)) - 1] });
    r++;
    const count = Math.max(MIN_MONTH_ROWS, monthEntries.length);
    for (let i = 0; i < count; i++) {
      const row = r + i;
      rows.push(renumberRow(dataTpl, row));
      const entry = monthEntries[i];
      if (!entry) continue;
      total += entry.hours;
      edits.push(
        { ref: `A${row}`, value: entry.location },
        { ref: `B${row}`, value: isoDateToExcelSerial(entry.date) },
        { ref: `E${row}`, value: round2(entry.hours) }
      );
      const timeIn = entry.timeIn ? hhmmToExcelFraction(entry.timeIn) : null;
      const timeOut = entry.timeOut ? hhmmToExcelFraction(entry.timeOut) : null;
      if (timeIn != null) edits.push({ ref: `C${row}`, value: timeIn });
      if (timeOut != null) edits.push({ ref: `D${row}`, value: timeOut });
    }
    r += count;
  }
  const lastDataRow = r - 1;
  rows.push(renumberRow(spacerTpl, r));
  const totalRow = r + 1;
  rows.push(
    renumberRow(totalTpl, totalRow)
      .replace(/<f>[^<]*<\/f>/, `<f>sum(E${DATA_ROW}:E${lastDataRow})</f>`)
      .replace(/(<f>[^<]*<\/f>)<v>[^<]*<\/v>/, `$1<v>${round2(total)}</v>`)
  );
  merges.push(`A${totalRow}:C${totalRow}`);
  for (let i = 1; i <= FILLER_ROWS; i++) rows.push(renumberRow(fillerTpl, totalRow + i));

  out = out.replace("</sheetData>", `${rows.join("")}</sheetData>`);
  out = out.replace(/<mergeCells count="\d+">([\s\S]*?)<\/mergeCells>/, (_m, body: string) => {
    const all = body + merges.map((ref) => `<mergeCell ref="${ref}"/>`).join("");
    return `<mergeCells count="${(all.match(/<mergeCell /g) ?? []).length}">${all}</mergeCells>`;
  });
  return patchCells(out, edits);
}

// Builds one workbook with the real "Library Study Hours" template's
// sheet cloned once per Active/Inactive roster member (in scroll-number
// order), her sessions filed under their months — see
// layoutMonthSections above.
export async function buildStudyHoursWorkbook(
  members: MemberWithStudyHours[],
  term: string = currentTermLabel()
): Promise<Uint8Array> {
  const templateBuffer = await fs.readFile(TEMPLATE_PATH);
  const zip = await JSZip.loadAsync(templateBuffer);
  const sheetPath = await resolveSheetPath(zip, "Library Hours");
  const baseXml = await readEntry(zip, sheetPath);

  const state = initialWorkbookState(["Library Hours"], 2, 2);
  const sorted = [...members].sort(byScrollNumber);

  for (const member of sorted) {
    // Aug 2026 — "for the study hours ... can you add [phone numbers]
    // to the sheet." The real template has no dedicated Phone cell, so
    // it rides along on the same "Name: ..." line.
    let sheetXml = patchCells(baseXml, [
      { ref: "A6", value: "Chapter: Theta" },
      { ref: "B6", value: `Term: ${term}` },
      {
        ref: "A7",
        value: `Name: ${member.name}${member.phone ? `   Phone: ${member.phone}` : ""}`,
      },
    ]);
    sheetXml = layoutMonthSections(sheetXml, term, member.studyHours);
    await addClonedSheet(zip, state, member.name, sheetXml, sheetPath);
  }

  // The blank template sheet only exists to be cloned — drop it so the
  // export opens on the first member (Dec 2026). Kept when there are no
  // members at all, since a workbook needs at least one sheet.
  if (sorted.length > 0) await removeSheet(zip, "Library Hours");

  const workbookXml = await readEntry(zip, "xl/workbook.xml");
  zip.file("xl/workbook.xml", forceFullCalcOnLoad(workbookXml));

  return zip.generateAsync({
    type: "uint8array",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });
}

export function studyHoursExportFilename(): string {
  const today = new Date().toISOString().slice(0, 10);
  return `study-hours-${today}.xlsx`;
}

// --- Chapter Standards Section B4 (Active) / B6 (Inactive) report ------

const REPORT_TABLE_ROWS = 21; // see lib/standardsFormsExport.ts TABLE_ROWS — same template family

async function fillWeeklyCompletionSheet(
  zip: JSZip,
  sheetName: string,
  members: MemberWithStudyHours[],
  term: string,
  termStart: string,
  termEnd: string,
  countLabelRef: string
): Promise<void> {
  const sheetPath = await resolveSheetPath(zip, sheetName);
  let xml = await readEntry(zip, sheetPath);
  xml = patchCells(xml, [
    { ref: "A10", value: "Chapter: Theta" },
    { ref: "C10", value: `Term: ${term}` },
  ]);

  const sorted = [...members].sort(byScrollNumber);
  sorted.slice(0, REPORT_TABLE_ROWS).forEach((member, i) => {
    const row = 16 + i;
    const completion = calculateWeeklyCompletion(member.studyHours, termStart, termEnd);
    xml = patchCells(xml, [
      { ref: `A${row}`, value: member.crossingNumber ?? i + 1 },
      { ref: `B${row}`, value: member.name },
      { ref: `C${row}`, value: completion.weeksInTerm },
      { ref: `D${row}`, value: completion.weeksCompleted },
      { ref: `E${row}`, value: `${completion.percentage}%` },
    ]);
  });
  xml = patchCell(xml, countLabelRef, sorted.length);

  zip.file(sheetPath, xml);
}

// Fills the real "Chapter Standard Forms" template's Section B4 (Active
// members) and Section B6 (Inactive members) with each member's weekly
// study-hour completion for the given term — see
// lib/standardsFormsExport.ts for why this shares that template rather
// than inventing its own file (same 21-row table layout as every other
// Chapter Standards roster section).
export async function buildStudyHoursReportWorkbook(
  activeMembers: MemberWithStudyHours[],
  inactiveMembers: MemberWithStudyHours[],
  term: string,
  termStart: string,
  termEnd: string,
  signer: ExportSigner | null = null
): Promise<Uint8Array> {
  const templateBuffer = await fs.readFile(STANDARDS_TEMPLATE_PATH);
  const zip = await JSZip.loadAsync(templateBuffer);

  await fillWeeklyCompletionSheet(zip, "Section B4", activeMembers, term, termStart, termEnd, "C37");
  await fillWeeklyCompletionSheet(zip, "Section B6", inactiveMembers, term, termStart, termEnd, "C37");

  // This export only wants B4/B6 out of the shared 12-sheet template.
  for (const name of [
    "Section B1",
    "Section B2",
    "Section B3",
    "Section B5",
    "Section C3 & C4",
    "Section C6",
    "Section D4",
    "Section D9",
    "Section D10",
    "Section D11",
  ]) {
    await removeSheet(zip, name);
  }
  await signStandardsSheets(zip, signer);

  const workbookXml = await readEntry(zip, "xl/workbook.xml");
  zip.file("xl/workbook.xml", forceFullCalcOnLoad(workbookXml));

  return zip.generateAsync({
    type: "uint8array",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });
}

export function studyHoursReportExportFilename(): string {
  const today = new Date().toISOString().slice(0, 10);
  return `study-hours-report-${today}.xlsx`;
}
