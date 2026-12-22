import {
  getConversionStatus,
  getTechnicalStatus,
} from "@/lib/reportStatus";
import { IssueCard } from "./IssueCard";
import {
  card,
  type Finding,
  type TechnicalCheckResult,
  type UnverifiedFinding,
} from "./types";

const CHECK_BADGE: Record<TechnicalCheckResult["status"], string> = {
  pass: "border-emerald-500/35 bg-emerald-500/12 text-emerald-300",
  warning: "border-[#FED409]/40 bg-[#FED409]/12 text-[#FED409]",
  fail: "border-red-500/40 bg-red-500/15 text-red-300",
  "not-measured": "border-white/20 bg-white/8 text-white/75",
};

const CHECK_LABEL: Record<TechnicalCheckResult["status"], string> = {
  pass: "Pass",
  warning: "Warning",
  fail: "Flagged",
  "not-measured": "Not measured",
};

const TONE_BOX = {
  ok: "border-emerald-500/30 bg-emerald-500/10 text-emerald-200",
  warning: "border-[#FED409]/35 bg-[#FED409]/10 text-[#FED409]",
  critical: "border-red-500/35 bg-red-500/10 text-red-200",
} as const;

export function TechnicalChecksSection({
  checks,
  findings,
}: {
  checks: TechnicalCheckResult[];
  findings: Finding[];
}) {
  const status = getTechnicalStatus(findings, checks);

  return (
    <section className="space-y-4" aria-labelledby="technical-checks-heading">
      <div className="flex flex-col gap-1">
        <h2
          id="technical-checks-heading"
          className="text-lg font-semibold text-[#F4F4F5]"
        >
          Technical checks
        </h2>
        <div className={`rounded-lg border px-4 py-3 text-sm ${TONE_BOX[status.tone]}`}>
          <p className="font-medium">{status.primary}</p>
          {status.secondary && (
            <p className="mt-1 text-xs text-white/80">{status.secondary}</p>
          )}
        </div>
      </div>

      {findings.length > 0 && (
        <div className="space-y-3">
          {findings.map((finding) => (
            <IssueCard key={finding.id} finding={finding} />
          ))}
        </div>
      )}

      {checks.length > 0 && (
        <div className={card}>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-white/60">
            Completed check ledger ({checks.length})
          </h3>
          <ul className="mt-3 divide-y divide-white/10">
            {checks.map((check) => (
              <li
                key={check.id}
                className="flex flex-col gap-1.5 py-2.5 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between sm:gap-4"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-[#F4F4F5]">
                      {check.label}
                    </span>
                    <span className="rounded border border-white/12 bg-white/5 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-white/65">
                      {check.source}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-white/70 break-words">
                    {check.detail}
                  </p>
                </div>
                <span
                  className={`shrink-0 self-start rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                    CHECK_BADGE[check.status]
                  }`}
                >
                  {CHECK_LABEL[check.status]}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

export function ConversionOpportunitiesSection({
  findings,
  hasTopFixes,
}: {
  findings: Finding[];
  hasTopFixes: boolean;
}) {
  const status = getConversionStatus(findings, hasTopFixes);

  return (
    <section
      className="space-y-4"
      aria-labelledby="conversion-opportunities-heading"
    >
      <div className="flex flex-col gap-1">
        <h2
          id="conversion-opportunities-heading"
          className="text-lg font-semibold text-[#F4F4F5]"
        >
          Conversion opportunities
        </h2>
        <p className="rounded-lg border border-white/12 bg-[#0E0E0E] px-4 py-3 text-sm text-white/85">
          {status.primary}
        </p>
      </div>

      {findings.length > 0 && (
        <div className="space-y-3">
          {findings.map((finding) => (
            <IssueCard key={finding.id} finding={finding} />
          ))}
        </div>
      )}
    </section>
  );
}

export function NeedsManualVerificationSection({
  items,
}: {
  items: UnverifiedFinding[];
}) {
  if (!items.length) return null;

  return (
    <section
      className="space-y-3"
      aria-labelledby="manual-verification-heading"
    >
      <div>
        <h2
          id="manual-verification-heading"
          className="text-lg font-semibold text-[#F4F4F5]"
        >
          Needs manual verification
        </h2>
        <p className="mt-1 text-xs text-white/65">
          These model observations could not be automatically verified in the observed HTML or PageSpeed data, so they are excluded from priority fixes and the outreach email.
        </p>
      </div>
      <div className="space-y-2.5">
        {items.map((item) => (
          <article
            key={item.id}
            className="rounded-xl border border-white/10 bg-[#0B0B0B] p-4 min-w-0"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full border border-white/20 bg-white/8 px-2.5 py-0.5 text-[11px] font-medium text-white/75">
                Needs verification
              </span>
              <span className="text-xs uppercase tracking-wide text-white/55">
                {item.category}
              </span>
            </div>
            <h3 className="mt-2 text-sm font-semibold text-white/90 break-words">
              {item.title}
            </h3>
            <p className="mt-1 text-xs text-white/70 break-words">
              {item.explanation}
            </p>
            <p className="mt-1.5 text-xs text-white/55 break-words">
              {item.reasonUnverified}
            </p>
          </article>
        ))}
      </div>
    </section>
  );
}

export function IssueList({ issues }: { issues: Finding[] }) {
  if (!issues.length) {
    return (
      <p className="text-sm text-white/75">
        No critical technical issues found in the checks that ran.
      </p>
    );
  }
  return (
    <div className="space-y-3">
      {issues.map((f) => (
        <IssueCard key={f.id} finding={f} />
      ))}
    </div>
  );
}
