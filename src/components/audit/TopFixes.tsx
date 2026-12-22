import { getTopFixesHeading } from "@/lib/reportStatus";
import { EvidenceList } from "./EvidenceList";
import { card, type Finding, type Severity } from "./types";

const SEVERITY_STYLES: Record<Severity, string> = {
  critical: "border-red-500/40 bg-red-500/15 text-red-300",
  high: "border-orange-500/40 bg-orange-500/15 text-orange-300",
  medium: "border-[#FED409]/40 bg-[#FED409]/12 text-[#FED409]",
  low: "border-white/20 bg-white/8 text-white/75",
};

export function TopFixes({
  findings,
  topFixIds,
}: {
  findings: Finding[];
  topFixIds: string[];
}) {
  const byId = new Map(findings.map((f) => [f.id, f]));
  const topFixes = topFixIds
    .map((id) => byId.get(id))
    .filter((f): f is Finding => Boolean(f))
    .slice(0, 3);

  const heading = getTopFixesHeading(topFixes.length);

  return (
    <section className="space-y-3" aria-labelledby="top-fixes-heading">
      <h2 id="top-fixes-heading" className="text-lg font-semibold text-[#F4F4F5]">
        {heading}
      </h2>
      {!topFixes.length ? (
        <p className={`${card} text-sm text-white/75`}>
          No confirmed findings require priority action from the checks that ran.
        </p>
      ) : (
        <ol className="space-y-3">
          {topFixes.map((fix, index) => (
            <li key={fix.id} className={`${card} min-w-0`}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#FED409] text-xs font-bold text-[#121212]">
                  {index + 1}
                </span>
                <span
                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${
                    SEVERITY_STYLES[fix.severity]
                  }`}
                >
                  {fix.severity}
                </span>
                <span className="rounded-full border border-white/12 bg-white/5 px-2.5 py-0.5 text-[11px] uppercase tracking-wide text-white/75">
                  {fix.category}
                </span>
                <span className="text-xs text-white/55">
                  Confidence: {fix.confidence}
                </span>
              </div>
              <h3 className="mt-2.5 text-base font-semibold text-[#F4F4F5] break-words">
                {fix.title}
              </h3>
              <p className="mt-1 text-sm leading-relaxed text-white/80 break-words">
                {fix.recommendedFix}
              </p>
              <EvidenceList items={fix.evidence} compact />
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
