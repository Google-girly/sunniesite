import { NextResponse } from "next/server";
import { buildStudyHoursWorkbook, studyHoursExportFilename } from "@/lib/studyHoursExport";
import { currentTermLabel } from "@/lib/studyHours";
import { prisma } from "@/lib/prisma";
import { requireModuleOwnerApi } from "@/lib/session";
import { excludeNewMembers, includeNewFromUrl } from "@/lib/newMembers";

// One sheet per Active/Inactive roster member, cloned from the real
// "Library Study Hours" template — see lib/studyHoursExport.ts. Same
// Active/Inactive-only scope as Community Service's hour-log export.
// Dumps every member's log, so it's restricted to whoever manages
// Study Hours (Vice President/President), not self-service like the
// entries themselves.
export async function GET(request: Request) {
  const access = await requireModuleOwnerApi("study-hours");
  if ("error" in access) return access.error;

  // Members who crossed during `term` are left out unless
  // ?includeNew=1 — see lib/newMembers.ts.
  const url = new URL(request.url);
  const term = url.searchParams.get("term")?.trim() || currentTermLabel();
  const allMembers = await prisma.member.findMany({
    where: { status: { in: ["ACTIVE", "INACTIVE"] } },
    include: { studyHours: true },
  });
  const members = includeNewFromUrl(url) ? allMembers : excludeNewMembers(allMembers, term);

  const bytes = await buildStudyHoursWorkbook(members);
  const file = new Uint8Array(bytes.length);
  file.set(bytes);

  return new NextResponse(new Blob([file]), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${studyHoursExportFilename()}"`,
    },
  });
}
