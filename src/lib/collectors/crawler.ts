import { load } from "cheerio";
import type { CollectedEvidence } from "@/components/audit/types";
import { safeFetch } from "../safeFetch";

export const CRAWL_LIMITS = {
  maxPages: 10,
  maxDepth: 2,
  pageTimeoutMs: 10_000,
  totalBudgetMs: 32_000,
  concurrency: 3,
  maxHtmlBytes: 1_500_000,
} as const;

export type ExtractedSection = {
  heading: string;
  text: string;
  tag: string;
  location: "header" | "main" | "footer" | "body";
};

export type ExtractedLink = {
  href: string;
  resolvedUrl: string;
  text: string;
  location: "nav" | "header" | "main" | "footer";
  isExternal: boolean;
  isConversionIntent: boolean;
  isDeadHref: boolean;
  scheme: "http" | "https" | "tel" | "mailto" | "whatsapp" | "dead" | "other";
};

export type ExtractedButton = {
  text: string;
  type: string;
  hasOnClick: boolean;
  insideForm: boolean;
  disabled: boolean;
  hasFormAction: boolean;
};

export type ExtractedForm = {
  action: string;
  resolvedAction: string;
  method: string;
  inputCount: number;
  missingLabelCount: number;
  hasSubmitButton: boolean;
  snippet: string;
};

export type ExtractedImage = {
  src: string;
  resolvedSrc: string;
  alt: string | null;
  widthAttr: string;
  heightAttr: string;
  inMainContent: boolean;
};

export type CrawledPage = {
  requestedUrl: string;
  finalUrl: string;
  depth: number;
  statusCode: number | null;
  responseTimeMs: number;
  redirectLoopOrExcess: boolean;
  redirectHops: number;
  contentType: string;
  error?: string;
  timedOut?: boolean;
  title: string;
  metaDescription: string;
  viewport: string;
  h1s: string[];
  h2s: string[];
  lang: string;
  canonical: string;
  ogSiteName: string;
  sections: ExtractedSection[];
  bodyText: string;
  links: ExtractedLink[];
  buttons: ExtractedButton[];
  forms: ExtractedForm[];
  images: ExtractedImage[];
  isSoft404: boolean;
  isEmptyOrPlaceholder: boolean;
  priorityKind:
    | "home"
    | "booking"
    | "contact"
    | "prices"
    | "products"
    | "services"
    | "menu"
    | "about"
    | "other";
};

export type CrawlerResult = {
  pages: CrawledPage[];
  robotsBlockedPaths: string[];
  robotsAllowedHomepage: boolean;
  sitemapDiscoveredCount: number;
  evidence: CollectedEvidence[];
};

function clean(raw: string | undefined): string {
  return (raw ?? "").replace(/\s+/g, " ").trim();
}

const STATIC_EXT_RE =
  /\.(?:jpg|jpeg|png|gif|webp|svg|ico|pdf|zip|rar|mp4|mp3|wav|woff2?|ttf|eot|css|js|json|xml)$/i;

const EXCLUDE_PATH_RE =
  /\/(?:wp-admin|wp-login|wp-json|feed|cart\/add|checkout\/pay|logout|signout|login|register|cdn-cgi)\b/i;

export const CONVERSION_INTENT_RE =
  /(book|booking|reserv|rdv|rendez-vous|appoint|contact|quote|devis|shop|boutique|product|produit|menu|carte|price|pricing|tarif|order|commander|buy|acheter|whatsapp|wa\.me|tel:|mailto:|calendly|cal\.com|tidycal)/i;

const SOFT_404_RE =
  /\b(404|page\s+not\s+found|not\s+found|page\s+introuvable|cette\s+page\s+n['’]existe\s+pas|désolé.*introuvable|oops.*can['’]t\s+be\s+found|nothing\s+was\s+found)\b/i;

export function classifyPagePriorityKind(urlStr: string, anchorText = ""): {
  kind: CrawledPage["priorityKind"];
  score: number;
} {
  const combined = `${urlStr} ${anchorText}`.toLowerCase();
  try {
    const u = new URL(urlStr);
    if (u.pathname === "/" || u.pathname === "") {
      return { kind: "home", score: 100 };
    }
  } catch {
    // ignore
  }
  if (/book|booking|reserv|rdv|rendez-vous|appoint|table/i.test(combined)) {
    return { kind: "booking", score: 95 };
  }
  if (/contact|nous-contacter|get-in-touch|devis|quote/i.test(combined)) {
    return { kind: "contact", score: 92 };
  }
  if (/price|pricing|tarif|rates/i.test(combined)) {
    return { kind: "prices", score: 90 };
  }
  if (/menu|carte/i.test(combined)) {
    return { kind: "menu", score: 88 };
  }
  if (/shop|boutique|product|produit|catalog|collection|chambre|room|suite/i.test(combined)) {
    return { kind: "products", score: 85 };
  }
  if (/service|prestation|soin|hammam|spa|massage|offres/i.test(combined)) {
    return { kind: "services", score: 82 };
  }
  if (/about|a-propos|qui-sommes|story|maison|riad|restaurant/i.test(combined)) {
    return { kind: "about", score: 70 };
  }
  return { kind: "other", score: 45 };
}

type RobotsRules = {
  disallow: string[];
  allow: string[];
};

export function parseRobotsTxt(raw: string): RobotsRules {
  const lines = raw.split(/\r?\n/);
  let currentMatch = false;
  let specificMatched = false;
  const specific: RobotsRules = { disallow: [], allow: [] };
  const wildcard: RobotsRules = { disallow: [], allow: [] };
  let activeTarget: RobotsRules | null = null;

  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const directive = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (directive === "user-agent") {
      const ua = value.toLowerCase();
      if (ua.includes("siteauditai")) {
        specificMatched = true;
        currentMatch = true;
        activeTarget = specific;
      } else if (ua === "*") {
        currentMatch = true;
        activeTarget = wildcard;
      } else {
        currentMatch = false;
        activeTarget = null;
      }
      continue;
    }

    if (!currentMatch || !activeTarget) continue;
    if (directive === "disallow" && value) activeTarget.disallow.push(value);
    if (directive === "allow" && value) activeTarget.allow.push(value);
  }

  return specificMatched ? specific : wildcard;
}

export function isPathAllowedByRobots(pathname: string, rules: RobotsRules): boolean {
  let longestAllow = -1;
  let longestDisallow = -1;

  for (const allowRule of rules.allow) {
    const prefix = allowRule.replace(/\*.*$/, "");
    if (prefix && pathname.startsWith(prefix)) {
      longestAllow = Math.max(longestAllow, prefix.length);
    }
  }
  for (const disallowRule of rules.disallow) {
    if (disallowRule === "/") {
      longestDisallow = Math.max(longestDisallow, 1);
    } else {
      const prefix = disallowRule.replace(/\*.*$/, "");
      if (prefix && pathname.startsWith(prefix)) {
        longestDisallow = Math.max(longestDisallow, prefix.length);
      }
    }
  }

  if (longestDisallow === -1) return true;
  return longestAllow >= longestDisallow;
}

export function parseSitemapLocs(xml: string, origin: string, limit = 150): string[] {
  const locs: string[] = [];
  const regex = /<loc>\s*([^<\s]+)\s*<\/loc>/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(xml)) !== null && locs.length < limit) {
    try {
      const u = new URL(match[1].trim());
      if (u.origin === origin && !STATIC_EXT_RE.test(u.pathname) && !EXCLUDE_PATH_RE.test(u.pathname)) {
        locs.push(u.href);
      }
    } catch {
      // ignore invalid URL
    }
  }
  return locs;
}

export function parseHtmlPage(
  requestedUrl: string,
  finalUrl: string,
  depth: number,
  statusCode: number | null,
  responseTimeMs: number,
  redirectHops: number,
  contentType: string,
  rawHtml: string,
  priorityKind: CrawledPage["priorityKind"],
): CrawledPage {
  const html = rawHtml.slice(0, CRAWL_LIMITS.maxHtmlBytes);
  const $ = load(html);
  const baseUrl = new URL(finalUrl);

  const title = clean($("title").first().text());
  const metaDescription = clean($('meta[name="description"]').attr("content"));
  const viewport = clean($('meta[name="viewport"]').attr("content"));
  const lang = clean($("html").attr("lang"));
  const canonical = clean($('link[rel="canonical"]').attr("href"));
  const ogSiteName = clean($('meta[property="og:site_name"]').attr("content"));

  const h1s = $("h1")
    .map((_, el) => clean($(el).text()))
    .get()
    .filter(Boolean)
    .slice(0, 6);

  const h2s = $("h2")
    .map((_, el) => clean($(el).text()))
    .get()
    .filter(Boolean)
    .slice(0, 12);

  // Links
  const links: ExtractedLink[] = [];
  $("a").each((_, el) => {
    const node = $(el);
    const href = clean(node.attr("href"));
    const label =
      clean(node.text()) ||
      clean(node.attr("aria-label")) ||
      clean(node.attr("title")) ||
      clean(node.find("img[alt]").first().attr("alt"));

    const inNav = node.closest("nav").length > 0;
    const inHeader = node.closest("header").length > 0;
    const inFooter = node.closest("footer").length > 0;
    const location: ExtractedLink["location"] = inNav
      ? "nav"
      : inHeader
        ? "header"
        : inFooter
          ? "footer"
          : "main";

    let scheme: ExtractedLink["scheme"] = "other";
    let resolvedUrl = "";
    let isDeadHref = false;
    let isExternal = false;

    if (!href || href === "#" || /^javascript:/i.test(href)) {
      scheme = "dead";
      isDeadHref = !node.attr("onclick");
    } else if (/^tel:/i.test(href)) {
      scheme = "tel";
      resolvedUrl = href;
    } else if (/^mailto:/i.test(href)) {
      scheme = "mailto";
      resolvedUrl = href;
    } else if (/wa\.me|whatsapp\.com/i.test(href)) {
      scheme = "whatsapp";
      try {
        resolvedUrl = new URL(href, baseUrl).href;
      } catch {
        resolvedUrl = href;
      }
      isExternal = true;
    } else if (href.startsWith("#")) {
      scheme = "other";
      resolvedUrl = `${baseUrl.origin}${baseUrl.pathname}${href}`;
    } else {
      try {
        const u = new URL(href, baseUrl);
        if (u.protocol === "http:" || u.protocol === "https:") {
          scheme = u.protocol === "https:" ? "https" : "http";
          resolvedUrl = u.href;
          isExternal = u.hostname.replace(/^www\./, "") !== baseUrl.hostname.replace(/^www\./, "");
        }
      } catch {
        scheme = "dead";
        isDeadHref = true;
      }
    }

    const className = clean(node.attr("class"));
    const isConversionIntent =
      scheme === "whatsapp" ||
      scheme === "tel" ||
      scheme === "mailto" ||
      CONVERSION_INTENT_RE.test(`${href} ${label}`) ||
      /\b(btn|button|cta)\b/i.test(className);

    links.push({
      href,
      resolvedUrl,
      text: label.slice(0, 140),
      location,
      isExternal,
      isConversionIntent,
      isDeadHref,
      scheme,
    });
  });

  // Buttons
  const buttons: ExtractedButton[] = [];
  $('button, input[type="submit"], input[type="button"]').each((_, el) => {
    const node = $(el);
    const text = node.is("input")
      ? clean(node.attr("value")) || clean(node.attr("aria-label"))
      : clean(node.text()) || clean(node.attr("aria-label")) || clean(node.attr("title"));
    const type = clean(node.attr("type")) || (node.is("button") ? "submit" : "button");
    buttons.push({
      text: text.slice(0, 120),
      type,
      hasOnClick: Boolean(node.attr("onclick")),
      insideForm: node.closest("form").length > 0,
      disabled: node.attr("disabled") !== undefined,
      hasFormAction: Boolean(node.attr("formaction")),
    });
  });

  // Forms
  const forms: ExtractedForm[] = [];
  $("form").each((_, el) => {
    const form = $(el);
    const action = clean(form.attr("action"));
    const method = (clean(form.attr("method")) || "get").toLowerCase();
    let resolvedAction = "";
    if (action && !/^javascript:/i.test(action)) {
      try {
        resolvedAction = new URL(action, baseUrl).href;
      } catch {
        resolvedAction = action;
      }
    }

    const visibleInputs = form.find("input:not([type='hidden']):not([type='submit']):not([type='button']), textarea, select");
    let missingLabelCount = 0;
    visibleInputs.each((__, inp) => {
      const node = $(inp);
      const id = clean(node.attr("id"));
      const hasAria = Boolean(clean(node.attr("aria-label")) || clean(node.attr("aria-labelledby")));
      const hasPlaceholder = Boolean(clean(node.attr("placeholder")));
      const hasExplicitLabel =
        (id && form.find(`label[for="${id.replace(/"/g, '\\"')}"]`).length > 0) ||
        node.closest("label").length > 0;
      if (!hasAria && !hasExplicitLabel && !hasPlaceholder) {
        missingLabelCount++;
      }
    });

    const hasSubmitButton =
      form.find('button[type="submit"], button:not([type]), input[type="submit"]').length > 0;

    forms.push({
      action,
      resolvedAction,
      method,
      inputCount: visibleInputs.length,
      missingLabelCount,
      hasSubmitButton,
      snippet: clean(form.text()).slice(0, 160),
    });
  });

  // Images
  const images: ExtractedImage[] = [];
  $("img").each((_, el) => {
    const node = $(el);
    const src =
      clean(node.attr("src")) ||
      clean(node.attr("data-src")) ||
      clean(node.attr("data-lazy-src"));
    if (!src || src.startsWith("data:")) return;

    let resolvedSrc = "";
    try {
      resolvedSrc = new URL(src, baseUrl).href;
    } catch {
      resolvedSrc = src;
    }

    const altRaw = node.attr("alt");
    images.push({
      src,
      resolvedSrc,
      alt: altRaw === undefined ? null : clean(altRaw),
      widthAttr: clean(node.attr("width")),
      heightAttr: clean(node.attr("height")),
      inMainContent: node.closest("header, nav, footer").length === 0,
    });
  });

  // Extract visible sections BEFORE stripping structure
  const $bodyClone = load(html);
  $bodyClone("script, style, noscript, svg, template").remove();

  const sections: ExtractedSection[] = [];

  $bodyClone("section, article, main > div, header, footer").each((_, el) => {
    if (sections.length >= 40) return false;
    const node = $bodyClone(el);
    const tag = (el as unknown as { tagName?: string }).tagName ?? "section";
    // Skip container divs that simply wrap child <section>/<article> elements so siblings remain distinct
    if (tag === "div" && node.find("section, article").length > 0) return;

    const text = clean(node.text());
    if (text.length < 30 || text.length > 6000) return;

    const heading =
      clean(node.find("h1, h2, h3").first().text()) ||
      clean(node.attr("aria-label")) ||
      "";
    const location: ExtractedSection["location"] = node.closest("header").length
      ? "header"
      : node.closest("footer").length
        ? "footer"
        : node.closest("main").length
          ? "main"
          : "body";

    sections.push({
      heading: heading.slice(0, 160),
      text: text.slice(0, 2200),
      tag,
      location,
    });
  });

  const bodyText = clean($bodyClone("body").text()).slice(0, 25_000);

  // Soft-404 & empty/placeholder detection
  const mainTextSample = `${title} ${h1s.join(" ")} ${bodyText.slice(0, 800)}`;
  const isSoft404 =
    statusCode === 200 &&
    SOFT_404_RE.test(mainTextSample) &&
    bodyText.length < 2200;

  const isEmptyOrPlaceholder =
    statusCode === 200 &&
    (bodyText.length < 50 ||
      (/\b(lorem\s+ipsum|coming\s+soon|under\s+construction|site\s+en\s+construction)\b/i.test(
        bodyText,
      ) &&
        bodyText.length < 600));

  return {
    requestedUrl,
    finalUrl,
    depth,
    statusCode,
    responseTimeMs,
    redirectLoopOrExcess: redirectHops >= 4,
    redirectHops,
    contentType,
    title,
    metaDescription,
    viewport,
    h1s,
    h2s,
    lang,
    canonical,
    ogSiteName,
    sections,
    bodyText,
    links,
    buttons,
    forms,
    images,
    isSoft404,
    isEmptyOrPlaceholder,
    priorityKind,
  };
}

function normalizeUrlForCrawl(href: string): string {
  try {
    const u = new URL(href);
    u.hash = "";
    const path = u.pathname.replace(/\/+$/, "") || "/";
    return `${u.origin}${path}${u.search}`;
  } catch {
    return href;
  }
}

export async function crawlSite(
  homepageUrl: string,
  homepageHtml: string,
  homepageStatus: number | null,
  deps?: {
    fetchImpl?: typeof fetch;
    dnsCache?: Map<string, boolean>;
    skipSsrfCheck?: boolean;
  },
): Promise<CrawlerResult> {
  const startTime = Date.now();
  const baseOriginUrl = new URL(homepageUrl);
  const canonicalHostNoWww = baseOriginUrl.hostname.replace(/^www\./, "").toLowerCase();

  // 1. Fetch robots.txt (non-fatal if missing)
  let robotsRules: RobotsRules = { disallow: [], allow: [] };
  const robotsBlockedPaths: string[] = [];
  try {
    const robotsRes = await safeFetch(`${baseOriginUrl.origin}/robots.txt`, {
      timeoutMs: 5000,
      readBody: true,
      maxBytes: 100_000,
      retriesOnTimeout: 0,
      dnsCache: deps?.dnsCache,
      fetchImpl: deps?.fetchImpl,
      skipSsrfCheck: deps?.skipSsrfCheck,
    });
    if (robotsRes.res.ok && robotsRes.textBody) {
      robotsRules = parseRobotsTxt(robotsRes.textBody);
    }
  } catch {
    // ignore missing/unreachable robots.txt
  }

  const robotsAllowedHomepage = isPathAllowedByRobots(
    baseOriginUrl.pathname || "/",
    robotsRules,
  );

  // 2. Fetch sitemap.xml once to discover priority candidates
  let sitemapCandidates: string[] = [];
  try {
    const smRes = await safeFetch(`${baseOriginUrl.origin}/sitemap.xml`, {
      timeoutMs: 5000,
      readBody: true,
      maxBytes: 300_000,
      retriesOnTimeout: 0,
      dnsCache: deps?.dnsCache,
      fetchImpl: deps?.fetchImpl,
      skipSsrfCheck: deps?.skipSsrfCheck,
    });
    if (smRes.res.ok && smRes.textBody) {
      sitemapCandidates = parseSitemapLocs(smRes.textBody, baseOriginUrl.origin, 120);
    }
  } catch {
    // ignore missing sitemap
  }

  // 3. Seed with homepage
  const pages: CrawledPage[] = [];
  const visited = new Set<string>();
  const homeNorm = normalizeUrlForCrawl(homepageUrl);
  visited.add(homeNorm);

  const homePage = parseHtmlPage(
    homepageUrl,
    homepageUrl,
    0,
    homepageStatus,
    0,
    0,
    "text/html",
    homepageHtml,
    "home",
  );
  pages.push(homePage);

  // Build candidate queue from homepage links + sitemap
  type QueueItem = {
    url: string;
    depth: number;
    score: number;
    kind: CrawledPage["priorityKind"];
    sourcePage: string;
    anchorText: string;
  };
  const queue: QueueItem[] = [];
  const queuedSet = new Set<string>([homeNorm]);

  const enqueue = (
    rawUrl: string,
    depth: number,
    sourcePage: string,
    anchorText: string,
    boost = 0,
  ) => {
    if (depth > CRAWL_LIMITS.maxDepth) return;
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return;
    }
    if (!["http:", "https:"].includes(parsed.protocol)) return;
    if (parsed.hostname.replace(/^www\./, "").toLowerCase() !== canonicalHostNoWww) return;
    if (STATIC_EXT_RE.test(parsed.pathname) || EXCLUDE_PATH_RE.test(parsed.pathname)) return;
    if (!isPathAllowedByRobots(parsed.pathname, robotsRules)) {
      if (!robotsBlockedPaths.includes(parsed.pathname)) {
        robotsBlockedPaths.push(parsed.pathname);
      }
      return;
    }
    const norm = normalizeUrlForCrawl(parsed.href);
    if (visited.has(norm) || queuedSet.has(norm)) return;
    queuedSet.add(norm);

    const { kind, score } = classifyPagePriorityKind(parsed.href, anchorText);
    queue.push({
      url: parsed.href,
      depth,
      score: score + boost,
      kind,
      sourcePage,
      anchorText,
    });
  };

  for (const link of homePage.links) {
    if (!link.resolvedUrl || link.isExternal) continue;
    const locBoost =
      link.location === "nav" || link.location === "header"
        ? 12
        : link.location === "footer"
          ? 8
          : 4;
    enqueue(link.resolvedUrl, 1, homepageUrl, link.text, locBoost);
  }

  for (const smUrl of sitemapCandidates) {
    const { score } = classifyPagePriorityKind(smUrl);
    // Only take high-value pages from sitemap so we don't crawl random blog posts
    if (score >= 70) {
      enqueue(smUrl, 1, `${baseOriginUrl.origin}/sitemap.xml`, "", 2);
    }
  }

  // Track where each page was linked from for clear evidence reporting
  const linkOriginMap = new Map<string, { sourcePage: string; anchorText: string }>();
  for (const q of queue) {
    linkOriginMap.set(normalizeUrlForCrawl(q.url), {
      sourcePage: q.sourcePage,
      anchorText: q.anchorText,
    });
  }

  // 4. BFS up to maxPages & maxDepth within budget
  while (
    queue.length > 0 &&
    pages.length < CRAWL_LIMITS.maxPages &&
    Date.now() - startTime < CRAWL_LIMITS.totalBudgetMs
  ) {
    queue.sort((a, b) => b.score - a.score || a.depth - b.depth);
    const remainingSlots = CRAWL_LIMITS.maxPages - pages.length;
    const batch = queue.splice(0, Math.min(CRAWL_LIMITS.concurrency, remainingSlots));

    const results = await Promise.all(
      batch.map(async (item): Promise<CrawledPage | null> => {
        const norm = normalizeUrlForCrawl(item.url);
        if (visited.has(norm)) return null;
        visited.add(norm);

        try {
          const res = await safeFetch(item.url, {
            method: "GET",
            timeoutMs: CRAWL_LIMITS.pageTimeoutMs,
            maxRedirects: 5,
            readBody: true,
            maxBytes: CRAWL_LIMITS.maxHtmlBytes,
            retriesOnTimeout: 1,
            dnsCache: deps?.dnsCache,
            fetchImpl: deps?.fetchImpl,
            skipSsrfCheck: deps?.skipSsrfCheck,
          });

          const contentType = res.res.headers.get("content-type") ?? "";
          const finalNorm = normalizeUrlForCrawl(res.url.href);
          if (finalNorm !== norm) visited.add(finalNorm);

          if (!contentType || /text\/html|application\/xhtml/i.test(contentType)) {
            return parseHtmlPage(
              item.url,
              res.url.href,
              item.depth,
              res.res.status,
              res.responseTimeMs,
              res.redirectChain.length,
              contentType,
              res.textBody ?? "",
              item.kind,
            );
          }

          return {
            requestedUrl: item.url,
            finalUrl: res.url.href,
            depth: item.depth,
            statusCode: res.res.status,
            responseTimeMs: res.responseTimeMs,
            redirectLoopOrExcess: res.redirectChain.length >= 4,
            redirectHops: res.redirectChain.length,
            contentType,
            title: "",
            metaDescription: "",
            viewport: "",
            h1s: [],
            h2s: [],
            lang: "",
            canonical: "",
            ogSiteName: "",
            sections: [],
            bodyText: "",
            links: [],
            buttons: [],
            forms: [],
            images: [],
            isSoft404: false,
            isEmptyOrPlaceholder: false,
            priorityKind: item.kind,
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const timedOut = /timeout|aborted|ETIMEDOUT/i.test(msg);
          const redirectLoop = /redirect/i.test(msg);
          return {
            requestedUrl: item.url,
            finalUrl: item.url,
            depth: item.depth,
            statusCode: null,
            responseTimeMs: 0,
            redirectLoopOrExcess: redirectLoop,
            redirectHops: 0,
            contentType: "",
            error: msg,
            timedOut,
            title: "",
            metaDescription: "",
            viewport: "",
            h1s: [],
            h2s: [],
            lang: "",
            canonical: "",
            ogSiteName: "",
            sections: [],
            bodyText: "",
            links: [],
            buttons: [],
            forms: [],
            images: [],
            isSoft404: false,
            isEmptyOrPlaceholder: false,
            priorityKind: item.kind,
          };
        }
      }),
    );

    for (const page of results) {
      if (!page) continue;
      pages.push(page);
      if (
        page.statusCode === 200 &&
        page.depth < CRAWL_LIMITS.maxDepth &&
        pages.length < CRAWL_LIMITS.maxPages
      ) {
        for (const link of page.links) {
          if (!link.resolvedUrl || link.isExternal) continue;
          const boost = link.location === "nav" ? 6 : 2;
          enqueue(link.resolvedUrl, page.depth + 1, page.finalUrl, link.text, boost);
          const normChild = normalizeUrlForCrawl(link.resolvedUrl);
          if (!linkOriginMap.has(normChild)) {
            linkOriginMap.set(normChild, {
              sourcePage: page.finalUrl,
              anchorText: link.text,
            });
          }
        }
      }
    }
  }

  // 5. Analyze crawled pages for page-level & cross-page issues
  const evidence: CollectedEvidence[] = [];
  const importantKinds = new Set(["booking", "contact", "prices", "products", "menu", "services"]);

  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    const originInfo = linkOriginMap.get(normalizeUrlForCrawl(p.requestedUrl));
    const linkedFromNote = originInfo
      ? ` (linked from ${originInfo.sourcePage}${originInfo.anchorText ? ` as "${originInfo.anchorText}"` : ""})`
      : "";

    if (p.redirectLoopOrExcess) {
      evidence.push({
        id: `ev-crawl-redirect-${i}`,
        group: "pages-links",
        category: "technical",
        subCategory: "redirect-loop",
        status: "Confirmed",
        sourceUrl: p.requestedUrl,
        observedText: `${p.requestedUrl} caused ${p.error ?? `${p.redirectHops} redirect hops`}${linkedFromNote}.`,
        method: "deterministic",
        severity: importantKinds.has(p.priorityKind) ? "critical" : "high",
        confidence: "high",
        commercialImpact:
          "Redirect loops or excessive chains prevent visitors from opening the target page.",
        suggestedFix:
          "Resolve redirect rules so the URL points directly in at most one hop to its active destination.",
        requiresHumanConfirmation: false,
        titleEn: "Redirect loop or excessive redirects on internal page",
        titleFr: "Boucle de redirection ou chaîne excessive sur une page interne",
        evidenceSummaryFr: `${p.requestedUrl} provoque une boucle ou un excès de redirections (${p.error ?? `${p.redirectHops} sauts`}).`,
        impactFr: "Les visiteurs ne peuvent pas charger cette page depuis les liens du site.",
        recommendedFixFr: "Corriger les redirections serveur pour pointer directement vers la page cible.",
        isQuickFix: true,
        rootProblemKey: `redirect-${p.requestedUrl}`,
      });
    } else if (p.statusCode !== null && p.statusCode >= 400) {
      const is403 = p.statusCode === 403;
      const isImportant = importantKinds.has(p.priorityKind);
      evidence.push({
        id: `ev-crawl-http-${p.statusCode}-${i}`,
        group: isImportant ? "conversion" : "pages-links",
        category: isImportant ? "conversion" : "technical",
        subCategory: isImportant ? "broken-conversion-page" : "broken-page",
        status: is403 ? "Not verified" : "Confirmed",
        sourceUrl: p.requestedUrl,
        pageTitle: p.title || undefined,
        observedText: `${p.requestedUrl} returned HTTP ${p.statusCode}${linkedFromNote}.`,
        statusCode: p.statusCode,
        method: "deterministic",
        severity: is403 ? "medium" : isImportant ? "critical" : "high",
        confidence: is403 ? "low" : "high",
        commercialImpact: is403
          ? "Page returned HTTP 403 to the crawler (bot protection possible — verify manually)."
          : isImportant
            ? `A core ${p.priorityKind} page is broken (HTTP ${p.statusCode}), blocking visitors trying to take action.`
            : `Internal page ${p.requestedUrl} returns HTTP ${p.statusCode}.`,
        suggestedFix:
          is403
            ? "Open the URL in a standard browser to verify whether visitors can access it."
            : "Restore the missing page or update internal navigation/CTA links to point to the active page.",
        requiresHumanConfirmation: is403,
        titleEn: is403
          ? `Internal ${p.priorityKind} page returned HTTP 403 (not verified)`
          : `Internal ${p.priorityKind !== "other" ? p.priorityKind + " " : ""}page returns HTTP ${p.statusCode}`,
        titleFr: is403
          ? `Page interne (${p.priorityKind}) bloquée en HTTP 403 (à vérifier)`
          : `Page interne${p.priorityKind !== "other" ? ` (${p.priorityKind})` : ""} introuvable ou en erreur (HTTP ${p.statusCode})`,
        evidenceSummaryFr: `${p.requestedUrl} renvoie le code HTTP ${p.statusCode}${originInfo?.anchorText ? ` depuis le lien « ${originInfo.anchorText} »` : ""}.`,
        impactFr: isImportant
          ? "Les visiteurs qui cliquent vers cette page clé tombent sur une page d'erreur."
          : "Les liens internes menant à cette page cassent le parcours de navigation.",
        recommendedFixFr:
          "Rétablir la page cible ou corriger les liens de navigation pour pointer vers une URL active en HTTP 200.",
        isQuickFix: true,
        rootProblemKey: `broken-url-${normalizeUrlForCrawl(p.requestedUrl)}`,
      });
    } else if (p.isSoft404) {
      const isImportant = importantKinds.has(p.priorityKind);
      evidence.push({
        id: `ev-crawl-soft404-${i}`,
        group: "pages-links",
        category: isImportant ? "conversion" : "technical",
        subCategory: "soft-404",
        status: "Confirmed",
        sourceUrl: p.finalUrl,
        pageTitle: p.title,
        observedText: `${p.finalUrl} returned HTTP 200 but displays 'not found' / 404 content (title: "${p.title}", body snippet: "${p.bodyText.slice(0, 140)}").`,
        statusCode: 200,
        method: "deterministic",
        severity: isImportant ? "critical" : "high",
        confidence: "high",
        commercialImpact:
          "Visitors reach an empty 'page not found' screen even though the server replies HTTP 200.",
        suggestedFix:
          "Publish the intended page content or redirect links to an active page.",
        requiresHumanConfirmation: false,
        titleEn: "Internal page displays soft-404 content",
        titleFr: "Page interne affichant un message « introuvable » (soft-404)",
        evidenceSummaryFr: `${p.finalUrl} renvoie HTTP 200 mais affiche un contenu de page introuvable (« ${p.title || p.bodyText.slice(0, 80)} »).`,
        impactFr: "Les visiteurs arrivent sur une page vide au lieu de trouver l'information attendue.",
        recommendedFixFr: "Restaurer le contenu attendu ou rediriger le lien vers une page active.",
        isQuickFix: true,
        rootProblemKey: `broken-url-${normalizeUrlForCrawl(p.finalUrl)}`,
      });
    } else if (p.isEmptyOrPlaceholder && i > 0) {
      evidence.push({
        id: `ev-crawl-empty-${i}`,
        group: "pages-links",
        category: "conversion",
        subCategory: "empty-page",
        status: "Candidate",
        sourceUrl: p.finalUrl,
        pageTitle: p.title,
        observedText: `${p.finalUrl} has only ${p.bodyText.length} character(s) of visible text: "${p.bodyText}".`,
        statusCode: p.statusCode,
        method: "deterministic",
        severity: "medium",
        confidence: "medium",
        commercialImpact:
          "Linking to an empty or placeholder internal page undermines visitor trust.",
        suggestedFix: "Complete the page content or remove links to it from navigation.",
        requiresHumanConfirmation: true,
        titleEn: "Internal page appears empty or placeholder",
        titleFr: "Page interne quasi vide ou en cours de construction",
        evidenceSummaryFr: `${p.finalUrl} ne contient que ${p.bodyText.length} caractère(s) de texte visible.`,
        impactFr: "Un visiteur qui ouvre cette page n'y trouve pas d'information exploitable.",
        recommendedFixFr: "Publier le contenu réel de cette page ou la retirer temporairement du menu.",
        isQuickFix: true,
      });
    }
  }

  // Cross-page duplicate titles / meta descriptions / H1s
  const titleMap = new Map<string, string[]>();
  const descMap = new Map<string, string[]>();
  const h1Map = new Map<string, string[]>();

  for (const p of pages) {
    if (p.statusCode !== 200 || p.isSoft404) continue;
    if (p.title) {
      const k = p.title.toLowerCase();
      const arr = titleMap.get(k) ?? [];
      arr.push(p.finalUrl);
      titleMap.set(k, arr);
    }
    if (p.metaDescription) {
      const k = p.metaDescription.toLowerCase();
      const arr = descMap.get(k) ?? [];
      arr.push(p.finalUrl);
      descMap.set(k, arr);
    }
    if (p.h1s[0]) {
      const k = p.h1s[0].toLowerCase();
      const arr = h1Map.get(k) ?? [];
      arr.push(p.finalUrl);
      h1Map.set(k, arr);
    }
  }

  const dupTitles = [...titleMap.entries()].filter(([, urls]) => urls.length > 1);
  if (dupTitles.length > 0) {
    const [dupVal, urls] = dupTitles[0];
    evidence.push({
      id: "ev-crawl-dup-title",
      group: "pages-links",
      category: "technical",
      subCategory: "duplicate-meta",
      status: "Warning",
      sourceUrl: urls[0],
      observedText: `Identical <title> ("${dupVal}") shared across ${urls.length} pages: ${urls.slice(0, 3).join(", ")}.`,
      method: "deterministic",
      severity: "low",
      confidence: "high",
      commercialImpact:
        "Multiple pages share the same browser/search title, making distinct offers harder to distinguish.",
      suggestedFix: "Give each crawled page a unique <title> matching its specific content.",
      requiresHumanConfirmation: true,
      titleEn: "Duplicate <title> across multiple crawled pages",
      titleFr: "Balise titre identique sur plusieurs pages du site",
      evidenceSummaryFr: `${urls.length} pages partagent le même titre (${urls.slice(0, 2).join(" et ")}).`,
      impactFr: "Les résultats de recherche distinguent moins bien chaque page ou service.",
      recommendedFixFr: "Rédiger un titre propre à chaque page importante.",
      isQuickFix: true,
    });
  }

  const dupH1s = [...h1Map.entries()].filter(([, urls]) => urls.length > 1);
  if (dupH1s.length > 0) {
    const [dupVal, urls] = dupH1s[0];
    evidence.push({
      id: "ev-crawl-dup-h1",
      group: "pages-links",
      category: "technical",
      subCategory: "duplicate-h1",
      status: "Warning",
      sourceUrl: urls[0],
      observedText: `Identical <h1> ("${dupVal}") shared across ${urls.length} pages: ${urls.slice(0, 3).join(", ")}.`,
      method: "deterministic",
      severity: "low",
      confidence: "high",
      commercialImpact: "Pages repeat the same main heading instead of introducing each section.",
      suggestedFix: "Write a specific <h1> for each page.",
      requiresHumanConfirmation: true,
      titleEn: "Duplicate H1 heading across multiple pages",
      titleFr: "Titre principal H1 dupliqué sur plusieurs pages",
      evidenceSummaryFr: `${urls.length} pages utilisent le même titre principal (${urls.slice(0, 2).join(" et ")}).`,
      impactFr: "Chaque page perd en clarté sur son sujet spécifique.",
      recommendedFixFr: "Adapter le titre H1 à chaque page du site.",
      isQuickFix: true,
    });
  }

  return {
    pages,
    robotsBlockedPaths,
    robotsAllowedHomepage,
    sitemapDiscoveredCount: sitemapCandidates.length,
    evidence,
  };
}
