import { load } from "cheerio";
import type { Severity } from "@/components/audit/types";
import { safeFetch } from "./safeFetch";

export type FactStatus = "pass" | "warning" | "fail";

export type Fact = {
  id: "https" | "title" | "description" | "h1" | "viewport" | "alt";
  label: string;
  status: FactStatus;
  ok: boolean; // true only when status !== "fail"
  severityIfFailed: Severity;
  evidence: string;
};

export type LinkSnippet = {
  text: string;
  href: string;
  kind?:
    | "whatsapp"
    | "phone"
    | "email"
    | "booking"
    | "checkout"
    | "contact"
    | "action"
    | "broken";
  isDead?: boolean;
};

export type ConversionPathsSummary = {
  hasWhatsApp: boolean;
  hasPhone: boolean;
  hasEmail: boolean;
  hasBooking: boolean;
  hasCheckout: boolean;
  hasContactPage: boolean;
  hasForm: boolean;
  hasContactOrPurchasePath: boolean;
};

export type CollectedPage = {
  url: string;
  domain: string;
  inferredCompanyName: string;
  inferredCompanyConfidence: "high" | "low";
  facts: Fact[];
  observed: {
    title: string;
    ogSiteName: string;
    description: string;
    viewport: string;
    lang: string;
    h1s: string[];
    h2s: string[];
    primaryCtas: LinkSnippet[];
    navLinks: LinkSnippet[];
    brokenCtas: LinkSnippet[];
    whatsappLinks: LinkSnippet[];
    phoneLinks: LinkSnippet[];
    emailLinks: LinkSnippet[];
    bookingLinks: LinkSnippet[];
    checkoutLinks: LinkSnippet[];
    contactLinks: LinkSnippet[];
    conversionPaths: ConversionPathsSummary;
    formCount: number;
    totalImages: number;
    missingAltCount: number;
  };
  text: string;
  fullText: string;
};

function cleanText(raw: string | undefined): string {
  return (raw ?? "").replace(/\s+/g, " ").trim();
}

const GENERIC_SITE_NAMES =
  /^(home|accueil|welcome|bienvenue|index|untitled|website|site web|page d'accueil|main)$/i;

function inferCompanyFromPage(
  domain: string,
  ogSiteName: string,
  title: string,
): { name: string; confidence: "high" | "low" } {
  const domainStem =
    domain
      .split(".")[0]
      ?.toLowerCase()
      .replace(/[^a-z0-9]/g, "") ?? "";

  if (
    ogSiteName &&
    !GENERIC_SITE_NAMES.test(ogSiteName) &&
    ogSiteName.length <= 60
  ) {
    return { name: ogSiteName, confidence: "high" };
  }

  if (title) {
    const segments = title
      .split(/\s*[|—–:\-]\s+/)
      .map((s) => s.trim())
      .filter(
        (s) =>
          s.length >= 2 && s.length <= 50 && !GENERIC_SITE_NAMES.test(s),
      );

    for (const seg of segments) {
      const segNorm = seg.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (domainStem.length >= 3 && segNorm.includes(domainStem)) {
        return { name: seg, confidence: "high" };
      }
    }
  }

  return { name: "", confidence: "low" };
}

const SKIP_LINK_TEXT_RE =
  /^(skip\s+to\s+(main\s+)?content|skip\s+navigation|skip\s+to\s+main|jump\s+to\s+(main\s+)?content|aller\s+au\s+contenu|passer\s+au\s+contenu|acc[eé]der\s+au\s+contenu|انتقل\s+إلى\s+المحتوى|تخطي\s+إلى\s+المحتوى|التجاوز\s+إلى\s+المحتوى)$/i;

const SKIP_LINK_HREF_RE = /^#(content|main|main-content|primary|skip|top-content)$/i;

const CONVERSION_VERB_RE =
  /\b(start|get started|try|book|schedule|call|chat|whatsapp|message|contact|quote|order|buy|shop|checkout|add to (cart|discord)|invite|launch|install|sign up|register|join|demo|request|audit|subscribe|commander|acheter|démarrer|essayer|réserver|appeler|contacter|devis|panier|انضم|ابدأ|تواصل|اطلب|احجز|اشتر)\b/i;

const NAV_UTILITY_LABEL_RE =
  /^(home|accueil|about|about us|à propos|services|products|produits|features|fonctionnalités|pricing|tarifs|blog|articles|news|faq|help|aide|privacy|privacy policy|confidentialité|terms|mentions légales|cookies|login|sign in|connexion|en|fr|ar|english|français|العربية|menu|close|الرئيسية|من نحن|المنتجات|خدماتنا|المدونة|الأسئلة الشائعة|كيف نعمل)$/i;

const MENU_TOGGLE_RE =
  /^(menu|open menu|close menu|toggle navigation|toggle menu|close|previous|next|ouvrir le menu|fermer)$/i;

const SOCIAL_HOST_RE =
  /(^|\.)(facebook\.com|instagram\.com|twitter\.com|x\.com|linkedin\.com|youtube\.com|tiktok\.com|pinterest\.com|threads\.net)$/i;

function isSkipLink(
  label: string,
  href: string,
  className: string,
): boolean {
  if (SKIP_LINK_TEXT_RE.test(label)) return true;
  if (/skip[-_ ]?(to[-_ ]?)?(content|main|nav)/i.test(className)) return true;
  if (SKIP_LINK_HREF_RE.test(href) && /skip|sr-only|screen-reader|visually-hidden/i.test(className)) {
    return true;
  }
  if (SKIP_LINK_HREF_RE.test(href) && /skip|contenu|المحتوى/i.test(label)) {
    return true;
  }
  return false;
}

function normalizeHrefForKey(href: string, baseUrl: URL): string {
  if (!href) return "";
  if (href.startsWith("#") || href.startsWith("tel:") || href.startsWith("mailto:") || href.startsWith("javascript:")) {
    return href.toLowerCase();
  }
  try {
    const resolved = new URL(href, baseUrl);
    if (resolved.origin === baseUrl.origin) {
      const path = resolved.pathname.replace(/\/+$/, "") || "/";
      return `${path}${resolved.search}${resolved.hash}`.toLowerCase();
    }
    return resolved.href.replace(/\/+$/, "").toLowerCase();
  } catch {
    return href.toLowerCase();
  }
}

function pushUniqueLink(
  list: LinkSnippet[],
  seen: Set<string>,
  item: LinkSnippet,
  baseUrl: URL,
  limit: number,
) {
  if (list.length >= limit) return;
  const key = `${item.text.toLowerCase()}|${normalizeHrefForKey(item.href, baseUrl)}`;
  if (seen.has(key)) return;
  seen.add(key);
  list.push(item);
}

export function extractFromHtml(url: URL, rawHtml: string): CollectedPage {
  const html = rawHtml.slice(0, 1_000_000);
  const $ = load(html);

  const title = cleanText($("title").first().text());
  const ogSiteName = cleanText(
    $('meta[property="og:site_name"]').attr("content"),
  );
  const description = cleanText($('meta[name="description"]').attr("content"));
  const viewport = cleanText($('meta[name="viewport"]').attr("content"));
  const lang = cleanText($("html").attr("lang"));

  const h1s = $("h1")
    .map((_, el) => cleanText($(el).text()))
    .get()
    .filter(Boolean)
    .slice(0, 5);

  const h2s = $("h2")
    .map((_, el) => cleanText($(el).text()))
    .get()
    .filter(Boolean)
    .slice(0, 8);

  const formCount = $("form").length;
  const totalImages = $("img").length;
  const missingAltCount = $("img:not([alt])").length;

  const whatsappLinks: LinkSnippet[] = [];
  const phoneLinks: LinkSnippet[] = [];
  const emailLinks: LinkSnippet[] = [];
  const bookingLinks: LinkSnippet[] = [];
  const checkoutLinks: LinkSnippet[] = [];
  const contactLinks: LinkSnippet[] = [];
  const primaryCtas: LinkSnippet[] = [];
  const navLinks: LinkSnippet[] = [];
  const brokenCtas: LinkSnippet[] = [];

  const seenWhatsapp = new Set<string>();
  const seenPhone = new Set<string>();
  const seenEmail = new Set<string>();
  const seenBooking = new Set<string>();
  const seenCheckout = new Set<string>();
  const seenContact = new Set<string>();
  const seenPrimary = new Set<string>();
  const seenNav = new Set<string>();
  const seenBroken = new Set<string>();

  $('a, button, input[type="submit"], input[type="button"]').each((_, el) => {
    const node = $(el);
    const isInput = node.is("input");
    const isButton = node.is("button") || isInput;
    const href = cleanText(node.attr("href"));
    const className = cleanText(node.attr("class"));
    const ariaLabel = cleanText(node.attr("aria-label"));
    const titleAttr = cleanText(node.attr("title"));
    const imgAlt = cleanText(node.find("img[alt]").first().attr("alt"));

    let label = isInput
      ? cleanText(node.attr("value")) || ariaLabel || titleAttr
      : cleanText(node.text()) || ariaLabel || titleAttr || imgAlt;

    const isWhatsApp = /wa\.me|whatsapp\.com/i.test(href);
    const isPhone = /^tel:/i.test(href);
    const isEmail = /^mailto:/i.test(href);

    if (!label) {
      if (isWhatsApp) label = "WhatsApp";
      else if (isPhone) label = href.replace(/^tel:/i, "") || "Phone";
      else if (isEmail) label = href.replace(/^mailto:/i, "") || "Email";
      else return;
    }

    if (isSkipLink(label, href, className)) return;

    if (
      isButton &&
      (MENU_TOGGLE_RE.test(label) ||
        /\b(navbar-toggler|menu-toggle|hamburger)\b/i.test(className) ||
        node.attr("aria-expanded") !== undefined) &&
      !CONVERSION_VERB_RE.test(label)
    ) {
      return;
    }

    let hostname = "";
    try {
      if (href && !href.startsWith("#") && !href.startsWith("tel:") && !href.startsWith("mailto:") && !href.startsWith("javascript:")) {
        hostname = new URL(href, url).hostname;
      }
    } catch {
      hostname = "";
    }

    const isSocialProfile = !!hostname && SOCIAL_HOST_RE.test(hostname);
    const isBooking =
      /(calendly\.com|cal\.com|tidycal\.com|acuityscheduling\.com|youcanbook\.me|\/book\b|\/booking\b|\/appointment|\/rdv\b|\/rendez-vous|\/schedule\b|\/demo\b)/i.test(
        href,
      ) || /\b(book a call|book now|schedule|prendre rendez-vous|réserver un appel)\b/i.test(label);
    const isCheckout =
      /(\/checkout|\/cart|\/panier|\/order|stripe\.com|gumroad\.com|lemonsqueezy\.com|shopify\.com\/cart)/i.test(
        href,
      ) ||
      /^(buy now|order now|checkout|add to cart|commander|acheter|panier|اشتر الآن|اطلب الآن)$/i.test(
        label,
      );
    const isContactPage =
      /(\/contact|#contact|contact-us|contactez|\/devis|\/quote|\/inquiry|get-in-touch)/i.test(
        href,
      ) ||
      /^(contact|contact us|get in touch|request a quote|contactez-nous|devis|تواصل معنا|اتصل بنا)$/i.test(
        label,
      );

    const isDeadHref =
      !isButton &&
      (href === "" || href === "#" || /^javascript:/i.test(href)) &&
      !node.attr("onclick");

    const inNav = node.closest("nav").length > 0;
    const inHeader = node.closest("header").length > 0;
    const inFooter = node.closest("footer").length > 0;
    const hasCtaStyle =
      isButton ||
      node.attr("role") === "button" ||
      /\b(btn|button|cta|primary|action|pill-cta)\b/i.test(className) ||
      (/\bbg-\S+/.test(className) && /\bpx-\S+/.test(className));
    const hasConversionVerb = CONVERSION_VERB_RE.test(label);
    const isDirectChannel =
      isWhatsApp || isPhone || isEmail || isBooking || isCheckout || isContactPage;

    const snippetBase: LinkSnippet = {
      text: label.slice(0, 120),
      href: (href || (isButton ? "#form-or-action" : "")).slice(0, 200),
      isDead: isDeadHref || undefined,
    };

    if (isWhatsApp) {
      const item = { ...snippetBase, kind: "whatsapp" as const };
      pushUniqueLink(whatsappLinks, seenWhatsapp, item, url, 10);
    }
    if (isPhone) {
      const item = { ...snippetBase, kind: "phone" as const };
      pushUniqueLink(phoneLinks, seenPhone, item, url, 10);
    }
    if (isEmail) {
      const item = { ...snippetBase, kind: "email" as const };
      pushUniqueLink(emailLinks, seenEmail, item, url, 10);
    }
    if (isBooking) {
      const item = { ...snippetBase, kind: "booking" as const };
      pushUniqueLink(bookingLinks, seenBooking, item, url, 10);
    }
    if (isCheckout) {
      const item = { ...snippetBase, kind: "checkout" as const };
      pushUniqueLink(checkoutLinks, seenCheckout, item, url, 10);
    }
    if (isContactPage || isWhatsApp || isPhone || isEmail) {
      const kind = isWhatsApp
        ? "whatsapp"
        : isPhone
          ? "phone"
          : isEmail
            ? "email"
            : "contact";
      pushUniqueLink(contactLinks, seenContact, { ...snippetBase, kind }, url, 12);
    }

    const isExplicitConversionCta =
      isDirectChannel ||
      (isButton && !inNav) ||
      (!inFooter &&
        !isSocialProfile &&
        !NAV_UTILITY_LABEL_RE.test(label) &&
        ((!inNav && !inHeader && (hasCtaStyle || hasConversionVerb)) ||
          ((inNav || inHeader) && (hasCtaStyle || hasConversionVerb))));

    if (isExplicitConversionCta) {
      const kind: LinkSnippet["kind"] = isDeadHref
        ? "broken"
        : isWhatsApp
          ? "whatsapp"
          : isPhone
            ? "phone"
            : isEmail
              ? "email"
              : isBooking
                ? "booking"
                : isCheckout
                  ? "checkout"
                  : isContactPage
                    ? "contact"
                    : "action";
      const item = { ...snippetBase, kind };
      pushUniqueLink(primaryCtas, seenPrimary, item, url, 15);
      if (isDeadHref) {
        pushUniqueLink(brokenCtas, seenBroken, item, url, 10);
      }
      return;
    }

    if (inNav || inHeader || inFooter || NAV_UTILITY_LABEL_RE.test(label)) {
      pushUniqueLink(navLinks, seenNav, snippetBase, url, 25);
    }
  });

  $("script, style, noscript").remove();
  const fullText = cleanText($("body").text()).slice(0, 25_000);
  const text = fullText.slice(0, 5000);

  const titleStatus: FactStatus =
    title.length === 0
      ? "fail"
      : title.length < 15 || title.length > 65
        ? "warning"
        : "pass";

  const descriptionStatus: FactStatus =
    description.length === 0
      ? "fail"
      : description.length < 40 || description.length > 165
        ? "warning"
        : "pass";

  const h1Status: FactStatus =
    h1s.length === 0
      ? "fail"
      : h1s.length > 1 || h1s[0].length < 5
        ? "warning"
        : "pass";

  const viewportHasWidth = /width\s*=\s*device-width/i.test(viewport);
  const viewportBlocksZoom =
    /user-scalable\s*=\s*no|maximum-scale\s*=\s*1(\.0)?(\D|$)/i.test(viewport);
  const viewportStatus: FactStatus =
    viewport.length === 0
      ? "fail"
      : !viewportHasWidth || viewportBlocksZoom
        ? "warning"
        : "pass";

  const altStatus: FactStatus =
    totalImages === 0 || missingAltCount === 0
      ? "pass"
      : missingAltCount >= 3
        ? "fail"
        : "warning";

  const facts: Fact[] = [
    {
      id: "https",
      label: "HTTPS encryption",
      status: url.protocol === "https:" ? "pass" : "fail",
      ok: url.protocol === "https:",
      severityIfFailed: "critical",
      evidence:
        url.protocol === "https:"
          ? `HTTPS active on ${url.href}`
          : `Final URL uses insecure HTTP: ${url.href}`,
    },
    {
      id: "title",
      label: "Page <title>",
      status: titleStatus,
      ok: titleStatus !== "fail",
      severityIfFailed: "high",
      evidence:
        titleStatus === "pass"
          ? `<title>: "${title}" (${title.length} chars)`
          : titleStatus === "warning"
            ? `<title>: "${title}" (${title.length} chars — ${
                title.length < 15 ? "very short; aim for 15–65 chars" : "long; may truncate in search results"
              })`
            : "No <title> element found in HTML",
    },
    {
      id: "description",
      label: "Meta description",
      status: descriptionStatus,
      ok: descriptionStatus !== "fail",
      severityIfFailed: "medium",
      evidence:
        descriptionStatus === "pass"
          ? `<meta name="description">: "${description}" (${description.length} chars)`
          : descriptionStatus === "warning"
            ? `<meta name="description">: "${description}" (${description.length} chars — ${
                description.length < 40 ? "very short; aim for 40–160 chars" : "long; may truncate in search snippets"
              })`
            : "No <meta name='description'> found in HTML",
    },
    {
      id: "h1",
      label: "Primary H1 heading",
      status: h1Status,
      ok: h1Status !== "fail",
      severityIfFailed: "high",
      evidence:
        h1s.length === 0
          ? "No <h1> element found in HTML"
          : h1s.length > 1
            ? `${h1s.length} <h1> elements found (expected 1 primary H1); first: "${h1s[0]}"`
            : h1s[0].length < 5
              ? `<h1> is very short (${h1s[0].length} chars): "${h1s[0]}"`
              : `<h1>: "${h1s[0]}"`,
    },
    {
      id: "viewport",
      label: "Mobile viewport meta",
      status: viewportStatus,
      ok: viewportStatus !== "fail",
      severityIfFailed: "high",
      evidence:
        viewportStatus === "pass"
          ? `<meta name="viewport">: "${viewport}"`
          : viewportStatus === "warning"
            ? `<meta name="viewport">: "${viewport}" (${
                !viewportHasWidth
                  ? "missing width=device-width"
                  : "restricts mobile pinch-zoom"
              })`
            : "No <meta name='viewport'> found in HTML",
    },
    {
      id: "alt",
      label: "Image alt attributes",
      status: altStatus,
      ok: altStatus !== "fail",
      severityIfFailed: missingAltCount >= 5 ? "medium" : "low",
      evidence:
        totalImages === 0
          ? "0 <img> elements found in HTML"
          : `${missingAltCount} of ${totalImages} <img> element(s) missing an alt attribute`,
    },
  ];

  const conversionPaths: ConversionPathsSummary = {
    hasWhatsApp: whatsappLinks.length > 0,
    hasPhone: phoneLinks.length > 0,
    hasEmail: emailLinks.length > 0,
    hasBooking: bookingLinks.length > 0,
    hasCheckout: checkoutLinks.length > 0,
    hasContactPage: contactLinks.length > 0,
    hasForm: formCount > 0,
    hasContactOrPurchasePath:
      whatsappLinks.length > 0 ||
      phoneLinks.length > 0 ||
      emailLinks.length > 0 ||
      bookingLinks.length > 0 ||
      checkoutLinks.length > 0 ||
      contactLinks.length > 0 ||
      formCount > 0,
  };

  const domain = url.hostname.replace(/^www\./, "");
  const inferred = inferCompanyFromPage(domain, ogSiteName, title);

  return {
    url: url.href,
    domain,
    inferredCompanyName: inferred.name,
    inferredCompanyConfidence: inferred.confidence,
    facts,
    observed: {
      title,
      ogSiteName,
      description,
      viewport,
      lang,
      h1s,
      h2s,
      primaryCtas,
      navLinks,
      brokenCtas,
      whatsappLinks,
      phoneLinks,
      emailLinks,
      bookingLinks,
      checkoutLinks,
      contactLinks,
      conversionPaths,
      formCount,
      totalImages,
      missingAltCount,
    },
    text,
    fullText,
  };
}

export async function collect(input: string): Promise<CollectedPage> {
  const { res, url } = await safeFetch(input);
  if (!res.ok) throw new Error(`The website answered with status ${res.status}`);
  const html = await res.text();
  return extractFromHtml(url, html);
}
