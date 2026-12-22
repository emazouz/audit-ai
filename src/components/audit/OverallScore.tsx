import { EvidenceList } from "./EvidenceList";
import { card, type AuditStatusSummary } from "./types";

export function OverallScore({ overall }: { overall: AuditStatusSummary }) {
  const isComplete = overall.status === "complete";

  return (
    <section className={card} aria-label="Audit status">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium uppercase tracking-wider text-white/65">
          Audit status
        </h2>
        <span
          className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${
            isComplete
              ? "border-emerald-500/35 bg-emerald-500/12 text-emerald-300"
              : "border-[#FED409]/40 bg-[#FED409]/12 text-[#FED409]"
          }`}
        >
          {isComplete ? "Complete" : "Incomplete"}
        </span>
      </div>

      <p className="mt-2.5 text-2xl font-bold tracking-tight text-[#FED409] sm:text-3xl">
        {overall.label}
      </p>

      <p className="mt-2 text-sm leading-relaxed text-white/80 break-words">
        {overall.explanation}
      </p>

      <EvidenceList items={overall.evidence} compact />
    </section>
  );
}
