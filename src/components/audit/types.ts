export type Confidence = "low" | "medium" | "high";
export type Severity = "critical" | "high" | "medium" | "low";
export type EvidenceSource = "measured" | "observed" | "not-measured";
export type FindingCategory = "technical" | "conversion";
export type QualitativeRating =
  | "Strong"
  | "Needs improvement"
  | "Weak"
  | "Insufficient evidence";

export type EvidenceItem = {
  source: EvidenceSource;
  label: string;
  detail: string;
};

export type Score = number | null; // null = not measured

export type SpeedAssessment = {
  score: Score;
  status: "measured" | "not-measured";
  explanation: string;
  evidence: EvidenceItem[];
};

export type QualitativeAssessment = {
  rating: QualitativeRating;
  confidence: Confidence;
  explanation: string;
  explanationFr?: string;
  evidence: EvidenceItem[];
};

export type AuditStatusCode = "complete" | "incomplete";

export type AuditStatusSummary = {
  status: AuditStatusCode;
  label:
    | "Targeted audit complete"
    | "Targeted audit incomplete — some checks could not be assessed";
  explanation: string;
  measuredCount: number;
  qualitativeAssessedCount: number;
  evidence: EvidenceItem[];
};

export type Finding = {
  id: string;
  title: string;
  category: FindingCategory;
  severity: Severity;
  confidence: Confidence;
  impactRank: number;
  explanation: string;
  recommendedFix: string;
  evidence: EvidenceItem[];
  isQuickFix: boolean;
  estimatedEffort?: string;
  titleFr: string;
  impactFr: string;
  recommendedFixFr: string;
  evidenceSummaryFr: string;
  problemSentenceFr: string;
  improvementPhraseFr: string;
};

export type PositiveHighlight = {
  id: string;
  titleFr: string;
  detailFr: string;
  evidence: EvidenceItem;
  evidenceFr?: string;
};

export type UnverifiedFinding = {
  id: string;
  title: string;
  category: FindingCategory;
  explanation: string;
  reasonUnverified: string;
};

export type TechnicalCheckResult = {
  id: string;
  label: string;
  status: "pass" | "warning" | "fail" | "not-measured";
  source: EvidenceSource;
  detail: string;
};

export type Methodology = {
  measured: string[];
  qualitative: string[];
  notChecked: string[];
};

export type SubjectOptions = {
  primary: string;
  alternatives: [string, string];
};

export type EmailContent = {
  subjects: SubjectOptions;
  selectedSubject: string;
  positiveObservation: string;
  primaryFindingId: string | null;
  mentionedFindingIds: string[];
  problemCount: number;
  withPdf: string;
  withoutPdf: string;
};

export type ProspectInfo = {
  companyName: string;
  contactName: string;
  recipientEmail: string;
  cityOrBusinessType: string;
  auditedScope: string;
};

export type AuditReport = {
  url: string;
  domain: string;
  inferredCompanyName: string;
  inferredCompanyConfidence: "high" | "low";
  auditDateIso: string;
  auditDateDisplay: string;
  defaultScope: string;
  screenshotDataUrl: string | null;
  summary: string;
  overall: AuditStatusSummary;
  speed: SpeedAssessment;
  clarity: QualitativeAssessment;
  nextStep: QualitativeAssessment;
  technicalChecks: TechnicalCheckResult[];
  findings: Finding[];
  topFixIds: string[];
  positives: PositiveHighlight[];
  needsManualVerification: UnverifiedFinding[];
  recommendation: {
    type: "quick-fixes" | "rebuild";
    reason: string;
  };
  email: EmailContent;
  methodology: Methodology;
};

export type Company = {
  id: string;
  name: string;
  status: string;
  sentAt?: string;
  followUpAt?: string;
  reply?: string;
};

export const card =
  "rounded-xl border border-white/12 bg-[#0E0E0E] p-5";

export const button =
  "inline-flex items-center justify-center rounded-lg bg-[#FED409] px-4 py-2.5 text-sm font-semibold text-[#121212] transition hover:bg-[#ffe042] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FED409]/50 disabled:cursor-not-allowed disabled:opacity-40";

export const secondaryButton =
  "inline-flex items-center justify-center rounded-lg border border-white/20 bg-[#141414] px-4 py-2.5 text-sm font-semibold text-[#F4F4F5] transition hover:border-[#FED409]/50 hover:text-[#FED409] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FED409]/40 disabled:cursor-not-allowed disabled:opacity-40";

export const inputField =
  "w-full rounded-lg border border-white/15 bg-[#121212] px-3.5 py-2.5 text-sm text-[#F4F4F5] placeholder:text-white/40 transition focus:border-[#FED409] focus:outline-none focus:ring-2 focus:ring-[#FED409]/30";
