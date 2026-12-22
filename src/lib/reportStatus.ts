import type {
  Confidence,
  Finding,
  Severity,
  TechnicalCheckResult,
} from "@/components/audit/types";

const SEVERITY_ORDER = ["critical", "high", "medium", "low"] as const;

const SEVERITY_WEIGHT: Record<Severity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
};

const CONFIDENCE_WEIGHT: Record<Confidence, number> = {
  high: 3,
  medium: 2,
  low: 1,
};

export function sortFindings(findings: Finding[]): Finding[] {
  return [...findings].sort((a, b) => {
    const sevDiff = SEVERITY_WEIGHT[b.severity] - SEVERITY_WEIGHT[a.severity];
    if (sevDiff !== 0) return sevDiff;

    const confDiff =
      CONFIDENCE_WEIGHT[b.confidence] - CONFIDENCE_WEIGHT[a.confidence];
    if (confDiff !== 0) return confDiff;

    const impactDiff = b.impactRank - a.impactRank;
    if (impactDiff !== 0) return impactDiff;

    return a.id.localeCompare(b.id);
  });
}

export function selectTopFindings(findings: Finding[]): Finding[] {
  return sortFindings(findings).slice(0, 3);
}

export function getTopFixesHeading(count: number): string {
  if (count <= 0) return "No priority fixes identified";
  if (count === 1) return "Top fix";
  if (count === 2) return "Top 2 fixes";
  return "Top 3 fixes";
}

export function summarizeSeverities(issues: Finding[]): string {
  const counts = new Map<string, number>();
  for (const issue of issues) {
    counts.set(issue.severity, (counts.get(issue.severity) ?? 0) + 1);
  }
  return SEVERITY_ORDER.flatMap((sev) => {
    const count = counts.get(sev) ?? 0;
    return count > 0 ? [`${count} ${sev}`] : [];
  }).join(", ");
}

export function getTechnicalStatus(
  technicalFindings: Finding[],
  technicalChecks: TechnicalCheckResult[],
): {
  primary: string;
  secondary: string | null;
  tone: "ok" | "warning" | "critical";
} {
  const criticalCount = technicalFindings.filter(
    (f) => f.severity === "critical",
  ).length;
  const warningChecks = technicalChecks.filter(
    (c) => c.status === "warning",
  ).length;

  if (criticalCount === 0) {
    const notes: string[] = [];
    if (technicalFindings.length > 0) {
      notes.push(
        `${technicalFindings.length} non-critical technical finding${
          technicalFindings.length === 1 ? "" : "s"
        } detected (${summarizeSeverities(technicalFindings)}).`,
      );
    }
    if (warningChecks > 0) {
      notes.push(
        `${warningChecks} technical check${
          warningChecks === 1 ? "" : "s"
        } marked Warning in the ledger.`,
      );
    }
    return {
      primary: "No critical technical issues found in the checks that ran.",
      secondary: notes.length ? notes.join(" ") : null,
      tone: technicalFindings.length > 0 || warningChecks > 0 ? "warning" : "ok",
    };
  }

  return {
    primary: `${technicalFindings.length} technical finding${
      technicalFindings.length === 1 ? "" : "s"
    } detected (${summarizeSeverities(technicalFindings)}).`,
    secondary:
      warningChecks > 0
        ? `${warningChecks} additional check${
            warningChecks === 1 ? "" : "s"
          } marked Warning in the ledger.`
        : null,
    tone: "critical",
  };
}

export function getConversionStatus(
  conversionFindings: Finding[],
  hasTopFixes: boolean,
): {
  primary: string;
} {
  if (conversionFindings.length > 0) {
    return {
      primary: `${conversionFindings.length} conversion opportunit${
        conversionFindings.length === 1 ? "y" : "ies"
      } identified (${summarizeSeverities(conversionFindings)}).`,
    };
  }

  if (hasTopFixes) {
    return {
      primary:
        "No conversion opportunities flagged in the checks that ran; priority items are listed under Technical checks and priority fixes.",
    };
  }

  return {
    primary: "No conversion opportunities flagged in the checks that ran.",
  };
}
