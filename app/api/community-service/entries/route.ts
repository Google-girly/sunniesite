import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getCurrentMember } from "@/lib/session";
import { canManageRecord } from "@/lib/permissions";
import { parseMemberIds, parseServiceEntryFields } from "@/lib/communityServiceInput";

export async function POST(request: Request) {
  const viewer = await getCurrentMember();
  if (!viewer) return NextResponse.json({ error: "Not logged in." }, { status: 401 });

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  // Group events (Dec 2026) — "import events ... and everyone get the
  // same thing": `memberIds` logs one identical entry per member in a
  // single request (returns an array) and links them with a shared
  // groupId so the event can be edited as one later (see
  // app/api/community-service/groups/[groupId]). Plain `memberId` still
  // logs one (returns the entry), so existing callers are unchanged.
  const isGroup = Array.isArray(body.memberIds);
  const memberIds: string[] = isGroup
    ? parseMemberIds(body.memberIds)
    : typeof body.memberId === "string" && body.memberId.trim()
      ? [body.memberId.trim()]
      : [];
  if (memberIds.length === 0) {
    return NextResponse.json({ error: isGroup ? "Pick at least one member." : "Member is required." }, { status: 400 });
  }
  if (!memberIds.every((id) => canManageRecord(viewer, "community-service", id))) {
    return NextResponse.json({ error: "You can only log your own community service." }, { status: 403 });
  }

  const parsed = parseServiceEntryFields(body);
  if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });

  const found = await prisma.member.count({ where: { id: { in: memberIds } } });
  if (found !== memberIds.length) {
    return NextResponse.json({ error: "Member not found." }, { status: 404 });
  }

  const groupId = isGroup ? randomUUID() : null;
  const entries = await prisma.$transaction(
    memberIds.map((memberId) =>
      prisma.serviceHourEntry.create({ data: { memberId, groupId, ...parsed.fields } })
    )
  );

  return NextResponse.json(isGroup ? entries : entries[0], { status: 201 });
}
