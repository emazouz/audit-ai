import type { EvidenceItem, EvidenceSource } from "./types";

const SOURCE_STYLES: Record<EvidenceSource, string> = {
  measured:
    "border-emerald-500/35 bg-emerald-500/12 text-emerald-300",
  observed:
    "border-[#FED409]/35 bg-[#FED409]/12 text-[#FED409]",
  "not-measured":
    "border-white/20 bg-white/8 text-white/75",
};

export function EvidenceList({
  items,
  compact = false,
}: {
  items: EvidenceItem[];
  compact?: boolean;
}) {
  if (!items.length) return null;

  return (
    <ul className={compact ? "mt-3 space-y-2" : "mt-3 space-y-2.5"}>
      {items.map((item, idx) => (
        <li
          key={`${item.source}-${item.label}-${idx}`}
          className="rounded-lg border border-white/10 bg-[#141414] px-3 py-2 text-xs leading-relaxed text-white/85"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide border ${
                SOURCE_STYLES[item.source]
              }`}
            >
              {item.source}
            </span>
            <span className="font-medium text-white/90 break-words">
              {item.label}
            </span>
          </div>
          <p className="mt-1 text-white/75 break-words">{item.detail}</p>
        </li>
      ))}
    </ul>
  );
}
