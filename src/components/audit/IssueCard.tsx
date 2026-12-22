import { EvidenceList } from "./EvidenceList";
import { card, type Finding, type Severity } from "./types";

const SEVERITY_STYLES: Record<Severity, string> = {
  critical: "border-red-500/40 bg-red-500/15 text-red-300",
  high: "border-orange-500/40 bg-orange-500/15 text-orange-300",
  medium: "border-[#FED409]/40 bg-[#FED409]/12 text-[#FED409]",
  low: "border-white/20 bg-white/8 text-white/75",
};

export function IssueCard({ finding }: { finding: Finding }) {
  return (
    <article className={`${card} min-w-0`}>
      <div className="flex flex-wrap items-center gap-2">
        <span
          className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${
            SEVERITY_STYLES[finding.severity]
          }`}
        >
          {finding.severity}
        </span>
        <span className="rounded-full border border-white/12 bg-white/5 px-2.5 py-0.5 text-[11px] uppercase tracking-wide text-white/75">
          {finding.category}
        </span>
        <span className="text-xs text-white/55">
          Confidence: {finding.confidence}
        </span>
      </div>

      <h3 className="mt-2.5 text-base font-semibold text-[#F4F4F5] break-words">
        {finding.title}
      </h3>

      <p className="mt-1.5 text-sm leading-relaxed text-white/80 break-words">
        {finding.explanation}
      </p>

      <p className="mt-2 rounded-lg border border-white/10 bg-[#121212] px-3 py-2 text-xs leading-relaxed text-white/85 break-words">
        <span className="font-semibold text-[#FED409]">Recommended fix: </span>
        {finding.recommendedFix}
      </p>

      <EvidenceList items={finding.evidence} />
    </article>
  );
}
