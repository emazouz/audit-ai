import type { AuditReport, ProspectInfo } from "@/components/audit/types";
import {
  ATTACHMENT_REFERENCE_REGEX,
  CONTACT_EMAIL,
  getCasablancaAuditDate,
} from "./emailUtils";
import { getTopFixesHeading, selectTopFindings } from "./reportStatus";

export type ValidationResult = {
  valid: boolean;
  errors: string[];
};

const VALID_QUALITATIVE_RATINGS = new Set([
  "Strong",
  "Needs improvement",
  "Weak",
  "Insufficient evidence",
]);

const FORBIDDEN_GLOBAL_SCORE_RE = /\b(score\s+global|note\s+globale)\b/i;
const FORBIDDEN_FULL_AUDIT_RE = /\baudit\s+complet\b/i;
const GENERIC_SUBJECT_RE =
  /^(audit(\s+rapide)?(\s+complet)?\s+de\s+votre\s+site|votre\s+site\s+web)$/i;

export function validateReport(
  report: AuditReport,
  options?: {
    emailText?: string;
    subjectText?: string;
    pdfAttached?: boolean;
    prospect?: Partial<ProspectInfo>;
    pdfFindingIds?: string[];
    pdfPageCount?: number;
    pdfValidationWarnings?: string[];
    now?: Date;
  },
): ValidationResult {
  const errors: string[] = [];
  const pdfAttached = options?.pdfAttached ?? true;
  const activeEmailText =
    options?.emailText ??
    (pdfAttached ? report.email.withPdf : report.email.withoutPdf);
  const activeSubject =
    options?.subjectText ?? report.email.selectedSubject ?? report.email.subjects.primary;

  // 1. Audit date must be present and current in Africa/Casablanca
  const today = getCasablancaAuditDate(options?.now ?? new Date());
  if (!report.auditDateIso || !report.auditDateDisplay.trim()) {
    errors.push("Audit date is missing.");
  } else if (report.auditDateIso !== today.iso) {
    errors.push(
      `Audit date (${report.auditDateIso}) is stale compared to current Africa/Casablanca date (${today.iso}).`,
    );
  }

  // 2. Score labels match how each score was produced
  if (report.speed.score === null) {
    if (report.speed.status !== "not-measured") {
      errors.push("Speed status must be 'not-measured' when Speed score is null.");
    }
    if (!report.speed.evidence.some((e) => e.source === "not-measured")) {
      errors.push("Unmeasured Speed card must include 'not-measured' evidence.");
    }
  } else {
    if (report.speed.status !== "measured") {
      errors.push("Speed status must be 'measured' when a numeric Speed score is present.");
    }
    if (!report.speed.evidence.some((e) => e.source === "measured")) {
      errors.push("Measured Speed card must include at least one 'measured' evidence item.");
    }
  }

  for (const [label, assessment] of [
    ["Clarity", report.clarity],
    ["Next step", report.nextStep],
  ] as const) {
    if (!VALID_QUALITATIVE_RATINGS.has(assessment.rating)) {
      errors.push(`${label} rating '${assessment.rating}' is invalid.`);
    }
    if (!assessment.explanation.trim()) {
      errors.push(`${label} assessment is missing an explanation.`);
    }
    if (
      assessment.rating !== "Insufficient evidence" &&
      !assessment.evidence.some((e) => e.source === "observed")
    ) {
      errors.push(
        `${label} assessment '${assessment.rating}' must include 'observed' HTML evidence.`,
      );
    }
    if (assessment.evidence.length === 0) {
      errors.push(`${label} assessment must include evidence.`);
    }
  }

  // 3. No overall numeric score exists when dimensions are qualitative or unassessed
  const overallAny = report.overall as Record<string, unknown>;
  if (
    typeof overallAny.value === "number" ||
    typeof overallAny.score === "number" ||
    typeof overallAny.numericScore === "number"
  ) {
    errors.push(
      "Overall status must not present a numeric score when dimensions are qualitative or unassessed.",
    );
  }

  const allDimensionsAssessed =
    report.speed.status === "measured" &&
    report.clarity.rating !== "Insufficient evidence" &&
    report.nextStep.rating !== "Insufficient evidence";

  if (allDimensionsAssessed && report.overall.status !== "complete") {
    errors.push("Overall status should be 'complete' when all dimensions are assessed.");
  }
  if (!allDimensionsAssessed && report.overall.status !== "incomplete") {
    errors.push(
      "Overall status must be 'incomplete' when Speed is not measured or a qualitative dimension lacks evidence.",
    );
  }

  // 4. Canonical findings & Top fixes consistency
  const findingById = new Map<string, (typeof report.findings)[number]>();
  const evidenceIds = new Set((report.evidenceBundle ?? []).map((e) => e.id));
  const candidateById = new Map((report.candidates ?? []).map((c) => [c.id, c]));

  for (const finding of report.findings) {
    if (findingById.has(finding.id)) {
      errors.push(`Duplicate finding ID '${finding.id}' in canonical findings.`);
    }
    findingById.set(finding.id, finding);

    if (
      evidenceIds.size > 0 &&
      finding.primaryEvidenceId &&
      !finding.id.startsWith("manual-") &&
      !evidenceIds.has(finding.primaryEvidenceId)
    ) {
      errors.push(
        `Finding '${finding.id}' references nonexistent primaryEvidenceId '${finding.primaryEvidenceId}'.`,
      );
    }

    const matchingCand = candidateById.get(finding.id);
    if (matchingCand && matchingCand.approvalStatus !== "approved") {
      errors.push(
        `Unapproved candidate finding '${finding.id}' (${matchingCand.approvalStatus}) must not appear in report findings.`,
      );
    }

    if (
      !finding.title.trim() ||
      !finding.explanation.trim() ||
      !finding.recommendedFix.trim() ||
      !finding.titleFr.trim() ||
      !finding.impactFr.trim() ||
      !finding.recommendedFixFr.trim()
    ) {
      errors.push(`Finding '${finding.id}' is missing required text fields.`);
    }
    if (!finding.evidence.length) {
      errors.push(`Confirmed finding '${finding.id}' has no evidence.`);
    }
    if (finding.evidence.some((e) => e.source === "not-measured")) {
      errors.push(
        `Confirmed finding '${finding.id}' contains 'not-measured' evidence; unverified items must not be in canonical findings.`,
      );
    }
  }

  const expectedTop = selectTopFindings(report.findings);
  const expectedTopIds = expectedTop.map((f) => f.id);
  if (report.topFixIds.length > 3) {
    errors.push("Top fixes cannot contain more than 3 items.");
  }
  if (
    report.topFixIds.length !== expectedTopIds.length ||
    report.topFixIds.some((id, idx) => id !== expectedTopIds[idx])
  ) {
    errors.push("topFixIds does not match the top sorted canonical findings.");
  }

  const expectedHeading = getTopFixesHeading(report.topFixIds.length);
  if (
    (report.topFixIds.length === 0 && expectedHeading !== "No priority fixes identified") ||
    (report.topFixIds.length === 1 && expectedHeading !== "Top fix") ||
    (report.topFixIds.length === 2 && expectedHeading !== "Top 2 fixes") ||
    (report.topFixIds.length === 3 && expectedHeading !== "Top 3 fixes")
  ) {
    errors.push(`Top fixes heading '${expectedHeading}' mismatches count.`);
  }

  const unverifiedIds = new Set(report.needsManualVerification.map((u) => u.id));
  for (const id of findingById.keys()) {
    if (unverifiedIds.has(id)) {
      errors.push(`Finding '${id}' appears in both confirmed findings and manual verification.`);
    }
  }

  // 5. PDF finding count, page count, & rendered content consistency
  if (options?.pdfFindingIds) {
    if (
      options.pdfFindingIds.length !== expectedTopIds.length ||
      options.pdfFindingIds.some((id, i) => id !== expectedTopIds[i])
    ) {
      errors.push("PDF finding count/order differs from canonical report findings.");
    }
  }
  if (
    options?.pdfPageCount !== undefined &&
    options.pdfPageCount !== 1 &&
    options.pdfPageCount !== 2
  ) {
    errors.push(`Generated PDF must be 1 or 2 pages (got ${options.pdfPageCount}).`);
  }
  const emailClaimsTwoPages =
    /(?:pdf|audit|document)[^.\n]{0,30}\b(?:2|deux)\s+pages\b|\b2\s+pages\b\s*,\s*ci[- ]joint/i.test(
      activeEmailText,
    );
  const emailClaimsOnePage =
    /(?:pdf|audit|document)[^.\n]{0,30}\b(?:1|une)\s+page\b|\b1\s+page\b\s*,\s*ci[- ]joint/i.test(
      activeEmailText,
    );
  if (options?.pdfPageCount === 1 && emailClaimsTwoPages) {
    errors.push("Email claims the PDF is 2 pages, but the generated PDF has 1 page.");
  }
  if (options?.pdfPageCount === 2 && emailClaimsOnePage) {
    errors.push("Email claims the PDF is 1 page, but the generated PDF has 2 pages.");
  }
  if (options?.pdfValidationWarnings?.length) {
    for (const warn of options.pdfValidationWarnings) {
      errors.push(warn);
    }
  }

  // 6. Subject consistency
  if (!activeSubject.trim()) {
    errors.push("Email subject line cannot be empty.");
  } else {
    if (report.findings.length > 0 && GENERIC_SUBJECT_RE.test(activeSubject.trim())) {
      errors.push("Email subject is too generic when specific findings exist.");
    }
    const lcpMentioned = /\bLCP\b/i.test(activeSubject);
    if (
      lcpMentioned &&
      !findingById.has("tech-lcp") &&
      !report.findings.some((f) => /lcp/i.test(f.id + (f.primaryEvidenceId ?? ""))) &&
      report.speed.status !== "measured"
    ) {
      errors.push("Subject references LCP which is not in the report.");
    }
    const scoreMention = activeSubject.match(/\b(\d{1,3})\/100\b/);
    if (scoreMention) {
      const mentionedNum = Number(scoreMention[1]);
      if (report.speed.score === null || report.speed.score !== mentionedNum) {
        errors.push(
          `Subject references ${mentionedNum}/100 which does not match measured Speed (${report.speed.score ?? "not measured"}).`,
        );
      }
    }
    if (/\bH1\b/i.test(activeSubject) && !report.findings.some((f) => /h1/i.test(f.id + (f.primaryEvidenceId ?? "") + f.title))) {
      errors.push("Subject references an H1 finding not present in canonical findings.");
    }
    if (
      /meta\s+description/i.test(activeSubject) &&
      !report.findings.some((f) => /description/i.test(f.id + (f.primaryEvidenceId ?? "") + f.title))
    ) {
      errors.push("Subject references meta description which is not in canonical findings.");
    }
  }

  // 7. Email problem count & finding references match canonical findings
  const expectedCount = report.topFixIds.length;
  if (report.email.problemCount !== expectedCount) {
    errors.push(
      `Email problemCount (${report.email.problemCount}) does not match findings (${expectedCount}).`,
    );
  }
  if (report.email.primaryFindingId !== (report.topFixIds[0] ?? null)) {
    errors.push("Email primaryFindingId does not match the highest-priority finding.");
  }
  for (const id of report.email.mentionedFindingIds) {
    if (!findingById.has(id)) {
      errors.push(`Email references finding '${id}' which is absent from canonical findings.`);
    }
  }

  const checkEmailCount = (text: string, label: string) => {
    const bulletItems = text.match(/^(?:•|\d+\.)\s+.+/gm)?.length ?? 0;
    const explicitPluralMatch = text.match(/les\s+(\d+)\s+points\s+prioritaires/i);
    const explicitPluralCount = explicitPluralMatch ? Number(explicitPluralMatch[1]) : null;
    const saysSingularHeader = /voici\s+le\s+point\s+prioritaire/i.test(text);

    if (expectedCount === 0) {
      if (
        saysSingularHeader ||
        explicitPluralCount !== null ||
        bulletItems > 0 ||
        /\b(deux|2|trois|3)\s+autres\b/i.test(text)
      ) {
        errors.push(`${label} claims confirmed problems when 0 confirmed findings exist.`);
      }
    } else {
      if (explicitPluralCount !== null && explicitPluralCount !== expectedCount) {
        errors.push(
          `${label} states ${explicitPluralCount} priority problems while report has ${expectedCount}.`,
        );
      }
      if (expectedCount === 1 && (explicitPluralCount !== null || bulletItems > 1 || /\b(deux|2|trois|3)\s+autres\b/i.test(text))) {
        errors.push(`${label} claims multiple problems when only 1 finding exists.`);
      }
      if (expectedCount > 1 && saysSingularHeader) {
        errors.push(`${label} uses singular wording when ${expectedCount} findings exist.`);
      }
      if (bulletItems > 0 && bulletItems !== expectedCount) {
        errors.push(
          `${label} lists ${bulletItems} problem item(s), differing from ${expectedCount} report finding(s).`,
        );
      }
    }
  };

  checkEmailCount(activeEmailText, "Email draft");

  // 8. PDF toggle & email attachment wording agreement
  if (ATTACHMENT_REFERENCE_REGEX.test(report.email.withoutPdf)) {
    errors.push("Non-PDF email variant still contains a PDF or attachment reference.");
  }
  if (!pdfAttached && ATTACHMENT_REFERENCE_REGEX.test(activeEmailText)) {
    errors.push(
      "Email draft still references an attachment or PDF while 'PDF will be attached' is turned off.",
    );
  }
  if (
    pdfAttached &&
    expectedCount > 0 &&
    options?.emailText !== undefined &&
    !ATTACHMENT_REFERENCE_REGEX.test(activeEmailText)
  ) {
    errors.push(
      "PDF toggle is enabled, but the email draft no longer mentions the attached PDF.",
    );
  }

  // 9. Terminology checks ("score global", "audit complet")
  const fieldsToScan = [
    ["Subject", activeSubject],
    ["Email draft", activeEmailText],
    ["Report summary", report.summary],
    ["Speed explanation", report.speed.explanation],
    ["Overall status", report.overall.label],
    ["Audited scope", options?.prospect?.auditedScope ?? report.defaultScope],
  ] as const;

  for (const [label, text] of fieldsToScan) {
    if (FORBIDDEN_GLOBAL_SCORE_RE.test(text)) {
      errors.push(`${label} refers to Speed as a 'score global' instead of mobile performance score.`);
    }
    if (FORBIDDEN_FULL_AUDIT_RE.test(text)) {
      errors.push(`${label} uses 'audit complet' for a limited-scope audit.`);
    }
  }

  // 10. Company, domain, greeting, and contact details consistency
  let expectedDomain = report.domain;
  try {
    expectedDomain = new URL(report.url).hostname.replace(/^www\./, "");
  } catch {
    // keep report.domain
  }
  if (report.domain !== expectedDomain) {
    errors.push(`Report domain '${report.domain}' does not match URL hostname '${expectedDomain}'.`);
  }

  if (!activeEmailText.includes(CONTACT_EMAIL) || !activeEmailText.includes("212621443301")) {
    errors.push("Email signature is missing official Code by Emazouz contact details.");
  }

  const contactName = options?.prospect?.contactName?.trim() ?? "";
  if (options?.prospect !== undefined) {
    if (contactName) {
      if (!activeEmailText.startsWith(`Bonjour ${contactName},`)) {
        errors.push(`Email greeting should match contact name '${contactName}'.`);
      }
    } else if (!/^Bonjour,\s/m.test(activeEmailText)) {
      errors.push("Unknown contact name must use generic 'Bonjour,' without an invented name.");
    }

    const companyName = options.prospect.companyName?.trim() ?? "";
    if (
      companyName &&
      report.inferredCompanyName &&
      companyName.toLowerCase() !== report.inferredCompanyName.toLowerCase() &&
      activeEmailText.includes(report.inferredCompanyName) &&
      !activeEmailText.includes(companyName)
    ) {
      errors.push(
        `Email still uses inferred company '${report.inferredCompanyName}' instead of '${companyName}'.`,
      );
    }

    const recipientEmail = options.prospect.recipientEmail?.trim() ?? "";
    if (recipientEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail)) {
      errors.push("Recipient email format is invalid.");
    }
  }

  // 11. Verdict does not contradict findings
  const criticalCount = report.findings.filter((f) => f.severity === "critical").length;
  const highCount = report.findings.filter((f) => f.severity === "high").length;

  if (report.recommendation.type === "rebuild") {
    if (report.findings.length === 0) {
      errors.push("Verdict recommends a rebuild despite 0 confirmed findings.");
    } else if (criticalCount === 0 && highCount < 2) {
      errors.push(
        "Verdict recommends a rebuild without sufficient critical or high-severity findings.",
      );
    }
  }

  if (
    report.recommendation.type === "quick-fixes" &&
    /\b(full rebuild is (needed|necessary|recommended)|must rebuild)\b/i.test(
      report.recommendation.reason,
    )
  ) {
    errors.push("Verdict type 'quick-fixes' contradicts its explanation.");
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}
