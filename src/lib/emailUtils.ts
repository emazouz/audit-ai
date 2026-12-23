import type {
  EmailContent,
  Finding,
  ProspectInfo,
  SubjectOptions,
} from "@/components/audit/types";

export const CONTACT_EMAIL = "codebyemazouz@gmail.com";
export const CONTACT_WHATSAPP_DISPLAY = "+212 621 443 301";
export const CONTACT_WHATSAPP_URL = "https://wa.me/212621443301";

export const SIGNATURE_BLOCK = [
  "Younes Mazouz",
  "Code by Emazouz",
  CONTACT_EMAIL,
  `WhatsApp : ${CONTACT_WHATSAPP_DISPLAY} — ${CONTACT_WHATSAPP_URL}`,
].join("\n");

export const ATTACHMENT_REFERENCE_REGEX =
  /pi[eè]ce\s+jointe|ci[- ]joint|(?<![.-])\bpdf\b(?![.-])|joint\s+[àa]\s+ce|document\s+joint|audit\s+joint|en\s+annexe|(?<![.-])\battached\b(?![.-])|(?<![.-])\battachment\b(?![.-])/i;

const GENERIC_SUBJECT_RE =
  /^(audit(\s+rapide)?(\s+complet)?\s+de\s+votre\s+site|votre\s+site\s+web|am[eé]liorer\s+votre\s+site)$/i;

const SPAMMY_SUBJECT_RE =
  /(!|\?{2,}|perdez\s+des\s+clients|catastrophe|urgent|garanti|100\s*%)/i;

const FORBIDDEN_TERMS_RE =
  /\b(score\s+global|note\s+globale|audit\s+complet)\b/i;

export function getCasablancaAuditDate(now: Date = new Date()): {
  iso: string;
  displayFr: string;
} {
  const iso = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Casablanca",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);

  const displayFr = new Intl.DateTimeFormat("fr-FR", {
    timeZone: "Africa/Casablanca",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(now);

  return { iso, displayFr };
}

export function slugifyFilenamePart(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
}

export function buildPdfFilename(
  companyName: string | undefined,
  domain: string,
): string {
  const companySlug = companyName ? slugifyFilenamePart(companyName) : "";
  const domainStem = domain.replace(/^www\./i, "").replace(/\.[a-z]{2,}$/i, "");
  const domainSlug = slugifyFilenamePart(domainStem) || slugifyFilenamePart(domain) || "site";
  const slug = companySlug || domainSlug;
  return `audit-${slug}.pdf`;
}

export function sanitizeTerms(text: string): string {
  return text
    .replace(/\bscore\s+global\b/gi, "score de performance mobile")
    .replace(/\bnote\s+globale\b/gi, "score de performance mobile")
    .replace(/\baudit\s+complet\b/gi, "audit ciblé");
}

function shortTextNoEllipsis(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  const sliced = clean.slice(0, maxLen);
  const lastSpace = sliced.lastIndexOf(" ");
  return (lastSpace > maxLen * 0.5 ? sliced.slice(0, lastSpace) : sliced)
    .replace(/[,;:\-–—(]+$/, "")
    .trim();
}

function isUsableAiSubject(candidate: string, hasFindings: boolean): boolean {
  const clean = candidate.replace(/^objet\s*:\s*/i, "").trim();
  if (clean.length < 14 || clean.length > 82) return false;
  if (GENERIC_SUBJECT_RE.test(clean)) return false;
  if (SPAMMY_SUBJECT_RE.test(clean)) return false;
  if (FORBIDDEN_TERMS_RE.test(clean)) return false;
  if (hasFindings && /^audit(\s+rapide)?\s+de\s+/i.test(clean) && !/[:—–\d]/.test(clean)) {
    return false;
  }
  return true;
}

function buildDeterministicSubjectForFinding(
  brand: string,
  finding: Finding,
  speedScore: number | null,
): string[] {
  const shortBrand = shortTextNoEllipsis(brand, 26);
  const key = finding.primaryEvidenceId || finding.id;

  if (key === "tech-lcp" || /lcp/i.test(finding.id)) {
    const lcp =
      finding.evidence.find((e) => /LCP/i.test(e.label))?.detail ??
      finding.evidenceSummaryFr.match(/\d+[.,]\d+\s*s/)?.[0] ??
      "";
    const out: string[] = [];
    if (speedScore !== null && lcp) {
      out.push(`${shortBrand} : ${speedScore}/100 en mobile, mais LCP à ${lcp}`);
    }
    if (lcp) {
      out.push(`${shortBrand} : affichage principal mobile mesuré à ${lcp}`);
      out.push(`${lcp} sur mobile pour charger le premier écran (${shortBrand})`);
    }
    return out.map((s) => shortTextNoEllipsis(s, 72));
  }

  if (/apex-fails|www-fails/i.test(key)) {
    const alt = key.includes("apex") ? "sans « www »" : "avec « www »";
    return [
      shortTextNoEllipsis(`${shortBrand} : l'adresse ${alt} échoue alors que l'autre répond`, 72),
      shortTextNoEllipsis(`${shortBrand} : erreur d'accès sur une variante du domaine`, 72),
    ];
  }

  if (/http-no-redirect/i.test(key)) {
    return [
      shortTextNoEllipsis(`${shortBrand} : l'accès HTTP ne redirige pas vers HTTPS`, 72),
    ];
  }

  if (/price-contra/i.test(key)) {
    const nums = finding.evidenceSummaryFr.match(/\d[\d\s–-]*\s*(?:DH|MAD|€|\$)/gi) ?? [];
    if (nums.length >= 2 && nums[0] && nums[1]) {
      return [
        shortTextNoEllipsis(`${shortBrand} : tarifs différents (${nums[0].trim()} vs ${nums[1].trim()})`, 72),
      ];
    }
    return [shortTextNoEllipsis(`${shortBrand} : deux tarifs contradictoires relevés sur le site`, 72)];
  }

  if (/dup-section/i.test(key)) {
    return [
      shortTextNoEllipsis(`${shortBrand} : ${shortTextNoEllipsis(finding.titleFr, 48)}`, 72),
    ];
  }

  if (/missing-prices/i.test(key)) {
    return [
      shortTextNoEllipsis(`${shortBrand} : tarifs absents sur une page commerciale clé`, 72),
    ];
  }

  if (/link-wa/i.test(key)) {
    return [
      shortTextNoEllipsis(`${shortBrand} : le lien WhatsApp du site ne fonctionne pas`, 72),
    ];
  }

  if (/crawl-http-/i.test(key) || /soft-404/i.test(key)) {
    return [
      shortTextNoEllipsis(`${shortBrand} : ${shortTextNoEllipsis(finding.titleFr, 48)}`, 72),
    ];
  }

  if (/visual-overflow/i.test(key)) {
    return [
      shortTextNoEllipsis(`${shortBrand} : la mise en page déborde sur l'écran mobile`, 72),
    ];
  }

  if (key === "conv-contact-path" || /no-contact-path|no-conversion/i.test(key)) {
    return [
      shortTextNoEllipsis(`${shortBrand} : aucun contact direct en page d'accueil`, 72),
      shortTextNoEllipsis(`${shortBrand} : page d'accueil sans WhatsApp, tél. ni formulaire`, 72),
      shortTextNoEllipsis(`Point de contact absent sur ${shortBrand}`, 72),
    ];
  }

  if (key === "conv-broken-cta" || /dead-href/i.test(key)) {
    const ctaText = finding.evidence[0]?.detail.match(/"([^"]+)"/)?.[1] ?? "CTA";
    return [
      shortTextNoEllipsis(`${shortBrand} : le bouton « ${ctaText} » pointe dans le vide`, 72),
      shortTextNoEllipsis(`${shortBrand} : appel à l'action sans destination active`, 72),
    ];
  }

  if (key === "tech-description" || key === "fact-description") {
    return [
      shortTextNoEllipsis(`${shortBrand} : balise meta description absente du HTML`, 72),
      shortTextNoEllipsis(`${shortBrand} : extrait Google sans description définie`, 72),
    ];
  }

  if (key === "tech-h1" || key === "fact-h1") {
    return [
      shortTextNoEllipsis(`${shortBrand} : aucun titre principal H1 en page d'accueil`, 72),
      shortTextNoEllipsis(`${shortBrand} : titre principal manquant dans le code HTML`, 72),
    ];
  }

  if (key === "tech-title" || key === "fact-title") {
    return [
      shortTextNoEllipsis(`${shortBrand} : balise <title> absente en page d'accueil`, 72),
    ];
  }

  if (key === "tech-viewport" || key === "fact-viewport") {
    return [
      shortTextNoEllipsis(`${shortBrand} : balise viewport mobile absente`, 72),
    ];
  }

  if (key === "tech-https" || key === "fact-https") {
    return [
      shortTextNoEllipsis(`${shortBrand} : connexion encore servie en HTTP non sécurisé`, 72),
    ];
  }

  if ((key === "tech-speed" || /speed/i.test(key)) && speedScore !== null) {
    return [
      shortTextNoEllipsis(`${shortBrand} : score de performance mobile à ${speedScore}/100`, 72),
      shortTextNoEllipsis(`Performance mobile mesurée à ${speedScore}/100 sur ${shortBrand}`, 72),
    ];
  }

  const evidenceBit = shortTextNoEllipsis(finding.evidence[0]?.detail ?? "", 32);
  const titleBit = shortTextNoEllipsis(finding.titleFr, 46);
  return [
    shortTextNoEllipsis(
      evidenceBit && !evidenceBit.startsWith("http")
        ? `${shortBrand} : ${titleBit} (${evidenceBit})`
        : `${shortBrand} : ${titleBit}`,
      72,
    ),
  ];
}

export function buildSubjectOptions(params: {
  brand: string;
  topFixes: Finding[];
  speedScore: number | null;
  aiPrimary?: string;
  aiAlternatives?: string[];
}): SubjectOptions {
  const { brand, topFixes, speedScore, aiPrimary, aiAlternatives } = params;
  const shortBrand = shortTextNoEllipsis(brand, 28);

  if (topFixes.length === 0) {
    return {
      primary: shortTextNoEllipsis(`${shortBrand} : vérifications techniques et parcours validés`, 72),
      alternatives: [
        shortTextNoEllipsis(`${shortBrand} : synthèse des vérifications de la page d'accueil`, 72),
        shortTextNoEllipsis(`${shortBrand} : observations ciblées sur votre page d'accueil`, 72),
      ],
    };
  }

  const pool: string[] = [];
  const pushUnique = (raw: string | undefined) => {
    if (!raw) return;
    const clean = sanitizeTerms(raw.replace(/^objet\s*:\s*/i, "").replace(/[!]+$/g, "").trim());
    if (!isUsableAiSubject(clean, true)) return;
    const norm = clean.toLowerCase();
    if (!pool.some((p) => p.toLowerCase() === norm)) {
      pool.push(shortTextNoEllipsis(clean, 72));
    }
  };

  // Deterministic finding-derived subjects first if specific metric/check, or blend with verified AI subject
  const detPrimary = buildDeterministicSubjectForFinding(brand, topFixes[0], speedScore);
  const isDeterministicPrimary = topFixes[0].id.startsWith("tech-") || topFixes[0].id === "conv-contact-path" || topFixes[0].id === "conv-broken-cta";

  if (isDeterministicPrimary) {
    detPrimary.forEach(pushUnique);
    pushUnique(aiPrimary);
  } else {
    pushUnique(aiPrimary);
    detPrimary.forEach(pushUnique);
  }

  if (topFixes[1]) {
    buildDeterministicSubjectForFinding(brand, topFixes[1], speedScore).forEach(pushUnique);
  }
  for (const alt of aiAlternatives ?? []) {
    pushUnique(alt);
  }
  // Ensure we always have 3 distinct, non-generic subjects
  for (const extra of detPrimary) {
    pushUnique(extra);
  }
  while (pool.length < 3) {
    const f = topFixes[pool.length % topFixes.length];
    const fallback = shortTextNoEllipsis(
      `${shortBrand} : ${shortTextNoEllipsis(f.titleFr, 48)}`,
      72,
    );
    if (!pool.some((p) => p.toLowerCase() === fallback.toLowerCase())) {
      pool.push(fallback);
    } else {
      pool.push(shortTextNoEllipsis(`${shortBrand} : point ciblé n°${pool.length + 1} (${shortTextNoEllipsis(f.evidenceSummaryFr, 28)})`, 72));
    }
  }

  return {
    primary: pool[0],
    alternatives: [pool[1], pool[2]],
  };
}

function normalizePositiveBody(raw: string): string {
  const cleaned = sanitizeTerms(raw.trim()).replace(/^(bonjour[^,]*,\s*)/i, "");
  return cleaned.endsWith(".") ? cleaned : `${cleaned}.`;
}

function formatProblemBlock(finding: Finding, index: number, total: number): string {
  const prefix = total === 1 ? "•" : `${index + 1}.`;
  const title = sanitizeTerms(finding.titleFr).replace(/\.$/, "");
  const evidence = sanitizeTerms(finding.evidenceSummaryFr).replace(/\.$/, "");
  const impact = sanitizeTerms(finding.impactFr).replace(/\.$/, "");
  return [
    `${prefix} ${title}`,
    `  Constat : ${evidence}.`,
    `  Impact : ${impact}.`,
  ].join("\n");
}

export function buildEmailFromFindings(params: {
  domain: string;
  prospect?: Partial<ProspectInfo>;
  subjects: SubjectOptions;
  selectedSubject?: string;
  positiveObservation: string;
  topFixes: Finding[];
  pdfPageCount?: 1 | 2;
}): EmailContent {
  const {
    domain,
    prospect,
    subjects,
    selectedSubject,
    positiveObservation,
    topFixes,
    pdfPageCount,
  } = params;

  const companyDisplay = prospect?.companyName?.trim() || domain;
  const contactName = prospect?.contactName?.trim() || "";
  const cityOrType = prospect?.cityOrBusinessType?.trim() || "";
  const greeting = contactName ? `Bonjour ${contactName},` : "Bonjour,";

  const cleanPositive = normalizePositiveBody(positiveObservation);
  const contextTag = cityOrType ? ` (${cityOrType})` : "";
  const introLine = `Je suis Younes Mazouz (Code by Emazouz), développeur web au Maroc. J'ai réalisé un audit ciblé de ${companyDisplay}${contextTag} (${domain}).`;

  const primaryFindingId = topFixes[0]?.id ?? null;
  const mentionedFindingIds = topFixes.map((f) => f.id);
  const problemCount = topFixes.length;

  function assemble(includePdf: boolean): string {
    const sections: string[] = [greeting, introLine, cleanPositive];

    if (problemCount === 0) {
      sections.push(
        "D'après les vérifications techniques et de parcours effectuées sur les éléments observés, aucun point critique ou prioritaire n'a été relevé.",
      );
      sections.push(
        "Ces observations restent gratuites et sans engagement : vous pouvez les partager en interne ou avec le prestataire de votre choix.",
      );
      sections.push(
        "Si vous souhaitez faire le point sur une prochaine évolution, voulez-vous qu'on en discute lors d'un court appel de 10 minutes ?",
      );
    } else {
      const problemIntro =
        problemCount === 1
          ? "Voici le point prioritaire que j'ai relevé :"
          : `Voici les ${problemCount} points prioritaires que j'ai relevés :`;

      const problemBlocks = topFixes.map((f, idx) =>
        formatProblemBlock(f, idx, problemCount),
      );
      sections.push([problemIntro, ...problemBlocks].join("\n\n"));

      if (includePdf) {
        const pageLabel =
          pdfPageCount === 1
            ? " (1 page, ci-joint)"
            : pdfPageCount === 2
              ? " (2 pages, ci-joint)"
              : " (ci-joint)";
        sections.push(
          `Je vous ai préparé un court audit ciblé en PDF${pageLabel}, gratuit et sans engagement.\nCe document vous appartient : vous pouvez l'utiliser librement en interne ou avec le prestataire de votre choix.`,
        );
      } else {
        sections.push(
          "Ces recommandations sont gratuites et sans engagement : vous pouvez les utiliser librement en interne ou avec le prestataire de votre choix.",
        );
      }

      sections.push(
        "Si vous souhaitez que je m'occupe des corrections, voulez-vous que je vous envoie le tarif de la Phase 1 ou qu'on fasse un court appel de 10 minutes ?",
      );
    }

    sections.push(SIGNATURE_BLOCK);
    return sanitizeTerms(sections.join("\n\n"));
  }

  return {
    subjects,
    selectedSubject: selectedSubject || subjects.primary,
    positiveObservation: cleanPositive,
    primaryFindingId,
    mentionedFindingIds,
    problemCount,
    withPdf: assemble(true),
    withoutPdf: assemble(false),
  };
}

export function stripAttachmentReferences(text: string): string {
  const paragraphs = text.split(/\n{2,}/);
  const cleaned = paragraphs
    .map((paragraph) => {
      const lines = paragraph.split("\n");
      const nextLines = lines
        .map((line) => {
          if (!ATTACHMENT_REFERENCE_REGEX.test(line)) return line;
          const sentences = line.split(/(?<=[.!?])\s+/);
          const filtered = sentences.flatMap((sentence) => {
            if (!ATTACHMENT_REFERENCE_REGEX.test(sentence)) return [sentence];
            if (/gratuit\s+et\s+sans\s+engagement/i.test(sentence)) {
              return [
                "Ces recommandations sont gratuites et sans engagement.",
              ];
            }
            return [];
          });
          return filtered.join(" ").trim();
        })
        .filter((line) => line.length > 0);
      return nextLines.join("\n").trim();
    })
    .filter((p) => p.length > 0);

  return cleaned.join("\n\n").trim();
}

export function addAttachmentReference(
  text: string,
  problemCount: number,
  pdfPageCount?: 1 | 2,
): string {
  if (problemCount === 0 || ATTACHMENT_REFERENCE_REGEX.test(text)) return text;

  const pageLabel =
    pdfPageCount === 1
      ? " (1 page, ci-joint)"
      : pdfPageCount === 2
        ? " (2 pages, ci-joint)"
        : " (ci-joint)";
  const pdfLine = `Je vous ai préparé un court audit ciblé en PDF${pageLabel}, gratuit et sans engagement.`;

  const paragraphs = text.split(/\n{2,}/);
  let replaced = false;
  const updated = paragraphs.map((p) => {
    if (
      !replaced &&
      /gratuites?\s+et\s+sans\s+engagement/i.test(p)
    ) {
      replaced = true;
      return `${pdfLine}\nCe document vous appartient : vous pouvez l'utiliser librement en interne ou avec le prestataire de votre choix.`;
    }
    return p;
  });

  if (replaced) return updated.join("\n\n");

  const sigIdx = text.indexOf("Younes Mazouz");
  if (sigIdx !== -1) {
    return `${text.slice(0, sigIdx).trim()}\n\n${pdfLine}\n\n${text.slice(sigIdx)}`;
  }
  return `${text.trim()}\n\n${pdfLine}`;
}
