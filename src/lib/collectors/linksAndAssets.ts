import type { CollectedEvidence } from "@/components/audit/types";
import { safeFetch } from "../safeFetch";
import { CONVERSION_INTENT_RE, type CrawledPage, type ExtractedLink } from "./crawler";

export const LINK_ASSET_LIMITS = {
  maxLinkChecks: 35,
  maxImageChecks: 30,
  timeoutMs: 6500,
  concurrency: 4,
} as const;

export type ProbeStatus = {
  url: string;
  statusCode: number | null;
  finalUrl?: string;
  contentType?: string;
  timedOut?: boolean;
  error?: string;
};

export type LinksAndAssetsResult = {
  checkedLinksCount: number;
  checkedImagesCount: number;
  brokenLinksCount: number;
  brokenImagesCount: number;
  evidence: CollectedEvidence[];
};

const NON_HTTP_NOISE_RE = /^(?:tel:|mailto:|sms:|#|$)/i;
const PLACEHOLDER_DIGITS_RE = /^(?:0+|123456\d*|999999\d*)$/;

async function probeRemoteUrl(
  targetUrl: string,
  cache: Map<string, ProbeStatus>,
  deps?: {
    fetchImpl?: typeof fetch;
    dnsCache?: Map<string, boolean>;
    skipSsrfCheck?: boolean;
  },
): Promise<ProbeStatus> {
  const cached = cache.get(targetUrl);
  if (cached) return cached;

  const tryFetch = async (method: "HEAD" | "GET"): Promise<ProbeStatus> => {
    try {
      const res = await safeFetch(targetUrl, {
        method,
        timeoutMs: LINK_ASSET_LIMITS.timeoutMs,
        maxRedirects: 5,
        readBody: false,
        retriesOnTimeout: 1,
        dnsCache: deps?.dnsCache,
        fetchImpl: deps?.fetchImpl,
        skipSsrfCheck: deps?.skipSsrfCheck,
      });
      try {
        await res.res.body?.cancel();
      } catch {
        // ignore
      }
      return {
        url: targetUrl,
        statusCode: res.res.status,
        finalUrl: res.url.href,
        contentType: res.res.headers.get("content-type") ?? "",
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        url: targetUrl,
        statusCode: null,
        timedOut: /timeout|aborted|ETIMEDOUT/i.test(msg),
        error: msg,
      };
    }
  };

  let result = await tryFetch("HEAD");
  if (
    result.statusCode === 405 ||
    result.statusCode === 501 ||
    result.statusCode === 400 ||
    result.statusCode === 403 ||
    result.statusCode === null
  ) {
    const getResult = await tryFetch("GET");
    if (getResult.statusCode !== null) {
      result = getResult;
    }
  }

  cache.set(targetUrl, result);
  return result;
}

async function runPool<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let idx = 0;
  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    async () => {
      while (idx < items.length) {
        const current = idx++;
        results[current] = await worker(items[current]);
      }
    },
  );
  await Promise.all(workers);
  return results;
}

function validateWhatsAppHref(href: string): {
  valid: boolean;
  reason?: string;
  digits?: string;
} {
  try {
    const u = new URL(href);
    const host = u.hostname.toLowerCase();
    let digits = "";
    if (host.includes("wa.me")) {
      digits = u.pathname.replace(/\D/g, "");
    } else if (host.includes("whatsapp.com")) {
      digits = (u.searchParams.get("phone") ?? "").replace(/\D/g, "");
      if (!digits && !u.pathname.includes("/send")) {
        // Group invite or catalog link like chat.whatsapp.com/...
        if (host.startsWith("chat.whatsapp.com") && u.pathname.length > 4) {
          return { valid: true };
        }
      }
    }
    if (!digits) {
      return { valid: false, reason: "missing phone number in WhatsApp URL" };
    }
    if (digits.length < 8 || digits.length > 15) {
      return {
        valid: false,
        digits,
        reason: `invalid phone digit length (${digits.length} digits: "${digits}")`,
      };
    }
    if (PLACEHOLDER_DIGITS_RE.test(digits)) {
      return {
        valid: false,
        digits,
        reason: `placeholder WhatsApp number ("${digits}")`,
      };
    }
    return { valid: true, digits };
  } catch {
    return { valid: false, reason: "malformed WhatsApp URL" };
  }
}

function extractPhoneDigits(text: string): string {
  return text.replace(/\D/g, "");
}

function normalizeTelMatch(a: string, b: string): boolean {
  const da = extractPhoneDigits(a);
  const db = extractPhoneDigits(b);
  if (da.length < 7 || db.length < 7) return true;
  return da.slice(-8) === db.slice(-8);
}

export async function checkLinksImagesButtonsForms(
  pages: CrawledPage[],
  deps?: {
    fetchImpl?: typeof fetch;
    dnsCache?: Map<string, boolean>;
    skipSsrfCheck?: boolean;
  },
): Promise<LinksAndAssetsResult> {
  const evidence: CollectedEvidence[] = [];
  const cache = new Map<string, ProbeStatus>();

  // Pre-seed cache with already-crawled pages!
  for (const p of pages) {
    if (p.statusCode !== null) {
      const status: ProbeStatus = {
        url: p.requestedUrl,
        statusCode: p.statusCode,
        finalUrl: p.finalUrl,
        contentType: p.contentType,
      };
      cache.set(p.requestedUrl, status);
      cache.set(p.finalUrl, status);
    }
  }

  // 1. Static link, WhatsApp, tel, mailto, button, and form checks across all crawled pages
  const seenDeadCtas = new Set<string>();
  const seenWaIssues = new Set<string>();
  const seenContactMismatches = new Set<string>();

  type RemoteLinkCandidate = {
    sourceUrl: string;
    pageTitle: string;
    link: ExtractedLink;
    priority: number;
  };
  const remoteLinkCandidates: RemoteLinkCandidate[] = [];
  const queuedLinkUrls = new Set<string>();

  for (const page of pages) {
    if (page.statusCode !== 200) continue;

    for (const link of page.links) {
      // Dead hrefs (#, empty, javascript:void(0)) on conversion CTAs or main links
      if (link.isDeadHref && (link.isConversionIntent || link.location === "main")) {
        const key = `${page.finalUrl}|${link.text}|${link.href}`;
        if (!seenDeadCtas.has(key)) {
          seenDeadCtas.add(key);
          evidence.push({
            id: `ev-link-dead-href-${seenDeadCtas.size}`,
            group: link.isConversionIntent ? "conversion" : "pages-links",
            category: link.isConversionIntent ? "conversion" : "technical",
            subCategory: "dead-cta-href",
            status: "Confirmed",
            sourceUrl: page.finalUrl,
            pageTitle: page.title,
            observedText: `Link "${link.text || "(unlabeled)"}" on ${page.finalUrl} has dead href "${link.href || "(empty)"}" (${link.location}).`,
            linkDestination: link.href,
            method: "deterministic",
            severity: link.isConversionIntent ? "high" : "medium",
            confidence: "high",
            commercialImpact:
              "Visitors clicking this link or CTA stay on the same screen with no action triggered.",
            suggestedFix:
              "Update the href to a working destination URL (booking, contact, product, or WhatsApp link).",
            requiresHumanConfirmation: false,
            titleEn: `Dead ${link.isConversionIntent ? "conversion " : ""}link ("${link.text || link.href}")`,
            titleFr: `Lien ou bouton sans destination active (« ${link.text || "sans libellé"} »)`,
            evidenceSummaryFr: `Sur ${page.finalUrl}, le lien « ${link.text || "(sans libellé)"} » pointe vers « ${link.href || "(vide)"} ».`,
            impactFr:
              "Un visiteur qui clique dessus ne déclenche aucune action vers la prise de contact ou l'offre.",
            recommendedFixFr:
              "Relier ce bouton ou lien à sa page ou son canal de destination réel.",
            isQuickFix: true,
            rootProblemKey: `dead-href-${link.text.toLowerCase()}`,
          });
        }
        continue;
      }

      // WhatsApp href validation
      if (link.scheme === "whatsapp") {
        const waCheck = validateWhatsAppHref(link.resolvedUrl || link.href);
        if (!waCheck.valid) {
          const key = `${page.finalUrl}|${link.href}`;
          if (!seenWaIssues.has(key)) {
            seenWaIssues.add(key);
            evidence.push({
              id: `ev-link-wa-invalid-${seenWaIssues.size}`,
              group: "conversion",
              category: "conversion",
              subCategory: "dead-whatsapp",
              status: "Confirmed",
              sourceUrl: page.finalUrl,
              pageTitle: page.title,
              observedText: `WhatsApp link "${link.text}" (${link.href}) on ${page.finalUrl} failed validation: ${waCheck.reason}.`,
              linkDestination: link.href,
              method: "deterministic",
              severity: "critical",
              confidence: "high",
              commercialImpact:
                "Visitors clicking the WhatsApp CTA cannot start a chat because the phone number is missing or invalid.",
              suggestedFix:
                "Replace the WhatsApp URL with https://wa.me/<countrycode><number> using the business's active WhatsApp number.",
              requiresHumanConfirmation: false,
              titleEn: "Broken or incomplete WhatsApp link",
              titleFr: "Lien WhatsApp invalide ou sans numéro fonctionnel",
              evidenceSummaryFr: `Lien WhatsApp « ${link.text} » (${link.href}) sur ${page.finalUrl} : ${waCheck.reason}.`,
              impactFr:
                "Les clients mobiles qui veulent écrire sur WhatsApp tombent sur une erreur au lieu d'ouvrir la conversation.",
              recommendedFixFr:
                "Corriger le lien WhatsApp au format https://wa.me/212... avec le numéro actif.",
              isQuickFix: true,
              rootProblemKey: `dead-wa-${link.href}`,
            });
          }
        }
        continue;
      }

      // tel: link check
      if (link.scheme === "tel") {
        const hrefDigits = extractPhoneDigits(link.href);
        if (hrefDigits.length < 7 || PLACEHOLDER_DIGITS_RE.test(hrefDigits)) {
          evidence.push({
            id: `ev-link-tel-invalid-${evidence.length}`,
            group: "conversion",
            category: "conversion",
            subCategory: "invalid-tel",
            status: "Confirmed",
            sourceUrl: page.finalUrl,
            pageTitle: page.title,
            observedText: `Phone link "${link.href}" on ${page.finalUrl} (text: "${link.text}") has invalid or placeholder digits.`,
            linkDestination: link.href,
            method: "deterministic",
            severity: "high",
            confidence: "high",
            commercialImpact: "Mobile tap-to-call fails to dial a valid number.",
            suggestedFix: "Update tel: href with the full international phone number.",
            requiresHumanConfirmation: false,
            titleEn: "Invalid tap-to-call phone link",
            titleFr: "Lien téléphonique (tel:) invalide",
            evidenceSummaryFr: `Le lien « ${link.href} » sur ${page.finalUrl} ne contient pas un numéro exploitable.`,
            impactFr: "L'appel en un clic depuis mobile échoue.",
            recommendedFixFr: "Renseigner le numéro complet au format tel:+212...",
            isQuickFix: true,
          });
        } else if (
          extractPhoneDigits(link.text).length >= 7 &&
          !normalizeTelMatch(link.href, link.text)
        ) {
          const key = `${link.href}|${link.text}`;
          if (!seenContactMismatches.has(key)) {
            seenContactMismatches.add(key);
            evidence.push({
              id: `ev-link-tel-mismatch-${seenContactMismatches.size}`,
              group: "conversion",
              category: "conversion",
              subCategory: "contact-mismatch",
              status: "Confirmed",
              sourceUrl: page.finalUrl,
              pageTitle: page.title,
              observedText: `Phone link href (${link.href}) does not match displayed phone text ("${link.text}") on ${page.finalUrl}.`,
              linkDestination: link.href,
              method: "deterministic",
              severity: "high",
              confidence: "high",
              commercialImpact:
                "Callers tapping the number dial a different phone number than the one printed on screen.",
              suggestedFix: "Align the tel: href and visible phone number.",
              requiresHumanConfirmation: false,
              titleEn: "Phone link destination mismatches displayed number",
              titleFr: "Numéro du lien cliquable différent du numéro affiché",
              evidenceSummaryFr: `Le lien ${link.href} appelle un autre numéro que celui affiché (« ${link.text} »).`,
              impactFr: "Un prospect qui clique pour appeler risque de composer un ancien ou mauvais numéro.",
              recommendedFixFr: "Aligner le lien tel: et le numéro affiché.",
              isQuickFix: true,
              rootProblemKey: `tel-mismatch-${link.href}`,
            });
          }
        }
        continue;
      }

      // mailto: link check
      if (link.scheme === "mailto") {
        const emailAddr = link.href.replace(/^mailto:/i, "").split("?")[0].trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailAddr)) {
          evidence.push({
            id: `ev-link-mailto-invalid-${evidence.length}`,
            group: "conversion",
            category: "conversion",
            subCategory: "invalid-mailto",
            status: "Confirmed",
            sourceUrl: page.finalUrl,
            pageTitle: page.title,
            observedText: `Email link "${link.href}" on ${page.finalUrl} is not a valid email address.`,
            linkDestination: link.href,
            method: "deterministic",
            severity: "high",
            confidence: "high",
            commercialImpact: "Clicking the email CTA fails to open a valid recipient.",
            suggestedFix: "Set a valid mailto: address.",
            requiresHumanConfirmation: false,
            titleEn: "Malformed mailto: contact link",
            titleFr: "Lien e-mail (mailto:) mal formé",
            evidenceSummaryFr: `Le lien « ${link.href} » sur ${page.finalUrl} n'est pas une adresse e-mail valide.`,
            impactFr: "Le visiteur ne peut pas envoyer d'e-mail en un clic.",
            recommendedFixFr: "Corriger l'adresse dans le lien mailto:.",
            isQuickFix: true,
          });
        } else if (
          /@/.test(link.text) &&
          link.text.trim().toLowerCase() !== emailAddr.toLowerCase()
        ) {
          const key = `${emailAddr.toLowerCase()}|${link.text.toLowerCase()}`;
          if (!seenContactMismatches.has(key)) {
            seenContactMismatches.add(key);
            evidence.push({
              id: `ev-link-mailto-mismatch-${seenContactMismatches.size}`,
              group: "conversion",
              category: "conversion",
              subCategory: "contact-mismatch",
              status: "Confirmed",
              sourceUrl: page.finalUrl,
              pageTitle: page.title,
              observedText: `Email link (${emailAddr}) differs from displayed email text ("${link.text}") on ${page.finalUrl}.`,
              linkDestination: link.href,
              method: "deterministic",
              severity: "high",
              confidence: "high",
              commercialImpact:
                "Visitors clicking the email link send messages to a different address than shown.",
              suggestedFix: "Match the mailto: destination and visible email text.",
              requiresHumanConfirmation: false,
              titleEn: "Email link destination mismatches displayed address",
              titleFr: "Adresse mailto: différente de l'e-mail affiché à l'écran",
              evidenceSummaryFr: `Le lien ouvre ${emailAddr} alors que le texte affiche « ${link.text} ».`,
              impactFr: "Les messages risquent d'arriver dans une autre boîte ou une ancienne adresse.",
              recommendedFixFr: "Aligner le lien mailto: et le texte affiché.",
              isQuickFix: true,
            });
          }
        }
        continue;
      }

      // Queue remote HTTP(S) links not already crawled
      if (
        (link.scheme === "http" || link.scheme === "https") &&
        link.resolvedUrl &&
        !NON_HTTP_NOISE_RE.test(link.resolvedUrl) &&
        !cache.has(link.resolvedUrl) &&
        !queuedLinkUrls.has(link.resolvedUrl)
      ) {
        queuedLinkUrls.add(link.resolvedUrl);
        const priority =
          (link.isConversionIntent ? 50 : 0) +
          (!link.isExternal ? 30 : 10) +
          (link.location === "nav" || link.location === "main" ? 10 : 0);
        remoteLinkCandidates.push({
          sourceUrl: page.finalUrl,
          pageTitle: page.title,
          link,
          priority,
        });
      }
    }

    // Button checks (buttons outside forms with no onclick / formaction and disabled or no action hint)
    for (const btn of page.buttons) {
      if (
        !btn.insideForm &&
        !btn.hasOnClick &&
        !btn.hasFormAction &&
        btn.type === "button" &&
        btn.text &&
        CONVERSION_INTENT_RE.test(btn.text)
      ) {
        evidence.push({
          id: `ev-button-no-action-${evidence.length}`,
          group: "conversion",
          category: "conversion",
          subCategory: "button-no-action",
          status: "Candidate",
          sourceUrl: page.finalUrl,
          pageTitle: page.title,
          observedText: `Button "${btn.text}" on ${page.finalUrl} is outside a <form> and has no onclick/formaction in static HTML (requires JS/manual confirmation).`,
          method: "deterministic",
          severity: "medium",
          confidence: "low",
          commercialImpact:
            "If JavaScript fails to bind a click handler, this conversion button performs no action.",
          suggestedFix:
            "Use a real <a> link or verify interactive click behavior in a browser.",
          requiresHumanConfirmation: true,
          titleEn: `Conversion button "${btn.text}" relies on JS handler (verify action)`,
          titleFr: `Bouton « ${btn.text} » sans lien HTML direct (action à confirmer)`,
          evidenceSummaryFr: `Le bouton « ${btn.text} » sur ${page.finalUrl} n'est ni dans un formulaire ni relié par un attribut onclick.`,
          impactFr: "S'il n'est pas relié par script, le bouton reste inactif au clic.",
          recommendedFixFr: "Vérifier son action au clic ou le transformer en lien direct.",
          isQuickFix: true,
        });
      }
    }

    // Form structure checks (never submit!)
    for (const form of page.forms) {
      if (form.method === "post" && (!form.action || /^#/.test(form.action))) {
        evidence.push({
          id: `ev-form-missing-action-${evidence.length}`,
          group: "conversion",
          category: "conversion",
          subCategory: "form-structure",
          status: "Candidate",
          sourceUrl: page.finalUrl,
          pageTitle: page.title,
          observedText: `POST <form> on ${page.finalUrl} (${form.inputCount} visible fields) has empty or '#' action attribute ("${form.action || "(empty)"}"). Static structure check only (forms are never submitted).`,
          method: "deterministic",
          severity: "medium",
          confidence: "medium",
          commercialImpact:
            "If not intercepted by JavaScript, submitting this form posts back to the same page instead of a backend endpoint.",
          suggestedFix:
            "Verify the form submission endpoint or add an explicit action handler.",
          requiresHumanConfirmation: true,
          titleEn: "POST form lacks an explicit action URL (static check)",
          titleFr: "Formulaire POST sans attribut action explicite (contrôle statique)",
          evidenceSummaryFr: `Un formulaire POST sur ${page.finalUrl} (${form.inputCount} champs) a un attribut action vide ou « # ».`,
          impactFr: "Si aucun script ne prend le relais, l'envoi du formulaire risque d'échouer silencieusement.",
          recommendedFixFr: "Vérifier la destination d'envoi du formulaire ou ajouter un traitement explicite.",
          isQuickFix: true,
        });
      } else if (!form.hasSubmitButton && form.inputCount > 0) {
        evidence.push({
          id: `ev-form-no-submit-${evidence.length}`,
          group: "conversion",
          category: "conversion",
          subCategory: "form-structure",
          status: "Warning",
          sourceUrl: page.finalUrl,
          pageTitle: page.title,
          observedText: `Form on ${page.finalUrl} has ${form.inputCount} input(s) but no <button type="submit"> or <input type="submit">.`,
          method: "deterministic",
          severity: "medium",
          confidence: "medium",
          commercialImpact: "Visitors may struggle to submit the form if no submit control is present.",
          suggestedFix: "Add a visible submit button inside the form.",
          requiresHumanConfirmation: true,
          titleEn: "Form missing explicit submit button (static check)",
          titleFr: "Formulaire sans bouton d'envoi standard détecté",
          evidenceSummaryFr: `Formulaire sur ${page.finalUrl} contenant ${form.inputCount} champ(s) sans bouton submit HTML.`,
          impactFr: "L'envoi du formulaire peut être bloqué selon le navigateur.",
          recommendedFixFr: "Ajouter un bouton submit explicite dans le formulaire.",
          isQuickFix: true,
        });
      }
      if (form.missingLabelCount > 0) {
        evidence.push({
          id: `ev-form-missing-labels-${evidence.length}`,
          group: "conversion",
          category: "technical",
          subCategory: "form-labels",
          status: "Warning",
          sourceUrl: page.finalUrl,
          pageTitle: page.title,
          observedText: `${form.missingLabelCount} of ${form.inputCount} form field(s) on ${page.finalUrl} lack <label>, aria-label, or placeholder.`,
          method: "deterministic",
          severity: "low",
          confidence: "high",
          commercialImpact: "Unlabeled inputs confuse visitors and break screen-reader accessibility.",
          suggestedFix: "Add clear <label> elements to every form field.",
          requiresHumanConfirmation: true,
          titleEn: "Form inputs missing labels",
          titleFr: "Champs de formulaire sans libellé descriptif",
          evidenceSummaryFr: `${form.missingLabelCount} champ(s) sur ${form.inputCount} n'ont ni label ni placeholder sur ${page.finalUrl}.`,
          impactFr: "Les visiteurs savent moins clairement quelle information saisir.",
          recommendedFixFr: "Associer un label explicite à chaque champ.",
          isQuickFix: true,
        });
      }
    }
  }

  // 2. Remote link probing (up to maxLinkChecks)
  remoteLinkCandidates.sort((a, b) => b.priority - a.priority);
  const linksToProbe = remoteLinkCandidates.slice(0, LINK_ASSET_LIMITS.maxLinkChecks);

  const linkProbes = await runPool(
    linksToProbe,
    LINK_ASSET_LIMITS.concurrency,
    async (item) => ({
      item,
      probe: await probeRemoteUrl(item.link.resolvedUrl, cache, deps),
    }),
  );

  let brokenLinksCount = 0;
  for (const { item, probe } of linkProbes) {
    if (probe.statusCode !== null && probe.statusCode >= 200 && probe.statusCode < 400) {
      continue;
    }

    const isUncertain = probe.statusCode === 403 || probe.statusCode === 429 || Boolean(probe.timedOut);
    if (!isUncertain) brokenLinksCount++;

    const isConversion = item.link.isConversionIntent;
    evidence.push({
      id: `ev-link-broken-${evidence.length}`,
      group: isConversion ? "conversion" : "pages-links",
      category: isConversion ? "conversion" : "technical",
      subCategory: isConversion ? "broken-conversion-link" : "dead-link",
      status: isUncertain ? "Not verified" : "Confirmed",
      sourceUrl: item.sourceUrl,
      pageTitle: item.pageTitle,
      observedText: `${isConversion ? "Conversion link" : "Link"} "${item.link.text || item.link.href}" on ${item.sourceUrl} -> ${item.link.resolvedUrl} returned ${
        probe.statusCode !== null ? `HTTP ${probe.statusCode}` : probe.error ?? "network failure"
      }.`,
      linkDestination: item.link.resolvedUrl,
      statusCode: probe.statusCode,
      method: "deterministic",
      severity: isUncertain ? "low" : isConversion ? "critical" : "high",
      confidence: isUncertain ? "low" : "high",
      commercialImpact: isUncertain
        ? `Destination returned ${probe.statusCode === 403 ? "HTTP 403 (possible bot protection)" : "timeout"}; manual verification needed.`
        : isConversion
          ? "Visitors clicking this conversion/booking/contact link land on an error page."
          : "Broken links erode credibility and interrupt navigation.",
      suggestedFix: isUncertain
        ? "Open the destination link in a browser to verify access."
        : "Update the link destination to an active HTTP 200 page.",
      requiresHumanConfirmation: isUncertain,
      titleEn: isUncertain
        ? `Link "${item.link.text || item.link.resolvedUrl}" could not be verified (${probe.statusCode ?? "timeout"})`
        : `Broken ${isConversion ? "conversion " : ""}link returns ${probe.statusCode !== null ? `HTTP ${probe.statusCode}` : "error"}`,
      titleFr: isUncertain
        ? `Lien « ${item.link.text || "externe"} » non vérifié automatiquement (${probe.statusCode ?? "délai dépassé"})`
        : `Lien ${isConversion ? "de conversion " : ""}cassé (${probe.statusCode !== null ? `HTTP ${probe.statusCode}` : "erreur réseau"})`,
      evidenceSummaryFr: `Sur ${item.sourceUrl}, le lien « ${item.link.text || item.link.href} » vers ${item.link.resolvedUrl} renvoie ${
        probe.statusCode !== null ? `HTTP ${probe.statusCode}` : probe.error ?? "une erreur"
      }.`,
      impactFr: isConversion
        ? "Ce lien destiné à contacter ou réserver mène vers une erreur."
        : "Les visiteurs rencontrent une page cassée en suivant ce lien.",
      recommendedFixFr:
        "Mettre à jour l'URL cible vers une page fonctionnelle ou retirer le lien cassé.",
      isQuickFix: true,
      rootProblemKey: `broken-url-${item.link.resolvedUrl}`,
    });
  }

  // 3. Image asset checks (up to maxImageChecks)
  const seenImgSrc = new Set<string>();
  const imagesToProbe: { sourceUrl: string; pageTitle: string; src: string; alt: string | null }[] = [];

  for (const page of pages) {
    if (page.statusCode !== 200) continue;
    for (const img of page.images) {
      if (!img.resolvedSrc || !/^https?:\/\//i.test(img.resolvedSrc)) continue;
      if (seenImgSrc.has(img.resolvedSrc)) continue;
      seenImgSrc.add(img.resolvedSrc);
      imagesToProbe.push({
        sourceUrl: page.finalUrl,
        pageTitle: page.title,
        src: img.resolvedSrc,
        alt: img.alt,
      });
      if (imagesToProbe.length >= LINK_ASSET_LIMITS.maxImageChecks) break;
    }
    if (imagesToProbe.length >= LINK_ASSET_LIMITS.maxImageChecks) break;
  }

  const imageProbes = await runPool(
    imagesToProbe,
    LINK_ASSET_LIMITS.concurrency,
    async (img) => ({
      img,
      probe: await probeRemoteUrl(img.src, cache, deps),
    }),
  );

  let brokenImagesCount = 0;
  for (const { img, probe } of imageProbes) {
    const isHtmlError =
      probe.statusCode === 200 &&
      Boolean(probe.contentType) &&
      /text\/html/i.test(probe.contentType ?? "");
    const isHttpFail = probe.statusCode !== null && probe.statusCode >= 400;
    const isUncertain =
      probe.statusCode === 403 || probe.statusCode === 429 || Boolean(probe.timedOut);

    if (!isHttpFail && !isHtmlError && probe.statusCode !== null) continue;
    if (isUncertain) continue;

    brokenImagesCount++;
    evidence.push({
      id: `ev-img-broken-${brokenImagesCount}`,
      group: "pages-links",
      category: "technical",
      subCategory: "broken-image",
      status: "Confirmed",
      sourceUrl: img.sourceUrl,
      pageTitle: img.pageTitle,
      observedText: `Image ${img.src} on ${img.sourceUrl} failed to load (${
        isHtmlError
          ? `returned content-type ${probe.contentType} instead of image`
          : probe.statusCode !== null
            ? `HTTP ${probe.statusCode}`
            : probe.error ?? "network failure"
      }).`,
      linkDestination: img.src,
      statusCode: probe.statusCode,
      method: "deterministic",
      severity: "high",
      confidence: "high",
      commercialImpact:
        "Broken image placeholders make the business look unmaintained and hide products or visuals.",
      suggestedFix:
        "Re-upload the missing image asset or fix the broken image file path.",
      requiresHumanConfirmation: false,
      titleEn: "Broken image asset fails to load",
      titleFr: "Image cassée ou introuvable sur le site",
      evidenceSummaryFr: `Sur ${img.sourceUrl}, l'image ${img.src} ne charge pas (${
        probe.statusCode !== null ? `HTTP ${probe.statusCode}` : probe.error ?? "erreur"
      }).`,
      impactFr:
        "Une image cassée nuit à la confiance immédiate des visiteurs et masque les visuels produits.",
      recommendedFixFr:
        "Rétablir le fichier image manquant ou corriger le chemin de l'image dans la page.",
      isQuickFix: true,
      rootProblemKey: `broken-img-${img.src}`,
    });
  }

  if (brokenLinksCount === 0 && brokenImagesCount === 0 && (linksToProbe.length > 0 || imagesToProbe.length > 0)) {
    evidence.push({
      id: "ev-links-assets-ok",
      group: "pages-links",
      category: "technical",
      subCategory: "links-assets-summary",
      status: "Pass",
      sourceUrl: pages[0]?.finalUrl ?? "",
      observedText: `Checked ${linksToProbe.length} link(s) and ${imagesToProbe.length} image(s) across ${pages.length} crawled page(s); 0 confirmed broken links or broken images.`,
      method: "deterministic",
      severity: "low",
      confidence: "high",
      commercialImpact: "Checked navigation links and images load cleanly.",
      suggestedFix: "Keep links and media paths maintained.",
      requiresHumanConfirmation: false,
      isPositive: true,
      titleEn: "Checked links and images load cleanly",
      titleFr: "Liens et images vérifiés sans erreur de chargement",
      evidenceSummaryFr: `${linksToProbe.length} lien(s) et ${imagesToProbe.length} image(s) vérifiés sans lien ou visuel cassé.`,
      impactFr: "Les visiteurs peuvent parcourir les pages et visuels vérifiés sans interruption.",
      recommendedFixFr: "Maintenir ces liens actifs lors des mises à jour.",
    });
  }

  return {
    checkedLinksCount: linksToProbe.length,
    checkedImagesCount: imagesToProbe.length,
    brokenLinksCount,
    brokenImagesCount,
    evidence,
  };
}
