import { NextResponse } from "next/server";
import {
  buildCommunityServiceReportWorkbook,
  communityServiceReportExportFilename,
} from "@/lib/communityServiceExport";
import { prisma } from "@/lib/prisma";
import { requireModuleOwnerApi } from "@/lib/session";
import { excludeNewMembers, includeNewFromUrl } from "@/lib/newMembers";
import { currentTermLabel } from "@/lib/studyHours";
import { loadExportSigner } from "@/lib/exportSigner";

// The compiled "Community Service Chapter Standard Forms" — Section C3/C4
// (every Active/Inactive member's hour log, several per sheet) and
// Section C6 (Community Service Make-Up, for whoever currently has a
// MakeUpProject on file) — see lib/communityServiceExport.ts.
export async function GET(request: Request) {
  const access = await requireModuleOwnerApi("community-service");
  if ("error" in access) return access.error;

  // Members who crossed this term are left out of C3/C4 and C6 unless
  // ?includeNew=1 — see lib/newMembers.ts.
  const includeNew = includeNewFromUrl(new URL(request.url));
  const term = currentTermLabel();
  const keep = <T extends { crossingTerm: string | null }>(list: T[]) =>
    includeNew ? list : excludeNewMembers(list, term);

  const hoursMembers = await prisma.member.findMany({
    where: { status: { in: ["ACTIVE", "INACTIVE"] } },
    include: { serviceHours: true },
  });
  const makeUpMembers = await prisma.member.findMany({
    include: { makeUpProjects: true },
  });

  const bytes = await buildCommunityServiceReportWorkbook(
    keep(hoursMembers),
    keep(makeUpMembers),
    await loadExportSigner(access.member)
  );
  const file = new Uint8Array(bytes.length);
  file.set(bytes);

  return new NextResponse(new Blob([file]), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${communityServiceReportExportFilename()}"`,
    },
  });
}
