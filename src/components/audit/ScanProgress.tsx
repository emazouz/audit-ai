"use client";
import type { CollectorStatus } from "./types";

export type LiveCollectorRow = {
  collector: CollectorStatus["collector"];
  label: string;
  status: "pending" | "running" | "completed" | "partial" | "not-verified";
  detail: string;
  durationMs?: number;
};

export const INITIAL_COLLECTORS: LiveCollectorRow[] = [
  {
    collector: "domain",
    label: "Domain & availability",
    status: "pending",
    detail: "HTTP/HTTPS, www/non-www, DNS, SSL",
  },
  {
    collector: "pages",
    label: "Pages & structure",
    status: "pending",
    detail: "robots.txt & up to 10 key pages",
  },
  {
    collector: "links",
    label: "Links, images & forms",
    status: "pending",
    detail: "Internal/conversion CTAs, WhatsApp/tel/mailto, media",
  },
  {
    collector: "visual",
    label: "Visual & fonts",
    status: "pending",
    detail: "Playwright mobile (390px) & desktop (1440px)",
  },
  {
    collector: "content",
    label: "Content & pricing",
    status: "pending",
    detail: "Duplicates, prices, placeholders, spelling, language",
  },
  {
    collector: "speed",
    label: "Mobile PageSpeed",
    status: "pending",
    detail: "Lighthouse & Core Web Vitals",
  },
  {
    collector: "ai",
    label: "AI ranking & synthesis",
    status: "pending",
    detail: "Strict evidence-ID synthesis & French drafting",
  },
];

function badgeClass(status: LiveCollectorRow["status"]) {
  switch (status) {
    case "completed":
      return "border-emerald-500/40 bg-emerald-500/15 text-emerald-200";
    case "running":
      return "border-[#FED409]/50 bg-[#FED409]/15 text-[#FED409]";
    case "partial":
      return "border-amber-400/45 bg-amber-400/15 text-amber-200";
    case "not-verified":
      return "border-white/20 bg-white/10 text-white/75";
    default:
      return "border-white/10 bg-[#141414] text-white/40";
  }
}

function statusLabel(status: LiveCollectorRow["status"]) {
  switch (status) {
    case "completed":
      return "Done";
    case "running":
      return "Running";
    case "partial":
      return "Partial";
    case "not-verified":
      return "Not verified";
    default:
      return "Queued";
  }
}

export function ScanProgress({
  collectors,
}: {
  collectors: LiveCollectorRow[];
}) {
  return (
    <ol
      className="grid gap-2 sm:grid-cols-2"
      aria-live="polite"
      aria-label="Audit collector progress"
    >
      {collectors.map((c) => (
        <li
          key={c.collector}
          className="flex items-start justify-between gap-2.5 rounded-lg border border-white/10 bg-[#0E0E0E] px-3 py-2.5"
        >
          <div className="min-w-0">
            <p className="text-xs font-semibold text-[#F4F4F5]">{c.label}</p>
            <p className="mt-0.5 break-words text-[11px] text-white/55">
              {c.detail}
            </p>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <span
              className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${badgeClass(c.status)}`}
            >
              {statusLabel(c.status)}
            </span>
            {typeof c.durationMs === "number" && c.durationMs > 0 && (
              <span className="text-[10px] text-white/40">
                {(c.durationMs / 1000).toFixed(1)}s
              </span>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}
