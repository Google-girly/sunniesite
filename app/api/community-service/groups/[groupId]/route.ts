import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireModuleOwnerApi } from "@/lib/session";
import { parseMemberIds, parseServiceEntryFields } from "@/lib/communityServiceInput";

interface RouteParams {
  params: Promise<{ groupId: string }>;
}

// A group event (Dec 2026 — "I should also be able to edit the cs
// entries that have multiple people checked off"): every
// ServiceHourEntry sharing a groupId, one per member who attended.
// Editing it rewrites the shared details on all of them and syncs who's
// on it — newly ticked members get an entry, unticked ones lose theirs.
// Only the Commissioner of Community Service (or President) can do this,
// same as logging for other people in the first place.

export async function PATCH(request: Request, { params }: RouteParams) {
  const access = await requireModuleOwnerApi("community-service");
  if ("error" in access) return access.error;

  const { groupId } = await params;
  const existing = await prisma.serviceHourEntry.findMany({ where: { groupId } });
  if (existing.length === 0) {
    return NextResponse.json({ error: "Group event not found." }, { status: 404 });
  }

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }
  const parsed = parseServiceEntryFields(body);
  if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });

  const memberIds = parseMemberIds(body.memberIds);
  if (memberIds.length === 0) {
    return NextResponse.json(
      { error: "Pick at least one member — to remove the whole event, delete it instead." },
      { status: 400 }
    );
  }
  const found = await prisma.member.count({ where: { id: { in: memberIds } } });
  if (found !== memberIds.length) {
    return NextResponse.json({ error: "Member not found." }, { status: 404 });
  }

  const current = new Set(existing.map((e) => e.memberId));
  const added = memberIds.filter((id) => !current.has(id));

  await prisma.$transaction([
    prisma.serviceHourEntry.deleteMany({ where: { groupId, memberId: { notIn: memberIds } } }),
    prisma.serviceHourEntry.updateMany({ where: { groupId }, data: parsed.fields }),
    ...added.map((memberId) =>
      prisma.serviceHourEntry.create({ data: { memberId, groupId, ...parsed.fields } })
    ),
  ]);

  const entries = await prisma.serviceHourEntry.findMany({ where: { groupId } });
  return NextResponse.json(entries);
}

export async function DELETE(_request: Request, { params }: RouteParams) {
  const access = await requireModuleOwnerApi("community-service");
  if ("error" in access) return access.error;

  const { groupId } = await params;
  const { count } = await prisma.serviceHourEntry.deleteMany({ where: { groupId } });
  if (count === 0) {
    return NextResponse.json({ error: "Group event not found." }, { status: 404 });
  }
  return NextResponse.json({ ok: true, removed: count });
}
