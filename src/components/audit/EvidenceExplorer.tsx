"use client";
import { useState } from "react";
import {
  card,
  type CandidateFinding,
  type CapturedScreenshot,
  type CollectedEvidence,
  type EvidenceGroup,
  type EvidenceItemStatus,
} from "./types";

const GROUP_LABELS: { id: EvidenceGroup; label: string }[] = [
  { id: "domain", label: "Domain & availability" },
  { id: "pages-links", label: "Pages & links" },
  { id: "conversion", label: "Conversion paths" },
  { id: "visual-fonts", label: "Visual & fonts" },
  { id: "content", label: "Content" },
  { id: "speed", label: "Speed" },
  { id: "positives", label: "Positives" },
];

function statusStyle(status: EvidenceItemStatus) {
  switch (status) {
    case "Confirmed":
      return "border-red-400/45 bg-red-500/15 text-red-200";
    case "Candidate":
      return "border-[#FED409]/45 bg-[#FED409]/15 text-[#FED409]";
    case "Warning":
      return "border-amber-400/45 bg-amber-400/15 text-amber-200";
    case "Pass":
      return "border-emerald-500/40 bg-emerald-500/15 text-emerald-200";
    case "Not verified":
      return "border-white/20 bg-white/10 text-white/75";
  }
}

export function EvidenceExplorer({
  evidence,
  candidates,
  screenshots,
  crawledUrls,
}: {
  evidence: CollectedEvidence[];
  candidates: CandidateFinding[];
  screenshots: CapturedScreenshot[];
  crawledUrls: string[];
}) {
  const [selectedGroup, setSelectedGroup] = useState<EvidenceGroup | "all">("all");
  const [selectedStatus, setSelectedStatus] = useState<EvidenceItemStatus | "all">("all");

  const approvalByEvidenceId = new Map<string, CandidateFinding>();
  for (const c of candidates) {
    approvalByEvidenceId.set(c.primaryEvidenceId, c);
    for (const sid of c.supportingEvidenceIds) {
      approvalByEvidenceId.set(sid, c);
    }
  }

  const screenshotById = new Map(screenshots.map((s) => [s.id, s]));

  const filtered = evidence.filter((item) => {
    const groupMatch =
      selectedGroup === "all" ||
      item.group === selectedGroup ||
      (selectedGroup === "positives" && item.isPositive);
    const statusMatch = selectedStatus === "all" || item.status === selectedStatus;
    return groupMatch && statusMatch;
  });

  const countForGroup = (g: EvidenceGroup) =>
    evidence.filter((e) => e.group === g || (g === "positives" && e.isPositive)).length;

  return (
    <section className={`${card} space-y-4`} aria-labelledby="evidence-explorer-heading">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 id="evidence-explorer-heading" className="text-base font-semibold text-[#F4F4F5]">
            Collected Evidence Explorer
          </h2>
          <p className="mt-0.5 text-xs text-white/60">
            {evidence.length} item(s) collected across {crawledUrls.length} crawled page(s). Collector failures appear as &ldquo;Not verified&rdquo;, never as site faults.
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(["all", "Confirmed", "Candidate", "Warning", "Pass", "Not verified"] as const).map(
            (st) => (
              <button
                key={st}
                type="button"
                onClick={() => setSelectedStatus(st)}
                className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition ${
                  selectedStatus === st
                    ? "border-[#FED409] bg-[#FED409]/15 text-[#FED409]"
                    : "border-white/15 bg-[#121212] text-white/65 hover:border-white/30"
                }`}
              >
                {st === "all" ? `All statuses (${evidence.length})` : st}
              </button>
            ),
          )}
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5 border-b border-white/10 pb-3">
        <button
          type="button"
          onClick={() => setSelectedGroup("all")}
          className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
            selectedGroup === "all"
              ? "border-[#FED409] bg-[#FED409] text-[#121212]"
              : "border-white/15 bg-[#141414] text-white/75 hover:border-white/30"
          }`}
        >
          All groups ({evidence.length})
        </button>
        {GROUP_LABELS.map((g) => (
          <button
            key={g.id}
            type="button"
            onClick={() => setSelectedGroup(g.id)}
            className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
              selectedGroup === g.id
                ? "border-[#FED409] bg-[#FED409] text-[#121212]"
                : "border-white/15 bg-[#141414] text-white/75 hover:border-white/30"
            }`}
          >
            {g.label} ({countForGroup(g.id)})
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <p className="rounded-lg border border-white/10 bg-[#121212] p-4 text-xs text-white/60">
          No collected items match the current group and status filter.
        </p>
      ) : (
        <ul className="space-y-3">
          {filtered.map((item) => {
            const linkedCandidate = approvalByEvidenceId.get(item.id);
            const shot = item.screenshotId ? screenshotById.get(item.screenshotId) : undefined;
            const groupLabel =
              GROUP_LABELS.find((g) => g.id === item.group)?.label ?? item.group;

            return (
              <li
                key={item.id}
                className="rounded-lg border border-white/10 bg-[#111111] p-3.5 text-xs"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${statusStyle(item.status)}`}
                      >
                        {item.status}
                      </span>
                      <span className="rounded bg-white/8 px-2 py-0.5 text-[10px] text-white/70">
                        {groupLabel}
                      </span>
                      <span className="rounded bg-white/5 px-2 py-0.5 text-[10px] text-white/55">
                        {item.method}
                      </span>
                      {linkedCandidate && (
                        <span
                          className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                            linkedCandidate.approvalStatus === "approved"
                              ? "bg-emerald-500/20 text-emerald-300"
                              : linkedCandidate.approvalStatus === "rejected"
                                ? "bg-white/10 text-white/45 line-through"
                                : "bg-[#FED409]/15 text-[#FED409]"
                          }`}
                        >
                          Report: {linkedCandidate.approvalStatus}
                        </span>
                      )}
                    </div>
                    <h3 className="text-sm font-semibold text-[#F4F4F5]">{item.titleEn}</h3>
                  </div>

                  {shot && (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img
                      src={shot.dataUrl}
                      alt={shot.label}
                      className="h-16 w-24 shrink-0 rounded border border-white/15 object-cover object-top"
                    />
                  )}
                </div>

                <div className="mt-2.5 space-y-1.5 text-white/75">
                  <p className="break-all text-[11px] text-white/55">
                    <span className="font-semibold text-white/75">Page:</span> {item.sourceUrl}
                    {item.pageTitle ? ` — ${item.pageTitle}` : ""}
                  </p>
                  <p className="break-words rounded border border-white/8 bg-[#0A0A0A] px-2.5 py-2 text-[11px] text-white/85">
                    <span className="font-semibold text-[#FED409]">Proof:</span> {item.observedText}
                  </p>
                  <p className="break-words text-[11px] text-white/65">
                    <span className="font-semibold text-white/80">Commercial impact:</span>{" "}
                    {item.commercialImpact}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
