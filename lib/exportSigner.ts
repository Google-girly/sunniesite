import { prisma } from "@/lib/prisma";
import { toExportSigner, type ExportSigner } from "@/lib/xlsxSignatures";

// The exporting member's saved drawn signature, ready to place on the
// sheets her position signs — null if she hasn't saved one (from the
// signature pad on Event Reports) or isn't logged in.
export async function loadExportSigner(
  member: { id: string; role: string | null } | null
): Promise<ExportSigner | null> {
  if (!member) return null;
  const saved = await prisma.memberSignature.findUnique({ where: { memberId: member.id } });
  return toExportSigner(member, saved?.imageData);
}
