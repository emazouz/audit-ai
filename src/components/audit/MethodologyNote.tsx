import { card, type Methodology } from "./types";

export function MethodologyNote({ methodology }: { methodology: Methodology }) {
  return (
    <section className={card} aria-labelledby="methodology-heading">
      <h2
        id="methodology-heading"
        className="text-sm font-semibold uppercase tracking-wider text-white/75"
      >
        Methodology &amp; scope
      </h2>
      <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-3">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-emerald-300">
            Measured metrics
          </h3>
          {methodology.measured.length > 0 ? (
            <ul className="mt-2 space-y-1.5 text-xs leading-relaxed text-white/75">
              {methodology.measured.map((item) => (
                <li key={item} className="flex gap-2">
                  <span aria-hidden="true" className="text-emerald-300">
                    •
                  </span>
                  <span className="break-words">{item}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-xs text-white/60">
              No numeric PageSpeed metrics were measured in this scan.
            </p>
          )}
        </div>

        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-[#FED409]">
            Qualitative &amp; HTML checks
          </h3>
          <ul className="mt-2 space-y-1.5 text-xs leading-relaxed text-white/75">
            {methodology.qualitative.map((item) => (
              <li key={item} className="flex gap-2">
                <span aria-hidden="true" className="text-[#FED409]">
                  •
                </span>
                <span className="break-words">{item}</span>
              </li>
            ))}
          </ul>
        </div>

        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-white/60">
            Not checked
          </h3>
          <ul className="mt-2 space-y-1.5 text-xs leading-relaxed text-white/65">
            {methodology.notChecked.map((item) => (
              <li key={item} className="flex gap-2">
                <span aria-hidden="true" className="text-white/45">
                  •
                </span>
                <span className="break-words">{item}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
