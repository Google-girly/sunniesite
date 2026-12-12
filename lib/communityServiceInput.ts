import { isServiceCategory } from "@/lib/communityService";

// Shared request parsing for logging a community service entry — used by
// both POST /api/community-service/entries (one member or a new group
// event) and PATCH /api/community-service/groups/[groupId] (editing a
// group event), so the two can never disagree on what's required.

export interface ServiceEntryFields {
  date: string;
  event: string;
  hours: number;
  category: string;
  description: string;
  volunteerContact: string;
}

export function parseServiceEntryFields(
  body: Record<string, unknown>
): { fields: ServiceEntryFields } | { error: string } {
  const date = typeof body.date === "string" ? body.date.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: "A valid date is required." };

  const event = typeof body.event === "string" ? body.event.trim() : "";
  if (!event) return { error: "Event is required." };

  const hours = typeof body.hours === "number" ? body.hours : NaN;
  if (!Number.isFinite(hours) || hours <= 0) return { error: "Hours must be a number greater than zero." };

  if (typeof body.category !== "string" || !isServiceCategory(body.category)) {
    return { error: "Category is required." };
  }
  const category = body.category;

  const description = typeof body.description === "string" ? body.description.trim() : "";
  if (!description) return { error: "Description is required." };

  const volunteerContact = typeof body.volunteerContact === "string" ? body.volunteerContact.trim() : "";
  if (!volunteerContact) return { error: "Volunteer Contact is required." };

  return { fields: { date, event, hours, category, description, volunteerContact } };
}

// `memberIds` as sent by the group checklist: strings only, trimmed,
// de-duplicated.
export function parseMemberIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value
        .filter((id): id is string => typeof id === "string")
        .map((id) => id.trim())
        .filter(Boolean)
    ),
  ];
}
