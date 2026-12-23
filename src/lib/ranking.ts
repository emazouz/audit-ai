import type {
  CandidateFinding,
  CollectedEvidence,
  Confidence,
  EvidenceItem,
  Finding,
  Severity,
} from "@/components/audit/types";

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

/**
 * Strict 8-tier commercial-value hierarchy (Section 6):
 * 1 (900): Domain, booking, contact, purchase, or main page broken
 * 2 (800): Contradictory prices/contact details or misleading content
 * 3 (700): Dead conversion links/buttons/forms
 * 4 (600): Missing prices or missing next step on commercial pages
 * 5 (500): Duplicated/broken content that damages trust (duplicates, broken images, placeholders, typos, lang)
 * 6 (400): Serious mobile readability/font/layout problems
 * 7 (300): Weak speed/LCP with measured evidence
 * 8 (200): Generic SEO/meta improvements
 */
export function getCommercialRankTier(ev: CollectedEvidence): {
  tier: number;
  baseScore: number;
} {
  const sc = ev.subCategory;

  // Tier 1: Domain, booking, contact, purchase, or main page broken
  if (
    sc === "domain-availability" ||
    sc === "www-nonwww" ||
    sc === "http-https" ||
    sc === "tls-certificate" ||
    sc === "parked-domain" ||
    sc === "broken-conversion-page"
  ) {
    return { tier: 1, baseScore: 965 };
  }
  if (sc === "redirect-loop" || sc === "soft-404" || sc === "broken-page") {
    return { tier: 1, baseScore: 945 };
  }

  // Tier 2: Contradictory prices/contact details or misleading content
  if (
    sc === "price-contradiction" ||
    sc === "contact-mismatch" ||
    sc === "contact-inconsistency" ||
    sc === "misleading-claim" ||
    sc === "location-mismatch"
  ) {
    return { tier: 2, baseScore: 850 };
  }

  // Tier 3: Dead conversion links/buttons/forms
  if (
    sc === "broken-conversion-link" ||
    sc === "dead-whatsapp" ||
    sc === "dead-cta-href" ||
    sc === "invalid-tel" ||
    sc === "invalid-mailto" ||
    sc === "button-no-action" ||
    sc === "form-structure" ||
    sc === "dead-link"
  ) {
    return { tier: 3, baseScore: 750 };
  }

  // Tier 4: Missing prices or missing next step on commercial pages
  if (
    sc === "no-conversion-path" ||
    sc === "missing-prices" ||
    sc === "category-mismatch" ||
    sc === "clarity-conversion"
  ) {
    return { tier: 4, baseScore: 650 };
  }

  // Tier 5: Duplicated/broken content that damages trust
  if (
    sc === "duplicate-content" ||
    sc === "broken-image" ||
    sc === "placeholder-content" ||
    sc === "outdated-content" ||
    sc === "language-mismatch" ||
    sc === "spelling" ||
    sc === "empty-page"
  ) {
    return { tier: 5, baseScore: 550 };
  }

  // Tier 6: Serious mobile readability/font/layout problems
  if (
    sc === "horizontal-overflow" ||
    sc === "sticky-obstruction" ||
    sc === "clipped-overlap" ||
    sc === "small-body-text" ||
    sc === "weak-contrast" ||
    sc === "small-tap-target" ||
    sc === "zero-size-image" ||
    sc === "webfont-failure" ||
    sc === "visual-layout" ||
    sc === "cramped-line-height" ||
    sc === "font-inconsistency" ||
    sc === "layout-shift"
  ) {
    return { tier: 6, baseScore: 450 };
  }

  // Tier 7: Weak speed/LCP with measured evidence
  if (
    sc === "lcp" ||
    sc === "speed" ||
    sc === "tbt" ||
    sc === "cls" ||
    ev.group === "speed"
  ) {
    return { tier: 7, baseScore: 350 };
  }

  // Tier 8: Generic SEO/meta improvements
  return { tier: 8, baseScore: 200 };
}

function toEvidenceItem(ev: CollectedEvidence): EvidenceItem {
  const source: EvidenceItem["source"] =
    ev.method === "measured"
      ? "measured"
      : ev.status === "Not verified"
        ? "not-measured"
        : "observed";
  return {
    source,
    label: `${ev.sourceUrl}${ev.statusCode ? ` (HTTP ${ev.statusCode})` : ""}`,
    detail: ev.observedText,
  };
}

/**
 * Deduplicates evidence representing the same root problem, computes commercial rankScore,
 * and emits sorted CandidateFinding[] for human confirmation before Email/PDF.
 */
export function buildRankedCandidates(
  allEvidence: CollectedEvidence[],
  screenshotsById?: Map<string, string>,
): CandidateFinding[] {
  // Only issues (Confirmed or Candidate; exclude Pass, Warning-only noise? Wait: include Warnings that require attention? Let's include Confirmed and Candidate, plus high/medium Warnings; exclude Pass and Not verified from candidate findings, as Not verified stays in Evidence Explorer!)
  const actionable = allEvidence.filter(
    (ev) =>
      !ev.isPositive &&
      (ev.status === "Confirmed" ||
        ev.status === "Candidate" ||
        (ev.status === "Warning" && ev.severity !== "low")),
  );

  // Compute rankScore for every item
  const scored = actionable.map((ev) => {
    const { tier, baseScore } = getCommercialRankTier(ev);
    const sevBonus = SEVERITY_WEIGHT[ev.severity] * 18;
    const confBonus = CONFIDENCE_WEIGHT[ev.confidence] * 8;
    const statusBonus = ev.status === "Confirmed" ? 12 : 0;
    const rankScore = baseScore + sevBonus + confBonus + statusBonus;
    return { ev, tier, rankScore };
  });

  // Sort highest commercial score first before deduplicating so strongest evidence wins
  scored.sort((a, b) => b.rankScore - a.rankScore || a.ev.id.localeCompare(b.ev.id));

  const byRootKey = new Map<
    string,
    {
      primary: (typeof scored)[number];
      supporting: CollectedEvidence[];
    }
  >();

  for (const entry of scored) {
    const rootKey = entry.ev.rootProblemKey || entry.ev.id;
    const existing = byRootKey.get(rootKey);
    if (!existing) {
      byRootKey.set(rootKey, {
        primary: entry,
        supporting: [],
      });
    } else {
      existing.supporting.push(entry.ev);
    }
  }

  const candidates: CandidateFinding[] = [];
  for (const { primary, supporting } of byRootKey.values()) {
    const ev = primary.ev;
    const supportingIds = [
      ...(ev.supportingEvidenceIds ?? []),
      ...supporting.map((s) => s.id),
    ];

    const evidenceItems: EvidenceItem[] = [
      toEvidenceItem(ev),
      ...supporting.slice(0, 3).map(toEvidenceItem),
    ];

    // Check screenshot reference if linked
    const hasShot = Boolean(ev.screenshotId && screenshotsById?.has(ev.screenshotId));

    candidates.push({
      id: `cand-${ev.id}`,
      primaryEvidenceId: ev.id,
      supportingEvidenceIds: supportingIds,
      group: ev.group,
      category: ev.category,
      subCategory: ev.subCategory,
      status: ev.status === "Confirmed" && !ev.requiresHumanConfirmation ? "Confirmed" : "Candidate",
      approvalStatus: "pending",
      severity: ev.severity,
      confidence: ev.confidence,
      rankTier: primary.tier,
      rankScore: primary.rankScore,
      method: ev.method,
      sourceUrl: ev.sourceUrl,
      pageTitle: ev.pageTitle,
      screenshotId: hasShot ? ev.screenshotId : undefined,
      screenshotRegion: ev.screenshotRegion,
      title: ev.titleEn,
      explanation: ev.commercialImpact,
      recommendedFix: ev.suggestedFix,
      evidence: evidenceItems,
      isQuickFix: ev.isQuickFix ?? true,
      estimatedEffort: ev.estimatedEffort,
      titleFr: ev.titleFr,
      evidenceSummaryFr: ev.evidenceSummaryFr,
      impactFr: ev.impactFr,
      recommendedFixFr: ev.recommendedFixFr,
      problemSentenceFr:
        ev.problemSentenceFr ||
        `En revanche, j'ai relevé : ${ev.titleFr} (${ev.evidenceSummaryFr}).`,
      improvementPhraseFr: ev.improvementPhraseFr || ev.titleFr,
    });
  }

  return candidates.sort((a, b) => b.rankScore - a.rankScore || a.id.localeCompare(b.id));
}

/**
 * Converts ONLY approved CandidateFindings into canonical Findings for Top Fixes, Subjects, Email, and PDF.
 */
export function approvedCandidatesToFindings(
  candidates: CandidateFinding[],
): Finding[] {
  return candidates
    .filter((c) => c.approvalStatus === "approved")
    .sort((a, b) => b.rankScore - a.rankScore || a.id.localeCompare(b.id))
    .map((c) => ({
      id: c.id,
      primaryEvidenceId: c.primaryEvidenceId,
      supportingEvidenceIds: c.supportingEvidenceIds,
      sourceUrl: c.sourceUrl,
      screenshotId: c.screenshotId,
      screenshotRegion: c.screenshotRegion,
      title: c.title,
      category: c.category,
      group: c.group,
      severity: c.severity,
      confidence: c.confidence,
      impactRank: c.rankScore,
      explanation: c.explanation,
      recommendedFix: c.recommendedFix,
      evidence: c.evidence,
      isQuickFix: c.isQuickFix,
      estimatedEffort: c.estimatedEffort,
      titleFr: c.titleFr,
      impactFr: c.impactFr,
      recommendedFixFr: c.recommendedFixFr,
      evidenceSummaryFr: c.evidenceSummaryFr,
      problemSentenceFr: c.problemSentenceFr,
      improvementPhraseFr: c.improvementPhraseFr,
    }));
}
