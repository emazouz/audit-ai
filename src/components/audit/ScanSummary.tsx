import { card } from "./types";

export function ScanSummary({ url, summary }: { url: string; summary: string }) {
  return (
    <section className={card} aria-labelledby="scan-summary-heading">
      <h2
        id="scan-summary-heading"
        className="text-xs font-semibold uppercase tracking-wider text-white/60"
      >
        Audited URL
      </h2>
      <p className="mt-1 text-sm font-medium text-[#FED409] break-all">{url}</p>
      <p className="mt-3 text-sm leading-relaxed text-white/85 break-words">
        {summary}
      </p>
    </section>
  );
}
