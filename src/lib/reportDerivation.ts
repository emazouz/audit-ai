import type {
  AuditReport,
  CandidateFinding,
  FindingCategory,
  ProspectInfo,
  Severity,
} from "@/components/audit/types";
import {
  buildEmailFromFindings,
  buildSubjectOptions,
  sanitizeTerms,
} from "./emailUtils";
import { approvedCandidatesToFindings } from "./ranking";
import { selectTopFindings } from "./reportStatus";

export type ManualFindingInput = {
  title: string;
  observedEvidence: string;
  sourceUrl: string;
  impact: string;
  recommendedFix: string;
  category?: FindingCategory;
  severity?: Severity;
};

/**
 * Creates a manually observed finding directly approved by Youness.
 */
export function createManualCandidate(
  input: ManualFindingInput,
  fallbackUrl: string,
): CandidateFinding {
  const idSuffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const id = `manual-${idSuffix}`;
  const evidenceId = `ev-${id}`;
  const titleClean = sanitizeTerms(input.title.trim());
  const evidenceClean = sanitizeTerms(input.observedEvidence.trim());
  const impactClean = sanitizeTerms(input.impact.trim());
  const fixClean = sanitizeTerms(input.recommendedFix.trim());
  const sourceUrl = input.sourceUrl.trim() || fallbackUrl;

  return {
    id,
    primaryEvidenceId: evidenceId,
    supportingEvidenceIds: [],
    group: input.category === "technical" ? "pages-links" : "conversion",
    category: input.category ?? "conversion",
    subCategory: "manual-observation",
    status: "Confirmed",
    approvalStatus: "approved",
    isManual: true,
    edited: true,
    severity: input.severity ?? "high",
    confidence: "high",
    rankTier: 2,
    rankScore: 880,
    method: "deterministic",
    sourceUrl,
    title: titleClean,
    explanation: impactClean,
    recommendedFix: fixClean,
    evidence: [
      {
        source: "observed",
        label: sourceUrl,
        detail: evidenceClean,
      },
    ],
    isQuickFix: true,
    titleFr: titleClean,
    evidenceSummaryFr: evidenceClean,
    impactFr: impactClean,
    recommendedFixFr: fixClean,
    problemSentenceFr: `En revanche, j'ai relevé : ${titleClean} (${evidenceClean}).`,
    improvementPhraseFr: titleClean,
  };
}

/**
 * Re-derives all client-facing report fields (findings, topFixIds, recommendation, subjects, email, summary)
 * strictly from explicitly approved candidates. Unapproved or rejected candidates NEVER appear in outputs.
 */
export function deriveReportFromCandidates(
  report: AuditReport,
  nextCandidates: CandidateFinding[],
  prospect?: Partial<ProspectInfo>,
): AuditReport {
  const findings = approvedCandidatesToFindings(nextCandidates);
  const topFixes = selectTopFindings(findings);
  const topFixIds = topFixes.map((f) => f.id);

  const criticalCount = findings.filter((f) => f.severity === "critical").length;
  const highCount = findings.filter((f) => f.severity === "high").length;

  const recType: "quick-fixes" | "rebuild" =
    findings.length > 0 && (criticalCount > 0 || highCount >= 2) && report.recommendation.type === "rebuild"
      ? "rebuild"
      : "quick-fixes";

  const recReason =
    findings.length === 0
      ? nextCandidates.length > 0
        ? "No candidate finding has been approved yet for the client report; approve confirmed items above to build the priority plan."
        : "No priority technical or conversion issues were confirmed across the checked pages and signals."
      : recType === "rebuild"
        ? `Critical or structural findings (${topFixes.map((f) => `"${f.title}"`).join(", ")}) require coordinated structural fixes.`
        : `Addressing ${topFixes.map((f) => `"${f.title}"`).join(", ")} with targeted fixes avoids an unnecessary rebuild.`;

  const brandLabel =
    prospect?.companyName?.trim() || report.inferredCompanyName || report.domain;

  const subjects = buildSubjectOptions({
    brand: brandLabel,
    topFixes,
    speedScore: report.speed.score,
    aiPrimary: topFixes.length > 0 ? report.email.subjects.primary : undefined,
    aiAlternatives: topFixes.length > 0 ? report.email.subjects.alternatives : undefined,
  });

  const email = buildEmailFromFindings({
    domain: report.domain,
    prospect: prospect ?? {
      companyName:
        report.inferredCompanyConfidence === "high" ? report.inferredCompanyName : "",
      auditedScope: report.defaultScope,
    },
    subjects,
    selectedSubject: subjects.primary,
    positiveObservation: report.email.positiveObservation,
    topFixes,
  });

  const summary = sanitizeTerms(
    findings.length === 0
      ? `Targeted deep audit of ${report.domain} across ${report.crawledUrls.length} page(s): ${nextCandidates.length} candidate signal(s) collected; 0 approved priority problems for the final report.`
      : `Targeted deep audit of ${report.domain} across ${report.crawledUrls.length} page(s): ${findings.length} approved priority finding(s) (${
          findings.filter((f) => f.category === "technical").length
        } technical, ${
          findings.filter((f) => f.category === "conversion").length
        } conversion).`,
  );

  return {
    ...report,
    candidates: nextCandidates,
    findings,
    topFixIds,
    recommendation: {
      type: recType,
      reason: recReason,
    },
    email,
    summary,
  };
}
