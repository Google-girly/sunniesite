"use client";

// Shared bits for the new-vs-established member split — see
// lib/newMembers.ts for who counts as "new."

export function NewMemberBadge({ className = "" }: { className?: string }) {
  return (
    <span
      title="Crossed this semester. Left out of this term's Chapter Standards reports unless you include new members."
      className={`ml-2 inline-block whitespace-nowrap rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700 ${className}`}
    >
      New this semester
    </span>
  );
}

export function IncludeNewMembersToggle({
  checked,
  onChange,
  newCount,
  termLabel,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  newCount: number;
  termLabel: string;
}) {
  if (newCount === 0) return null;
  return (
    <label className="mb-4 flex items-start gap-2 text-sm text-stone-600">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 rounded border-stone-300 text-burgundy-600 focus:ring-burgundy-400"
      />
      <span>
        Include new members ({newCount} crossed {termLabel})
        <span className="block text-xs text-stone-400">
          Off by default: Chapter Standards for {termLabel} only count members who were fully initiated
          before the semester began. This also applies to the exports below.
        </span>
      </span>
    </label>
  );
}
