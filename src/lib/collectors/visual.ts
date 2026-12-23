import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import type {
  CapturedScreenshot,
  CollectedEvidence,
  Severity,
} from "@/components/audit/types";
import { assertPublicUrl } from "../safeFetch";
import type { CrawledPage } from "./crawler";

export const VISUAL_LIMITS = {
  mobileViewport: { width: 390, height: 844 },
  desktopViewport: { width: 1440, height: 900 },
  pageTimeoutMs: 14_000,
  totalTimeoutMs: 42_000,
  maxSubpages: 2,
  maxScreenshots: 6,
} as const;

export type TypographySample = {
  role: string;
  selector: string;
  fontFamily: string;
  fontSizePx: number;
  fontWeight: string;
  lineHeightPx: number;
  contrastRatio: number | null;
  textSample: string;
};

export type VisualCollectorResult = {
  screenshots: CapturedScreenshot[];
  consoleErrors: string[];
  failedNetworkRequests: string[];
  fontErrors: string[];
  typographySamples: TypographySample[];
  clsScore: number | null;
  checkedTargets: number;
  evidence: CollectedEvidence[];
  notVerifiedReason?: string;
};

type RawDomInspection = {
  docWidth: number;
  winWidth: number;
  overflowItems: Array<{ selector: string; rightPx: number; widthPx: number }>;
  typographySamples: TypographySample[];
  distinctFontFamilies: string[];
  fontLoadErrors: string[];
  smallTextIssues: Array<{
    role: string;
    selector: string;
    fontSizePx: number;
    text: string;
  }>;
  crampedLineHeights: Array<{
    selector: string;
    ratio: number;
    fontSizePx: number;
    lineHeightPx: number;
    text: string;
  }>;
  contrastIssues: Array<{
    selector: string;
    ratio: number;
    minRequired: number;
    fg: string;
    bg: string;
    fontSizePx: number;
    text: string;
  }>;
  clippedItems: Array<{
    selector: string;
    scrollWidth: number;
    clientWidth: number;
    scrollHeight: number;
    clientHeight: number;
    text: string;
  }>;
  stickyObstructions: Array<{
    stickySelector: string;
    coveredSelector: string;
    coveredText: string;
    overlapRatio: number;
  }>;
  smallTapTargets: Array<{
    selector: string;
    width: number;
    height: number;
    text: string;
  }>;
  brokenRenderedImages: Array<{
    src: string;
    alt: string;
  }>;
  clsScore: number | null;
};

const SUBPAGE_PRIORITY_KINDS = new Set<CrawledPage["priorityKind"]>([
  "booking",
  "prices",
  "menu",
  "products",
  "contact",
  "services",
]);

function selectVisualTargets(
  primaryUrl: string,
  crawledPages: CrawledPage[],
): Array<{ url: string; viewport: "mobile" | "desktop"; label: string }> {
  const targets: Array<{ url: string; viewport: "mobile" | "desktop"; label: string }> = [
    { url: primaryUrl, viewport: "mobile", label: "Homepage mobile (390px)" },
    { url: primaryUrl, viewport: "desktop", label: "Homepage desktop (1440px)" },
  ];

  const seenUrls = new Set<string>([primaryUrl.replace(/\/$/, "")]);
  const extraPages = crawledPages
    .filter(
      (p) =>
        p.statusCode === 200 &&
        !p.isSoft404 &&
        SUBPAGE_PRIORITY_KINDS.has(p.priorityKind) &&
        !seenUrls.has(p.finalUrl.replace(/\/$/, "")),
    )
    .slice(0, VISUAL_LIMITS.maxSubpages);

  for (const p of extraPages) {
    seenUrls.add(p.finalUrl.replace(/\/$/, ""));
    targets.push({
      url: p.finalUrl,
      viewport: "mobile",
      label: `Page ${p.priorityKind} mobile (390px)`,
    });
  }

  return targets;
}

async function runDomVisualInspection(
  page: Page,
  isMobile: boolean,
  expectedWidth: number,
): Promise<RawDomInspection> {
  return page.evaluate(
    async ({ mobileFlag, expectedVpWidth }: { mobileFlag: boolean; expectedVpWidth: number }) => {
    // Wait briefly for fonts to settle (capped)
    try {
      await Promise.race([
        document.fonts.ready,
        new Promise((r) => setTimeout(r, 1200)),
      ]);
    } catch {
      // ignore
    }

    const clean = (s: string) => s.replace(/\s+/g, " ").trim();

    const shortSelector = (el: Element): string => {
      const tag = el.tagName.toLowerCase();
      const id = el.id ? `#${el.id}` : "";
      const cls =
        typeof el.className === "string" && el.className.trim()
          ? `.${el.className
              .trim()
              .split(/\s+/)
              .slice(0, 2)
              .join(".")}`
          : "";
      return `${tag}${id}${cls}`.slice(0, 80);
    };

    const isVisible = (el: Element): boolean => {
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) < 0.08) {
        return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.width > 1 && rect.height > 1;
    };

    const parseRgb = (raw: string): [number, number, number, number] | null => {
      const m = raw.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
      if (!m) return null;
      return [
        Number(m[1]),
        Number(m[2]),
        Number(m[3]),
        m[4] !== undefined ? Number(m[4]) : 1,
      ];
    };

    const relLuminance = (r: number, g: number, b: number): number => {
      const toLin = (c: number) => {
        const v = c / 255;
        return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
    };

    const contrastRatio = (fg: [number, number, number], bg: [number, number, number]): number => {
      const l1 = relLuminance(fg[0], fg[1], fg[2]);
      const l2 = relLuminance(bg[0], bg[1], bg[2]);
      const hi = Math.max(l1, l2);
      const lo = Math.min(l1, l2);
      return (hi + 0.05) / (lo + 0.05);
    };

    // Walk ancestors to determine effective solid background (returns null if backed by background-image)
    const resolveEffectiveBg = (el: Element): [number, number, number] | null => {
      const layers: [number, number, number, number][] = [];
      let cur: Element | null = el;
      while (cur) {
        const cs = getComputedStyle(cur);
        if (cs.backgroundImage && cs.backgroundImage !== "none") {
          return null; // photo/gradient behind text -> skip numeric contrast certainty
        }
        const rgba = parseRgb(cs.backgroundColor);
        if (rgba && rgba[3] > 0.02) {
          layers.push(rgba);
          if (rgba[3] >= 0.99) break;
        }
        cur = cur.parentElement;
      }
      // Composite top-down onto default white document canvas
      let r = 255;
      let g = 255;
      let b = 255;
      for (let i = layers.length - 1; i >= 0; i--) {
        const [lr, lg, lb, la] = layers[i];
        r = lr * la + r * (1 - la);
        g = lg * la + g * (1 - la);
        b = lb * la + b * (1 - la);
      }
      return [Math.round(r), Math.round(g), Math.round(b)];
    };

    const resolveContrast = (el: Element): {
      ratio: number | null;
      fgStr: string;
      bgStr: string;
      fontSizePx: number;
      fontWeightNum: number;
    } => {
      const cs = getComputedStyle(el);
      const fontSizePx = parseFloat(cs.fontSize) || 16;
      const fontWeightNum = parseInt(cs.fontWeight, 10) || 400;
      const fgRgba = parseRgb(cs.color);
      const bgRgb = resolveEffectiveBg(el);
      if (!fgRgba || fgRgba[3] < 0.85 || !bgRgb) {
        return { ratio: null, fgStr: cs.color, bgStr: "", fontSizePx, fontWeightNum };
      }
      const ratio = contrastRatio([fgRgba[0], fgRgba[1], fgRgba[2]], bgRgb);
      return {
        ratio: Math.round(ratio * 100) / 100,
        fgStr: `rgb(${fgRgba[0]},${fgRgba[1]},${fgRgba[2]})`,
        bgStr: `rgb(${bgRgb[0]},${bgRgb[1]},${bgRgb[2]})`,
        fontSizePx,
        fontWeightNum,
      };
    };

    // 1. Horizontal overflow (including mobile viewport zoom-out where innerWidth expands to fit wide elements)
    const docWidth = Math.max(
      document.documentElement.scrollWidth,
      document.body?.scrollWidth ?? 0,
    );
    const winWidth = window.innerWidth;
    const targetBound = Math.min(winWidth, expectedVpWidth);
    const overflowItems: RawDomInspection["overflowItems"] = [];
    if (docWidth > winWidth + 4 || docWidth > expectedVpWidth + 8) {
      const all = Array.from(document.querySelectorAll("body *"));
      for (const el of all) {
        if (!isVisible(el)) continue;
        const rect = el.getBoundingClientRect();
        if (rect.right > targetBound + 4 && rect.width > 20) {
          overflowItems.push({
            selector: shortSelector(el),
            rightPx: Math.round(rect.right),
            widthPx: Math.round(rect.width),
          });
          if (overflowItems.length >= 6) break;
        }
      }
    }

    // 2. Typography samples
    const sampleRoles: Array<{ role: string; selector: string }> = [
      { role: "H1", selector: "h1" },
      { role: "H2", selector: "h2" },
      { role: "Body", selector: "main p, article p, p" },
      { role: "Navigation", selector: "header nav a, nav a" },
      { role: "Primary CTA", selector: "main a, main button, header a[class*='btn']" },
    ];
    const typographySamples: TypographySample[] = [];
    const distinctFamiliesSet = new Set<string>();

    const normalizeFamily = (ff: string) =>
      ff
        .split(",")[0]
        .replace(/["']/g, "")
        .trim();

    for (const sr of sampleRoles) {
      const candidates = Array.from(document.querySelectorAll(sr.selector));
      const el = candidates.find((c) => isVisible(c) && clean(c.textContent ?? "").length >= 2);
      if (!el) continue;
      const cs = getComputedStyle(el);
      const fontSizePx = Math.round((parseFloat(cs.fontSize) || 16) * 10) / 10;
      const rawLh = parseFloat(cs.lineHeight);
      const lineHeightPx = Number.isFinite(rawLh)
        ? Math.round(rawLh * 10) / 10
        : Math.round(fontSizePx * 1.2 * 10) / 10;
      const fam = normalizeFamily(cs.fontFamily);
      if (fam && !/icon|awesome|symbol|emoji/i.test(fam)) {
        distinctFamiliesSet.add(fam.toLowerCase());
      }
      const cr = resolveContrast(el);
      typographySamples.push({
        role: sr.role,
        selector: shortSelector(el),
        fontFamily: fam,
        fontSizePx,
        fontWeight: cs.fontWeight,
        lineHeightPx,
        contrastRatio: cr.ratio,
        textSample: clean(el.textContent ?? "").slice(0, 60),
      });
    }

    // Price element typography check
    const priceCandidates = Array.from(document.querySelectorAll("p, span, div, td, li, strong"));
    for (const el of priceCandidates) {
      if (typographySamples.some((s) => s.role === "Price")) break;
      if (!isVisible(el)) continue;
      const directText = clean(
        Array.from(el.childNodes)
          .filter((n) => n.nodeType === Node.TEXT_NODE)
          .map((n) => n.textContent ?? "")
          .join(" "),
      );
      if (/\b\d+(?:[.,]\d+)?\s*(?:DH|MAD|Dhs|€|\$)\b/i.test(directText)) {
        const cs = getComputedStyle(el);
        const fontSizePx = Math.round((parseFloat(cs.fontSize) || 14) * 10) / 10;
        const rawLh = parseFloat(cs.lineHeight);
        const lineHeightPx = Number.isFinite(rawLh)
          ? Math.round(rawLh * 10) / 10
          : Math.round(fontSizePx * 1.2 * 10) / 10;
        const cr = resolveContrast(el);
        typographySamples.push({
          role: "Price",
          selector: shortSelector(el),
          fontFamily: normalizeFamily(cs.fontFamily),
          fontSizePx,
          fontWeight: cs.fontWeight,
          lineHeightPx,
          contrastRatio: cr.ratio,
          textSample: directText.slice(0, 50),
        });
      }
    }

    // 3. Webfont load failures
    const fontLoadErrors: string[] = [];
    for (const f of document.fonts) {
      if (f.status === "error") {
        fontLoadErrors.push(`${f.family} (${f.weight} ${f.style})`);
      }
    }

    // 4. Tiny mobile text, cramped line-height, low contrast, clipped text
    const smallTextIssues: RawDomInspection["smallTextIssues"] = [];
    const crampedLineHeights: RawDomInspection["crampedLineHeights"] = [];
    const contrastIssues: RawDomInspection["contrastIssues"] = [];
    const clippedItems: RawDomInspection["clippedItems"] = [];

    const textElements = Array.from(
      document.querySelectorAll("h1, h2, h3, p, a, button, li, td, span"),
    ).slice(0, 220);

    for (const el of textElements) {
      if (!isVisible(el)) continue;
      const inFooter = Boolean(el.closest("footer"));
      const txt = clean(el.textContent ?? "");
      if (txt.length < 3) continue;

      const cs = getComputedStyle(el);
      const fontSizePx = Math.round((parseFloat(cs.fontSize) || 16) * 10) / 10;
      const rawLh = parseFloat(cs.lineHeight);
      const lineHeightPx = Number.isFinite(rawLh) ? rawLh : fontSizePx * 1.2;
      const rect = el.getBoundingClientRect();

      // Tiny mobile text (paragraphs >= 35 chars or prices)
      if (mobileFlag && !inFooter && fontSizePx < 12) {
        const directLen = clean(
          Array.from(el.childNodes)
            .filter((n) => n.nodeType === Node.TEXT_NODE)
            .map((n) => n.textContent ?? "")
            .join(" "),
        ).length;
        const isPrice = /\d+\s*(DH|MAD|€|\$)/i.test(txt);
        if ((directLen >= 25 || isPrice) && smallTextIssues.length < 4) {
          smallTextIssues.push({
            role: el.tagName.toLowerCase(),
            selector: shortSelector(el),
            fontSizePx,
            text: txt.slice(0, 90),
          });
        }
      }

      // Cramped line-height on multi-line body copy
      if (
        (el.tagName === "P" || el.tagName === "LI") &&
        txt.length >= 60 &&
        rect.height > lineHeightPx * 1.5 &&
        lineHeightPx / fontSizePx < 1.12 &&
        crampedLineHeights.length < 3
      ) {
        crampedLineHeights.push({
          selector: shortSelector(el),
          ratio: Math.round((lineHeightPx / fontSizePx) * 100) / 100,
          fontSizePx,
          lineHeightPx: Math.round(lineHeightPx * 10) / 10,
          text: txt.slice(0, 80),
        });
      }

      // WCAG contrast check (only on direct text containers so parents aren't double-counted)
      const directText = clean(
        Array.from(el.childNodes)
          .filter((n) => n.nodeType === Node.TEXT_NODE)
          .map((n) => n.textContent ?? "")
          .join(" "),
      );
      if (directText.length >= 4 && !inFooter && contrastIssues.length < 5) {
        const cr = resolveContrast(el);
        if (cr.ratio !== null) {
          const isLarge =
            cr.fontSizePx >= 24 || (cr.fontSizePx >= 18.66 && cr.fontWeightNum >= 700);
          const minRequired = isLarge ? 3.0 : 4.5;
          if (cr.ratio < minRequired - 0.15) {
            contrastIssues.push({
              selector: shortSelector(el),
              ratio: cr.ratio,
              minRequired,
              fg: cr.fgStr,
              bg: cr.bgStr,
              fontSizePx: cr.fontSizePx,
              text: directText.slice(0, 80),
            });
          }
        }
      }

      // Horizontal clipping of text inside overflow:hidden headings / buttons / links
      if (
        (el.tagName === "H1" ||
          el.tagName === "H2" ||
          el.tagName === "BUTTON" ||
          el.tagName === "A") &&
        (cs.overflowX === "hidden" || cs.overflowX === "clip") &&
        el.scrollWidth > el.clientWidth + 6 &&
        el.clientWidth > 20 &&
        clippedItems.length < 4
      ) {
        clippedItems.push({
          selector: shortSelector(el),
          scrollWidth: Math.round(el.scrollWidth),
          clientWidth: Math.round(el.clientWidth),
          scrollHeight: Math.round(el.scrollHeight),
          clientHeight: Math.round(el.clientHeight),
          text: txt.slice(0, 80),
        });
      }
    }

    // 5. Sticky/fixed bar covering H1 or primary CTA
    const stickyObstructions: RawDomInspection["stickyObstructions"] = [];
    const stickyEls = Array.from(document.querySelectorAll("*")).filter((el) => {
      if (!isVisible(el)) return false;
      const cs = getComputedStyle(el);
      if (cs.position !== "fixed" && cs.position !== "sticky") return false;
      const r = el.getBoundingClientRect();
      return r.width >= 100 && r.height >= 24 && r.height < window.innerHeight * 0.45;
    });

    const importantTargets = Array.from(
      document.querySelectorAll("h1, main a, main button, form button, input[type='submit']"),
    ).slice(0, 20);

    for (const sticky of stickyEls) {
      const sr = sticky.getBoundingClientRect();
      for (const target of importantTargets) {
        if (sticky.contains(target) || target.contains(sticky) || !isVisible(target)) continue;
        const tr = target.getBoundingClientRect();
        const overlapX = Math.max(0, Math.min(sr.right, tr.right) - Math.max(sr.left, tr.left));
        const overlapY = Math.max(0, Math.min(sr.bottom, tr.bottom) - Math.max(sr.top, tr.top));
        const overlapArea = overlapX * overlapY;
        const targetArea = tr.width * tr.height;
        if (targetArea > 0 && overlapArea / targetArea >= 0.28) {
          stickyObstructions.push({
            stickySelector: shortSelector(sticky),
            coveredSelector: shortSelector(target),
            coveredText: clean(target.textContent ?? "").slice(0, 60),
            overlapRatio: Math.round((overlapArea / targetArea) * 100) / 100,
          });
          if (stickyObstructions.length >= 3) break;
        }
      }
      if (stickyObstructions.length >= 3) break;
    }

    // 6. Small mobile tap targets for primary conversion CTAs
    const smallTapTargets: RawDomInspection["smallTapTargets"] = [];
    if (mobileFlag) {
      const ctas = Array.from(document.querySelectorAll("main a, main button, header a"));
      for (const el of ctas) {
        if (!isVisible(el)) continue;
        const txt = clean(el.textContent ?? "");
        const cs = getComputedStyle(el);
        const looksBtn =
          el.tagName === "BUTTON" ||
          /\b(btn|button|cta)\b/i.test(String(el.className)) ||
          /(book|réserv|reserve|contact|whatsapp|order|command|prix|tarif|buy|achet)/i.test(txt) ||
          (parseRgb(cs.backgroundColor)?.[3] ?? 0) > 0.2;
        if (!looksBtn || txt.length < 2) continue;
        const rect = el.getBoundingClientRect();
        if ((rect.height < 36 || rect.width < 36) && smallTapTargets.length < 4) {
          smallTapTargets.push({
            selector: shortSelector(el),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
            text: txt.slice(0, 60),
          });
        }
      }
    }

    // 7. Rendered images with naturalWidth === 0
    const brokenRenderedImages: RawDomInspection["brokenRenderedImages"] = [];
    const imgs = Array.from(document.querySelectorAll("img"));
    for (const img of imgs) {
      const src = img.getAttribute("src") || "";
      if (!src || src.startsWith("data:")) continue;
      const cs = getComputedStyle(img);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
      if (img.getAttribute("loading") === "lazy" && img.getBoundingClientRect().top > window.innerHeight * 1.5) {
        continue;
      }
      if (img.complete && img.naturalWidth === 0 && brokenRenderedImages.length < 5) {
        brokenRenderedImages.push({
          src: img.currentSrc || src,
          alt: img.getAttribute("alt") || "",
        });
      }
    }

    // 8. Measured layout shift
    const clsRaw = (window as unknown as { __siteAuditCls?: number }).__siteAuditCls;
    const clsScore =
      typeof clsRaw === "number" ? Math.round(clsRaw * 1000) / 1000 : null;

    return {
      docWidth,
      winWidth,
      overflowItems,
      typographySamples,
      distinctFontFamilies: Array.from(distinctFamiliesSet),
      fontLoadErrors,
      smallTextIssues,
      crampedLineHeights,
      contrastIssues,
      clippedItems,
      stickyObstructions,
      smallTapTargets,
      brokenRenderedImages,
      clsScore,
    };
  },
  { mobileFlag: isMobile, expectedVpWidth: expectedWidth },
  );
}

async function analyzeScreenshotsWithVision(
  screenshots: CapturedScreenshot[],
  siteUrl: string,
): Promise<CollectedEvidence[]> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || screenshots.length === 0) return [];

  const selected = screenshots.slice(0, 3);
  const validIds = new Set(selected.map((s) => s.id));

  const parts: Array<
    { text: string } | { inlineData: { mimeType: string; data: string } }
  > = [
    {
      text: `You are inspecting real screenshots rendered by Playwright for ${siteUrl}.
Screenshots provided (use exact screenshotId):
${selected.map((s) => `- ${s.id}: ${s.label} (${s.url})`).join("\n")}

Return VALID JSON ONLY:
{
  "observations": [
    {
      "screenshotId": string,
      "region": string,
      "severity": "high" | "medium" | "low",
      "titleEn": string,
      "titleFr": string,
      "observedDetailEn": string,
      "evidenceSummaryFr": string,
      "impactFr": string,
      "fixFr": string
    }
  ]
}

Strict rules:
- Report AT MOST 2 clear, high-confidence visual defects directly visible in these screenshots (contrast illegible, overlapping elements, cut-off text, broken layout, invisible CTA).
- If the layout looks clean and readable, return {"observations": []}.
- Do NOT critique font style out of personal taste.
- Every screenshotId MUST match one of the IDs listed above.`,
    },
  ];

  for (const s of selected) {
    const b64 = s.dataUrl.split(",")[1];
    if (!b64) continue;
    parts.push({ inlineData: { mimeType: "image/jpeg", data: b64 } });
  }

  const model = process.env.AI_MODEL || "gemini-3.5-flash-lite";
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        contents: [{ role: "user", parts }],
        generationConfig: {
          responseMimeType: "application/json",
          maxOutputTokens: 2048,
        },
      }),
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!res.ok) return [];

  const data = await res.json();
  const raw: string = (data.candidates?.[0]?.content?.parts ?? [])
    .map((p: { text?: string }) => p.text ?? "")
    .join("");
  const parsed = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as {
    observations?: Array<{
      screenshotId?: string;
      region?: string;
      severity?: Severity;
      titleEn?: string;
      titleFr?: string;
      observedDetailEn?: string;
      evidenceSummaryFr?: string;
      impactFr?: string;
      fixFr?: string;
    }>;
  };

  const out: CollectedEvidence[] = [];
  for (const obs of (parsed.observations ?? []).slice(0, 2)) {
    if (!obs.screenshotId || !validIds.has(obs.screenshotId)) continue;
    const shot = selected.find((s) => s.id === obs.screenshotId)!;
    if (!obs.titleFr || !obs.evidenceSummaryFr) continue;

    out.push({
      id: `ev-visual-ai-${out.length + 1}`,
      group: "visual-fonts",
      category: "conversion",
      subCategory: "visual-layout",
      status: "Candidate",
      sourceUrl: shot.url,
      observedText: `[Vision observation on ${shot.id} (${obs.region ?? "viewport"})]: ${obs.observedDetailEn ?? obs.evidenceSummaryFr}`,
      screenshotId: shot.id,
      screenshotRegion: obs.region ?? "viewport",
      method: "visual",
      severity: obs.severity ?? "medium",
      confidence: "low",
      commercialImpact: obs.impactFr ?? "Visually noticeable defect in rendered screenshot.",
      suggestedFix: obs.fixFr ?? "Inspect screenshot and adjust CSS layout.",
      requiresHumanConfirmation: true,
      titleEn: obs.titleEn ?? "Visual defect observed in screenshot (requires confirmation)",
      titleFr: obs.titleFr,
      evidenceSummaryFr: obs.evidenceSummaryFr,
      impactFr: obs.impactFr ?? "Peut gêner la lecture ou la confiance sur l'écran concerné.",
      recommendedFixFr: obs.fixFr ?? "Corriger l'affichage sur cette section.",
      isQuickFix: true,
      rootProblemKey: `visual-ai-${shot.id}-${out.length}`,
    });
  }

  return out;
}

export async function collectVisualAndFonts(
  primaryUrl: string,
  crawledPages: CrawledPage[],
  deps?: {
    skipSsrfCheck?: boolean;
    dnsCache?: Map<string, boolean>;
    disableVisionModel?: boolean;
  },
): Promise<VisualCollectorResult> {
  const screenshots: CapturedScreenshot[] = [];
  const consoleErrors: string[] = [];
  const failedNetworkRequests: string[] = [];
  const fontErrors: string[] = [];
  const typographySamples: TypographySample[] = [];
  const evidence: CollectedEvidence[] = [];
  let maxCls: number | null = null;
  let checkedTargets = 0;

  let browser: Browser | null = null;
  const startedAt = Date.now();

  try {
    browser = await chromium.launch({
      headless: true,
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
        "--disable-gpu",
      ],
    });

    const targets = selectVisualTargets(primaryUrl, crawledPages);
    const seenSubCategories = new Set<string>();

    for (let idx = 0; idx < targets.length; idx++) {
      if (Date.now() - startedAt > VISUAL_LIMITS.totalTimeoutMs) break;
      const target = targets[idx];
      const isMobile = target.viewport === "mobile";
      const vp = isMobile ? VISUAL_LIMITS.mobileViewport : VISUAL_LIMITS.desktopViewport;

      let context: BrowserContext | null = null;
      try {
        context = await browser.newContext({
          viewport: vp,
          isMobile,
          hasTouch: isMobile,
          deviceScaleFactor: isMobile ? 2 : 1,
          ignoreHTTPSErrors: false,
          userAgent: isMobile
            ? "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1 SITEAuditAI/2.0"
            : "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 SITEAuditAI/2.0",
        });

        await context.addInitScript(() => {
          (window as unknown as { __siteAuditCls?: number }).__siteAuditCls = 0;
          try {
            const po = new PerformanceObserver((list) => {
              for (const entry of list.getEntries() as Array<
                PerformanceEntry & { value?: number; hadRecentInput?: boolean }
              >) {
                if (!entry.hadRecentInput && typeof entry.value === "number") {
                  (window as unknown as { __siteAuditCls?: number }).__siteAuditCls =
                    ((window as unknown as { __siteAuditCls?: number }).__siteAuditCls ?? 0) +
                    entry.value;
                }
              }
            });
            po.observe({ type: "layout-shift", buffered: true });
          } catch {
            // ignore unsupported
          }
        });

        if (!deps?.skipSsrfCheck) {
          await context.route("**/*", async (route) => {
            const reqUrl = route.request().url();
            if (/^(?:data|blob):/i.test(reqUrl)) {
              await route.continue();
              return;
            }
            try {
              await assertPublicUrl(reqUrl, deps?.dnsCache);
              await route.continue();
            } catch {
              await route.abort("blockedbyclient");
            }
          });
        }

        const page = await context.newPage();
        page.setDefaultTimeout(VISUAL_LIMITS.pageTimeoutMs);

        const localConsoleErrors: string[] = [];
        const localFailedReqs: string[] = [];

        page.on("console", (msg) => {
          if (msg.type() === "error") {
            const txt = msg.text().slice(0, 140);
            if (txt && !localConsoleErrors.includes(txt)) localConsoleErrors.push(txt);
          }
        });
        page.on("requestfailed", (req) => {
          const failureText = req.failure()?.errorText ?? "failed";
          if (failureText === "net::ERR_BLOCKED_BY_CLIENT" || failureText === "net::ERR_ABORTED") {
            return;
          }
          const rType = req.resourceType();
          if (["document", "script", "stylesheet", "image", "font"].includes(rType)) {
            const entry = `${rType}: ${req.url().slice(0, 110)} (${failureText})`;
            if (!localFailedReqs.includes(entry)) localFailedReqs.push(entry);
          }
        });

        await page.goto(target.url, {
          waitUntil: "domcontentloaded",
          timeout: VISUAL_LIMITS.pageTimeoutMs,
        });
        await page
          .waitForLoadState("networkidle", { timeout: 3500 })
          .catch(() => {});
        await page.waitForTimeout(450);

        checkedTargets++;

        const shotId =
          idx === 0
            ? "shot-home-mobile"
            : idx === 1
              ? "shot-home-desktop"
              : `shot-sub-${idx}`;

        if (screenshots.length < VISUAL_LIMITS.maxScreenshots) {
          const buf = await page.screenshot({
            type: "jpeg",
            quality: 68,
            fullPage: false,
          });
          screenshots.push({
            id: shotId,
            url: target.url,
            viewport: target.viewport,
            label: target.label,
            dataUrl: `data:image/jpeg;base64,${buf.toString("base64")}`,
            width: vp.width,
            height: vp.height,
          });
        }

        const dom = await runDomVisualInspection(page, isMobile, vp.width);

        for (const ce of localConsoleErrors) {
          if (!consoleErrors.includes(ce)) consoleErrors.push(ce);
        }
        for (const fr of localFailedReqs) {
          if (!failedNetworkRequests.includes(fr)) failedNetworkRequests.push(fr);
        }
        for (const fe of dom.fontLoadErrors) {
          if (!fontErrors.includes(fe)) fontErrors.push(fe);
        }
        if (idx === 0) {
          typographySamples.push(...dom.typographySamples);
        }
        if (dom.clsScore !== null) {
          maxCls = maxCls === null ? dom.clsScore : Math.max(maxCls, dom.clsScore);
        }

        // Convert measured DOM defects into EvidenceItems
        if (
          (dom.docWidth > dom.winWidth + 4 || dom.docWidth > vp.width + 8) &&
          !seenSubCategories.has(`overflow-${target.viewport}-${target.url}`)
        ) {
          seenSubCategories.add(`overflow-${target.viewport}-${target.url}`);
          const culprit = dom.overflowItems[0];
          evidence.push({
            id: `ev-visual-overflow-${idx}`,
            group: "visual-fonts",
            category: "conversion",
            subCategory: "horizontal-overflow",
            status: "Confirmed",
            sourceUrl: target.url,
            observedText: `Horizontal overflow measured on ${target.label}: document width=${dom.docWidth}px vs viewport=${vp.width}px${
              culprit ? ` (widest offending element: ${culprit.selector}, right=${culprit.rightPx}px)` : ""
            }.`,
            selector: culprit?.selector,
            metricValue: `${dom.docWidth}px / ${vp.width}px`,
            screenshotId: shotId,
            screenshotRegion: isMobile ? "Viewport mobile horizontal" : "Viewport desktop",
            method: "visual",
            severity: isMobile ? "high" : "medium",
            confidence: "high",
            commercialImpact:
              "Horizontal overflow creates awkward sideways scrolling and pushes content off-screen on smartphones.",
            suggestedFix:
              "Constrain overflowing containers with max-width: 100% or responsive flex/grid rules.",
            requiresHumanConfirmation: false,
            titleEn: `Horizontal overflow on ${target.label} (${dom.docWidth}px > ${vp.width}px)`,
            titleFr: `Débordement horizontal détecté sur ${isMobile ? "mobile" : "bureau"}`,
            evidenceSummaryFr: `Sur ${target.url} (${vp.width}px), la largeur rendue atteint ${dom.docWidth} px${
              culprit ? ` (élément : ${culprit.selector})` : ""
            }.`,
            impactFr:
              "Les visiteurs doivent scroller latéralement ou voient des blocs coupés sur smartphone.",
            recommendedFixFr:
              "Corriger la largeur des conteneurs qui dépassent (max-width: 100%, overflow-x).",
            isQuickFix: true,
            rootProblemKey: "visual-horizontal-overflow",
          });
        }

        if (dom.smallTextIssues.length > 0 && !seenSubCategories.has("small-body-text")) {
          seenSubCategories.add("small-body-text");
          const s = dom.smallTextIssues[0];
          evidence.push({
            id: `ev-visual-small-text-${idx}`,
            group: "visual-fonts",
            category: "conversion",
            subCategory: "small-body-text",
            status: "Confirmed",
            sourceUrl: target.url,
            observedText: `Tiny mobile text (${s.fontSizePx}px on ${s.selector}) on ${target.url}: "${s.text}".`,
            selector: s.selector,
            metricValue: `${s.fontSizePx}px`,
            screenshotId: shotId,
            method: "visual",
            severity: s.fontSizePx < 10.5 ? "high" : "medium",
            confidence: "high",
            commercialImpact:
              "Text under 12px on mobile forces visitors to pinch-zoom to read offers or prices.",
            suggestedFix: "Increase mobile font size for body text and prices to at least 14px–16px.",
            requiresHumanConfirmation: false,
            titleEn: `Body/price text too small on mobile (${s.fontSizePx}px)`,
            titleFr: `Texte ou tarif trop petit sur mobile (${s.fontSizePx} px)`,
            evidenceSummaryFr: `Police mesurée à ${s.fontSizePx} px sur ${s.selector} (${target.url}) pour « ${s.text} ».`,
            impactFr: "Les visiteurs mobiles peinent à lire les tarifs ou descriptions sans zoomer.",
            recommendedFixFr: "Passer la taille de police mobile à 14–16 px minimum.",
            isQuickFix: true,
            rootProblemKey: "visual-small-text",
          });
        }

        if (dom.contrastIssues.length > 0 && !seenSubCategories.has("weak-contrast")) {
          seenSubCategories.add("weak-contrast");
          const c = dom.contrastIssues[0];
          evidence.push({
            id: `ev-visual-contrast-${idx}`,
            group: "visual-fonts",
            category: "conversion",
            subCategory: "weak-contrast",
            status: c.ratio < c.minRequired - 0.8 ? "Confirmed" : "Candidate",
            sourceUrl: target.url,
            observedText: `Low WCAG contrast ratio ${c.ratio}:1 (minimum ${c.minRequired}:1) on ${c.selector} (${c.fg} on ${c.bg}, ${c.fontSizePx}px): "${c.text}".`,
            selector: c.selector,
            metricValue: `${c.ratio}:1`,
            screenshotId: shotId,
            method: "visual",
            severity: c.ratio < 2.8 ? "high" : "medium",
            confidence: "high",
            commercialImpact:
              "Low text contrast makes key copy or calls to action hard to read outdoors on phone screens.",
            suggestedFix: "Darken text or adjust button/background colors to meet at least 4.5:1 WCAG AA contrast.",
            requiresHumanConfirmation: c.ratio >= c.minRequired - 0.8,
            titleEn: `Weak text/background contrast (${c.ratio}:1 on ${c.selector})`,
            titleFr: `Contraste texte/fond insuffisant (${c.ratio}:1)`,
            evidenceSummaryFr: `Contraste mesuré à ${c.ratio}:1 (seuil recommandé ${c.minRequired}:1) sur ${c.selector} (${c.fg} sur ${c.bg}) pour « ${c.text} ».`,
            impactFr: "Le texte se distingue mal sur écran lumineux ou mobile.",
            recommendedFixFr: "Renforcer le contraste entre le texte et son arrière-plan (ratio >= 4,5:1).",
            isQuickFix: true,
            rootProblemKey: "visual-weak-contrast",
          });
        }

        if (dom.crampedLineHeights.length > 0 && !seenSubCategories.has("cramped-line-height")) {
          seenSubCategories.add("cramped-line-height");
          const lh = dom.crampedLineHeights[0];
          evidence.push({
            id: `ev-visual-lineheight-${idx}`,
            group: "visual-fonts",
            category: "conversion",
            subCategory: "cramped-line-height",
            status: "Candidate",
            sourceUrl: target.url,
            observedText: `Cramped line height ratio ${lh.ratio} (${lh.lineHeightPx}px on ${lh.fontSizePx}px font) on ${lh.selector}: "${lh.text}".`,
            selector: lh.selector,
            metricValue: `${lh.ratio}`,
            screenshotId: shotId,
            method: "visual",
            severity: "low",
            confidence: "high",
            commercialImpact: "Tight vertical line spacing makes multi-line descriptions uncomfortable to scan.",
            suggestedFix: "Set body line-height to 1.4–1.6.",
            requiresHumanConfirmation: true,
            titleEn: `Cramped paragraph line height (${lh.ratio})`,
            titleFr: `Interligne trop serré sur les paragraphes (ratio ${lh.ratio})`,
            evidenceSummaryFr: `Sur ${lh.selector}, l'interligne mesuré est de ${lh.lineHeightPx} px pour une police de ${lh.fontSizePx} px.`,
            impactFr: "Les blocs de texte paraissent tassés et moins agréables à lire sur mobile.",
            recommendedFixFr: "Passer l'interligne CSS à 1,45–1,6.",
            isQuickFix: true,
          });
        }

        if (dom.clippedItems.length > 0 && !seenSubCategories.has("clipped-overlap")) {
          seenSubCategories.add("clipped-overlap");
          const cl = dom.clippedItems[0];
          evidence.push({
            id: `ev-visual-clipped-${idx}`,
            group: "visual-fonts",
            category: "conversion",
            subCategory: "clipped-overlap",
            status: "Confirmed",
            sourceUrl: target.url,
            observedText: `Text element ${cl.selector} is horizontally clipped (scrollWidth=${cl.scrollWidth}px > clientWidth=${cl.clientWidth}px): "${cl.text}".`,
            selector: cl.selector,
            metricValue: `${cl.scrollWidth}px > ${cl.clientWidth}px`,
            screenshotId: shotId,
            method: "visual",
            severity: "high",
            confidence: "high",
            commercialImpact: "Important headings or buttons are physically cut off on screen.",
            suggestedFix: "Allow text wrapping (white-space: normal / overflow-wrap) or reduce heading font size on small viewports.",
            requiresHumanConfirmation: false,
            titleEn: `Clipped heading or CTA text (${cl.selector})`,
            titleFr: `Titre ou bouton tronqué à l'écran sur ${isMobile ? "mobile" : "bureau"}`,
            evidenceSummaryFr: `L'élément ${cl.selector} déborde de son cadre (${cl.scrollWidth} px contre ${cl.clientWidth} px visibles) sur « ${cl.text} ».`,
            impactFr: "Le libellé du titre ou du bouton est coupé et perd en lisibilité.",
            recommendedFixFr: "Autoriser le retour à la ligne ou ajuster la taille sur petit écran.",
            isQuickFix: true,
            rootProblemKey: "visual-clipped-text",
          });
        }

        if (dom.stickyObstructions.length > 0 && !seenSubCategories.has("sticky-obstruction")) {
          seenSubCategories.add("sticky-obstruction");
          const st = dom.stickyObstructions[0];
          evidence.push({
            id: `ev-visual-sticky-${idx}`,
            group: "visual-fonts",
            category: "conversion",
            subCategory: "sticky-obstruction",
            status: "Confirmed",
            sourceUrl: target.url,
            observedText: `Fixed/sticky element (${st.stickySelector}) covers ${Math.round(st.overlapRatio * 100)}% of ${st.coveredSelector} ("${st.coveredText}") on ${target.label}.`,
            selector: st.stickySelector,
            screenshotId: shotId,
            method: "visual",
            severity: "high",
            confidence: "high",
            commercialImpact: "A sticky header or floating widget covers primary headlines or conversion buttons.",
            suggestedFix: "Add top/bottom spacing or reposition the sticky element so headings and CTAs remain unobstructed.",
            requiresHumanConfirmation: false,
            titleEn: `Sticky bar covers content or CTA (${st.stickySelector})`,
            titleFr: "Barre fixe ou flottante masquant un titre ou bouton",
            evidenceSummaryFr: `Sur ${target.url}, ${st.stickySelector} recouvre ${Math.round(st.overlapRatio * 100)} % de ${st.coveredSelector} (« ${st.coveredText} »).`,
            impactFr: "Un élément clé ou bouton d'action reste partiellement caché derrière la barre fixe.",
            recommendedFixFr: "Ajuster la hauteur ou les marges autour de l'élément fixe.",
            isQuickFix: true,
            rootProblemKey: "visual-sticky-obstruction",
          });
        }

        if (dom.smallTapTargets.length > 0 && !seenSubCategories.has("small-tap-target")) {
          seenSubCategories.add("small-tap-target");
          const tt = dom.smallTapTargets[0];
          evidence.push({
            id: `ev-visual-tap-${idx}`,
            group: "visual-fonts",
            category: "conversion",
            subCategory: "small-tap-target",
            status: "Candidate",
            sourceUrl: target.url,
            observedText: `Mobile CTA tap target "${tt.text}" (${tt.selector}) measures ${tt.width}x${tt.height}px (recommended >= 44x40px for thumb tapping).`,
            selector: tt.selector,
            metricValue: `${tt.width}x${tt.height}px`,
            screenshotId: shotId,
            method: "visual",
            severity: "medium",
            confidence: "high",
            commercialImpact: "Undersized buttons or links are hard to tap accurately on a phone.",
            suggestedFix: "Increase button padding so touch height reaches at least 44px.",
            requiresHumanConfirmation: true,
            titleEn: `Small mobile CTA tap target (${tt.width}x${tt.height}px)`,
            titleFr: `Zone tactile trop petite pour le bouton « ${tt.text} » (${tt.width}x${tt.height} px)`,
            evidenceSummaryFr: `Le bouton « ${tt.text} » sur ${target.url} mesure ${tt.width}×${tt.height} px sur mobile.`,
            impactFr: "Sur smartphone, un bouton trop étroit ou bas augmente les clics manqués.",
            recommendedFixFr: "Augmenter le padding vertical/horizontal pour atteindre au moins 44 px de hauteur.",
            isQuickFix: true,
          });
        }

        if (dom.brokenRenderedImages.length > 0 && !seenSubCategories.has("zero-size-image")) {
          seenSubCategories.add("zero-size-image");
          const bi = dom.brokenRenderedImages[0];
          evidence.push({
            id: `ev-visual-zero-img-${idx}`,
            group: "visual-fonts",
            category: "technical",
            subCategory: "zero-size-image",
            status: "Confirmed",
            sourceUrl: target.url,
            observedText: `Rendered <img> failed in browser with naturalWidth=0 on ${target.url}: ${bi.src} (alt: "${bi.alt || "none"}").`,
            linkDestination: bi.src,
            screenshotId: shotId,
            method: "visual",
            severity: "high",
            confidence: "high",
            commercialImpact: "Visible broken image placeholder hurts perceived quality.",
            suggestedFix: "Fix the image asset URL or re-upload the image file.",
            requiresHumanConfirmation: false,
            titleEn: "Image fails to render in browser (naturalWidth = 0)",
            titleFr: "Image affichée cassée dans le navigateur (largeur nulle)",
            evidenceSummaryFr: `Sur ${target.url}, le visuel ${bi.src} affiche une largeur naturelle de 0 px.`,
            impactFr: "Le navigateur affiche une icône d'image cassée à la place du visuel.",
            recommendedFixFr: "Rétablir le fichier image ou corriger son chemin.",
            isQuickFix: true,
            rootProblemKey: `broken-img-${bi.src}`,
          });
        }

        if (dom.fontLoadErrors.length > 0 && !seenSubCategories.has("webfont-failure")) {
          seenSubCategories.add("webfont-failure");
          evidence.push({
            id: `ev-visual-font-error-${idx}`,
            group: "visual-fonts",
            category: "technical",
            subCategory: "webfont-failure",
            status: "Confirmed",
            sourceUrl: target.url,
            observedText: `Browser reported webfont loading error(s) on ${target.url}: ${dom.fontLoadErrors.slice(0, 3).join(", ")}.`,
            screenshotId: shotId,
            method: "visual",
            severity: "medium",
            confidence: "high",
            commercialImpact: "Failed webfont downloads fall back to unstyled system fonts and shift layout.",
            suggestedFix: "Verify WOFF2 font paths, CORS headers, or self-host the webfonts.",
            requiresHumanConfirmation: false,
            titleEn: "Webfont failed to load in browser",
            titleFr: "Erreur de chargement d'une police web (webfont)",
            evidenceSummaryFr: `Polices signalées en erreur par document.fonts : ${dom.fontLoadErrors.slice(0, 2).join(", ")}.`,
            impactFr: "Le site bascule vers une police système par défaut.",
            recommendedFixFr: "Corriger le chargement ou les en-têtes CORS des fichiers de police.",
            isQuickFix: true,
          });
        }

        if (dom.distinctFontFamilies.length >= 4 && !seenSubCategories.has("font-inconsistency")) {
          seenSubCategories.add("font-inconsistency");
          evidence.push({
            id: `ev-visual-font-inconsistent-${idx}`,
            group: "visual-fonts",
            category: "conversion",
            subCategory: "font-inconsistency",
            status: "Candidate",
            sourceUrl: target.url,
            observedText: `Measured ${dom.distinctFontFamilies.length} distinct primary font families across key roles on ${target.url}: ${dom.distinctFontFamilies.join(", ")}.`,
            screenshotId: shotId,
            method: "visual",
            severity: "low",
            confidence: "medium",
            commercialImpact: "Mixing too many unrelated typefaces weakens visual hierarchy and slows font downloads.",
            suggestedFix: "Standardize typography to 1–2 complementary font families.",
            requiresHumanConfirmation: true,
            titleEn: `Multiple distinct font families (${dom.distinctFontFamilies.length}) detected`,
            titleFr: `Multiplication des polices (${dom.distinctFontFamilies.length} familles distinctes mesurées)`,
            evidenceSummaryFr: `Familles mesurées sur ${target.url} : ${dom.distinctFontFamilies.join(", ")}.`,
            impactFr: "L'identité visuelle paraît moins cohérente et le chargement de polices est plus lourd.",
            recommendedFixFr: "Unifier la charte typographique autour de 1 ou 2 polices maximum.",
            isQuickFix: true,
          });
        }
      } catch (targetErr) {
        console.warn("Visual target render error:", target.url, targetErr);
      } finally {
        await context?.close().catch(() => {});
      }
    }

    if (checkedTargets === 0) {
      return {
        screenshots,
        consoleErrors,
        failedNetworkRequests,
        fontErrors,
        typographySamples,
        clsScore: null,
        checkedTargets: 0,
        notVerifiedReason: "Playwright could not complete rendering any target page.",
        evidence: [
          {
            id: "ev-visual-not-verified",
            group: "visual-fonts",
            category: "technical",
            subCategory: "visual-not-verified",
            status: "Not verified",
            sourceUrl: primaryUrl,
            observedText:
              "Playwright visual rendering timed out or failed before capturing viewport metrics; visual layout and fonts require manual inspection.",
            method: "visual",
            severity: "low",
            confidence: "low",
            commercialImpact: "Visual inspection could not be completed automatically.",
            suggestedFix: "Open the site manually on a mobile phone and desktop browser.",
            requiresHumanConfirmation: true,
            titleEn: "Visual & font inspection not verified",
            titleFr: "Contrôle visuel et typographique non vérifié",
            evidenceSummaryFr: "Le rendu navigateur n'a pas abouti dans le délai imparti.",
            impactFr: "Impossible de conclure automatiquement sur la mise en page.",
            recommendedFixFr: "Vérifier manuellement sur smartphone et ordinateur.",
          },
        ],
      };
    }

    // Report significant observed layout shift
    if (maxCls !== null && maxCls >= 0.15) {
      evidence.push({
        id: "ev-visual-cls",
        group: "visual-fonts",
        category: "technical",
        subCategory: "layout-shift",
        status: "Confirmed",
        sourceUrl: primaryUrl,
        observedText: `Browser PerformanceObserver recorded cumulative layout shift (CLS) of ${maxCls} after initial render.`,
        metricValue: `${maxCls}`,
        screenshotId: screenshots[0]?.id,
        method: "visual",
        severity: maxCls >= 0.25 ? "high" : "medium",
        confidence: "high",
        commercialImpact: "Elements jump unexpectedly during load, causing mis-taps on mobile.",
        suggestedFix: "Set explicit width/height attributes on images and reserve space for banners/fonts.",
        requiresHumanConfirmation: false,
        titleEn: `Visible layout shift after load (CLS ${maxCls})`,
        titleFr: `Décalage visuel observé au chargement (CLS ${maxCls})`,
        evidenceSummaryFr: `Un décalage cumulé de mise en page de ${maxCls} a été observé après le chargement initial.`,
        impactFr: "Des éléments bougent sous le doigt pendant le chargement.",
        recommendedFixFr: "Fixer les dimensions des images et réserver l'espace des blocs dynamiques.",
        isQuickFix: true,
      });
    }

    // Optional vision model review ONLY when screenshots exist and key configured
    if (!deps?.disableVisionModel && screenshots.length > 0 && process.env.GEMINI_API_KEY) {
      try {
        const aiVisualObs = await analyzeScreenshotsWithVision(screenshots, primaryUrl);
        evidence.push(...aiVisualObs);
      } catch (visionErr) {
        console.warn("Vision screenshot observation skipped:", visionErr);
      }
    }

    // If visual inspection ran cleanly with no defects found, record a Pass summary item
    const hasVisualIssue = evidence.some((e) => !e.isPositive && e.status !== "Not verified");
    if (!hasVisualIssue && typographySamples.length > 0) {
      const h1Sample = typographySamples.find((s) => s.role === "H1");
      const bodySample = typographySamples.find((s) => s.role === "Body");
      const summaryParts = [
        `Rendered ${checkedTargets} viewport(s) without horizontal overflow or clipped headings`,
        h1Sample ? `H1=${h1Sample.fontFamily} ${h1Sample.fontSizePx}px` : null,
        bodySample ? `Body=${bodySample.fontFamily} ${bodySample.fontSizePx}px` : null,
      ].filter(Boolean);

      evidence.push({
        id: "ev-visual-pass",
        group: "visual-fonts",
        category: "technical",
        subCategory: "visual-summary",
        status: "Pass",
        sourceUrl: primaryUrl,
        observedText: `${summaryParts.join("; ")}.`,
        screenshotId: screenshots[0]?.id,
        method: "visual",
        severity: "low",
        confidence: "high",
        commercialImpact: "Mobile and desktop layouts rendered cleanly without detected overflow or tiny text.",
        suggestedFix: "Maintain current responsive layout breakpoints.",
        requiresHumanConfirmation: false,
        isPositive: true,
        titleEn: "Mobile and desktop rendering passed visual checks",
        titleFr: "Affichage mobile et bureau propre sans débordement détecté",
        evidenceSummaryFr: `${summaryParts.join(" — ")}.`,
        impactFr: "Les pages clés restent lisibles sur mobile (390 px) et sur ordinateur.",
        recommendedFixFr: "Conserver cette mise en page responsive.",
      });
    }

    return {
      screenshots,
      consoleErrors,
      failedNetworkRequests,
      fontErrors,
      typographySamples,
      clsScore: maxCls,
      checkedTargets,
      evidence,
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.warn("Visual collector unavailable:", reason);
    return {
      screenshots,
      consoleErrors,
      failedNetworkRequests,
      fontErrors,
      typographySamples,
      clsScore: null,
      checkedTargets,
      notVerifiedReason: reason,
      evidence: [
        {
          id: "ev-visual-not-verified",
          group: "visual-fonts",
          category: "technical",
          subCategory: "visual-not-verified",
          status: "Not verified",
          sourceUrl: primaryUrl,
          observedText: `Playwright visual collector unavailable (${reason}); mobile fonts, contrast, and layout require manual browser verification.`,
          method: "visual",
          severity: "low",
          confidence: "low",
          commercialImpact: "Visual/font checks could not run automatically.",
          suggestedFix: "Verify layout and typography manually in Chrome DevTools mobile view.",
          requiresHumanConfirmation: true,
          titleEn: "Visual & font collector unavailable (not verified)",
          titleFr: "Contrôle visuel navigateur indisponible (non vérifié)",
          evidenceSummaryFr: "L'inspection Playwright n'a pas pu s'exécuter dans cet environnement.",
          impactFr: "Les mesures visuelles n'ont pas été relevées ; ne pas en déduire une erreur du site.",
          recommendedFixFr: "Vérifier l'affichage mobile manuellement dans le navigateur.",
        },
      ],
    };
  } finally {
    await browser?.close().catch(() => {});
  }
}
