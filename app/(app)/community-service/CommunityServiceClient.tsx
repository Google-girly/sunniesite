"use client";

import Link from "next/link";
import { useState } from "react";
import { SearchFilter, matchesSearch } from "@/components/SearchFilter";
import type { MakeUpProject, Member, ServiceHourEntry } from "@/app/generated/prisma/client";
import {
  ANNUAL_HOURS_REQUIRED,
  calculateServiceTotals,
  PHILANTHROPY_HOURS_REQUIRED,
  SERVICE_CATEGORIES,
  SERVICE_CATEGORY_LABELS,
  SURVIVOR_SUPPORT_HOURS_REQUIRED,
  type ServiceCategory,
} from "@/lib/communityService";
import { todayIso } from "@/lib/meetings";
import { isNewMember } from "@/lib/newMembers";
import { IncludeNewMembersToggle, NewMemberBadge } from "@/components/NewMembers";
import { confirmDelete } from "@/lib/confirmDelete";
import { showError } from "@/lib/feedback";

type MemberWithService = Member & {
  serviceHours: ServiceHourEntry[];
  makeUpProjects: MakeUpProject[];
};

interface LogHoursForm {
  memberId: string;
  date: string;
  event: string;
  description: string;
  hours: string;
  category: ServiceCategory | "";
  volunteerContact: string;
}

function emptyLogForm(defaultMemberId: string): LogHoursForm {
  return {
    memberId: defaultMemberId,
    date: todayIso(),
    event: "",
    description: "",
    hours: "",
    category: "",
    volunteerContact: "",
  };
}

function sortByName(members: MemberWithService[]): MemberWithService[] {
  return [...members].sort((a, b) => a.name.localeCompare(b.name));
}

async function parseError(res: Response): Promise<string> {
  const data = await res.json().catch(() => null);
  return data?.error ?? "Something went wrong. Please try again.";
}

function ProgressBar({ value, required }: { value: number; required: number }) {
  const pct = Math.min(100, (value / required) * 100);
  const met = value >= required;
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 w-24 overflow-hidden rounded-full bg-stone-100">
        <div
          className={`h-full ${met ? "bg-green-500" : "bg-burgundy-400"}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className="whitespace-nowrap text-xs text-stone-500">
        {value}/{required}
      </span>
    </div>
  );
}

export function CommunityServiceClient({
  initialMembers,
  canManageAll,
  termLabel,
}: {
  initialMembers: MemberWithService[];
  canManageAll: boolean;
  termLabel: string;
}) {
  const [members, setMembers] = useState<MemberWithService[]>(sortByName(initialMembers));

  const [showLogForm, setShowLogForm] = useState(false);
  const [logForm, setLogForm] = useState<LogHoursForm>(emptyLogForm(initialMembers[0]?.id ?? ""));
  const [logError, setLogError] = useState<string | null>(null);
  const [logging, setLogging] = useState(false);
  // Group events (Dec 2026): the Commissioner can tick several members
  // and everyone ticked gets the same entry in one save. Members logging
  // their own hours still just see themselves in "Who".
  const [groupIds, setGroupIds] = useState<Set<string>>(new Set());
  // Set while the form is editing an existing group event (Dec 2026)
  // instead of logging a new one — see app/api/community-service/groups.
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [deletingGroupId, setDeletingGroupId] = useState<string | null>(null);

  function closeLogForm() {
    setShowLogForm(false);
    setEditingGroupId(null);
    setGroupIds(new Set());
    setLogForm(emptyLogForm(logForm.memberId));
    setLogError(null);
  }

  // Every group event, rebuilt from the members' own entries: one row
  // per groupId, with the shared details from any of its entries.
  const groupEvents = [
    ...members
      .flatMap((m) => m.serviceHours.filter((e) => e.groupId).map((e) => ({ entry: e, member: m })))
      .reduce((map, { entry, member }) => {
        const g = map.get(entry.groupId!) ?? { id: entry.groupId!, entry, members: [] as MemberWithService[] };
        g.members.push(member);
        return map.set(entry.groupId!, g);
      }, new Map<string, { id: string; entry: ServiceHourEntry; members: MemberWithService[] }>())
      .values(),
  ].sort((a, b) => b.entry.date.localeCompare(a.entry.date));

  function startEditGroup(group: { id: string; entry: ServiceHourEntry; members: MemberWithService[] }) {
    setEditingGroupId(group.id);
    setGroupIds(new Set(group.members.map((m) => m.id)));
    setLogForm({
      memberId: logForm.memberId,
      date: group.entry.date,
      event: group.entry.event,
      description: group.entry.description ?? "",
      hours: String(group.entry.hours),
      category: group.entry.category as ServiceCategory,
      volunteerContact: group.entry.volunteerContact ?? "",
    });
    setLogError(null);
    setShowLogForm(true);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function handleDeleteGroup(group: { id: string; entry: ServiceHourEntry; members: MemberWithService[] }) {
    if (!(await confirmDelete(`Remove "${group.entry.event}" for all ${group.members.length} members?`))) return;
    setDeletingGroupId(group.id);
    const res = await fetch(`/api/community-service/groups/${group.id}`, { method: "DELETE" });
    setDeletingGroupId(null);
    if (!res.ok) {
      showError(await parseError(res));
      return;
    }
    setMembers((prev) =>
      prev.map((m) => ({ ...m, serviceHours: m.serviceHours.filter((e) => e.groupId !== group.id) }))
    );
    if (editingGroupId === group.id) closeLogForm();
  }

  function toggleGroupMember(id: string) {
    setGroupIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  // New members (crossed this term) are left out of the list, the
  // met-requirement count and both exports unless this is checked — see
  // lib/newMembers.ts. They can still log hours below.
  const [includeNew, setIncludeNew] = useState(false);
  const newCount = members.filter((m) => isNewMember(m.crossingTerm, termLabel)).length;
  const countedMembers = includeNew ? members : members.filter((m) => !isNewMember(m.crossingTerm, termLabel));
  const exportQuery = includeNew ? "?includeNew=1" : "";

  const withTotals = countedMembers.map((m) => ({
    member: m,
    totals: calculateServiceTotals(m.serviceHours),
    onMakeUp: m.makeUpProjects.length > 0,
  }));
  const [search, setSearch] = useState("");
  const visibleTotals = withTotals.filter((row) => matchesSearch(search, row.member.name, row.member.role));

  const metCount = withTotals.filter((m) => m.totals.total >= ANNUAL_HOURS_REQUIRED).length;

  async function handleLogHours(e: React.FormEvent) {
    e.preventDefault();
    if (canManageAll ? groupIds.size === 0 : !logForm.memberId) {
      setLogError(canManageAll ? "Tick at least one member." : "Pick who this is for.");
      return;
    }
    if (!logForm.event.trim()) {
      setLogError("Event is required.");
      return;
    }
    const hours = parseFloat(logForm.hours);
    if (!Number.isFinite(hours) || hours <= 0) {
      setLogError("Hours must be greater than zero.");
      return;
    }
    if (!logForm.category) {
      setLogError("Category is required.");
      return;
    }
    if (!logForm.description.trim()) {
      setLogError("Description is required.");
      return;
    }
    if (!logForm.volunteerContact.trim()) {
      setLogError("Volunteer Contact is required.");
      return;
    }
    setLogging(true);
    setLogError(null);

    const res = await fetch(
      editingGroupId ? `/api/community-service/groups/${editingGroupId}` : "/api/community-service/entries",
      {
        method: editingGroupId ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(canManageAll ? { memberIds: [...groupIds] } : { memberId: logForm.memberId }),
          date: logForm.date,
          event: logForm.event.trim(),
          description: logForm.description.trim(),
          hours,
          category: logForm.category,
          volunteerContact: logForm.volunteerContact.trim(),
        }),
      }
    );

    setLogging(false);
    if (!res.ok) {
      setLogError(await parseError(res));
      return;
    }

    const data: ServiceHourEntry | ServiceHourEntry[] = await res.json();
    const created = Array.isArray(data) ? data : [data];
    // An edit returns the group's full, current set of entries — drop the
    // old ones first so removed members lose theirs and nobody's doubled.
    const replacing = editingGroupId;
    setMembers((prev) =>
      prev.map((m) => {
        const kept = replacing ? m.serviceHours.filter((e) => e.groupId !== replacing) : m.serviceHours;
        const mine = created.filter((entry) => entry.memberId === m.id);
        return replacing || mine.length > 0 ? { ...m, serviceHours: [...kept, ...mine] } : m;
      })
    );
    closeLogForm();
  }

  return (
    <div>
      {canManageAll && (
        <IncludeNewMembersToggle
          checked={includeNew}
          onChange={setIncludeNew}
          newCount={newCount}
          termLabel={termLabel}
        />
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="rounded-lg border border-stone-200 bg-white p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-stone-500">
            Met Annual Requirement
          </p>
          <p className="mt-1 text-xl font-semibold text-stone-900">
            {metCount} / {countedMembers.length}
          </p>
        </div>
        <div className="flex flex-col justify-center gap-2 rounded-lg border border-stone-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-end">
          <button
            onClick={() => {
              if (showLogForm) closeLogForm();
              else {
                setShowLogForm(true);
                setLogError(null);
              }
            }}
            className="rounded-md bg-burgundy-600 px-3 py-1.5 text-center text-sm font-medium text-white hover:bg-burgundy-700"
          >
            {showLogForm ? "Cancel" : "Log Hours"}
          </button>
          {canManageAll && (
            <>
              <a
                href={`/api/community-service/export${exportQuery}`}
                className="rounded-md border border-stone-300 px-3 py-1.5 text-center text-sm font-medium text-stone-700 hover:bg-stone-50"
              >
                Export Hour Logs
              </a>
              <a
                href={`/api/community-service/export/report${exportQuery}`}
                className="rounded-md border border-stone-300 px-3 py-1.5 text-center text-sm font-medium text-stone-700 hover:bg-stone-50"
              >
                Export Chapter Standards Report
              </a>
            </>
          )}
        </div>
      </div>

      {showLogForm && (
        <form
          onSubmit={handleLogHours}
          className="mt-4 grid grid-cols-1 gap-4 rounded-lg border border-stone-200 bg-white p-5 sm:grid-cols-2 lg:grid-cols-4"
        >
          {editingGroupId && (
            <p className="text-sm font-medium text-stone-700 sm:col-span-2 lg:col-span-4">
              Editing a group event. Changes apply to everyone ticked below; unticking someone removes
              this event from their hours.
            </p>
          )}
          {canManageAll ? (
            <fieldset aria-label="Who" className="sm:col-span-2 lg:col-span-4">
              <div className="flex flex-wrap items-center gap-3">
                <p className="text-xs font-medium text-stone-600">
                  Who <span className="text-burgundy-500">*</span>
                  <span className="ml-1 font-normal text-stone-400">
                    ({groupIds.size} selected · everyone selected gets the same entry)
                  </span>
                </p>
                <button
                  type="button"
                  onClick={() => setGroupIds(new Set(members.map((m) => m.id)))}
                  className="text-xs font-medium text-burgundy-600 hover:text-burgundy-800"
                >
                  Select all
                </button>
                <button
                  type="button"
                  onClick={() => setGroupIds(new Set())}
                  className="text-xs font-medium text-stone-500 hover:text-stone-700"
                >
                  Clear
                </button>
              </div>
              <div className="mt-2 grid max-h-56 grid-cols-1 gap-1 overflow-y-auto rounded-md border border-stone-200 p-2 sm:grid-cols-2 lg:grid-cols-3">
                {members.map((m) => (
                  <label key={m.id} className="flex items-center gap-2 rounded px-1 py-0.5 text-sm text-stone-700 hover:bg-stone-50">
                    <input
                      type="checkbox"
                      checked={groupIds.has(m.id)}
                      onChange={() => toggleGroupMember(m.id)}
                      className="rounded border-stone-300 text-burgundy-600 focus:ring-burgundy-400"
                    />
                    <span>{m.name}</span>
                    {isNewMember(m.crossingTerm, termLabel) && <NewMemberBadge />}
                  </label>
                ))}
              </div>
            </fieldset>
          ) : (
          <div>
            <label className="block text-xs font-medium text-stone-600">
              Who <span className="text-burgundy-500">*</span>
            </label>
            <select aria-label="Who"
              value={logForm.memberId}
              onChange={(e) => setLogForm({ ...logForm, memberId: e.target.value })}
              autoFocus
              className="mt-1 w-full rounded-md border border-stone-300 px-2 py-1.5 text-sm focus:border-burgundy-400 focus:outline-none focus:ring-1 focus:ring-burgundy-400"
            >
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </div>
          )}
          <div>
            <label className="block text-xs font-medium text-stone-600">
              Date <span className="text-burgundy-500">*</span>
            </label>
            <input aria-label="Date"
              type="date"
              value={logForm.date}
              onChange={(e) => setLogForm({ ...logForm, date: e.target.value })}
              className="mt-1 w-full rounded-md border border-stone-300 px-2 py-1.5 text-sm focus:border-burgundy-400 focus:outline-none focus:ring-1 focus:ring-burgundy-400"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-stone-600">
              Event <span className="text-burgundy-500">*</span>
            </label>
            <input aria-label="Event"
              value={logForm.event}
              onChange={(e) => setLogForm({ ...logForm, event: e.target.value })}
              className="mt-1 w-full rounded-md border border-stone-300 px-2 py-1.5 text-sm focus:border-burgundy-400 focus:outline-none focus:ring-1 focus:ring-burgundy-400"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-stone-600">
              Hours <span className="text-burgundy-500">*</span>
            </label>
            <input aria-label="Hours"
              type="number"
              step="0.25"
              min="0.25"
              value={logForm.hours}
              onChange={(e) => setLogForm({ ...logForm, hours: e.target.value })}
              className="mt-1 w-full rounded-md border border-stone-300 px-2 py-1.5 text-sm focus:border-burgundy-400 focus:outline-none focus:ring-1 focus:ring-burgundy-400"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-stone-600">
              Category <span className="text-burgundy-500">*</span>
            </label>
            <select aria-label="Category"
              required
              value={logForm.category}
              onChange={(e) =>
                setLogForm({ ...logForm, category: e.target.value as ServiceCategory })
              }
              className="mt-1 w-full rounded-md border border-stone-300 px-2 py-1.5 text-sm focus:border-burgundy-400 focus:outline-none focus:ring-1 focus:ring-burgundy-400"
            >
              <option value="">— Select —</option>
              {SERVICE_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {SERVICE_CATEGORY_LABELS[c]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-stone-600">
              Description <span className="text-burgundy-500">*</span>
            </label>
            <input aria-label="Description"
              required
              value={logForm.description}
              onChange={(e) => setLogForm({ ...logForm, description: e.target.value })}
              className="mt-1 w-full rounded-md border border-stone-300 px-2 py-1.5 text-sm focus:border-burgundy-400 focus:outline-none focus:ring-1 focus:ring-burgundy-400"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-stone-600">
              Volunteer Contact <span className="text-burgundy-500">*</span>
            </label>
            <input aria-label="Volunteer Contact"
              required
              value={logForm.volunteerContact}
              onChange={(e) => setLogForm({ ...logForm, volunteerContact: e.target.value })}
              className="mt-1 w-full rounded-md border border-stone-300 px-2 py-1.5 text-sm focus:border-burgundy-400 focus:outline-none focus:ring-1 focus:ring-burgundy-400"
            />
          </div>

          <div className="sm:col-span-2 lg:col-span-4">
            {logError && <p className="mb-2 text-sm text-red-600">{logError}</p>}
            <button
              type="submit"
              disabled={logging}
              className="rounded-md bg-burgundy-600 px-4 py-2 text-sm font-medium text-white hover:bg-burgundy-700 disabled:opacity-50"
            >
              {logging
                ? "Saving..."
                : editingGroupId
                  ? `Save changes for ${groupIds.size} member${groupIds.size === 1 ? "" : "s"}`
                  : canManageAll && groupIds.size > 1
                  ? `Add entry for ${groupIds.size} members`
                  : "Add entry"}
            </button>
          </div>
        </form>
      )}

      {canManageAll && groupEvents.length > 0 && (
        <div className="mt-6 overflow-x-auto rounded-lg border border-stone-200 bg-white">
          <p className="border-b border-stone-200 px-4 py-2.5 text-sm font-semibold text-stone-700">
            Group Events
            <span className="ml-2 font-normal text-stone-400">logged for several members at once</span>
          </p>
          <table className="min-w-full divide-y divide-stone-200 text-sm">
            <thead className="bg-stone-50">
              <tr>
                {["Date", "Event", "Hours", "Category", "Members", ""].map((h) => (
                  <th key={h} className="px-4 py-2 text-left text-xs font-semibold uppercase tracking-wide text-stone-500">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {groupEvents.map((group) => (
                <tr key={group.id}>
                  <td className="whitespace-nowrap px-4 py-2 text-stone-600">{group.entry.date}</td>
                  <td className="px-4 py-2 font-medium text-stone-900">{group.entry.event}</td>
                  <td className="px-4 py-2 text-stone-700">{group.entry.hours}</td>
                  <td className="px-4 py-2 text-stone-600">
                    {SERVICE_CATEGORY_LABELS[group.entry.category as ServiceCategory] ?? group.entry.category}
                  </td>
                  <td
                    className="px-4 py-2 text-stone-600"
                    title={group.members.map((m) => m.name).join(", ")}
                  >
                    {group.members.length}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2 text-right">
                    <button
                      type="button"
                      onClick={() => startEditGroup(group)}
                      className="text-sm font-medium text-burgundy-600 hover:text-burgundy-800"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteGroup(group)}
                      disabled={deletingGroupId === group.id}
                      className="ml-3 text-sm font-medium text-stone-500 hover:text-red-700 disabled:opacity-50"
                    >
                      {deletingGroupId === group.id ? "Removing..." : "Delete"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <SearchFilter value={search} onChange={setSearch} shown={visibleTotals.length} total={withTotals.length} />

      <div className="mt-4 overflow-x-auto rounded-lg border border-stone-200 bg-white">
        <table className="min-w-full divide-y divide-stone-200 text-sm">
          <thead className="bg-stone-50">
            <tr>
              {["Name", "Status", "Total", "Philanthropy", "Sexual Assault Awareness", ""].map((h) => (
                <th
                  key={h}
                  className="px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-stone-500"
                >
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {withTotals.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-stone-400">
                  No Active/Inactive members on the roster yet.
                </td>
              </tr>
            )}

            {visibleTotals.map(({ member, totals, onMakeUp }) => (
              <tr key={member.id}>
                <td className="px-4 py-2.5 font-medium text-stone-900">
                  {member.name}
                  {isNewMember(member.crossingTerm, termLabel) && <NewMemberBadge />}
                </td>
                <td className="px-4 py-2.5">
                  {onMakeUp ? (
                    <span className="inline-block rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700">
                      Make-Up
                    </span>
                  ) : totals.total >= ANNUAL_HOURS_REQUIRED ? (
                    <span className="inline-block rounded-full bg-green-50 px-2 py-0.5 text-xs font-medium text-green-700">
                      Met
                    </span>
                  ) : (
                    <span className="inline-block rounded-full bg-stone-100 px-2 py-0.5 text-xs font-medium text-stone-500">
                      In Progress
                    </span>
                  )}
                </td>
                <td className="px-4 py-2.5">
                  <ProgressBar value={totals.total} required={ANNUAL_HOURS_REQUIRED} />
                </td>
                <td className="px-4 py-2.5">
                  <ProgressBar
                    value={totals.philanthropy}
                    required={PHILANTHROPY_HOURS_REQUIRED}
                  />
                </td>
                <td className="px-4 py-2.5">
                  <ProgressBar
                    value={totals.survivorSupport}
                    required={SURVIVOR_SUPPORT_HOURS_REQUIRED}
                  />
                </td>
                <td className="px-4 py-2.5 whitespace-nowrap text-right">
                  <Link
                    href={`/community-service/${member.id}`}
                    className="text-sm font-medium text-burgundy-600 hover:text-burgundy-800"
                  >
                    View Log
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
