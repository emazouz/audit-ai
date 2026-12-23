import type { CollectedEvidence } from "@/components/audit/types";
import type { CrawledPage } from "./crawler";

export type PriceMention = {
  itemLabel: string;
  normalizedLabel: string;
  priceDisplay: string;
  numericMin: number;
  numericMax: number;
  currency: string;
  quote: string;
  sourceUrl: string;
};

export type ContentCollectorResult = {
  pricesExtractedCount: number;
  duplicateSectionsCount: number;
  evidence: CollectedEvidence[];
};

function clean(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

function normalizeForMatch(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenize(raw: string): string[] {
  return normalizeForMatch(raw)
    .split(" ")
    .filter((w) => w.length >= 3);
}

function jaccard(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let inter = 0;
  for (const w of setA) {
    if (setB.has(w)) inter++;
  }
  const union = setA.size + setB.size - inter;
  return union === 0 ? 0 : inter / union;
}

const PRICE_REGEX =
  /(?:(\d{1,5}(?:[.,]\d{1,2})?)\s*(?:[-–—à]\s*(\d{1,5}(?:[.,]\d{1,2})?)\s*)?(DH|MAD|Dhs?|dirhams?|€|EUR|\$|USD)|(?:€|\$)\s*(\d{1,5}(?:[.,]\d{1,2})?))/gi;

function normalizeCurrency(raw: string): string {
  const up = raw.toUpperCase();
  if (up.startsWith("DH") || up === "MAD" || up.startsWith("DIRHAM")) return "MAD";
  if (up === "€" || up === "EUR") return "EUR";
  if (up === "$" || up === "USD") return "USD";
  return up;
}

function extractPricesFromPage(page: CrawledPage): PriceMention[] {
  const mentions: PriceMention[] = [];
  const seen = new Set<string>();

  const blocks = page.sections.length
    ? page.sections.map((s) => ({ heading: s.heading, text: s.text }))
    : [{ heading: page.h1s[0] || page.title, text: page.bodyText.slice(0, 6000) }];

  for (const block of blocks) {
    const sentences = block.text.split(/(?<=[.!?|\n•])\s+|\s*\|\s*/);
    for (const sentence of sentences) {
      PRICE_REGEX.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = PRICE_REGEX.exec(sentence)) !== null) {
        const rawMin = (match[1] ?? match[4] ?? "").replace(",", ".");
        const rawMax = (match[2] ?? rawMin).replace(",", ".");
        const numMin = Number(rawMin);
        const numMax = Number(rawMax);
        if (!Number.isFinite(numMin) || numMin <= 0) continue;
        const currency = normalizeCurrency(
          match[3] ?? (match[0].includes("€") ? "EUR" : "$"),
        );

        const beforePrice = sentence.slice(0, match.index).trim();
        const itemCandidate =
          beforePrice
            .split(/[:\-–—]/)
            .slice(-2, -1)[0]
            ?.trim() ||
          beforePrice
            .split(/\s+/)
            .slice(-5)
            .join(" ")
            .trim() ||
          block.heading;

        const normLabel = normalizeForMatch(itemCandidate)
          .replace(/\b(a partir de|from|prix|price|tarif|pour|only|seulement|entre|de|du|des|le|la|les)\b/g, "")
          .replace(/\s+/g, " ")
          .trim();

        if (!normLabel || normLabel.length < 4) continue;
        const priceDisplay = clean(match[0]);
        const quote = clean(sentence).slice(0, 180);
        const dedupKey = `${page.finalUrl}|${normLabel}|${priceDisplay}`;
        if (seen.has(dedupKey)) continue;
        seen.add(dedupKey);

        mentions.push({
          itemLabel: clean(itemCandidate).slice(0, 80),
          normalizedLabel: normLabel,
          priceDisplay,
          numericMin: numMin,
          numericMax: numMax,
          currency,
          quote,
          sourceUrl: page.finalUrl,
        });
      }
    }
  }

  return mentions;
}

const COMMERCIAL_HINT_RE =
  /\b(menu|carte|tarifs?|pricing|price|shop|boutique|produits?|products?|catalogue|catalog|chambres?|rooms?|suites?|soins?|hammam|spa|massage|plats?|entrees|desserts|commander|order|r[ée]server|book)\b/i;

const PLACEHOLDER_CHECKS: readonly { re: RegExp; label: string; labelFr: string }[] = [
  {
    re: /\blorem\s+ipsum\b|\bconsectetur\s+adipiscing\b|\bdolor\s+sit\s+amet\b/i,
    label: "Lorem ipsum placeholder text",
    labelFr: "Texte factice « Lorem ipsum » encore en ligne",
  },
  {
    re: /\b(coming\s+soon|under\s+construction|site\s+en\s+construction|bient[ôo]t\s+disponible)\b/i,
    label: "Coming soon / under construction notice",
    labelFr: "Mention « bientôt disponible / en construction » visible",
  },
  {
    re: /\b(sample\s+text|insert\s+text\s+here|your\s+logo\s+here|\[your\s+[^\]]+\]|your\s+company\s+name)\b/i,
    label: "Template placeholder text",
    labelFr: "Texte générique de modèle non remplacé",
  },
  {
    re: /\b0\s*\+?\s*(?:clients?|projets?|projects?|avis|reviews?|commandes?|orders?|ann[ée]es?|years?|chambres?|produits?|products?)\b/i,
    label: "Zero counter / empty statistic",
    labelFr: "Compteur à zéro affiché publiquement (« 0 »)",
  },
];

const UNAMBIGUOUS_TYPOS: readonly { re: RegExp; word: string; correction: string }[] = [
  { re: /\bacceuil\b/i, word: "acceuil", correction: "accueil" },
  { re: /\bprofessionel(le)?s?\b/i, word: "professionel", correction: "professionnel" },
  { re: /\bconatct(er|s)?\b/i, word: "conatct", correction: "contact" },
  { re: /\bbi[eè]nevenue\b/i, word: "bienevenue", correction: "bienvenue" },
  { re: /\bdisponnible(s)?\b/i, word: "disponnible", correction: "disponible" },
  { re: /\bsatisfation\b/i, word: "satisfation", correction: "satisfaction" },
  { re: /\bmarocainne(s)?\b/i, word: "marocainne", correction: "marocaine" },
  { re: /\brestuarant(s)?\b/i, word: "restuarant", correction: "restaurant" },
  { re: /\brecieved\b/i, word: "recieved", correction: "received" },
  { re: /\bseperate(d|ly)?\b/i, word: "seperate", correction: "separate" },
  { re: /\boccured\b/i, word: "occured", correction: "occurred" },
  { re: /\bcalender\b/i, word: "calender", correction: "calendar" },
  { re: /\breservaton\b/i, word: "reservaton", correction: "reservation" },
  { re: /\bwellcome\b/i, word: "wellcome", correction: "welcome" },
];

const MOROCCAN_CITIES = [
  "Casablanca",
  "Marrakech",
  "Rabat",
  "Tanger",
  "Tangier",
  "Agadir",
  "Fès",
  "Fez",
  "Meknès",
  "Essaouira",
  "Oujda",
  "Tétouan",
  "Kénitra",
  "Chefchaouen",
] as const;

const EN_TEMPLATE_FRAGMENTS_RE =
  /\b(read\s+more|add\s+to\s+cart|leave\s+a\s+reply|all\s+rights\s+reserved|view\s+cart|out\s+of\s+stock|posted\s+on|search\s+results)\b/i;

const FR_TEMPLATE_FRAGMENTS_RE =
  /\b(lire\s+la\s+suite|ajouter\s+au\s+panier|laisser\s+un\s+commentaire|tous\s+droits\s+r[ée]serv[ée]s|voir\s+le\s+panier|rupture\s+de\s+stock)\b/i;

export function analyzeSiteContent(
  pages: CrawledPage[],
  options?: { currentYear?: number },
): ContentCollectorResult {
  const evidence: CollectedEvidence[] = [];
  const currentYear = options?.currentYear ?? new Date().getFullYear();
  const okPages = pages.filter((p) => p.statusCode === 200 && !p.isSoft404);

  // 1. Duplicate sections (intra-page exact/near-duplicate sections, or same-heading duplicates)
  let duplicateSectionsCount = 0;
  const seenDuplicateKeys = new Set<string>();

  for (const page of okPages) {
    const mainSections = page.sections.filter(
      (s) => s.location !== "header" && s.location !== "footer" && s.text.length >= 60,
    );

    for (let i = 0; i < mainSections.length; i++) {
      for (let j = i + 1; j < mainSections.length; j++) {
        const a = mainSections[i];
        const b = mainSections[j];

        const stripHeading = (s: { heading: string; text: string }) =>
          s.heading && s.text.startsWith(s.heading)
            ? clean(s.text.slice(s.heading.length))
            : s.text;

        const bodyA = stripHeading(a);
        const bodyB = stripHeading(b);
        const normA = normalizeForMatch(bodyA);
        const normB = normalizeForMatch(bodyB);
        if (normA.length < 55 || normB.length < 55) continue;

        const headingA = normalizeForMatch(a.heading);
        const headingB = normalizeForMatch(b.heading);
        const sameMeaningfulHeading =
          headingA.length >= 4 &&
          headingA === headingB &&
          !/^(section|item|card|more)$/i.test(headingA);

        const sim =
          normA === normB ? 1 : jaccard(tokenize(bodyA), tokenize(bodyB));

        // Also detect identical long sentence/description blocks (e.g., repeated menu description or Contact block inside mixed sections)
        const sentencesA = bodyA
          .split(/(?<=[.!?|\n•])\s+/)
          .map((s) => clean(s))
          .filter((s) => s.length >= 55 && tokenize(s).length >= 6);
        const sentencesBSet = new Set(
          bodyB
            .split(/(?<=[.!?|\n•])\s+/)
            .map((s) => normalizeForMatch(s))
            .filter((s) => s.length >= 50),
        );
        const sharedSentence = sentencesA.find((s) =>
          sentencesBSet.has(normalizeForMatch(s)),
        );

        if (sim >= 0.78 || (sameMeaningfulHeading && sim >= 0.45) || Boolean(sharedSentence)) {
          const dupKey = `${page.finalUrl}|${headingA || normA.slice(0, 40)}`;
          if (seenDuplicateKeys.has(dupKey)) continue;
          seenDuplicateKeys.add(dupKey);
          duplicateSectionsCount++;

          const quote1 = a.text.slice(0, 120);
          const quote2 = b.text.slice(0, 120);
          const secLabel = a.heading || b.heading || "Content block";

          evidence.push({
            id: `ev-content-dup-section-${duplicateSectionsCount}`,
            group: "content",
            category: "conversion",
            subCategory: "duplicate-content",
            status: "Confirmed",
            sourceUrl: page.finalUrl,
            pageTitle: page.title,
            observedText: `Duplicated section "${secLabel}" on ${page.finalUrl} (${Math.round(sim * 100)}% similarity). Location 1: "${quote1}" | Location 2: "${quote2}"`,
            method: "deterministic",
            severity: "high",
            confidence: "high",
            commercialImpact:
              "Repeated sections confuse visitors and make the page look unfinished or duplicated from a template.",
            suggestedFix:
              "Remove the redundant duplicate block and keep one clear, well-placed section.",
            requiresHumanConfirmation: false,
            titleEn: `Duplicated "${secLabel}" section on page`,
            titleFr: `Section « ${secLabel} » dupliquée sur la même page`,
            evidenceSummaryFr: `Bloc similaire (${Math.round(sim * 100)} %) détecté deux fois sur ${page.finalUrl} : « ${quote1} » et « ${quote2} ».`,
            impactFr:
              "Une section répétée deux fois donne une impression de page inachevée et brouille la lecture.",
            recommendedFixFr:
              "Supprimer le bloc en double pour ne conserver qu'une seule section claire.",
            isQuickFix: true,
            rootProblemKey: `dup-section-${dupKey}`,
          });
        }
      }
    }
  }

  // 2. Price extraction, price contradictions, and missing prices on commercial pages
  const allPrices = okPages.flatMap(extractPricesFromPage);
  const seenPriceContradictions = new Set<string>();

  for (let i = 0; i < allPrices.length; i++) {
    for (let j = i + 1; j < allPrices.length; j++) {
      const a = allPrices[i];
      const b = allPrices[j];
      if (a.currency !== b.currency) continue;
      if (a.numericMin === b.numericMin && a.numericMax === b.numericMax) continue;

      const labelSim =
        a.normalizedLabel === b.normalizedLabel
          ? 1
          : jaccard(a.normalizedLabel.split(" "), b.normalizedLabel.split(" "));
      if (labelSim < 0.72) continue;

      const key = [a.normalizedLabel, a.priceDisplay, b.priceDisplay].sort().join("|");
      if (seenPriceContradictions.has(key)) continue;
      seenPriceContradictions.add(key);

      evidence.push({
        id: `ev-content-price-contradiction-${seenPriceContradictions.size}`,
        group: "content",
        category: "conversion",
        subCategory: "price-contradiction",
        status: "Confirmed",
        sourceUrl: a.sourceUrl,
        observedText: `Contradictory prices for "${a.itemLabel}": Quote 1 (${a.sourceUrl}): "${a.quote}" vs Quote 2 (${b.sourceUrl}): "${b.quote}".`,
        method: "deterministic",
        severity: "critical",
        confidence: "high",
        commercialImpact:
          "Conflicting prices for the same item erode trust and cause hesitation before ordering or booking.",
        suggestedFix:
          "Verify the actual price and unify both mentions to display consistent pricing everywhere.",
        requiresHumanConfirmation: false,
        titleEn: `Contradictory prices for "${a.itemLabel}" (${a.priceDisplay} vs ${b.priceDisplay})`,
        titleFr: `Prix contradictoires pour « ${a.itemLabel} » (${a.priceDisplay} vs ${b.priceDisplay})`,
        evidenceSummaryFr: `Deux tarifs différents observés pour « ${a.itemLabel} » : « ${a.quote} » (${a.sourceUrl}) et « ${b.quote} » (${b.sourceUrl}).`,
        impactFr:
          "Des prix incohérents créent un doute immédiat chez le prospect avant l'achat ou la réservation.",
        recommendedFixFr:
          "Harmoniser le tarif sur les deux emplacements après vérification du prix réel.",
        isQuickFix: true,
        rootProblemKey: `price-contradiction-${a.normalizedLabel}`,
      });
    }
  }

  // Commercial site missing prices vs partial pricing
  const commercialPages = okPages.filter((p) =>
    COMMERCIAL_HINT_RE.test(`${p.finalUrl} ${p.title} ${p.h1s.join(" ")} ${p.bodyText.slice(0, 1200)}`),
  );
  if (commercialPages.length > 0 && allPrices.length === 0) {
    const samplePage = commercialPages[0];
    const sampleItems = samplePage.h2s.slice(0, 3).join(", ") || samplePage.h1s[0] || samplePage.title;
    evidence.push({
      id: "ev-content-no-visible-prices",
      group: "content",
      category: "conversion",
      subCategory: "missing-prices",
      status: "Candidate",
      sourceUrl: samplePage.finalUrl,
      pageTitle: samplePage.title,
      observedText: `No visible prices (currency amounts) found in extracted text across ${commercialPages.length} commercial page(s) (e.g. ${samplePage.finalUrl}; headings observed: "${sampleItems}"). Prices may be omitted or inside an external booking/product widget.`,
      method: "deterministic",
      severity: "medium",
      confidence: "medium",
      commercialImpact:
        "Visitors evaluating offers on commercial pages without visible pricing may leave before inquiring.",
      suggestedFix:
        "Confirm whether starting prices or full pricing should be displayed directly on key offer pages.",
      requiresHumanConfirmation: true,
      titleEn: "No visible prices found on crawled commercial pages",
      titleFr: "Aucun tarif visible dans le texte des pages commerciales analysées",
      evidenceSummaryFr: `Aucun montant chiffré détecté sur ${commercialPages.length} page(s) commerciale(s) (ex. ${samplePage.finalUrl}, titres : « ${sampleItems} »).`,
      impactFr:
        "Sans repère de prix ou tarif de départ visible, certains prospects hésitent à demander un devis ou réserver.",
      recommendedFixFr:
        "Vérifier si les tarifs manquent réellement ou s'ils se trouvent dans un moteur externe, puis afficher au moins un repère de prix si pertinent.",
      isQuickFix: true,
    });
  } else if (allPrices.length > 0) {
    // Check if a commercial page has headings/items with prices AND comparable sections/cards without prices
    for (const page of commercialPages) {
      const cardSections = page.sections.filter(
        (s) => s.location === "main" && s.text.length >= 40 && s.text.length <= 700,
      );
      if (cardSections.length >= 3) {
        const priced = cardSections.filter((s) => PRICE_REGEX.test(s.text));
        const unpriced = cardSections.filter(
          (s) => !PRICE_REGEX.test(s.text) && COMMERCIAL_HINT_RE.test(`${s.heading} ${s.text}`),
        );
        if (priced.length >= 1 && unpriced.length >= 1) {
          evidence.push({
            id: `ev-content-partial-prices-${evidence.length}`,
            group: "content",
            category: "conversion",
            subCategory: "missing-prices",
            status: "Candidate",
            sourceUrl: page.finalUrl,
            pageTitle: page.title,
            observedText: `Prices shown in "${priced[0].heading || priced[0].text.slice(0, 60)}" ("${priced[0].text.slice(0, 90)}") while comparable section "${unpriced[0].heading || unpriced[0].text.slice(0, 60)}" has no price ("${unpriced[0].text.slice(0, 90)}").`,
            method: "deterministic",
            severity: "medium",
            confidence: "medium",
            commercialImpact:
              "Inconsistent price visibility across comparable items forces extra questions before purchase.",
            suggestedFix: "Add pricing (or a clear 'from X' indicator) to unpriced comparable offers.",
            requiresHumanConfirmation: true,
            titleEn: "Prices shown on some items but missing on comparable sections",
            titleFr: "Tarifs affichés sur certains éléments mais absents sur des sections comparables",
            evidenceSummaryFr: `Prix présent sur « ${priced[0].heading || priced[0].text.slice(0, 50)} » mais absent sur « ${unpriced[0].heading || unpriced[0].text.slice(0, 50)} ».`,
            impactFr: "Le visiteur ne dispose pas des mêmes repères de prix pour comparer les offres.",
            recommendedFixFr: "Compléter les prix manquants sur les fiches comparables.",
            isQuickFix: true,
          });
          break;
        }
      }
    }
  }

  // 3. Zero counters, lorem ipsum, coming soon, template placeholders
  const seenPlaceholders = new Set<string>();
  for (const page of okPages) {
    for (const check of PLACEHOLDER_CHECKS) {
      const m = page.bodyText.match(check.re);
      if (m && !seenPlaceholders.has(check.label)) {
        seenPlaceholders.add(check.label);
        const idx = m.index ?? 0;
        const snippet = page.bodyText.slice(Math.max(0, idx - 35), idx + m[0].length + 45).trim();
        evidence.push({
          id: `ev-content-placeholder-${seenPlaceholders.size}`,
          group: "content",
          category: "conversion",
          subCategory: "placeholder-content",
          status: "Confirmed",
          sourceUrl: page.finalUrl,
          pageTitle: page.title,
          observedText: `${check.label} on ${page.finalUrl}: "${snippet}".`,
          method: "deterministic",
          severity: "high",
          confidence: "high",
          commercialImpact:
            "Template placeholder text or '0' counters make the business look unfinished or inactive.",
          suggestedFix: "Replace placeholder text or zero counters with real verified copy.",
          requiresHumanConfirmation: false,
          titleEn: check.label,
          titleFr: check.labelFr,
          evidenceSummaryFr: `Texte relevé sur ${page.finalUrl} : « ${snippet} ».`,
          impactFr: "Ce type de mention donne l'impression d'un site inachevé ou sans activité.",
          recommendedFixFr: "Remplacer cette mention par un contenu réel ou supprimer le compteur.",
          isQuickFix: true,
        });
      }
    }
  }

  // 4. Outdated offers/events (explicitly excluding copyright footers!)
  for (const page of okPages) {
    const mainWithoutCopyright = page.bodyText
      .replace(/(?:©|copyright|tous\s+droits\s+r[ée]serv[ée]s|all\s+rights\s+reserved)[^.!\n]{0,80}/gi, " ")
      .slice(0, 15_000);
    const outdatedMatch = mainWithoutCopyright.match(
      /\b(?:offre|promo(?:tion)?|menu|carte|tarifs?|[ée]dition|ramadan|valable|event|evenement|summer|[ée]t[ée])\s+(?:de\s+|pour\s+|en\s+)?(201\d|202[0-4])\b/i,
    );
    if (outdatedMatch) {
      const year = Number(outdatedMatch[1]);
      if (year < currentYear - 1) {
        const idx = outdatedMatch.index ?? 0;
        const quote = mainWithoutCopyright.slice(Math.max(0, idx - 30), idx + 65).trim();
        evidence.push({
          id: `ev-content-outdated-${year}`,
          group: "content",
          category: "conversion",
          subCategory: "outdated-content",
          status: "Candidate",
          sourceUrl: page.finalUrl,
          pageTitle: page.title,
          observedText: `Potentially outdated offer/menu year (${year}) outside copyright footer on ${page.finalUrl}: "${quote}".`,
          method: "deterministic",
          severity: "medium",
          confidence: "medium",
          commercialImpact: "Old promo/event dates make visitors wonder if prices or offers are still valid.",
          suggestedFix: `Update the offer/menu date to ${currentYear} or remove expired promotions.`,
          requiresHumanConfirmation: true,
          titleEn: `Potentially outdated offer or menu year (${year})`,
          titleFr: `Mention potentiellement datée (${year}) dans une offre ou carte`,
          evidenceSummaryFr: `Extrait observé hors pied de page sur ${page.finalUrl} : « ${quote} ».`,
          impactFr: "Une date ancienne sur une offre ou carte laisse douter de l'actualité des informations.",
          recommendedFixFr: `Mettre à jour la date de l'offre ou du menu vers ${currentYear}.`,
          isQuickFix: true,
        });
        break;
      }
    }
  }

  // 5. Wrong/conflicting city references (when not multi-branch/delivery)
  const home = okPages[0];
  if (home) {
    const titleCities = MOROCCAN_CITIES.filter((c) =>
      new RegExp(`\\b${c}\\b`, "i").test(`${home.title} ${home.h1s.join(" ")}`),
    );
    const footerContactText = okPages
      .flatMap((p) => [
        ...p.sections.filter((s) => s.location === "footer").map((s) => s.text),
        ...p.sections
          .filter((s) => /contact|adresse|address|localisation/i.test(s.heading))
          .map((s) => s.text),
      ])
      .join(" ");
    const addressCities = MOROCCAN_CITIES.filter((c) =>
      new RegExp(`\\b${c}\\b`, "i").test(footerContactText),
    );

    const hasDeliveryOrMultiCityContext =
      /\b(livraison|delivery|partout\s+au\s+maroc|across\s+morocco|branches|agences|excursions|circuits)\b/i.test(
        home.bodyText,
      );

    if (
      titleCities.length === 1 &&
      addressCities.length === 1 &&
      titleCities[0].toLowerCase() !== addressCities[0].toLowerCase() &&
      !hasDeliveryOrMultiCityContext
    ) {
      evidence.push({
        id: "ev-content-city-mismatch",
        group: "content",
        category: "conversion",
        subCategory: "location-mismatch",
        status: "Candidate",
        sourceUrl: home.finalUrl,
        pageTitle: home.title,
        observedText: `Title/H1 references "${titleCities[0]}" while footer/contact references "${addressCities[0]}" on ${home.finalUrl}.`,
        method: "deterministic",
        severity: "high",
        confidence: "medium",
        commercialImpact: "Conflicting city names confuse local visitors about where the business actually operates.",
        suggestedFix: "Align the city name across page titles, hero copy, and contact address.",
        requiresHumanConfirmation: true,
        titleEn: `Conflicting city references (${titleCities[0]} vs ${addressCities[0]})`,
        titleFr: `Villes incohérentes entre le titre (${titleCities[0]}) et l'adresse (${addressCities[0]})`,
        evidenceSummaryFr: `Le titre mentionne ${titleCities[0]} alors que le bloc contact/pied de page indique ${addressCities[0]}.`,
        impactFr: "Les visiteurs locaux peuvent hésiter sur la ville réelle d'implantation.",
        recommendedFixFr: "Vérifier et unifier le nom de la ville sur l'ensemble du site.",
        isQuickFix: true,
      });
    }
  }

  // 6. Language mismatch (<html lang> vs actual copy, or untranslated template fragments)
  for (const page of okPages.slice(0, 4)) {
    const sample = page.bodyText.slice(0, 2500);
    const frHits = (sample.match(/\b(avec|pour|notre|votre|les|des|une|dans|sur|nous|vous|accueil|contactez)\b/gi) ?? []).length;
    const enHits = (sample.match(/\b(with|for|our|your|the|and|this|from|welcome|about|services|contact)\b/gi) ?? []).length;
    const arHits = (sample.match(/[\u0600-\u06FF]{2,}/g) ?? []).length;

    const declaredLang = page.lang.toLowerCase().slice(0, 2);
    const dominant =
      arHits >= 12 ? "ar" : frHits > enHits + 5 ? "fr" : enHits > frHits + 5 ? "en" : "";

    if (declaredLang && dominant && declaredLang !== dominant) {
      evidence.push({
        id: `ev-content-lang-attr-mismatch-${page.depth}`,
        group: "content",
        category: "technical",
        subCategory: "language-mismatch",
        status: "Warning",
        sourceUrl: page.finalUrl,
        pageTitle: page.title,
        observedText: `HTML lang="${page.lang}" on ${page.finalUrl} does not match detected dominant page language (${dominant}).`,
        method: "deterministic",
        severity: "low",
        confidence: "high",
        commercialImpact: "Wrong HTML lang attributes affect browser auto-translate prompts and SEO indexing.",
        suggestedFix: `Set <html lang="${dominant}"> on this page.`,
        requiresHumanConfirmation: true,
        titleEn: `HTML lang="${page.lang}" mismatches page language (${dominant})`,
        titleFr: `Attribut HTML lang="${page.lang}" différent de la langue affichée (${dominant})`,
        evidenceSummaryFr: `La balise HTML déclare « ${page.lang} » alors que le contenu dominant est en « ${dominant} » sur ${page.finalUrl}.`,
        impactFr: "Les navigateurs peuvent proposer une traduction automatique inutile et le ciblage SEO est moins précis.",
        recommendedFixFr: `Corriger l'attribut lang="${dominant}" sur la page concernée.`,
        isQuickFix: true,
      });
      break;
    }

    if (dominant === "fr" && EN_TEMPLATE_FRAGMENTS_RE.test(sample)) {
      const m = sample.match(EN_TEMPLATE_FRAGMENTS_RE)!;
      evidence.push({
        id: "ev-content-mixed-template-lang",
        group: "content",
        category: "conversion",
        subCategory: "language-mismatch",
        status: "Candidate",
        sourceUrl: page.finalUrl,
        pageTitle: page.title,
        observedText: `Untranslated English UI phrase "${m[0]}" found inside predominantly French page ${page.finalUrl}.`,
        method: "deterministic",
        severity: "medium",
        confidence: "high",
        commercialImpact: "Leftover English template labels inside a French page reduce polish and trust.",
        suggestedFix: `Translate "${m[0]}" into French.`,
        requiresHumanConfirmation: true,
        titleEn: `Untranslated English UI text ("${m[0]}") in French page`,
        titleFr: `Texte d'interface non traduit (« ${m[0]} ») dans une page en français`,
        evidenceSummaryFr: `Mention anglaise « ${m[0]} » détectée sur la page francophone ${page.finalUrl}.`,
        impactFr: "Des libellés de modèle non traduits donnent un aspect moins soigné.",
        recommendedFixFr: `Traduire « ${m[0]} » en français.`,
        isQuickFix: true,
      });
      break;
    }
    if (dominant === "en" && FR_TEMPLATE_FRAGMENTS_RE.test(sample)) {
      const m = sample.match(FR_TEMPLATE_FRAGMENTS_RE)!;
      evidence.push({
        id: "ev-content-mixed-template-lang",
        group: "content",
        category: "conversion",
        subCategory: "language-mismatch",
        status: "Candidate",
        sourceUrl: page.finalUrl,
        pageTitle: page.title,
        observedText: `Untranslated French UI phrase "${m[0]}" found inside predominantly English page ${page.finalUrl}.`,
        method: "deterministic",
        severity: "medium",
        confidence: "high",
        commercialImpact: "Mixed template language reduces polish.",
        suggestedFix: `Translate "${m[0]}" into English.`,
        requiresHumanConfirmation: true,
        titleEn: `Untranslated French UI text ("${m[0]}") in English page`,
        titleFr: `Texte français (« ${m[0]} ») laissé dans une page en anglais`,
        evidenceSummaryFr: `Mention « ${m[0]} » détectée dans la page anglophone ${page.finalUrl}.`,
        impactFr: "Le mélange de langues dans les boutons nuit à la cohérence perçue.",
        recommendedFixFr: `Traduire « ${m[0]} » dans la langue principale de la page.`,
        isQuickFix: true,
      });
      break;
    }
  }

  // 7. Inconsistent emails / phones across crawled pages
  const emailsMap = new Map<string, { raw: string; sourceUrl: string }>();
  const phonesMap = new Map<string, { raw: string; sourceUrl: string }>();
  for (const page of okPages) {
    for (const link of page.links) {
      if (link.scheme === "mailto") {
        const addr = link.href.replace(/^mailto:/i, "").split("?")[0].trim().toLowerCase();
        if (addr && !emailsMap.has(addr)) {
          emailsMap.set(addr, { raw: addr, sourceUrl: page.finalUrl });
        }
      }
      if (link.scheme === "tel") {
        const digits = link.href.replace(/\D/g, "");
        if (digits.length >= 8) {
          const tail = digits.slice(-9);
          if (!phonesMap.has(tail)) {
            phonesMap.set(tail, { raw: link.href, sourceUrl: page.finalUrl });
          }
        }
      }
    }
  }
  if (emailsMap.size >= 2) {
    const list = [...emailsMap.values()];
    evidence.push({
      id: "ev-content-multiple-emails",
      group: "content",
      category: "conversion",
      subCategory: "contact-inconsistency",
      status: "Candidate",
      sourceUrl: list[0].sourceUrl,
      observedText: `Multiple distinct contact emails found across crawled pages: ${list[0].raw} (${list[0].sourceUrl}) vs ${list[1].raw} (${list[1].sourceUrl}). Confirm if intentional (e.g. departments) or outdated.`,
      method: "deterministic",
      severity: "medium",
      confidence: "medium",
      commercialImpact: "Two different contact emails may confuse prospects or send inquiries to an unmonitored inbox.",
      suggestedFix: "Standardize on one primary contact email across all pages.",
      requiresHumanConfirmation: true,
      titleEn: `Multiple contact emails across site (${list[0].raw} vs ${list[1].raw})`,
      titleFr: `Deux adresses e-mail différentes observées (${list[0].raw} et ${list[1].raw})`,
      evidenceSummaryFr: `Adresses distinctes relevées : ${list[0].raw} (${list[0].sourceUrl}) et ${list[1].raw} (${list[1].sourceUrl}).`,
      impactFr: "Les visiteurs risquent d'écrire à une boîte secondaire ou ancienne.",
      recommendedFixFr: "Vérifier quelle adresse est active et uniformiser les liens de contact.",
      isQuickFix: true,
    });
  }

  // 8. Unambiguous spelling errors (always Candidate requiring human confirmation!)
  let typoCount = 0;
  for (const page of okPages) {
    if (typoCount >= 3) break;
    for (const typo of UNAMBIGUOUS_TYPOS) {
      const m = page.bodyText.match(typo.re);
      if (m) {
        typoCount++;
        const idx = m.index ?? 0;
        const quote = page.bodyText.slice(Math.max(0, idx - 30), idx + m[0].length + 30).trim();
        evidence.push({
          id: `ev-content-typo-${typo.word}-${typoCount}`,
          group: "content",
          category: "conversion",
          subCategory: "spelling",
          status: "Candidate",
          sourceUrl: page.finalUrl,
          pageTitle: page.title,
          observedText: `Possible typo "${m[0]}" (expected "${typo.correction}") on ${page.finalUrl}: "...${quote}..."`.replace(/\.\.\./g, ""),
          method: "deterministic",
          severity: "low",
          confidence: "high",
          commercialImpact: "Visible spelling mistakes on commercial pages subtly lower perceived professionalism.",
          suggestedFix: `Correct "${m[0]}" to "${typo.correction}".`,
          requiresHumanConfirmation: true,
          titleEn: `Visible spelling error ("${m[0]}" -> "${typo.correction}")`,
          titleFr: `Faute d'orthographe visible (« ${m[0]} » au lieu de « ${typo.correction} »)`,
          evidenceSummaryFr: `Terme « ${m[0]} » relevé sur ${page.finalUrl} dans l'extrait « ${quote} ».`,
          impactFr: "Les fautes visibles sur la page d'accueil dégradent l'image de sérieux.",
          recommendedFixFr: `Corriger « ${m[0]} » en « ${typo.correction} ».`,
          isQuickFix: true,
        });
        break;
      }
    }
  }

  // 9. Unbacked "online booking" claim & nav-category vs displayed products mismatch
  if (home) {
    const claimsOnlineBooking =
      /\b(r[ée]servation\s+en\s+ligne|online\s+booking|book\s+online|r[ée]servez\s+en\s+ligne\s+imm[ée]diatement)\b/i.test(
        home.bodyText,
      );
    const hasOnlineBookingLink = okPages.some(
      (p) =>
        p.forms.length > 0 ||
        p.links.some((l) =>
          /calendly|cal\.com|tidycal|booking\.com|thefork|lafourchette|resy|opentable|\/book|\/booking|\/reserv|checkout/i.test(
            l.resolvedUrl,
          ),
        ),
    );
    if (claimsOnlineBooking && !hasOnlineBookingLink) {
      const m = home.bodyText.match(
        /\b(r[ée]servation\s+en\s+ligne|online\s+booking|book\s+online|r[ée]servez\s+en\s+ligne\s+imm[ée]diatement)\b/i,
      )!;
      const idx = m.index ?? 0;
      const quote = home.bodyText.slice(Math.max(0, idx - 25), idx + 70).trim();
      evidence.push({
        id: "ev-content-unbacked-online-booking",
        group: "conversion",
        category: "conversion",
        subCategory: "misleading-claim",
        status: "Candidate",
        sourceUrl: home.finalUrl,
        pageTitle: home.title,
        observedText: `Page copy mentions "${m[0]}" ("${quote}") on ${home.finalUrl}, but no working online booking widget, form, or booking URL was found across ${okPages.length} crawled page(s).`,
        method: "deterministic",
        severity: "high",
        confidence: "medium",
        commercialImpact: "Promising online booking when visitors must call or search for a form creates drop-off.",
        suggestedFix: "Either connect the promised online booking flow or clarify the actual reservation channel (phone/WhatsApp).",
        requiresHumanConfirmation: true,
        titleEn: `Copy promises "${m[0]}" without a working booking path`,
        titleFr: `Mention « ${m[0]} » sans parcours de réservation en ligne détecté`,
        evidenceSummaryFr: `Le texte indique « ${quote} » mais aucun formulaire ou lien de réservation active n'a été détecté.`,
        impactFr: "Les visiteurs qui s'attendent à réserver directement en ligne risquent d'abandonner.",
        recommendedFixFr: "Relier le bouton à un module de réservation réel ou préciser la prise de rendez-vous par téléphone/WhatsApp.",
        isQuickFix: true,
      });
    }

    // Category mismatch: category links in nav that have dead hrefs or target pages returning 404/empty
    const deadNavCategories = home.links.filter(
      (l) =>
        (l.location === "nav" || l.location === "header") &&
        l.text.length >= 3 &&
        !/^(accueil|home|contact|about|à propos|faq|blog|fr|en|ar)$/i.test(l.text) &&
        l.isDeadHref,
    );
    if (deadNavCategories.length > 0) {
      const cat = deadNavCategories[0];
      evidence.push({
        id: "ev-content-nav-category-dead",
        group: "conversion",
        category: "conversion",
        subCategory: "category-mismatch",
        status: "Confirmed",
        sourceUrl: home.finalUrl,
        pageTitle: home.title,
        observedText: `Navigation category "${cat.text}" on ${home.finalUrl} has dead href "${cat.href || "(empty)"}" with no active product/service page.`,
        linkDestination: cat.href,
        method: "deterministic",
        severity: "high",
        confidence: "high",
        commercialImpact: "Visitors clicking a catalog category in the main menu go nowhere.",
        suggestedFix: `Link "${cat.text}" to its active product/service section or remove unused categories.`,
        requiresHumanConfirmation: false,
        titleEn: `Navigation category "${cat.text}" has no working destination`,
        titleFr: `Catégorie de menu « ${cat.text} » sans page ou produits reliés`,
        evidenceSummaryFr: `Dans la navigation de ${home.finalUrl}, la catégorie « ${cat.text} » pointe vers « ${cat.href || "(vide)"} ».`,
        impactFr: "Les visiteurs qui cherchent cette catégorie ne trouvent aucun produit ou service associé.",
        recommendedFixFr: `Relier « ${cat.text} » à une page active ou afficher les produits correspondants.`,
        isQuickFix: true,
      });
    }
  }

  return {
    pricesExtractedCount: allPrices.length,
    duplicateSectionsCount,
    evidence,
  };
}
