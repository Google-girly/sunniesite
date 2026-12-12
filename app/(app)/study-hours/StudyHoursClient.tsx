"use client";

import Link from "next/link";
import { useState } from "react";
import { SearchFilter, matchesSearch } from "@/components/SearchFilter";
import type { Member, StudyHourEntry } from "@/app/generated/prisma/client";
import {
  calculateWeeklyCompletion,
  currentTermRange,
  formatWeekLabel,
  missedWeeks,
  termByLabel,
  totalHours,
  weekOfMonth,
  weeklyBreakdown,
  WEEKLY_COMPLETION_THRESHOLD,
  WEEKLY_HOURS_REQUIRED,
  type Term,
} from "@/lib/studyHours";
import { todayIso } from "@/lib/meetings";
import { isNewMember } from "@/lib/newMembers";
import { IncludeNewMembersToggle, NewMemberBadge } from "@/components/NewMembers";

type MemberWithStudyHours = Member & { studyHours: StudyHourEntry[] };

interface LogHoursForm {
  memberId: string;
  date: string;
  location: string;
  timeIn: string;
  timeOut: string;
  hours: string;
}

function emptyLogForm(defaultMemberId: string): LogHoursForm {
  return {
    memberId: defaultMemberId,
    date: todayIso(),
    location: "",
    timeIn: "",
    timeOut: "",
    hours: "",
  };
}

function sortByName(members: MemberWithStudyHours[]): MemberWithStudyHours[] {
  return [...members].sort((a, b) => a.name.localeCompare(b.name));
}

async function parseError(res: Response): Promise<string> {
  const data = await res.json().catch(() => null);
  return data?.error ?? "Something went wrong. Please try again.";
}

function ProgressBar({ value, required }: { value: number; required: number }) {
  const pct = required > 0 ? Math.min(100, (value / required) * 100) : 0;
  const met = required > 0 && value >= required;
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 w-24 overflow-hidden rounded-full bg-stone-100">
        <div
          className={`h-full ${met ? "bg-green-500" : "bg-burgundy-400"}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className="whitespace-nowrap text-xs text-stone-500">
        {value}/{required} wks
      </span>
    </div>
  );
}

export function StudyHoursClient({
  initialMembers,
  canExport,
  terms,
  defaultTermLabel,
  canPickTerm,
}: {
  initialMembers: MemberWithStudyHours[];
  canExport: boolean;
  terms: Term[];
  defaultTermLabel: string;
  canPickTerm: boolean;
}) {
  const [members, setMembers] = useState<MemberWithStudyHours[]>(sortByName(initialMembers));

  const [showLogForm, setShowLogForm] = useState(false);
  const [logForm, setLogForm] = useState<LogHoursForm>(emptyLogForm(initialMembers[0]?.id ?? ""));
  const [logError, setLogError] = useState<string | null>(null);
  const [logging, setLogging] = useState(false);
  // Group sessions (Dec 2026): whoever manages Study Hours (canExport —
  // the VP/President) can tick several members and everyone ticked gets
  // the same entry in one save. Members logging their own hours still
  // just see themselves in "Who".
  const canManageAll = canExport;
  const [groupIds, setGroupIds] = useState<Set<string>>(new Set());
  function toggleGroupMember(id: string) {
    setGroupIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  // President/VP/VP of Communications can look at a term other than
  // whatever today's date falls into (lib/permissions.ts canSelectTerm);
  // everyone else is locked to defaultTermLabel. Falls back to the
  // month-based currentTermRange() guess if the picked label somehow
  // isn't in the TERMS table (shouldn't happen — the dropdown only ever
  // offers labels from that same table).
  const [selectedTermLabel, setSelectedTermLabel] = useState(defaultTermLabel);
  const term = termByLabel(selectedTermLabel) ?? currentTermRange();
  // New members (crossed during the selected term) are left out of the
  // list, the on-track count and both exports unless this is checked —
  // see lib/newMembers.ts. They can still log hours below.
  const [includeNew, setIncludeNew] = useState(false);
  const newCount = members.filter((m) => isNewMember(m.crossingTerm, selectedTermLabel)).length;
  const countedMembers = includeNew
    ? members
    : members.filter((m) => !isNewMember(m.crossingTerm, selectedTermLabel));
  const withCompletion = countedMembers.map((m) => ({
    member: m,
    completion: calculateWeeklyCompletion(m.studyHours, term.start, term.end),
    missed: missedWeeks(weeklyBreakdown(m.studyHours, term.start, term.end)),
    total: totalHours(m.studyHours),
  }));
  const [search, setSearch] = useState("");
  const visibleCompletion = withCompletion.filter((row) => matchesSearch(search, row.member.name, row.member.role));

  const metCount = withCompletion.filter(
    (m) => m.completion.percentage >= WEEKLY_COMPLETION_THRESHOLD * 100
  ).length;

  async function handleLogHours(e: React.FormEvent) {
    e.preventDefault();
    if (canManageAll ? groupIds.size === 0 : !logForm.memberId) {
      setLogError(canManageAll ? "Tick at least one member." : "Pick who this is for.");
      return;
    }
    if (!logForm.location.trim()) {
      setLogError("Study location is required.");
      return;
    }
    const hours = parseFloat(logForm.hours);
    if (!Number.isFinite(hours) || hours <= 0) {
      setLogError("Hours must be greater than zero.");
      return;
    }
    if (!logForm.timeIn) {
      setLogError("Time In is required.");
      return;
    }
    if (!logForm.timeOut) {
      setLogError("Time Out is required.");
      return;
    }
    setLogging(true);
    setLogError(null);

    const res = await fetch("/api/study-hours/entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(canManageAll ? { memberIds: [...groupIds] } : { memberId: logForm.memberId }),
        date: logForm.date,
        location: logForm.location.trim(),
        hours,
        timeIn: logForm.timeIn,
        timeOut: logForm.timeOut,
      }),
    });

    setLogging(false);
    if (!res.ok) {
      setLogError(await parseError(res));
      return;
    }

    const data: StudyHourEntry | StudyHourEntry[] = await res.json();
    const created = Array.isArray(data) ? data : [data];
    setMembers((prev) =>
      prev.map((m) => {
        const mine = created.filter((entry) => entry.memberId === m.id);
        return mine.length > 0 ? { ...m, studyHours: [...m.studyHours, ...mine] } : m;
      })
    );
    setLogForm(emptyLogForm(logForm.memberId));
    setGroupIds(new Set());
    setShowLogForm(false);
  }

  return (
    <div>
      {canPickTerm ? (
        <div className="mb-4 flex items-center gap-2">
          <label htmlFor="term" className="text-sm font-medium text-stone-600">
            Term
          </label>
          <select
            id="term"
            value={selectedTermLabel}
            onChange={(e) => setSelectedTermLabel(e.target.value)}
            className="rounded-md border border-stone-300 px-2 py-1.5 text-sm focus:border-burgundy-400 focus:outline-none focus:ring-1 focus:ring-burgundy-400"
          >
            {terms.map((t) => (
              <option key={t.label} value={t.label}>
                {t.label}
              </option>
            ))}
          </select>
        </div>
      ) : (
        <p className="mb-4 text-sm text-stone-500">Term: {selectedTermLabel}</p>
      )}

      <IncludeNewMembersToggle
        checked={includeNew}
        onChange={setIncludeNew}
        newCount={newCount}
        termLabel={selectedTermLabel}
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="rounded-lg border border-stone-200 bg-white p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-stone-500">
            On Track This Term (80%+)
          </p>
          <p className="mt-1 text-xl font-semibold text-stone-900">
            {metCount} / {countedMembers.length}
          </p>
        </div>
        <div className="flex flex-col justify-center gap-2 rounded-lg border border-stone-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-end">
          <button
            onClick={() => {
              setShowLogForm((prev) => !prev);
              setLogError(null);
            }}
            className="rounded-md bg-burgundy-600 px-3 py-1.5 text-center text-sm font-medium text-white hover:bg-burgundy-700"
          >
            {showLogForm ? "Cancel" : "Log Hours"}
          </button>
          {canExport && (
            <>
              <a
                href={`/api/study-hours/export?${new URLSearchParams({
                  term: selectedTermLabel,
                  ...(includeNew ? { includeNew: "1" } : {}),
                })}`}
                className="rounded-md border border-stone-300 px-3 py-1.5 text-center text-sm font-medium text-stone-700 hover:bg-stone-50"
              >
                Export Hour Logs
              </a>
              <a
                href={`/api/study-hours/export/report?${new URLSearchParams({
                  term: selectedTermLabel,
                  start: term.start,
                  end: term.end,
                  ...(includeNew ? { includeNew: "1" } : {}),
                })}`}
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
                    {isNewMember(m.crossingTerm, selectedTermLabel) && <NewMemberBadge />}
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
            {logForm.date && (
              <p className="mt-1 text-xs text-stone-400">Week {weekOfMonth(logForm.date)} of the month</p>
            )}
          </div>
          <div>
            <label className="block text-xs font-medium text-stone-600">
              Study Location <span className="text-burgundy-500">*</span>
            </label>
            <input aria-label="Study Location"
              value={logForm.location}
              onChange={(e) => setLogForm({ ...logForm, location: e.target.value })}
              placeholder="Library, Home, ..."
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
              Time In <span className="text-burgundy-500">*</span>
            </label>
            <input aria-label="Time In"
              type="time"
              required
              value={logForm.timeIn}
              onChange={(e) => setLogForm({ ...logForm, timeIn: e.target.value })}
              className="mt-1 w-full rounded-md border border-stone-300 px-2 py-1.5 text-sm focus:border-burgundy-400 focus:outline-none focus:ring-1 focus:ring-burgundy-400"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-stone-600">
              Time Out <span className="text-burgundy-500">*</span>
            </label>
            <input aria-label="Time Out"
              type="time"
              required
              value={logForm.timeOut}
              onChange={(e) => setLogForm({ ...logForm, timeOut: e.target.value })}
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
                : canManageAll && groupIds.size > 1
                  ? `Add entry for ${groupIds.size} members`
                  : "Add entry"}
            </button>
          </div>
        </form>
      )}

      <SearchFilter value={search} onChange={setSearch} shown={visibleCompletion.length} total={withCompletion.length} />

      <div className="mt-4 overflow-x-auto rounded-lg border border-stone-200 bg-white">
        <table className="min-w-full divide-y divide-stone-200 text-sm">
          <thead className="bg-stone-50">
            <tr>
              {["Name", "Phone", "Status", "Weekly Completion", "Missing Weeks", "Total Hours", ""].map((h) => (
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
            {withCompletion.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-stone-400">
                  No Active/Inactive members on the roster yet.
                </td>
              </tr>
            )}

            {visibleCompletion.map(({ member, completion, missed, total }) => (
              <tr key={member.id}>
                <td className="px-4 py-2.5 font-medium text-stone-900">
                  {member.name}
                  {isNewMember(member.crossingTerm, selectedTermLabel) && <NewMemberBadge />}
                </td>
                <td className="px-4 py-2.5 text-stone-600">{member.phone || "—"}</td>
                <td className="px-4 py-2.5">
                  {completion.percentage >= WEEKLY_COMPLETION_THRESHOLD * 100 ? (
                    <span className="inline-block rounded-full bg-green-50 px-2 py-0.5 text-xs font-medium text-green-700">
                      On Track
                    </span>
                  ) : (
                    <span className="inline-block rounded-full bg-stone-100 px-2 py-0.5 text-xs font-medium text-stone-500">
                      Behind
                    </span>
                  )}
                </td>
                <td className="px-4 py-2.5">
                  <ProgressBar value={completion.weeksCompleted} required={completion.weeksInTerm} />
                </td>
                <td className="px-4 py-2.5">
                  {missed.length === 0 ? (
                    <span className="text-xs text-stone-400">None</span>
                  ) : (
                    <div className="flex max-w-xs flex-wrap gap-1">
                      {missed.map((w) => (
                        <span
                          key={w.start}
                          title={`Week of ${formatWeekLabel(w.start)} – ${formatWeekLabel(w.end)}: ${w.hours}/${WEEKLY_HOURS_REQUIRED} hrs`}
                          className="inline-block whitespace-nowrap rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700"
                        >
                          {formatWeekLabel(w.start)}
                        </span>
                      ))}
                    </div>
                  )}
                </td>
                <td className="px-4 py-2.5 text-stone-700">{total}</td>
                <td className="px-4 py-2.5 whitespace-nowrap text-right">
                  <Link
                    href={`/study-hours/${member.id}`}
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
