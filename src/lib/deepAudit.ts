import type {
  AuditReport,
  CollectedEvidence,
  CollectorStatus,
  TechnicalCheckResult,
  UnverifiedFinding,
} from "@/components/audit/types";
import {
  buildOverallStatusSummary,
  buildSpeedAssessment,
  DEFAULT_AUDIT_LIMITS,
  factFrenchDetails,
  factRecommendedFix,
  runDeepAiSynthesis,
} from "./analyze";
import { type CollectedPage, extractFromHtml } from "./collect";
import { analyzeSiteContent } from "./collectors/content";
import { crawlSite, type CrawledPage, parseHtmlPage } from "./collectors/crawler";
import { collectDomainAndAvailability } from "./collectors/domain";
import { checkLinksImagesButtonsForms } from "./collectors/linksAndAssets";
import { collectVisualAndFonts } from "./collectors/visual";
import {
  buildEmailFromFindings,
  buildSubjectOptions,
  getCasablancaAuditDate,
  sanitizeTerms,
} from "./emailUtils";
import { buildRankedCandidates } from "./ranking";
import { speedScore, type SpeedResult } from "./speed";

export type DeepScanProgressEvent = {
  collector: CollectorStatus["collector"];
  label: string;
  status: "running" | "completed" | "partial" | "not-verified";
  detail: string;
  durationMs?: number;
};

export type DeepAuditOptions = {
  onProgress?: (event: DeepScanProgressEvent) => void;
  skipSsrfCheck?: boolean;
  disableVisionModel?: boolean;
  disableSpeedApi?: boolean;
  disableAi?: boolean;
  now?: Date;
};

function buildBaselineFactAndConversionEvidence(
  page: CollectedPage,
  crawledPages: CrawledPage[],
  speed: SpeedResult,
  existingEvidence: CollectedEvidence[],
): CollectedEvidence[] {
  const out: CollectedEvidence[] = [];

  // 1. HTML baseline checks from primary URL (title, description, h1, viewport, alt)
  for (const fact of page.facts) {
    if (fact.id === "https") continue; // domain collector handles HTTP/HTTPS & TLS thoroughly

    if (fact.status === "pass") {
      if (fact.id === "h1" && page.observed.h1s[0]) {
        out.push({
          id: "ev-html-h1-pass",
          group: "positives",
          category: "conversion",
          subCategory: "h1-pass",
          status: "Pass",
          sourceUrl: page.url,
          observedText: fact.evidence,
          method: "deterministic",
          severity: "low",
          confidence: "high",
          commercialImpact: "Primary H1 headline clearly introduces the website.",
          suggestedFix: "Keep the existing H1 headline.",
          requiresHumanConfirmation: false,
          isPositive: true,
          titleEn: "Clear primary H1 headline present",
          titleFr: "Titre principal H1 clair dès l'arrivée",
          evidenceSummaryFr: `Titre principal observé sur la page d'accueil : « ${page.observed.h1s[0]} ».`,
          impactFr: "Le visiteur comprend immédiatement le sujet de l'activité.",
          recommendedFixFr: "Conserver ce titre principal.",
        });
      }
      continue;
    }

    const fr = factFrenchDetails(fact);
    const isWarn = fact.status === "warning";
    out.push({
      id: `tech-${fact.id}`,
      group: "pages-links",
      category: "technical",
      subCategory: "seo-meta",
      status: isWarn ? "Warning" : "Confirmed",
      sourceUrl: page.url,
      pageTitle: page.observed.title,
      observedText: fact.evidence,
      method: "deterministic",
      severity: isWarn ? "low" : fact.severityIfFailed,
      confidence: "high",
      commercialImpact: fact.evidence,
      suggestedFix: factRecommendedFix(fact),
      requiresHumanConfirmation: isWarn,
      titleEn: isWarn ? `${fact.label} warning` : `${fact.label} missing`,
      titleFr: fr.titleFr,
      evidenceSummaryFr: fr.evidenceSummaryFr,
      impactFr: fr.impactFr,
      recommendedFixFr: fr.recommendedFixFr,
      problemSentenceFr: fr.problemSentenceFr,
      improvementPhraseFr: fr.improvementPhraseFr,
      isQuickFix: true,
      estimatedEffort: fr.estimatedEffort,
      rootProblemKey: `fact-${fact.id}`,
    });
  }

  // 2. Speed / LCP / TBT / CLS evidence
  if (speed.status === "measured" && speed.score !== null) {
    const lcpMetric = speed.metrics.find((m) => m.id === "lcp");
    const lcpMs = lcpMetric?.numericValue ?? null;
    if (lcpMetric && lcpMs !== null && lcpMs > 2500) {
      const isPoor = lcpMs > 4000;
      const diagNote =
        speed.diagnostics.length > 0
          ? ` (diagnostic relevé : ${speed.diagnostics[0].title} — ${speed.diagnostics[0].displayValue})`
          : "";
      out.push({
        id: "tech-lcp",
        group: "speed",
        category: "technical",
        subCategory: "lcp",
        status: "Confirmed",
        sourceUrl: page.url,
        observedText: `Mobile Speed=${speed.score}/100, LCP=${lcpMetric.displayValue}${
          speed.diagnostics.length
            ? `; diagnostics: ${speed.diagnostics
                .slice(0, 2)
                .map((d) => `${d.title} (${d.displayValue})`)
                .join(", ")}`
            : ""
        }.`,
        metricValue: lcpMetric.displayValue,
        method: "measured",
        severity: isPoor ? "high" : "medium",
        confidence: "high",
        commercialImpact: `Mobile Largest Contentful Paint measured at ${lcpMetric.displayValue} exceeds the 2.5 s good threshold.`,
        suggestedFix:
          speed.diagnostics.length > 0
            ? `Review the mobile LCP element and address reported diagnostics (${speed.diagnostics
                .slice(0, 2)
                .map((d) => d.title)
                .join(", ")}).`
            : `Inspect the mobile LCP element in Lighthouse to reduce render delay below 2.5 s.`,
        requiresHumanConfirmation: false,
        titleEn: isPoor
          ? `Slow mobile Largest Contentful Paint (${lcpMetric.displayValue})`
          : `Mobile Largest Contentful Paint above 2.5 s (${lcpMetric.displayValue})`,
        titleFr: isPoor
          ? `Temps d'affichage principal mobile lent (LCP : ${lcpMetric.displayValue})`
          : `Temps d'affichage principal mobile à optimiser (LCP : ${lcpMetric.displayValue})`,
        evidenceSummaryFr: `Score de performance mobile ${speed.score}/100 mais LCP mesuré à ${lcpMetric.displayValue}${diagNote}`,
        impactFr:
          "Sur téléphone, l'élément principal du premier écran tarde à s'afficher au-delà du seuil recommandé de 2,5 s.",
        recommendedFixFr:
          speed.diagnostics.length > 0
            ? `Optimiser l'élément principal mobile et traiter le diagnostic ${speed.diagnostics[0].title} pour passer sous 2,5 s.`
            : "Optimiser la ressource principale affichée au-dessus de la ligne de flottaison mobile.",
        problemSentenceFr: `En revanche, même avec un score de performance mobile de ${speed.score}/100, le chargement principal (LCP) a été mesuré à ${lcpMetric.displayValue}, au-dessus du seuil de 2,5 s.`,
        improvementPhraseFr: `le LCP mobile (${lcpMetric.displayValue})`,
        isQuickFix: true,
        estimatedEffort: "Estimation indicative : optimisation ciblée de la ressource LCP",
        rootProblemKey: "speed-lcp",
      });
    } else if (speed.score < 75) {
      out.push({
        id: "tech-speed",
        group: "speed",
        category: "technical",
        subCategory: "speed",
        status: "Confirmed",
        sourceUrl: page.url,
        observedText: `Mobile PageSpeed Insights performance score is ${speed.score}/100.`,
        metricValue: `${speed.score}/100`,
        method: "measured",
        severity: speed.score < 35 ? "critical" : speed.score < 55 ? "high" : "medium",
        confidence: "high",
        commercialImpact: `Low mobile PageSpeed score (${speed.score}/100) indicates slow loading for smartphone visitors.`,
        suggestedFix:
          "Optimize the blocking scripts, images, and critical resources reported by Lighthouse mobile.",
        requiresHumanConfirmation: false,
        titleEn: `Low mobile PageSpeed performance (${speed.score}/100)`,
        titleFr: `Score de performance mobile insuffisant (${speed.score}/100)`,
        evidenceSummaryFr: `Score de performance mobile mesuré à ${speed.score}/100 via PageSpeed Insights.`,
        impactFr:
          "Le chargement sur smartphone demande plusieurs secondes supplémentaires avant d'être fluide.",
        recommendedFixFr:
          "Optimiser les ressources lourdes et scripts bloquants relevés dans PageSpeed Insights.",
        isQuickFix: speed.score >= 50,
        rootProblemKey: "speed-score",
      });
    } else {
      out.push({
        id: "ev-speed-pass",
        group: "speed",
        category: "technical",
        subCategory: "speed",
        status: "Pass",
        sourceUrl: page.url,
        observedText: `Mobile PageSpeed performance score ${speed.score}/100${lcpMetric ? ` (LCP ${lcpMetric.displayValue})` : ""}.`,
        metricValue: `${speed.score}/100`,
        method: "measured",
        severity: "low",
        confidence: "high",
        commercialImpact: "Solid mobile performance baseline.",
        suggestedFix: "Keep mobile asset weights optimized.",
        requiresHumanConfirmation: false,
        isPositive: true,
        titleEn: `Solid mobile performance (${speed.score}/100)`,
        titleFr: `Score de performance mobile solide (${speed.score}/100)`,
        evidenceSummaryFr: `La base technique mobile obtient ${speed.score}/100 sur PageSpeed Insights.`,
        impactFr: "Le site répond rapidement sur smartphone.",
        recommendedFixFr: "Préserver ces performances lors des ajouts futurs.",
      });
    }
  } else {
    out.push({
      id: "ev-speed-not-verified",
      group: "speed",
      category: "technical",
      subCategory: "speed-not-verified",
      status: "Not verified",
      sourceUrl: page.url,
      observedText: speed.reason ?? "Mobile PageSpeed Insights API unavailable.",
      method: "measured",
      severity: "low",
      confidence: "low",
      commercialImpact: "Mobile Lighthouse score could not be measured automatically.",
      suggestedFix: "Run PageSpeed Insights manually on the URL.",
      requiresHumanConfirmation: true,
      titleEn: "Mobile PageSpeed not verified",
      titleFr: "Performance mobile PageSpeed non vérifiée",
      evidenceSummaryFr: speed.reason ?? "Mesure PageSpeed Insights indisponible.",
      impactFr: "Mesure technique non disponible ; ne constitue pas un défaut du site.",
      recommendedFixFr: "Vérifier ponctuellement sur pagespeed.web.dev.",
    });
  }

  // 3. Multi-page conversion path check (WhatsApp / phone / email / booking / checkout / COD)
  const okPages = crawledPages.filter((p) => p.statusCode === 200);
  const allWaLinks = okPages.flatMap((p) =>
    p.links.filter((l) => l.scheme === "whatsapp"),
  );
  const allTelLinks = okPages.flatMap((p) => p.links.filter((l) => l.scheme === "tel"));
  const allMailLinks = okPages.flatMap((p) =>
    p.links.filter((l) => l.scheme === "mailto"),
  );
  const allForms = okPages.reduce((sum, p) => sum + p.forms.length, 0);
  const hasBookingLink = okPages.some((p) =>
    p.links.some(
      (l) =>
        !l.isDeadHref &&
        /book|booking|reserv|calendly|cal\.com|tidycal|checkout|panier|cart|commander/i.test(
          `${l.resolvedUrl} ${l.text}`,
        ),
    ),
  );

  const anyConversionChannel =
    page.observed.conversionPaths.hasContactOrPurchasePath ||
    allWaLinks.length > 0 ||
    allTelLinks.length > 0 ||
    allMailLinks.length > 0 ||
    allForms > 0 ||
    hasBookingLink;

  const combinedText = okPages.map((p) => p.bodyText).join(" ");
  const hasCodMention =
    /\b(paiement\s+[àa]\s+la\s+livraison|cash\s+on\s+delivery|\bcod\b|livraison\s+partout\s+au\s+maroc)\b/i.test(
      combinedText,
    );

  if (allWaLinks.length > 0 || page.observed.whatsappLinks.length > 0) {
    const waSample = allWaLinks[0]?.text || page.observed.whatsappLinks[0]?.text || "WhatsApp";
    out.push({
      id: "ev-conv-whatsapp-pass",
      group: "conversion",
      category: "conversion",
      subCategory: "whatsapp-path",
      status: "Pass",
      sourceUrl: page.url,
      observedText: `Direct WhatsApp conversion path detected (${Math.max(allWaLinks.length, page.observed.whatsappLinks.length)} link(s), sample label: "${waSample}")${
        hasCodMention ? " with Cash-on-Delivery / delivery framing." : "."
      }`,
      method: "deterministic",
      severity: "low",
      confidence: "high",
      commercialImpact: "Visitors can start a commercial conversation or order directly via WhatsApp.",
      suggestedFix: "Keep direct WhatsApp conversion prominent (do not force an unnecessary HTML form).",
      requiresHumanConfirmation: false,
      isPositive: true,
      titleEn: hasCodMention
        ? "Direct WhatsApp & Cash-on-Delivery conversion flow active"
        : "Direct WhatsApp conversion path active",
      titleFr: hasCodMention
        ? "Commande directe par WhatsApp et paiement à la livraison en place"
        : "Accès direct WhatsApp déjà en place",
      evidenceSummaryFr: hasCodMention
        ? `Lien WhatsApp actif (« ${waSample} ») combiné à une option de paiement à la livraison.`
        : `Lien WhatsApp actif repéré dès la navigation (« ${waSample} »).`,
      impactFr:
        "Le canal WhatsApp réduit la friction pour les clients mobiles et ne nécessite pas d'ajouter un formulaire imposé.",
      recommendedFixFr: "Conserver ce point fort tel quel.",
    });
  } else if (!anyConversionChannel) {
    out.push({
      id: "conv-contact-path",
      group: "conversion",
      category: "conversion",
      subCategory: "no-conversion-path",
      status: "Confirmed",
      sourceUrl: page.url,
      observedText: `Checked ${okPages.length || 1} crawled page(s): 0 WhatsApp, tel:, mailto:, booking/checkout links, or contact forms found.`,
      method: "deterministic",
      severity: "high",
      confidence: "high",
      commercialImpact:
        "Prospective clients have no direct button, phone link, WhatsApp chat, booking flow, or form to contact or buy.",
      suggestedFix:
        "Add a clear primary conversion path above the fold matching your business (WhatsApp, phone, booking, or contact page).",
      requiresHumanConfirmation: false,
      titleEn: "No clear contact, booking, or purchase path found",
      titleFr: "Aucun chemin direct de contact, réservation ou commande détecté",
      evidenceSummaryFr: `Sur ${okPages.length || 1} page(s) explorée(s), aucun lien WhatsApp, téléphone, e-mail, réservation, paiement ou formulaire n'a été trouvé.`,
      impactFr: "Un prospect intéressé ne dispose d'aucune action immédiate pour réserver ou contacter l'entreprise.",
      recommendedFixFr: "Ajouter un bouton d'action principal clair (WhatsApp, appel, réservation ou contact).",
      problemSentenceFr:
        "En revanche, aucun lien de contact ou de réservation directe (WhatsApp, téléphone, e-mail ou formulaire) n'apparaît sur les pages explorées.",
      improvementPhraseFr: "l'ajout d'un parcours de contact direct",
      isQuickFix: true,
      rootProblemKey: "no-conversion-path",
    });
  }

  // Hero / first-screen clarity: if homepage has zero primary conversion CTAs separate from nav and no hero booking/contact button
  const hasAboveFoldAction =
    page.observed.primaryCtas.some((c) => !c.isDead) ||
    page.observed.whatsappLinks.length > 0 ||
    page.observed.bookingLinks.length > 0;
  if (
    !hasAboveFoldAction &&
    anyConversionChannel &&
    !existingEvidence.some((e) => e.subCategory === "no-conversion-path")
  ) {
    out.push({
      id: "ev-conv-no-hero-cta",
      group: "conversion",
      category: "conversion",
      subCategory: "clarity-conversion",
      status: "Candidate",
      sourceUrl: page.url,
      pageTitle: page.observed.title,
      observedText: `Contact details/links exist elsewhere on the site, but 0 primary action CTAs (WhatsApp/booking/contact button) were identified in homepage main sections (${page.observed.navLinks.length} nav links).`,
      method: "deterministic",
      severity: "high",
      confidence: "medium",
      commercialImpact:
        "Visitors landing on the homepage do not immediately see a clear primary call-to-action button without searching menus or footer.",
      suggestedFix:
        "Place one visible primary action button (booking, quote, or WhatsApp) prominently near the homepage hero heading.",
      requiresHumanConfirmation: true,
      titleEn: "No clear primary call-to-action button above homepage fold",
      titleFr: "Absence de bouton d'action principal visible dès l'arrivée",
      evidenceSummaryFr: `Aucun bouton d'action prioritaire isolé dans le contenu principal de ${page.url} malgré la présence de liens en menu ou pied de page.`,
      impactFr: "Les visiteurs arrivant sur la page d'accueil identifient moins vite l'étape suivante.",
      recommendedFixFr: "Mettre en avant un bouton d'action clair dès le haut de la page d'accueil.",
      isQuickFix: true,
    });
  }

  return out;
}

export async function runDeepAudit(
  rawInput: string,
  options?: DeepAuditOptions,
): Promise<AuditReport> {
  const emit = (ev: DeepScanProgressEvent) => options?.onProgress?.(ev);
  const dnsCache = new Map<string, boolean>();
  const collectorStatuses: CollectorStatus[] = [];

  // 1. DOMAIN & AVAILABILITY COLLECTOR (SSRF errors reject immediately)
  emit({
    collector: "domain",
    label: "Domain & availability",
    status: "running",
    detail: "Checking HTTP/HTTPS, www/non-www, DNS, and SSL certificate…",
  });
  const tDomain = Date.now();
  const domainRes = await collectDomainAndAvailability(rawInput, {
    dnsCache,
    skipSsrfCheck: options?.skipSsrfCheck,
  });
  const domainHasUnverified = domainRes.evidence.some((e) => e.status === "Not verified");
  const domainStatus: CollectorStatus = {
    collector: "domain",
    label: "Domain & availability",
    status: domainHasUnverified ? "partial" : "completed",
    durationMs: Date.now() - tDomain,
    detail: `Probed ${domainRes.variants.length} variant(s); primary=${domainRes.primaryUrl}`,
  };
  collectorStatuses.push(domainStatus);
  emit({
    collector: "domain",
    label: domainStatus.label,
    status: domainStatus.status,
    detail: domainStatus.detail,
    durationMs: domainStatus.durationMs,
  });

  // 2. LIMITED INTERNAL CRAWLER
  emit({
    collector: "pages",
    label: "Pages & structure",
    status: "running",
    detail: "Reading robots.txt, sitemap candidates, and up to 10 key pages…",
  });
  const tPages = Date.now();
  let crawledPages: CrawledPage[] = [];
  let crawlerEvidence: CollectedEvidence[] = [];
  try {
    const primaryVariant = domainRes.variants.find(
      (v) => v.finalUrl === domainRes.primaryUrl || v.requestedUrl === domainRes.primaryUrl,
    );
    const crawlerRes = await crawlSite(
      domainRes.primaryUrl,
      domainRes.primaryHtml,
      primaryVariant?.statusCode ?? 200,
      {
        dnsCache,
        skipSsrfCheck: options?.skipSsrfCheck,
      },
    );
    crawledPages = crawlerRes.pages;
    crawlerEvidence = crawlerRes.evidence;
    const pStatus: CollectorStatus = {
      collector: "pages",
      label: "Pages & structure",
      status: "completed",
      durationMs: Date.now() - tPages,
      detail: `Crawled ${crawledPages.length} page(s) (depth <= 2)`,
    };
    collectorStatuses.push(pStatus);
    emit({ ...pStatus });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    crawledPages = domainRes.primaryHtml
      ? [
          parseHtmlPage(
            domainRes.primaryUrl,
            domainRes.primaryUrl,
            0,
            200,
            0,
            0,
            "text/html",
            domainRes.primaryHtml,
            "home",
          ),
        ]
      : [];
    const pStatus: CollectorStatus = {
      collector: "pages",
      label: "Pages & structure",
      status: "not-verified",
      durationMs: Date.now() - tPages,
      detail: `Crawler failed (${msg})`,
    };
    collectorStatuses.push(pStatus);
    emit({ ...pStatus });
  }

  // 3. LINKS, IMAGES, BUTTONS & FORMS
  emit({
    collector: "links",
    label: "Links, images & forms",
    status: "running",
    detail: "Checking internal links, WhatsApp/tel/mailto paths, images, and forms…",
  });
  const tLinks = Date.now();
  let linksEvidence: CollectedEvidence[] = [];
  try {
    const linksRes = await checkLinksImagesButtonsForms(crawledPages, {
      dnsCache,
      skipSsrfCheck: options?.skipSsrfCheck,
    });
    linksEvidence = linksRes.evidence;
    const lStatus: CollectorStatus = {
      collector: "links",
      label: "Links, images & forms",
      status: "completed",
      durationMs: Date.now() - tLinks,
      detail: `Checked ${linksRes.checkedLinksCount} link(s) and ${linksRes.checkedImagesCount} image(s)`,
    };
    collectorStatuses.push(lStatus);
    emit({ ...lStatus });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const lStatus: CollectorStatus = {
      collector: "links",
      label: "Links, images & forms",
      status: "not-verified",
      durationMs: Date.now() - tLinks,
      detail: `Link check unavailable (${msg})`,
    };
    collectorStatuses.push(lStatus);
    linksEvidence.push({
      id: "ev-links-not-verified",
      group: "pages-links",
      category: "technical",
      subCategory: "links-not-verified",
      status: "Not verified",
      sourceUrl: domainRes.primaryUrl,
      observedText: `Link & image verification failed (${msg}).`,
      method: "deterministic",
      severity: "low",
      confidence: "low",
      commercialImpact: "Link status could not be verified automatically.",
      suggestedFix: "Test main navigation and images manually.",
      requiresHumanConfirmation: true,
      titleEn: "Links & images collector unavailable (not verified)",
      titleFr: "Vérification des liens et images indisponible (non vérifiée)",
      evidenceSummaryFr: `Le contrôle automatique n'a pas abouti (${msg}).`,
      impactFr: "Non vérifié — ne pas imputer au site.",
      recommendedFixFr: "Vérifier manuellement les liens principaux.",
    });
    emit({ ...lStatus });
  }

  // 4. PLAYWRIGHT VISUAL & FONTS
  emit({
    collector: "visual",
    label: "Visual & fonts",
    status: "running",
    detail: "Rendering mobile (390px) and desktop (1440px) viewports with Playwright…",
  });
  const tVisual = Date.now();
  let visualResult: Awaited<ReturnType<typeof collectVisualAndFonts>> = {
    screenshots: [],
    consoleErrors: [],
    failedNetworkRequests: [],
    fontErrors: [],
    typographySamples: [],
    clsScore: null,
    checkedTargets: 0,
    evidence: [],
  };
  try {
    visualResult = await collectVisualAndFonts(domainRes.primaryUrl, crawledPages, {
      dnsCache,
      skipSsrfCheck: options?.skipSsrfCheck,
      disableVisionModel: options?.disableVisionModel,
    });
    const vStatus: CollectorStatus = {
      collector: "visual",
      label: "Visual & fonts",
      status: visualResult.notVerifiedReason
        ? visualResult.checkedTargets > 0
          ? "partial"
          : "not-verified"
        : "completed",
      durationMs: Date.now() - tVisual,
      detail: visualResult.notVerifiedReason
        ? `Partial/unverified (${visualResult.notVerifiedReason})`
        : `Captured ${visualResult.screenshots.length} screenshot(s) across ${visualResult.checkedTargets} viewport(s)`,
    };
    collectorStatuses.push(vStatus);
    emit({ ...vStatus });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const vStatus: CollectorStatus = {
      collector: "visual",
      label: "Visual & fonts",
      status: "not-verified",
      durationMs: Date.now() - tVisual,
      detail: `Playwright unavailable (${msg})`,
    };
    collectorStatuses.push(vStatus);
    visualResult.evidence.push({
      id: "ev-visual-collector-error",
      group: "visual-fonts",
      category: "technical",
      subCategory: "visual-not-verified",
      status: "Not verified",
      sourceUrl: domainRes.primaryUrl,
      observedText: `Playwright visual collector error (${msg}).`,
      method: "visual",
      severity: "low",
      confidence: "low",
      commercialImpact: "Visual/font checks could not run.",
      suggestedFix: "Inspect manually in Chrome mobile view.",
      requiresHumanConfirmation: true,
      titleEn: "Visual & font check not verified",
      titleFr: "Contrôle visuel et typographique non vérifié",
      evidenceSummaryFr: "Le contrôle Playwright n'a pas pu s'exécuter.",
      impactFr: "Non vérifié — ne pas imputer au site.",
      recommendedFixFr: "Vérifier manuellement sur smartphone.",
    });
    emit({ ...vStatus });
  }

  // 5. CONTENT COLLECTOR
  emit({
    collector: "content",
    label: "Content & pricing",
    status: "running",
    detail: "Scanning extracted pages for duplicates, prices, placeholders, and language…",
  });
  const tContent = Date.now();
  let contentEvidence: CollectedEvidence[] = [];
  try {
    const currentYear = (options?.now ?? new Date()).getFullYear();
    const contentRes = analyzeSiteContent(crawledPages, { currentYear });
    contentEvidence = contentRes.evidence;
    const cStatus: CollectorStatus = {
      collector: "content",
      label: "Content & pricing",
      status: "completed",
      durationMs: Date.now() - tContent,
      detail: `${contentRes.pricesExtractedCount} price quote(s), ${contentRes.duplicateSectionsCount} duplicate section(s)`,
    };
    collectorStatuses.push(cStatus);
    emit({ ...cStatus });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const cStatus: CollectorStatus = {
      collector: "content",
      label: "Content & pricing",
      status: "not-verified",
      durationMs: Date.now() - tContent,
      detail: `Content collector error (${msg})`,
    };
    collectorStatuses.push(cStatus);
    emit({ ...cStatus });
  }

  // 6. PAGESPEED INSIGHTS
  emit({
    collector: "speed",
    label: "Mobile PageSpeed",
    status: "running",
    detail: "Measuring Core Web Vitals via Google PageSpeed Insights…",
  });
  const tSpeed = Date.now();
  const speed: SpeedResult = options?.disableSpeedApi
    ? {
        score: null,
        status: "not-measured",
        metrics: [],
        diagnostics: [],
        screenshotDataUrl: null,
        reason: "PageSpeed check skipped in test mode",
      }
    : await speedScore(domainRes.primaryUrl);
  const sStatus: CollectorStatus = {
    collector: "speed",
    label: "Mobile PageSpeed",
    status: speed.status === "measured" ? "completed" : "not-verified",
    durationMs: Date.now() - tSpeed,
    detail:
      speed.status === "measured"
        ? `Score ${speed.score}/100`
        : speed.reason ?? "Not measured",
  };
  collectorStatuses.push(sStatus);
  emit({ ...sStatus });

  // Build baseline homepage model & combine all deterministic evidence
  const primaryPage = extractFromHtml(
    new URL(domainRes.primaryUrl),
    domainRes.primaryHtml || "<html></html>",
  );
  const collectedSoFar = [
    ...domainRes.evidence,
    ...crawlerEvidence,
    ...linksEvidence,
    ...visualResult.evidence,
    ...contentEvidence,
  ];
  const baselineEvidence = buildBaselineFactAndConversionEvidence(
    primaryPage,
    crawledPages,
    speed,
    collectedSoFar,
  );
  const evidenceBundle: CollectedEvidence[] = [...collectedSoFar, ...baselineEvidence];

  const screenshotsById = new Map(visualResult.screenshots.map((s) => [s.id, s.id]));
  const rawCandidates = buildRankedCandidates(evidenceBundle, screenshotsById).map(
    (c) => ({
      ...c,
      // Strict human confirmation gate: NEVER enter Email/PDF until Youness approves
      approvalStatus: "pending" as const,
    }),
  );

  // 7. AI COMPACT SYNTHESIS & RANKING VALIDATION
  emit({
    collector: "ai",
    label: "AI ranking & synthesis",
    status: "running",
    detail: "Validating compact evidence bundle and synthesizing clarity & positives…",
  });
  const tAi = Date.now();
  const crawledUrls = crawledPages.map((p) => p.finalUrl);
  const aiSynthesis = options?.disableAi
    ? await runDeepAiSynthesis({
        url: primaryPage.url,
        domain: primaryPage.domain,
        inferredCompanyName: primaryPage.inferredCompanyName,
        page: primaryPage,
        speed,
        evidenceBundle,
        candidates: rawCandidates,
        crawledUrls,
        screenshots: visualResult.screenshots,
      })
    : await runDeepAiSynthesis({
        url: primaryPage.url,
        domain: primaryPage.domain,
        inferredCompanyName: primaryPage.inferredCompanyName,
        page: primaryPage,
        speed,
        evidenceBundle,
        candidates: rawCandidates,
        crawledUrls,
        screenshots: visualResult.screenshots,
      });

  const aiStatus: CollectorStatus = {
    collector: "ai",
    label: "AI ranking & synthesis",
    status: aiSynthesis.aiStatus,
    durationMs: Date.now() - tAi,
    detail: aiSynthesis.aiDetail,
  };
  collectorStatuses.push(aiStatus);
  emit({ ...aiStatus });

  const { iso: auditDateIso, displayFr: auditDateDisplay } =
    getCasablancaAuditDate(options?.now ?? new Date());

  const speedCard = buildSpeedAssessment(speed);
  const overallCard = buildOverallStatusSummary(
    speedCard,
    aiSynthesis.clarity,
    aiSynthesis.nextStep,
  );

  // Technical checks summary ledger built from HTML baseline + PageSpeed + deep domain/crawler statuses
  const technicalChecks: TechnicalCheckResult[] = [
    ...primaryPage.facts.map((fact) => ({
      id: fact.id,
      label: fact.label,
      status: fact.status,
      source: "observed" as const,
      detail: fact.evidence,
    })),
    ...(speed.status === "not-measured"
      ? [
          {
            id: "speed",
            label: "Mobile PageSpeed performance",
            status: "not-measured" as const,
            source: "not-measured" as const,
            detail: speed.reason ?? "Not measured",
          },
        ]
      : speed.metrics.map((metric) => ({
          id: metric.id === "performance" ? "speed" : `speed-${metric.id}`,
          label:
            metric.id === "performance"
              ? "Mobile PageSpeed performance"
              : `Mobile ${metric.label}`,
          status: metric.status,
          source: "measured" as const,
          detail: metric.displayValue,
        }))),
  ];

  // Unverified items shown transparently in "Needs manual verification"
  const needsManualVerification: UnverifiedFinding[] = [
    ...evidenceBundle
      .filter((e) => e.status === "Not verified")
      .map((e) => ({
        id: e.id,
        title: e.titleEn,
        category: e.category,
        explanation: e.observedText,
        reasonUnverified: e.commercialImpact,
      })),
    ...aiSynthesis.rejectedAiClaims.map((msg, idx) => ({
      id: `ai-rejected-${idx + 1}`,
      title: "AI claim rejected by evidence validator",
      category: "conversion" as const,
      explanation: msg,
      reasonUnverified: "Claim did not match any verified collected evidence ID, quote, price, or URL.",
    })),
  ];

  const defaultScope =
    crawledUrls.length > 1
      ? `${crawledUrls.length} pages explorées (${crawledUrls.slice(0, 3).map((u) => new URL(u).pathname || "/").join(", ")}${crawledUrls.length > 3 ? "…" : ""})`
      : `Page d'accueil (${primaryPage.url})`;

  const defaultCompany =
    primaryPage.inferredCompanyConfidence === "high"
      ? primaryPage.inferredCompanyName
      : "";

  const emptySubjects = buildSubjectOptions({
    brand: primaryPage.inferredCompanyName || primaryPage.domain,
    topFixes: [],
    speedScore: speed.score,
  });

  const emptyEmail = buildEmailFromFindings({
    domain: primaryPage.domain,
    prospect: {
      companyName: defaultCompany,
      contactName: "",
      recipientEmail: "",
      cityOrBusinessType: "",
      auditedScope: defaultScope,
    },
    subjects: emptySubjects,
    selectedSubject: emptySubjects.primary,
    positiveObservation: aiSynthesis.positiveObservationFr,
    topFixes: [],
  });

  const summary = sanitizeTerms(
    `Targeted deep audit of ${primaryPage.domain} across ${crawledUrls.length} crawled page(s): ${aiSynthesis.candidates.length} candidate signal(s) collected for human confirmation (0 approved so far).`,
  );

  const methodology = {
    measured: [
      ...(speed.status === "measured"
        ? [
            "Mobile performance score and Core Web Vitals (LCP, FCP, TBT, CLS, Speed Index) measured via the Google PageSpeed Insights / Lighthouse API.",
          ]
        : []),
      ...(visualResult.checkedTargets > 0
        ? [
            `Playwright Chromium rendering across ${visualResult.checkedTargets} viewport(s) (390px mobile & 1440px desktop): computed font families/sizes, WCAG contrast, overflow, clipping, sticky overlap, tap targets, and layout shifts.`,
          ]
        : []),
    ],
    qualitative: [
      `Domain DNS/TLS/variant probes (${domainRes.variants.length} variant checks) and polite internal crawl (${crawledUrls.length} page(s), depth <= 2, respecting robots.txt).`,
      "Deterministic checks across internal links, images, WhatsApp/tel/mailto paths, form structures, duplicates, and price/contact consistency.",
      "AI synthesis restricted exclusively to verified evidence IDs; zero candidate findings enter the client report without explicit human approval.",
    ],
    notChecked: [
      ...(speed.status === "not-measured"
        ? [`Mobile PageSpeed Insights measurement (${speed.reason ?? "unavailable"}).`]
        : []),
      ...(visualResult.notVerifiedReason
        ? [`Visual/Playwright collector (${visualResult.notVerifiedReason}).`]
        : []),
      "Form submissions, login flows, cart/checkout payments, and private authenticated areas.",
      "Business traffic analytics or unverified conversion metrics.",
    ],
  };

  return {
    url: primaryPage.url,
    domain: primaryPage.domain,
    inferredCompanyName: primaryPage.inferredCompanyName,
    inferredCompanyConfidence: primaryPage.inferredCompanyConfidence,
    auditDateIso,
    auditDateDisplay,
    defaultScope,
    screenshotDataUrl: speed.screenshotDataUrl ?? visualResult.screenshots[0]?.dataUrl ?? null,
    screenshots: visualResult.screenshots,
    collectorStatuses,
    limits: DEFAULT_AUDIT_LIMITS,
    crawledUrls,
    evidenceBundle,
    candidates: aiSynthesis.candidates,
    summary,
    overall: overallCard,
    speed: speedCard,
    clarity: aiSynthesis.clarity,
    nextStep: aiSynthesis.nextStep,
    technicalChecks,
    findings: [],
    topFixIds: [],
    positives: aiSynthesis.positives,
    needsManualVerification,
    recommendation: {
      type: "quick-fixes",
      reason:
        aiSynthesis.candidates.length > 0
          ? "Review and approve confirmed candidate findings above before finalizing the client report, email, and PDF."
          : "No priority technical or conversion issue was flagged across the automated collectors.",
    },
    email: {
      ...emptyEmail,
      subjects: {
        ...emptySubjects,
        primary: emptySubjects.primary,
        alternatives: emptySubjects.alternatives,
      },
    },
    methodology,
  };
}
