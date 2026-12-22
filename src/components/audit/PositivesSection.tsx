import { EvidenceList } from "./EvidenceList";
import { card, type PositiveHighlight } from "./types";

export function PositivesSection({ positives }: { positives: PositiveHighlight[] }) {
  if (!positives.length) return null;

  return (
    <section className="space-y-3" aria-labelledby="positives-heading">
      <div>
        <h2 id="positives-heading" className="text-lg font-semibold text-[#F4F4F5]">
          What already works (keep untouched)
        </h2>
        <p className="mt-0.5 text-xs text-white/65">
          Verified strengths observed in this scan that should be preserved during any fixes.
        </p>
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {positives.map((item) => (
          <article key={item.id} className={`${card} min-w-0 border-emerald-500/25`}>
            <h3 className="text-sm font-semibold text-emerald-300 break-words">
              {item.titleFr}
            </h3>
            <p className="mt-1.5 text-xs leading-relaxed text-white/80 break-words">
              {item.detailFr}
            </p>
            <EvidenceList items={[item.evidence]} compact />
          </article>
        ))}
      </div>
    </section>
  );
}
