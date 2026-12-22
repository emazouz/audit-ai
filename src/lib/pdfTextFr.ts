import type {
  AuditReport,
  Confidence,
  Finding,
  PositiveHighlight,
  QualitativeAssessment,
  QualitativeRating,
  Severity,
  TechnicalCheckResult,
} from "@/components/audit/types";
import { sanitizeTerms } from "./emailUtils";

export const ARABIC_CHAR_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;
export const RAW_INTERNAL_EVIDENCE_RE =
  /HTTPS active on\s+https?:\/\/|->\s*(https?:\/\/|mailto:|tel:|#|\/)|nav link\(s\) excluded|element\(s\) missing|Found in homepage HTML|<meta\s+name=|No\s+<title>\s+element|No\s+<h1>\s+element|Potential savings of|Est savings of|Flagged by Lighthouse/i;

export const TRUNCATION_ELLIPSIS_RE = /…|\.\.\./;

export const ENGLISH_PROSE_RE =
  /\b(the\s+(?:page|homepage|site|headline|main|visitor|mobile|meta|overall)|this\s+(?:page|allows|means|helps|indicates)|is\s+(?:clearly|visible|missing|measured|above|below)|are\s+(?:clearly|provided|accessible|present|missing)|was\s+measured|can\s+(?:easily|quickly|directly)|without\s+(?:technical|extra|any)|your\s+(?:homepage|visitors|website)|above\s+the\s+fold|conversion\s+pathways?|clear\s+calls?\s+to\s+action|value\s+proposition|explores?\s+products?|connect(?:ing)?\s+directly\s+via|Reduce\s+unused\s+JavaScript|Eliminate\s+render-blocking|Serve\s+images\s+in\s+next-gen|Properly\s+size\s+images)\b/i;

export const RATING_FR: Record<QualitativeRating, string> = {
  Strong: "Solide",
  "Needs improvement": "À améliorer",
  Weak: "Faible",
  "Insufficient evidence": "Preuves insuffisantes",
};

export const CONFIDENCE_FR: Record<Confidence, string> = {
  high: "élevée",
  medium: "moyenne",
  low: "faible",
};

export const SEVERITY_FR: Record<Severity, string> = {
  critical: "critique",
  high: "élevée",
  medium: "moyenne",
  low: "faible",
};

export function formatSeverityConfidenceFr(
  severity: Severity,
  confidence: Confidence,
): string {
  return `Gravité : ${SEVERITY_FR[severity]} · Confiance : ${CONFIDENCE_FR[confidence]}`;
}

export function cleanSpaces(text: string): string {
  return text.replace(/[\u00A0\u202F]/g, " ").replace(/\s+/g, " ").trim();
}

export function ensureSentencePeriod(text: string): string {
  const clean = cleanSpaces(text);
  if (!clean) return "";
  return /[.!?]$/.test(clean) ? clean : `${clean}.`;
}

/**
 * Strips accidental truncation ellipses from client-facing prose while keeping complete words.
 * Never appends "..." or "…".
 */
export function removeEllipses(text: string): string {
  return cleanSpaces(text.replace(/…|\.{3,}/g, "")).replace(/[,;:\-–—]+$/, "").trim();
}

/**
 * Keeps only complete sentences fitting within maxChars — never slices mid-sentence
 * and never adds an ellipsis. If even the first sentence exceeds maxChars, returns it intact
 * so the layout can adapt height/width rather than outputting a partial sentence.
 */
export function fitCompleteSentences(raw: string, maxChars: number): string {
  const clean = removeEllipses(sanitizeTerms(raw));
  if (!clean) return "";
  if (clean.length <= maxChars) return ensureSentencePeriod(clean);

  const sentences = clean.split(/(?<=[.!?])\s+/).filter(Boolean);
  if (sentences.length <= 1) return ensureSentencePeriod(clean);

  let result = "";
  for (const sentence of sentences) {
    const candidate = result ? `${result} ${sentence}` : sentence;
    if (candidate.length <= maxChars) {
      result = candidate;
    } else {
      break;
    }
  }
  return ensureSentencePeriod(result || sentences[0]);
}

export function isLikelyEnglishProse(text: string): boolean {
  const clean = cleanSpaces(text);
  if (!clean) return false;
  // Strip proper metric names and explicit quoted strings before checking English prose
  const withoutQuotesAndMetrics = clean
    .replace(/«[^»]*»/g, " ")
    .replace(/"[^"]*"/g, " ")
    .replace(
      /\b(Largest Contentful Paint|First Contentful Paint|Total Blocking Time|Cumulative Layout Shift|Speed Index|PageSpeed Insights|Lighthouse|WhatsApp|Code by Emazouz|LCP|FCP|TBT|CLS|HTTPS|HTTP|HTML|CSS|JS|JavaScript|Kio|KiB|CTA|H1)\b/gi,
      " ",
    );
  return ENGLISH_PROSE_RE.test(withoutQuotesAndMetrics);
}

/**
 * Translates Lighthouse diagnostic titles into a clear French diagnostic label
 * plus a short French explanation.
 */
export function translateDiagnosticFr(
  rawTitle: string,
  rawDisplayValue: string,
): { labelFr: string; explanationFr: string; savingsFr: string } {
  const t = cleanSpaces(rawTitle);
  const d = cleanSpaces(rawDisplayValue);

  const savingsMatch = d.match(/(?:est|potential)\s+savings\s+of\s+([0-9.,]+)\s*(KiB|MiB|KB|MB|ms|s)/i);
  let savingsFr = "";
  if (savingsMatch) {
    const num = savingsMatch[1].replace(",", ".");
    const unitRaw = savingsMatch[2].toLowerCase();
    const unitFr =
      unitRaw === "kib"
        ? "Kio"
        : unitRaw === "mib"
          ? "Mio"
          : unitRaw === "kb"
            ? "Ko"
            : unitRaw === "mb"
              ? "Mo"
              : unitRaw;
    savingsFr = `économie estimée : ${num} ${unitFr}`;
  } else if (/flagged by lighthouse/i.test(d)) {
    savingsFr = "signalé par Lighthouse";
  } else if (d && !/[a-z]{4,}/i.test(d)) {
    savingsFr = d;
  }

  if (/unused\s+javascript/i.test(t)) {
    return {
      labelFr: "Diagnostic Lighthouse : réduire le JavaScript inutilisé",
      explanationFr: savingsFr
        ? `Certains scripts chargés ne sont pas utilisés immédiatement (${savingsFr}), ce qui peut alourdir le rendu mobile.`
        : "Certains scripts chargés ne sont pas utilisés immédiatement au premier affichage.",
      savingsFr,
    };
  }
  if (/unused\s+css/i.test(t)) {
    return {
      labelFr: "Diagnostic Lighthouse : réduire le CSS inutilisé",
      explanationFr: savingsFr
        ? `Des règles de style non utilisées au premier écran sont chargées (${savingsFr}).`
        : "Des règles de style non utilisées au premier écran sont téléchargées au chargement.",
      savingsFr,
    };
  }
  if (/render-blocking/i.test(t)) {
    return {
      labelFr: "Diagnostic Lighthouse : ressources bloquant l'affichage",
      explanationFr: savingsFr
        ? `Des feuilles de style ou scripts retardent le premier rendu visuel (${savingsFr}).`
        : "Des feuilles de style ou scripts retardent le premier rendu visuel.",
      savingsFr,
    };
  }
  if (/server\s+response\s+time/i.test(t)) {
    return {
      labelFr: "Diagnostic Lighthouse : temps de réponse initial du serveur",
      explanationFr: savingsFr
        ? `Le serveur met davantage de temps à répondre avant l'envoi de la page (${savingsFr}).`
        : "Le temps de réponse initial du serveur rallonge le début du chargement.",
      savingsFr,
    };
  }
  if (/lazy[- ]load/i.test(t)) {
    return {
      labelFr: "Diagnostic Lighthouse : image principale chargée en différé",
      explanationFr:
        "L'image principale visible en haut de page utilise le chargement différé (lazy-loading), ce qui retarde le LCP.",
      savingsFr,
    };
  }
  if (/next-gen\s+image|modern\s+image/i.test(t)) {
    return {
      labelFr: "Diagnostic Lighthouse : formats d'images modernes",
      explanationFr: savingsFr
        ? `Convertir les images concernées vers WebP ou AVIF pourrait alléger la page (${savingsFr}).`
        : "Des images pourraient être servies dans un format moderne plus léger (WebP ou AVIF).",
      savingsFr,
    };
  }
  if (/efficient.*image|optimized\s+image/i.test(t)) {
    return {
      labelFr: "Diagnostic Lighthouse : compression des images",
      explanationFr: savingsFr
        ? `Certaines images pourraient être compressées davantage (${savingsFr}).`
        : "Certaines images pourraient être compressées davantage sans perte visible.",
      savingsFr,
    };
  }
  if (/text\s+compression/i.test(t)) {
    return {
      labelFr: "Diagnostic Lighthouse : compression des ressources texte",
      explanationFr: savingsFr
        ? `Activer la compression Brotli ou Gzip réduirait le poids transféré (${savingsFr}).`
        : "Activer la compression Brotli ou Gzip réduirait le poids des fichiers texte transférés.",
      savingsFr,
    };
  }
  if (/largest\s+contentful\s+paint\s+element/i.test(t)) {
    return {
      labelFr: "Diagnostic Lighthouse : élément principal (LCP) identifié",
      explanationFr:
        "Lighthouse a repéré le bloc le plus volumineux affiché au-dessus de la ligne de flottaison sur mobile.",
      savingsFr,
    };
  }

  return {
    labelFr: "Diagnostic Lighthouse signalé",
    explanationFr: savingsFr
      ? `Lighthouse signale une piste d'optimisation technique (${savingsFr}).`
      : "Lighthouse signale une piste d'optimisation à vérifier lors de la correction.",
    savingsFr,
  };
}

/**
 * Formats a metric value in clean French (e.g. "3.7 s" -> "3,7 s", "90 ms" -> "90 ms").
 */
export function formatMetricValueFr(raw: string): string {
  return cleanSpaces(raw).replace(/(\d+)\.(\d+)/g, "$1,$2");
}

/**
 * Returns French explanation for a Web Vital row in the performance metrics table.
 */
export function getMetricMetaFr(id: string): {
  labelFr: string;
  meaningFr: string;
  targetFr: string;
} {
  if (id === "speed" || id === "performance") {
    return {
      labelFr: "Performance mobile (Lighthouse)",
      meaningFr: "Score de performance mobile mesuré par PageSpeed Insights.",
      targetFr: "90/100 min.",
    };
  }
  if (id === "speed-lcp" || id === "lcp") {
    return {
      labelFr: "LCP (Largest Contentful Paint)",
      meaningFr: "Délai d'affichage du bloc principal visible sur mobile.",
      targetFr: "2,5 s max.",
    };
  }
  if (id === "speed-fcp" || id === "fcp") {
    return {
      labelFr: "FCP (First Contentful Paint)",
      meaningFr: "Apparition du premier élément texte ou visuel à l'écran.",
      targetFr: "1,8 s max.",
    };
  }
  if (id === "speed-tbt" || id === "tbt") {
    return {
      labelFr: "TBT (Total Blocking Time)",
      meaningFr: "Temps de blocage du navigateur pendant le chargement.",
      targetFr: "200 ms max.",
    };
  }
  if (id === "speed-cls" || id === "cls") {
    return {
      labelFr: "CLS (Cumulative Layout Shift)",
      meaningFr: "Stabilité visuelle et déplacements inattendus des blocs.",
      targetFr: "0,1 max.",
    };
  }
  if (id === "speed-speed-index" || id === "speed-index") {
    return {
      labelFr: "Speed Index",
      meaningFr: "Rapidité perçue de remplissage visuel de la page.",
      targetFr: "3,4 s max.",
    };
  }
  return {
    labelFr: "Indicateur mesuré",
    meaningFr: "Mesure technique issue de PageSpeed Insights.",
    targetFr: "—",
  };
}

/**
 * Rewrites any technical check ledger row into clean, complete, client-facing French.
 * Strips raw URLs, internal syntax, and English descriptions.
 */
export function translateTechnicalCheckFr(
  check: TechnicalCheckResult,
  options?: { allowArabic?: boolean },
): {
  labelFr: string;
  detailFr: string;
  sourceFr: string;
  statusFr: string;
} {
  const allowArabic = options?.allowArabic ?? true;
  const sourceFr =
    check.source === "measured"
      ? "Mesuré"
      : check.source === "observed"
        ? "Observé"
        : "Non mesuré";
  const statusFr =
    check.status === "pass"
      ? "Validé"
      : check.status === "warning"
        ? "À surveiller"
        : check.status === "fail"
          ? "À corriger"
          : "Non mesuré";

  const detail = cleanSpaces(check.detail);

  if (check.id === "https") {
    return {
      labelFr: "Chiffrement HTTPS",
      detailFr:
        check.status === "pass"
          ? "Connexion sécurisée active (protocole HTTPS vérifié)."
          : "La page répond en HTTP non sécurisé ; le passage en HTTPS est requis.",
      sourceFr,
      statusFr,
    };
  }

  if (check.id === "title") {
    const lenMatch = detail.match(/\((\d+)\s*chars/i);
    const len = lenMatch ? Number(lenMatch[1]) : null;
    if (check.status === "fail") {
      return {
        labelFr: "Balise titre (<title>)",
        detailFr: "Aucune balise titre n'a été détectée dans le HTML de la page d'accueil.",
        sourceFr,
        statusFr,
      };
    }
    const quoted = detail.match(/"([^"]+)"/)?.[1] ?? "";
    const safeQuoted =
      quoted && !ARABIC_CHAR_RE.test(quoted)
        ? ` « ${quoted} »`
        : quoted
          ? " (titre présent en arabe)"
          : "";
    return {
      labelFr: "Balise titre (<title>)",
      detailFr:
        check.status === "warning"
          ? `Balise titre présente${len ? ` (${len} caractères)` : ""}, longueur à ajuster idéalement entre 15 et 65 caractères.`
          : `Balise titre présente${len ? ` (${len} caractères)` : ""}${safeQuoted}.`,
      sourceFr,
      statusFr,
    };
  }

  if (check.id === "description") {
    const lenMatch = detail.match(/\((\d+)\s*chars/i);
    const len = lenMatch ? Number(lenMatch[1]) : null;
    if (check.status === "fail") {
      return {
        labelFr: "Méta-description",
        detailFr: "Aucune méta-description n'a été détectée dans le HTML de la page d'accueil.",
        sourceFr,
        statusFr,
      };
    }
    return {
      labelFr: "Méta-description",
      detailFr:
        check.status === "warning"
          ? `Méta-description présente (${len ?? "longueur"} caractères), légèrement hors de la plage recommandée de 40 à 160 caractères.`
          : `Méta-description présente et de longueur adaptée${len ? ` (${len} caractères)` : ""}.`,
      sourceFr,
      statusFr,
    };
  }

  if (check.id === "h1") {
    if (check.status === "fail") {
      return {
        labelFr: "Titre principal (H1)",
        detailFr: "Aucun titre principal H1 n'a été détecté dans le HTML de la page d'accueil.",
        sourceFr,
        statusFr,
      };
    }
    const countMatch = detail.match(/^(\d+)\s+<h1>/i);
    const count = countMatch ? Number(countMatch[1]) : 1;
    const quoted = detail.match(/"([^"]+)"/)?.[1] ?? "";
    const textPart =
      quoted && !ARABIC_CHAR_RE.test(quoted)
        ? ` : « ${quoted} »`
        : quoted && allowArabic
          ? " (libellé arabe vérifié ci-dessous)"
          : quoted
            ? " (titre principal rédigé en arabe)"
            : "";
    return {
      labelFr: "Titre principal (H1)",
      detailFr:
        check.status === "warning"
          ? count > 1
            ? `${count} balises H1 détectées ; un seul titre principal est recommandé pour la hiérarchie.`
            : "Titre principal H1 très court ; il gagnerait à préciser davantage l'offre."
          : `Un titre principal H1 unique est bien présent${textPart}.`,
      sourceFr,
      statusFr,
    };
  }

  if (check.id === "viewport") {
    if (check.status === "fail") {
      return {
        labelFr: "Adaptation mobile (viewport)",
        detailFr: "Aucune balise viewport n'est définie dans le HTML, ce qui gêne l'affichage sur téléphone.",
        sourceFr,
        statusFr,
      };
    }
    return {
      labelFr: "Adaptation mobile (viewport)",
      detailFr:
        check.status === "warning"
          ? "Balise viewport présente mais configuration mobile à ajuster (largeur ou zoom)."
          : "Balise viewport correctement configurée pour les écrans mobiles.",
      sourceFr,
      statusFr,
    };
  }

  if (check.id === "alt") {
    const missingMatch = detail.match(/(\d+)\s+of\s+(\d+)/i);
    if (/0\s+<img>/i.test(detail)) {
      return {
        labelFr: "Textes alternatifs des images",
        detailFr: "Aucune balise image HTML n'a été détectée sur la page analysée.",
        sourceFr,
        statusFr,
      };
    }
    if (missingMatch) {
      const missing = Number(missingMatch[1]);
      const total = Number(missingMatch[2]);
      return {
        labelFr: "Textes alternatifs des images",
        detailFr:
          missing === 0
            ? `Toutes les images observées (${total} sur ${total}) disposent d'un attribut alt.`
            : `${missing} image(s) sur ${total} n'ont pas d'attribut alt descriptif.`,
        sourceFr,
        statusFr,
      };
    }
    return {
      labelFr: "Textes alternatifs des images",
      detailFr:
        check.status === "pass"
          ? "Les images inspectées disposent d'un attribut alt."
          : "Certaines images manquent d'attribut alt descriptif.",
      sourceFr,
      statusFr,
    };
  }

  if (check.id.startsWith("speed")) {
    const meta = getMetricMetaFr(check.id);
    if (check.status === "not-measured") {
      return {
        labelFr: meta.labelFr,
        detailFr: "La mesure mobile PageSpeed Insights n'était pas disponible lors de ce scan.",
        sourceFr,
        statusFr,
      };
    }
    return {
      labelFr: meta.labelFr,
      detailFr: `Valeur mesurée : ${formatMetricValueFr(detail)} (seuil cible : ${meta.targetFr}).`,
      sourceFr,
      statusFr,
    };
  }

  return {
    labelFr: "Vérification technique",
    detailFr:
      check.status === "pass"
        ? "Contrôle validé lors de l'analyse HTML."
        : "Point technique observé lors de l'analyse.",
    sourceFr,
    statusFr,
  };
}

/**
 * Returns clean, complete French explanations for Clarity and Next step assessments.
 * Guarantees no English AI prose ever appears in the client-facing PDF.
 */
export function getQualitativeExplanationFr(
  kind: "clarity" | "nextStep",
  assessment: QualitativeAssessment,
  report: AuditReport,
  allowArabic: boolean,
): string {
  const explicit = removeEllipses(sanitizeTerms(assessment.explanationFr ?? ""));
  if (explicit && !isLikelyEnglishProse(explicit) && !RAW_INTERNAL_EVIDENCE_RE.test(explicit)) {
    return ensureSentencePeriod(explicit);
  }

  const raw = removeEllipses(sanitizeTerms(assessment.explanation ?? ""));
  if (
    raw &&
    !isLikelyEnglishProse(raw) &&
    !RAW_INTERNAL_EVIDENCE_RE.test(raw) &&
    !/(The|This|Clear|Primary|Visitors|Homepage|No\s+primary|Observed)/i.test(raw)
  ) {
    return ensureSentencePeriod(raw);
  }

  // Deterministic grounded French synthesis from verified evidence
  if (kind === "clarity") {
    const h1Item = assessment.evidence.find((e) => /h1/i.test(e.label));
    const hasArabicH1 = Boolean(h1Item && ARABIC_CHAR_RE.test(h1Item.detail));
    const h1Note =
      h1Item && !/No <h1>/i.test(h1Item.detail)
        ? hasArabicH1 && !allowArabic
          ? "Le titre principal H1 observé (rédigé en arabe) annonce clairement l'activité."
          : `Le titre principal observé (« ${cleanSpaces(h1Item.detail)} ») sert de repère immédiat.`
        : "";

    if (assessment.rating === "Strong") {
      return ensureSentencePeriod(
        `La proposition de valeur est compréhensible dès l'arrivée sur la page d'accueil. ${
          h1Note || "Les titres et textes observés présentent clairement l'offre."
        }`,
      );
    }
    if (assessment.rating === "Needs improvement") {
      return ensureSentencePeriod(
        `Le sujet du site est identifiable, mais le message principal gagnerait à être plus précis dès le premier écran pour expliquer clairement l'offre et son bénéfice.`,
      );
    }
    if (assessment.rating === "Weak") {
      return ensureSentencePeriod(
        `Le message principal observé dans le HTML manque de repères clairs pour comprendre immédiatement l'offre proposée.`,
      );
    }
    return "Le contenu texte visible dans le HTML initial est insuffisant pour évaluer la clarté du message avec fiabilité.";
  }

  // kind === "nextStep"
  const channelsEv = assessment.evidence.find((e) => /conversion paths/i.test(e.label))?.detail ?? "";
  const hasWa = /WhatsApp/i.test(channelsEv) || report.positives.some((p) => p.id === "pos-whatsapp");
  const hasEmail = /Email/i.test(channelsEv);
  const hasPhone = /Phone/i.test(channelsEv);
  const hasBooking = /Booking/i.test(channelsEv);
  const hasCheckout = /Checkout/i.test(channelsEv);
  const hasForm = /Form/i.test(channelsEv);

  const channelList: string[] = [];
  if (hasWa) channelList.push("WhatsApp");
  if (hasPhone) channelList.push("téléphone");
  if (hasEmail) channelList.push("e-mail");
  if (hasBooking) channelList.push("prise de rendez-vous");
  if (hasCheckout) channelList.push("paiement");
  if (hasForm) channelList.push("formulaire");

  if (assessment.rating === "Strong") {
    return ensureSentencePeriod(
      channelList.length > 0
        ? `Les visiteurs disposent d'un parcours d'action direct et identifiable via ${channelList.join(", ")}.`
        : "Des appels à l'action clairs orientent le visiteur vers l'étape suivante dès la page d'accueil.",
    );
  }
  if (assessment.rating === "Needs improvement") {
    return ensureSentencePeriod(
      channelList.length > 0
        ? `Des moyens de contact existent (${channelList.join(", ")}), mais l'action principale pourrait être mieux hiérarchisée dès le premier écran.`
        : "Des liens d'exploration sont présents, mais une action principale directe mériterait d'être mise en avant plus nettement.",
    );
  }
  if (assessment.rating === "Weak") {
    return "Aucun chemin de contact ou d'action directe évident n'apparaît dans le HTML de la page d'accueil.";
  }
  return "Le HTML initial ne contient pas assez d'éléments d'action pour évaluer la prochaine étape visiteur avec fiabilité.";
}

/**
 * Produces client-safe French evidence text for a finding — zero raw URLs, arrows, or English dumps.
 */
export function sanitizeFindingEvidenceFr(
  finding: Finding,
  options?: { allowArabic?: boolean },
): string {
  const allowArabic = options?.allowArabic ?? true;

  if (finding.id === "tech-lcp") {
    const lcpVal = formatMetricValueFr(
      finding.evidence.find((e) => /LCP/i.test(e.label))?.detail ?? "",
    );
    const scoreVal = cleanSpaces(
      finding.evidence.find((e) => /performance/i.test(e.label))?.detail ?? "",
    );
    const diagItem = finding.evidence.find(
      (e) =>
        !/LCP|performance/i.test(e.label) &&
        e.source === "measured",
    );
    const base = scoreVal
      ? `Score de performance mobile mesuré à ${scoreVal}, mais chargement de l'élément principal (LCP) mesuré à ${lcpVal}, au-dessus du seuil recommandé de 2,5 s.`
      : `Chargement de l'élément principal (LCP) mesuré à ${lcpVal} sur mobile, au-dessus du seuil recommandé de 2,5 s.`;

    if (diagItem) {
      const tr = translateDiagnosticFr(diagItem.label, diagItem.detail);
      return `${base} ${tr.labelFr}${tr.savingsFr ? ` (${tr.savingsFr})` : ""}.`;
    }
    return base;
  }

  if (finding.id === "tech-https") {
    return "Le site audité répond en HTTP sans chiffrement HTTPS actif lors de la vérification.";
  }
  if (finding.id === "tech-title") {
    return "Aucune balise <title> n'a été trouvée dans le code HTML de la page d'accueil.";
  }
  if (finding.id === "tech-description") {
    return "Aucune balise méta-description n'a été trouvée dans le code HTML de la page d'accueil.";
  }
  if (finding.id === "tech-h1") {
    return "Aucun titre principal H1 n'a été trouvé dans le code HTML de la page d'accueil.";
  }
  if (finding.id === "tech-viewport") {
    return "Aucune balise viewport mobile n'a été trouvée dans le code HTML de la page d'accueil.";
  }
  if (finding.id === "tech-alt") {
    const rawDetail = finding.evidence[0]?.detail ?? "";
    const match = rawDetail.match(/(\d+)\s+of\s+(\d+)/i);
    return match
      ? `${match[1]} image(s) sur ${match[2]} n'ont pas d'attribut alt descriptif dans le code HTML.`
      : "Plusieurs images observées n'ont pas d'attribut alt descriptif dans le code HTML.";
  }
  if (finding.id === "tech-speed") {
    const perf = finding.evidence.find((e) => /performance/i.test(e.label))?.detail ?? "";
    return `Score de performance mobile mesuré à ${cleanSpaces(perf)} via PageSpeed Insights.`;
  }
  if (finding.id === "tech-tbt") {
    const tbt = formatMetricValueFr(finding.evidence[0]?.detail ?? "");
    return `Temps de blocage mobile (TBT) mesuré à ${tbt}, au-dessus du seuil critique de 600 ms.`;
  }
  if (finding.id === "tech-cls") {
    const cls = formatMetricValueFr(finding.evidence[0]?.detail ?? "");
    return `Stabilité visuelle mobile (CLS) mesurée à ${cls}, au-dessus du seuil critique de 0,25.`;
  }
  if (finding.id === "conv-contact-path") {
    return "Aucun lien WhatsApp, téléphone, e-mail, prise de rendez-vous, paiement ou formulaire n'a été trouvé sur la page d'accueil.";
  }
  if (finding.id === "conv-broken-cta") {
    const rawLabel = finding.evidence[0]?.detail.match(/"([^"]+)"/)?.[1] ?? "";
    const safeLabel =
      rawLabel && (!ARABIC_CHAR_RE.test(rawLabel) || allowArabic)
        ? ` « ${rawLabel} »`
        : "";
    return `Un bouton d'action principal${safeLabel} pointe vers une destination vide ou inactive.`;
  }

  let summary = removeEllipses(sanitizeTerms(finding.evidenceSummaryFr));
  // Strip raw extraction patterns if present
  if (RAW_INTERNAL_EVIDENCE_RE.test(summary)) {
    const quoted = summary.match(/"([^"]+)"/)?.[1] ?? "";
    if (quoted && (!ARABIC_CHAR_RE.test(quoted) || allowArabic)) {
      summary = `Élément observé sur la page d'accueil : « ${quoted} ».`;
    } else if (ARABIC_CHAR_RE.test(summary) && !allowArabic) {
      summary = "Texte observé sur la page d'accueil (contenu rédigé en arabe).";
    } else {
      summary = "Constat vérifié directement dans le code HTML ou les mesures PageSpeed.";
    }
  } else if (ARABIC_CHAR_RE.test(summary) && !allowArabic) {
    summary = "Élément textuel observé sur la page d'accueil (contenu rédigé en arabe).";
  }

  if (isLikelyEnglishProse(summary)) {
    const quoted = summary.match(/"([^"]+)"|«([^»]+)»/);
    const q = (quoted?.[1] ?? quoted?.[2] ?? "").trim();
    if (q && (!ARABIC_CHAR_RE.test(q) || allowArabic)) {
      return `Élément observé sur la page d'accueil : « ${q} ».`;
    }
    return "Constat vérifié directement sur les éléments observés ou mesurés de la page d'accueil.";
  }

  return ensureSentencePeriod(summary);
}

/**
 * Formats a finding's recommended fix cleanly in French, translating any raw Lighthouse diagnostic labels.
 */
export function sanitizeFindingFixFr(finding: Finding): string {
  const fix = removeEllipses(sanitizeTerms(finding.recommendedFixFr));

  if (finding.id === "tech-lcp") {
    const diagItem = finding.evidence.find(
      (e) =>
        !/LCP|performance/i.test(e.label) &&
        e.source === "measured",
    );
    const lcpVal = formatMetricValueFr(
      finding.evidence.find((e) => /LCP/i.test(e.label))?.detail ?? "2,5 s",
    );
    if (diagItem) {
      const tr = translateDiagnosticFr(diagItem.label, diagItem.detail);
      return `${tr.labelFr} : ${tr.explanationFr} Vérifier ensuite l'élément principal affiché sur mobile afin de ramener le LCP de ${lcpVal} sous le seuil de 2,5 s.`;
    }
    return `Identifier l'élément le plus volumineux visible dès l'ouverture mobile dans Lighthouse et optimiser son chargement pour ramener le LCP de ${lcpVal} sous 2,5 s.`;
  }

  if (isLikelyEnglishProse(fix)) {
    return "Corriger cet élément directement sur la page d'accueil puis vérifier le résultat après mise en ligne.";
  }

  return ensureSentencePeriod(fix);
}

/**
 * Rewrites positives into clean, complete client-facing French statements
 * without raw URLs, extraction arrows, or debug strings.
 */
export function sanitizePositiveForClientFr(
  positive: PositiveHighlight,
  options?: { allowArabic?: boolean },
): { titleFr: string; detailFr: string; arabicQuote?: string } {
  const allowArabic = options?.allowArabic ?? true;

  if (positive.id === "pos-https") {
    return {
      titleFr: "Connexion sécurisée en HTTPS active",
      detailFr:
        "Le site répond déjà en HTTPS sur le domaine audité, ce qui protège les échanges et rassure les visiteurs.",
    };
  }
  if (positive.id === "pos-whatsapp") {
    const labelMatch = positive.evidence.detail.match(/"([^"]+)"/)?.[1] ?? "";
    const hasArabic = ARABIC_CHAR_RE.test(labelMatch);
    if (labelMatch && hasArabic && allowArabic) {
      return {
        titleFr: "Contact WhatsApp direct déjà accessible",
        detailFr:
          "Un bouton WhatsApp direct est déjà intégré sur la page d'accueil, ce qui permet une prise de contact rapide sans formulaire inutile.",
        arabicQuote: labelMatch,
      };
    }
    const labelNote =
      labelMatch && !hasArabic ? ` (bouton « ${labelMatch} »)` : "";
    return {
      titleFr: "Contact WhatsApp direct déjà accessible",
      detailFr: `Un lien WhatsApp direct${labelNote} est déjà intégré sur la page d'accueil, ce qui permet une prise de contact rapide sans formulaire inutile.`,
    };
  }
  if (positive.id === "pos-conversion-link") {
    return {
      titleFr: "Parcours d'action direct déjà en place",
      detailFr:
        "Un lien d'action directe (réservation ou commande) est déjà accessible dès la page d'accueil.",
    };
  }
  if (positive.id === "pos-speed") {
    const score = cleanSpaces(positive.evidence.detail);
    const cleanDetail = formatMetricValueFr(removeEllipses(sanitizeTerms(positive.detailFr)));
    const safeDetail =
      cleanDetail && !isLikelyEnglishProse(cleanDetail) && !RAW_INTERNAL_EVIDENCE_RE.test(cleanDetail)
        ? ensureSentencePeriod(cleanDetail)
        : "Les indicateurs mobiles de base répondent bien et doivent être préservés lors des ajustements.";
    return {
      titleFr: `Score de performance mobile solide (${score})`,
      detailFr: safeDetail,
    };
  }
  if (positive.id === "pos-h1") {
    const h1Text = cleanSpaces(positive.evidence.detail);
    const hasArabic = ARABIC_CHAR_RE.test(h1Text);
    if (h1Text && hasArabic && allowArabic) {
      return {
        titleFr: "Titre principal H1 clair dès l'arrivée",
        detailFr:
          "Un titre principal H1 structuré pose clairement le positionnement dès le haut de page.",
        arabicQuote: h1Text,
      };
    }
    return {
      titleFr: "Titre principal H1 clair dès l'arrivée",
      detailFr:
        h1Text && !hasArabic
          ? `Le titre principal observé (« ${h1Text} ») pose clairement le positionnement dès le haut de page.`
          : "Un titre principal H1 structuré (rédigé en arabe) pose clairement le positionnement dès le haut de page.",
    };
  }

  const titleFr = removeEllipses(sanitizeTerms(positive.titleFr));
  const detailRaw = removeEllipses(sanitizeTerms(positive.detailFr));
  const detailFr =
    detailRaw && !RAW_INTERNAL_EVIDENCE_RE.test(detailRaw) && !isLikelyEnglishProse(detailRaw)
      ? ensureSentencePeriod(detailRaw)
      : "Élément vérifié lors de l'analyse qui gagne à être conservé tel quel.";

  return { titleFr, detailFr };
}

/**
 * Formats scope cleanly in French without duplicating a raw full URL awkwardly in subtitles.
 */
export function formatScopeFr(rawScope: string, defaultScope: string): string {
  const chosen = cleanSpaces(rawScope || defaultScope);
  if (/^page d'accueil\s*\(https?:\/\/[^)]+\)$/i.test(chosen)) {
    return "Page d'accueil";
  }
  return removeEllipses(sanitizeTerms(chosen));
}
