import { existsSync } from "node:fs";
import path from "node:path";
import PDFDocument from "pdfkit";
import type {
  AuditReport,
  Finding,
  ProspectInfo,
  TechnicalCheckResult,
} from "@/components/audit/types";
import {
  buildPdfFilename,
  CONTACT_EMAIL,
  CONTACT_WHATSAPP_DISPLAY,
  CONTACT_WHATSAPP_URL,
  sanitizeTerms,
} from "./emailUtils";
import {
  ARABIC_CHAR_RE,
  cleanSpaces,
  CONFIDENCE_FR,
  ensureSentencePeriod,
  fitCompleteSentences,
  formatMetricValueFr,
  formatScopeFr,
  formatSeverityConfidenceFr,
  getMetricMetaFr,
  getQualitativeExplanationFr,
  isLikelyEnglishProse,
  RATING_FR,
  RAW_INTERNAL_EVIDENCE_RE,
  removeEllipses,
  sanitizeFindingEvidenceFr,
  sanitizeFindingFixFr,
  sanitizePositiveForClientFr,
  translateDiagnosticFr,
  translateTechnicalCheckFr,
  TRUNCATION_ELLIPSIS_RE,
} from "./pdfTextFr";
import { selectTopFindings } from "./reportStatus";
import { validateReport } from "./validateReport";

const A4_WIDTH = 595.28;
const A4_HEIGHT = 841.89;
const MARGIN_X = 36;
const CONTENT_W = A4_WIDTH - MARGIN_X * 2;
const FOOTER_Y = A4_HEIGHT - 26;
const PAGE_BOTTOM_Y = A4_HEIGHT - 38;

const COLOR_BLACK = "#060606";
const COLOR_DARK_SURFACE = "#121212";
const COLOR_GOLD = "#FED409";
const COLOR_WHITE = "#FFFFFF";
const COLOR_TEXT = "#18181B";
const COLOR_MUTED = "#52525B";
const COLOR_BORDER = "#E4E4E7";
const COLOR_CARD_BG = "#FAFAFA";
const COLOR_PASS_BG = "#ECFDF5";
const COLOR_PASS_BORDER = "#A7F3D0";
const COLOR_PASS_TEXT = "#065F46";
const COLOR_WARN_BG = "#FFFBEB";
const COLOR_WARN_BORDER = "#FDE68A";
const COLOR_WARN_TEXT = "#92400E";
const COLOR_FAIL_BG = "#FEF2F2";
const COLOR_FAIL_BORDER = "#FECACA";
const COLOR_FAIL_TEXT = "#991B1B";
const COLOR_NEUTRAL_BG = "#F4F4F5";
const COLOR_NEUTRAL_TEXT = "#52525B";

const FONTS_DIR = path.join(process.cwd(), "src", "assets", "fonts");
const FONT_PATHS = {
  sans: path.join(FONTS_DIR, "NotoSans-Regular.ttf"),
  sansBold: path.join(FONTS_DIR, "NotoSans-Bold.ttf"),
  arabic: path.join(FONTS_DIR, "NotoSansArabic-Regular.ttf"),
  arabicBold: path.join(FONTS_DIR, "NotoSansArabic-Bold.ttf"),
};

const OWNERSHIP_STATEMENT =
  "Ce document vous appartient : vous pouvez l'utiliser librement en interne ou avec le prestataire de votre choix.";

export type GeneratedPdfResult = {
  buffer: Buffer;
  filename: string;
  pageCount: number;
  includedFindingIds: string[];
  pageFillRatios: number[];
  pageNumberLabels: string[];
  hasGeneratedLogo: boolean;
  arabicMode: "embedded-font" | "french-description" | "none";
  renderedTexts: string[];
  validationWarnings: string[];
};

type DensityLevel = 0 | 1 | 2;

type DensityConfig = {
  bodySize: number;
  smallSize: number;
  cardPad: number;
  sectionGap: number;
  lineGap: number;
  includeFullLedger: boolean;
  includeMetricsTable: boolean;
  screenshotW: number;
  screenshotH: number;
};

type TextTracker = {
  items: string[];
  pageNumberLabels: string[];
};

type FontWithGlyphs = {
  font?: {
    hasGlyphForCodePoint?: (cp: number) => boolean;
  };
};

function getDensityConfig(level: DensityLevel, findingCount: number): DensityConfig {
  if (level === 0) {
    return {
      bodySize: findingCount === 1 ? 8.3 : 8.0,
      smallSize: 7.2,
      cardPad: 8,
      sectionGap: 9,
      lineGap: 1.3,
      includeFullLedger: true,
      includeMetricsTable: true,
      screenshotW: 164,
      screenshotH: 222,
    };
  }
  if (level === 1) {
    return {
      bodySize: 7.6,
      smallSize: 6.9,
      cardPad: 7,
      sectionGap: 7,
      lineGap: 1.1,
      includeFullLedger: true,
      includeMetricsTable: true,
      screenshotW: 146,
      screenshotH: 196,
    };
  }
  return {
    bodySize: 7.2,
    smallSize: 6.5,
    cardPad: 6,
    sectionGap: 5,
    lineGap: 0.9,
    includeFullLedger: findingCount === 1,
    includeMetricsTable: findingCount <= 2,
    screenshotW: 128,
    screenshotH: 168,
  };
}

function createConfiguredDocument(companyDisplay: string): PDFKit.PDFDocument {
  for (const fontPath of Object.values(FONT_PATHS)) {
    if (!existsSync(fontPath)) {
      throw new Error(`Required PDF font missing at ${fontPath}`);
    }
  }

  const doc = new PDFDocument({
    size: "A4",
    margin: 0,
    autoFirstPage: false,
    bufferPages: true,
    info: {
      Title: `${companyDisplay} — audit ciblé du site`,
      Author: "Younes Mazouz — Code by Emazouz",
    },
  });

  doc.registerFont("sans", FONT_PATHS.sans);
  doc.registerFont("sansBold", FONT_PATHS.sansBold);
  doc.registerFont("arabic", FONT_PATHS.arabic);
  doc.registerFont("arabicBold", FONT_PATHS.arabicBold);

  return doc;
}

function hasAllArabicGlyphs(doc: PDFKit.PDFDocument, sampleText: string): boolean {
  const chars = [...sampleText].filter((ch) => ARABIC_CHAR_RE.test(ch));
  if (!chars.length) return true;
  doc.font("arabic");
  const fontObj = (doc as unknown as { _font?: FontWithGlyphs })._font?.font;
  if (typeof fontObj?.hasGlyphForCodePoint !== "function") {
    return false;
  }
  for (const ch of chars) {
    const cp = ch.codePointAt(0);
    if (cp === undefined || !fontObj.hasGlyphForCodePoint(cp)) {
      return false;
    }
  }
  return true;
}

function wrapLongTokens(
  doc: PDFKit.PDFDocument,
  text: string,
  maxWidth: number,
  fontName: string,
  fontSize: number,
): string {
  doc.font(fontName).fontSize(fontSize);
  const words = text.split(" ");
  const out: string[] = [];

  for (const word of words) {
    if (doc.widthOfString(word) <= maxWidth) {
      out.push(word);
      continue;
    }
    let chunk = "";
    for (const ch of word) {
      const next = chunk + ch;
      if (chunk.length > 0 && doc.widthOfString(next) > maxWidth - 4) {
        out.push(chunk);
        chunk = ch;
      } else {
        chunk = next;
      }
    }
    if (chunk) out.push(chunk);
  }
  return out.join(" ");
}

type ScriptSegment = {
  isArabic: boolean;
  text: string;
};

/**
 * Separates Arabic runs from Latin runs cleanly so NotoSansArabic (with OpenType rtla)
 * only renders Arabic characters/punctuation, and NotoSans renders Latin/French text.
 * Never drops glyphs across scripts.
 */
function splitScriptSegments(input: string): ScriptSegment[] {
  const clean = cleanSpaces(input);
  if (!clean) return [];
  if (!ARABIC_CHAR_RE.test(clean)) return [{ isArabic: false, text: clean }];

  // Isolate French guillemets and vertical pipes so Latin punctuation stays on NotoSans
  const spaced = clean
    .replace(/([«»|])/g, " $1 ")
    .replace(/\s+/g, " ")
    .trim();

  const tokens = spaced.split(/(\s+)/);
  const segments: ScriptSegment[] = [];

  for (const tok of tokens) {
    if (!tok) continue;
    const isWs = /^\s+$/.test(tok);
    const hasAr = ARABIC_CHAR_RE.test(tok);
    const hasLat = /[A-Za-z0-9À-ÿ«»|]/.test(tok);

    let targetArabic: boolean;
    if (hasAr && !hasLat) {
      targetArabic = true;
    } else if (hasLat && !hasAr) {
      targetArabic = false;
    } else if (isWs) {
      targetArabic = segments.length > 0 ? segments[segments.length - 1].isArabic : false;
    } else {
      // Split mixed token char-by-char so zero glyph boxes can occur
      const chars = [...tok];
      for (const ch of chars) {
        const chAr = ARABIC_CHAR_RE.test(ch);
        const last = segments[segments.length - 1];
        if (last && last.isArabic === chAr) {
          last.text += ch;
        } else {
          segments.push({ isArabic: chAr, text: ch });
        }
      }
      continue;
    }

    const last = segments[segments.length - 1];
    if (last && last.isArabic === targetArabic) {
      last.text += tok;
    } else {
      segments.push({ isArabic: targetArabic, text: tok });
    }
  }

  return segments
    .map((s) => ({ ...s, text: s.text.trim() }))
    .filter((s) => s.text.length > 0);
}

function measureMixedText(
  doc: PDFKit.PDFDocument,
  text: string,
  width: number,
  fontSize: number,
  bold = false,
  lineGap = 1.4,
): number {
  const segments = splitScriptSegments(text);
  if (!segments.length) return fontSize + 2;

  let total = 0;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const font = seg.isArabic
      ? bold
        ? "arabicBold"
        : "arabic"
      : bold
        ? "sansBold"
        : "sans";
    const safeText = seg.isArabic
      ? seg.text
      : wrapLongTokens(doc, seg.text, width, font, fontSize);
    doc.font(font).fontSize(fontSize);
    total += doc.heightOfString(safeText, {
      width,
      lineGap,
      features: seg.isArabic ? ["rtla"] : undefined,
    });
    if (i < segments.length - 1) total += 1.8;
  }
  return total;
}

function drawMixedText(
  doc: PDFKit.PDFDocument,
  text: string,
  x: number,
  y: number,
  width: number,
  fontSize: number,
  color: string,
  bold = false,
  lineGap = 1.4,
  tracker?: TextTracker,
  opts?: { align?: "left" | "center" | "right" },
): number {
  if (tracker) tracker.items.push(text);
  const segments = splitScriptSegments(text);
  let cursorY = y;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const font = seg.isArabic
      ? bold
        ? "arabicBold"
        : "arabic"
      : bold
        ? "sansBold"
        : "sans";
    const safeText = seg.isArabic
      ? seg.text
      : wrapLongTokens(doc, seg.text, width, font, fontSize);

    doc.font(font).fontSize(fontSize).fillColor(color);
    doc.text(safeText, x, cursorY, {
      width,
      lineGap,
      align: seg.isArabic ? "right" : opts?.align ?? "left",
      features: seg.isArabic ? ["rtla"] : undefined,
    });

    const h = doc.heightOfString(safeText, {
      width,
      lineGap,
      features: seg.isArabic ? ["rtla"] : undefined,
    });
    cursorY += h + (i < segments.length - 1 ? 1.8 : 0);
  }
  return cursorY;
}

function extractScreenshotBuffer(dataUrl: string | null): Buffer | null {
  if (!dataUrl) return null;
  const match = dataUrl.match(/^data:image\/(png|jpeg|jpg);base64,([A-Za-z0-9+/=]+)$/i);
  if (!match) return null;
  try {
    return Buffer.from(match[2], "base64");
  } catch {
    return null;
  }
}

function getStatusColors(status: "pass" | "warning" | "fail" | "not-measured") {
  if (status === "pass") {
    return { bg: COLOR_PASS_BG, border: COLOR_PASS_BORDER, text: COLOR_PASS_TEXT, label: "Validé" };
  }
  if (status === "warning") {
    return { bg: COLOR_WARN_BG, border: COLOR_WARN_BORDER, text: COLOR_WARN_TEXT, label: "À surveiller" };
  }
  if (status === "fail") {
    return { bg: COLOR_FAIL_BG, border: COLOR_FAIL_BORDER, text: COLOR_FAIL_TEXT, label: "À corriger" };
  }
  return { bg: COLOR_NEUTRAL_BG, border: COLOR_BORDER, text: COLOR_NEUTRAL_TEXT, label: "Non mesuré" };
}

function drawFooter(
  doc: PDFKit.PDFDocument,
  pageNumber: number,
  totalPages: number,
  tracker: TextTracker,
) {
  doc
    .moveTo(MARGIN_X, FOOTER_Y - 6)
    .lineTo(A4_WIDTH - MARGIN_X, FOOTER_Y - 6)
    .lineWidth(0.5)
    .stroke(COLOR_BORDER);
  doc
    .font("sans")
    .fontSize(7.4)
    .fillColor(COLOR_MUTED)
    .text(`Code by Emazouz — ${CONTACT_EMAIL}`, MARGIN_X, FOOTER_Y, {
      width: CONTENT_W / 2,
    });
  const label = `Page ${pageNumber}/${totalPages}`;
  tracker.pageNumberLabels.push(label);
  doc
    .font("sansBold")
    .fontSize(7.4)
    .fillColor(COLOR_TEXT)
    .text(label, MARGIN_X + CONTENT_W / 2, FOOTER_Y, {
      width: CONTENT_W / 2,
      align: "right",
    });
}

function drawHeader(
  doc: PDFKit.PDFDocument,
  companyDisplay: string,
  scopeDisplay: string,
  auditDateDisplay: string,
  tracker: TextTracker,
): number {
  const titleText = `${companyDisplay} — audit ciblé du site`;
  const subtitleText = `${scopeDisplay} · ${auditDateDisplay}`;

  const titleH = measureMixedText(doc, titleText, CONTENT_W, 15.5, true, 1.2);
  const subtitleH = measureMixedText(doc, subtitleText, CONTENT_W, 8.6, false, 1.2);
  const headerH = 44 + titleH + 4 + subtitleH + 13;

  doc.rect(0, 0, A4_WIDTH, headerH).fill(COLOR_BLACK);
  doc.rect(0, headerH, A4_WIDTH, 3).fill(COLOR_GOLD);

  // Pure text branding — NO logo, NO EM tile, NO monogram, NO decorative mark
  tracker.items.push("CODE BY EMAZOUZ");
  tracker.items.push("AUDIT DE SITE WEB — Document gratuit, sans engagement");
  doc
    .font("sansBold")
    .fontSize(9)
    .fillColor(COLOR_GOLD)
    .text("CODE BY EMAZOUZ", MARGIN_X, 14, { width: CONTENT_W });
  doc
    .font("sans")
    .fontSize(7.5)
    .fillColor("#D4D4D8")
    .text(
      "AUDIT DE SITE WEB — Document gratuit, sans engagement",
      MARGIN_X,
      26.5,
      { width: CONTENT_W },
    );

  let hy = 43;
  hy = drawMixedText(doc, titleText, MARGIN_X, hy, CONTENT_W, 15.5, COLOR_WHITE, true, 1.2, tracker);
  hy += 4;
  drawMixedText(doc, subtitleText, MARGIN_X, hy, CONTENT_W, 8.6, COLOR_GOLD, false, 1.2, tracker);

  return headerH;
}

function drawCompactPage2Header(
  doc: PDFKit.PDFDocument,
  companyDisplay: string,
  tracker: TextTracker,
): number {
  const titleText = `${companyDisplay} — plan d'action & vérifications`;
  const titleH = measureMixedText(doc, titleText, CONTENT_W - 85, 10, true, 1.1);
  const barH = Math.max(36, titleH + 22);

  doc.rect(0, 0, A4_WIDTH, barH).fill(COLOR_BLACK);
  doc.rect(0, barH, A4_WIDTH, 2.5).fill(COLOR_GOLD);

  drawMixedText(
    doc,
    titleText,
    MARGIN_X,
    Math.round((barH - titleH) / 2),
    CONTENT_W - 85,
    10,
    COLOR_WHITE,
    true,
    1.1,
    tracker,
  );
  doc
    .font("sansBold")
    .fontSize(7.8)
    .fillColor(COLOR_GOLD)
    .text("Code by Emazouz", A4_WIDTH - MARGIN_X - 82, Math.round((barH - 9) / 2), {
      width: 82,
      align: "right",
    });

  return barH;
}

function drawMetadataGrid(
  doc: PDFKit.PDFDocument,
  y: number,
  companyDisplay: string,
  cityOrType: string,
  url: string,
  auditDateDisplay: string,
  tracker: TextTracker,
): number {
  const colW = (CONTENT_W - 8) / 2;
  const companyMeta = cityOrType ? `${companyDisplay} (${cityOrType})` : companyDisplay;
  const safeUrl = cleanSpaces(url);

  const row1H =
    Math.max(
      measureMixedText(doc, companyMeta, colW - 16, 8.2, true, 1.15),
      measureMixedText(doc, safeUrl, colW - 16, 8.0, false, 1.15),
    ) + 21;
  const row2H = 34;

  const drawCell = (
    cx: number,
    cy: number,
    ch: number,
    label: string,
    val: string,
    boldVal: boolean,
    size = 8.1,
  ) => {
    doc.roundedRect(cx, cy, colW, ch, 4).fillAndStroke(COLOR_CARD_BG, COLOR_BORDER);
    doc
      .font("sansBold")
      .fontSize(6.7)
      .fillColor(COLOR_MUTED)
      .text(label.toUpperCase(), cx + 8, cy + 5);
    drawMixedText(doc, val, cx + 8, cy + 14.5, colW - 16, size, COLOR_TEXT, boldVal, 1.15, tracker);
  };

  drawCell(MARGIN_X, y, row1H, "Entreprise", companyMeta, true, 8.2);
  drawCell(MARGIN_X + colW + 8, y, row1H, "Site audité", safeUrl, false, 7.9);
  const nextY = y + row1H + 6;
  drawCell(MARGIN_X, nextY, row2H, "Date d'audit", auditDateDisplay, true, 8.1);
  drawCell(MARGIN_X + colW + 8, nextY, row2H, "Préparé par", "Younes Mazouz — Code by Emazouz", false, 8.0);
  return nextY + row2H;
}

function drawAboveTheFoldScreenshot(
  doc: PDFKit.PDFDocument,
  screenshotBuf: Buffer,
  x: number,
  y: number,
  boxW: number,
  boxH: number,
  auditDateDisplay: string,
  tracker: TextTracker,
) {
  doc.roundedRect(x, y, boxW, boxH, 5).fillAndStroke(COLOR_CARD_BG, COLOR_BORDER);

  const captionH = 22;
  const pad = 7;
  const frameX = x + pad;
  const frameY = y + pad;
  const frameW = boxW - pad * 2;
  const frameH = boxH - pad * 2 - captionH;

  doc.roundedRect(frameX, frameY, frameW, frameH, 4).fillAndStroke("#FFFFFF", COLOR_BORDER);

  try {
    const opener = doc as unknown as {
      openImage: (src: Buffer) => { width?: number; height?: number };
    };
    const img = opener.openImage(screenshotBuf);
    const natW = img.width || 1;
    const natH = img.height || 1;
    const natRatio = natH / natW;
    const frameRatio = frameH / frameW;

    doc.save();
    doc.roundedRect(frameX + 0.5, frameY + 0.5, frameW - 1, frameH - 1, 3.5).clip();
    if (natRatio >= frameRatio) {
      // Mobile / tall screenshot: crop cleanly to the above-the-fold top area at full width
      doc.image(screenshotBuf, frameX, frameY, { width: frameW });
    } else {
      // Landscape screenshot: fit height centered horizontally without distortion
      const drawW = frameH / natRatio;
      const offsetX = frameX - Math.max(0, (drawW - frameW) / 2);
      doc.image(screenshotBuf, offsetX, frameY, { height: frameH });
    }
    doc.restore();
  } catch {
    doc
      .font("sans")
      .fontSize(7.4)
      .fillColor(COLOR_MUTED)
      .text("Capture PageSpeed indisponible", frameX + 6, frameY + frameH / 2 - 6, {
        width: frameW - 12,
        align: "center",
      });
  }

  const caption = `Capture mobile PageSpeed · ${auditDateDisplay}`;
  tracker.items.push(caption);
  doc
    .font("sans")
    .fontSize(6.6)
    .fillColor(COLOR_MUTED)
    .text(caption, x + 5, y + boxH - captionH + 2, {
      width: boxW - 10,
      align: "center",
    });
}

function drawResumeSection(
  doc: PDFKit.PDFDocument,
  y: number,
  report: AuditReport,
  topFixes: Finding[],
  screenshotBuf: Buffer | null,
  cfg: DensityConfig,
  allowArabic: boolean,
  tracker: TextTracker,
): number {
  const hasShot = Boolean(screenshotBuf);
  const shotW = hasShot ? cfg.screenshotW : 0;
  const resumeW = hasShot ? CONTENT_W - shotW - 10 : CONTENT_W;
  const innerW = resumeW - 22;

  const rawStrength = (() => {
    const raw = removeEllipses(sanitizeTerms(report.email.positiveObservation));
    if (
      raw &&
      !isLikelyEnglishProse(raw) &&
      !RAW_INTERNAL_EVIDENCE_RE.test(raw) &&
      (!ARABIC_CHAR_RE.test(raw) || allowArabic)
    ) {
      return ensureSentencePeriod(raw);
    }
    if (report.positives[0]) {
      return sanitizePositiveForClientFr(report.positives[0], { allowArabic }).detailFr;
    }
    return "La structure de base de la page d'accueil est accessible et prête pour des optimisations ciblées.";
  })();

  // Extract any inline Arabic quote so French prose never breaks awkwardly around guillemets
  const inlineArabicMatch = rawStrength.match(
    /\s*\(?\s*«?\s*([^«»()]*[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF][^«»()]*)\s*»?\s*\)?/,
  );
  const strengthArabicQuote =
    allowArabic && inlineArabicMatch ? cleanSpaces(inlineArabicMatch[1]) : undefined;
  const strengthText = inlineArabicMatch
    ? ensureSentencePeriod(
        cleanSpaces(
          rawStrength
            .replace(inlineArabicMatch[0], " ")
            .replace(/\(\s*\)/g, " "),
        ),
      )
    : rawStrength;

  const prioritiesText =
    topFixes.length === 1
      ? `1 point prioritaire relevé : ${ensureSentencePeriod(formatMetricValueFr(removeEllipses(sanitizeTerms(topFixes[0].titleFr))))}`
      : `${topFixes.length} points prioritaires relevés : ${topFixes
          .map((f, i) => `${i + 1}) ${formatMetricValueFr(removeEllipses(sanitizeTerms(f.titleFr)))}`)
          .join(" ; ")}.`;

  const scopeNote =
    report.speed.status === "measured"
      ? `Performance mobile mesurée à ${report.speed.score}/100 via PageSpeed Insights ; clarté (${RATING_FR[report.clarity.rating]}) et prochaine étape (${RATING_FR[report.nextStep.rating]}) évaluées qualitativement sur le HTML observé.`
      : `Vitesse mobile non mesurée lors de ce scan ; clarté (${RATING_FR[report.clarity.rating]}) et prochaine étape (${RATING_FR[report.nextStep.rating]}) évaluées qualitativement sur le HTML observé.`;

  const keyChecksSummary = (() => {
    const passCount = report.technicalChecks.filter((c) => c.status === "pass").length;
    const warnCount = report.technicalChecks.filter((c) => c.status === "warning").length;
    const failCount = report.technicalChecks.filter((c) => c.status === "fail").length;
    const parts = [`${passCount} validé(s)`];
    if (warnCount > 0) parts.push(`${warnCount} à surveiller`);
    if (failCount > 0) parts.push(`${failCount} à corriger`);
    return `Bilan des vérifications : ${parts.join(", ")} sur ${report.technicalChecks.length} contrôle(s) exécuté(s).`;
  })();

  const s1H = measureMixedText(doc, `Point fort : ${strengthText}`, innerW, cfg.bodySize, false, cfg.lineGap);
  const s1ChipH = strengthArabicQuote
    ? Math.max(
        15,
        measureMixedText(doc, strengthArabicQuote, innerW - 96, cfg.smallSize + 0.1, false, 1.05) + 6,
      ) + 4
    : 0;
  const s2H = measureMixedText(doc, `Priorités : ${prioritiesText}`, innerW, cfg.bodySize, false, cfg.lineGap);
  const s3H = measureMixedText(doc, scopeNote, innerW, cfg.smallSize + 0.4, false, cfg.lineGap);
  const s4H = measureMixedText(doc, keyChecksSummary, innerW, cfg.smallSize + 0.4, true, cfg.lineGap);

  const textCardH = 24 + s1H + s1ChipH + 6 + s2H + 6 + s3H + 6 + s4H + 12;
  const finalH = hasShot ? Math.max(textCardH, cfg.screenshotH) : textCardH;

  doc.roundedRect(MARGIN_X, y, resumeW, finalH, 5).fillAndStroke("#FFFDF4", COLOR_WARN_BORDER);
  doc.rect(MARGIN_X, y + 6, 3, finalH - 12).fill(COLOR_GOLD);

  doc
    .font("sansBold")
    .fontSize(9.5)
    .fillColor(COLOR_TEXT)
    .text("En résumé", MARGIN_X + 12, y + 8);

  let ry = y + 23;
  ry = drawMixedText(doc, `Point fort : ${strengthText}`, MARGIN_X + 12, ry, innerW, cfg.bodySize, COLOR_TEXT, false, cfg.lineGap, tracker);
  if (strengthArabicQuote) {
    const qy = ry + 2;
    const chipH = s1ChipH - 4;
    doc.roundedRect(MARGIN_X + 12, qy, innerW, chipH, 3).fillAndStroke("#FFFFFF", COLOR_WARN_BORDER);
    doc
      .font("sansBold")
      .fontSize(6.5)
      .fillColor(COLOR_MUTED)
      .text("LIBELLÉ OBSERVÉ :", MARGIN_X + 18, qy + 4.5, { width: 80 });
    drawMixedText(doc, strengthArabicQuote, MARGIN_X + 94, qy + 2.5, innerW - 102, cfg.smallSize + 0.2, COLOR_TEXT, false, 1.05, tracker);
    ry = qy + chipH + 2;
  }
  ry += 6;
  ry = drawMixedText(doc, `Priorités : ${prioritiesText}`, MARGIN_X + 12, ry, innerW, cfg.bodySize, COLOR_TEXT, false, cfg.lineGap, tracker);
  ry += 6;
  ry = drawMixedText(doc, scopeNote, MARGIN_X + 12, ry, innerW, cfg.smallSize + 0.4, COLOR_MUTED, false, cfg.lineGap, tracker);
  ry += 6;
  drawMixedText(doc, keyChecksSummary, MARGIN_X + 12, ry, innerW, cfg.smallSize + 0.4, COLOR_TEXT, true, cfg.lineGap, tracker);

  // When screenshot is taller than the summary prose, render a compact verdict pill at the bottom of En résumé (no empty dead space!)
  const usedBottom = ry + s2H + 6 + s3H + 6 + s4H - y;
  if (hasShot && finalH - usedBottom >= 34) {
    const verdictLabel =
      report.recommendation.type === "rebuild"
        ? "Orientation : refonte ciblée recommandée"
        : "Orientation : corrections rapides (refonte complète non nécessaire)";
    const pillY = y + finalH - 28;
    doc
      .roundedRect(MARGIN_X + 12, pillY, innerW, 20, 4)
      .fill(COLOR_DARK_SURFACE);
    drawMixedText(
      doc,
      verdictLabel,
      MARGIN_X + 18,
      pillY + 5.5,
      innerW - 12,
      7.2,
      COLOR_GOLD,
      true,
      1.0,
      tracker,
    );
  }

  if (hasShot && screenshotBuf) {
    drawAboveTheFoldScreenshot(
      doc,
      screenshotBuf,
      MARGIN_X + resumeW + 10,
      y,
      shotW,
      finalH,
      report.auditDateDisplay,
      tracker,
    );
  }

  return y + finalH;
}

function drawAssessmentCards(
  doc: PDFKit.PDFDocument,
  y: number,
  report: AuditReport,
  cfg: DensityConfig,
  allowArabic: boolean,
  tracker: TextTracker,
): number {
  const cardW = (CONTENT_W - 16) / 3;
  const innerW = cardW - 16;

  const speedVal = report.speed.score !== null ? `${report.speed.score}/100` : "Non mesuré";
  const lcpEv = report.speed.evidence.find((e) => /LCP/i.test(e.label));
  const speedExpl =
    report.speed.score !== null
      ? lcpEv
        ? `Score de performance mobile mesuré via PageSpeed Insights (LCP : ${formatMetricValueFr(lcpEv.detail)}).`
        : "Score de performance mobile mesuré via PageSpeed Insights."
      : "La vitesse mobile n'a pas pu être mesurée lors de ce scan.";

  const clarityExpl = fitCompleteSentences(
    getQualitativeExplanationFr("clarity", report.clarity, report, allowArabic),
    cfg.bodySize >= 8.2 ? 155 : 120,
  );
  const nextExpl = fitCompleteSentences(
    getQualitativeExplanationFr("nextStep", report.nextStep, report, allowArabic),
    cfg.bodySize >= 8.2 ? 155 : 120,
  );

  const cards = [
    {
      eyebrow: "PERFORMANCE MOBILE (MESURÉE)",
      value: speedVal,
      meta: report.speed.score !== null ? "Source : PageSpeed Insights" : "Source : non mesurée",
      body: speedExpl,
    },
    {
      eyebrow: "CLARTÉ DU MESSAGE",
      value: RATING_FR[report.clarity.rating],
      meta: `Confiance : ${CONFIDENCE_FR[report.clarity.confidence]}`,
      body: clarityExpl,
    },
    {
      eyebrow: "PROCHAINE ÉTAPE",
      value: RATING_FR[report.nextStep.rating],
      meta: `Confiance : ${CONFIDENCE_FR[report.nextStep.confidence]}`,
      body: nextExpl,
    },
  ];

  const maxBodyH = Math.max(
    ...cards.map((c) => measureMixedText(doc, c.body, innerW, cfg.smallSize, false, cfg.lineGap)),
  );
  const cardH = 48 + maxBodyH + 9;

  cards.forEach((c, idx) => {
    const cx = MARGIN_X + idx * (cardW + 8);
    doc.roundedRect(cx, y, cardW, cardH, 5).fillAndStroke(COLOR_CARD_BG, COLOR_BORDER);
    doc
      .font("sansBold")
      .fontSize(6.5)
      .fillColor(COLOR_MUTED)
      .text(c.eyebrow, cx + 8, y + 7, { width: innerW });
    doc
      .font("sansBold")
      .fontSize(12)
      .fillColor(COLOR_TEXT)
      .text(c.value, cx + 8, y + 18, { width: innerW });
    doc
      .font("sansBold")
      .fontSize(6.9)
      .fillColor(COLOR_WARN_TEXT)
      .text(c.meta, cx + 8, y + 34, { width: innerW });
    drawMixedText(doc, c.body, cx + 8, y + 46, innerW, cfg.smallSize, COLOR_MUTED, false, cfg.lineGap, tracker);
  });

  return y + cardH;
}

function drawMeasuredMetricsTable(
  doc: PDFKit.PDFDocument,
  y: number,
  report: AuditReport,
  cfg: DensityConfig,
  tracker: TextTracker,
): number {
  const speedChecks = report.technicalChecks.filter(
    (c) => c.id === "speed" || c.id.startsWith("speed-"),
  );
  if (report.speed.status !== "measured" || speedChecks.length === 0) return y;

  doc
    .font("sansBold")
    .fontSize(9.5)
    .fillColor(COLOR_TEXT)
    .text("Indicateurs mobiles mesurés (PageSpeed Insights)", MARGIN_X, y);
  y += 14;

  const colMetric = 148;
  const colValue = 68;
  const colTarget = 62;
  const colStatus = 74;
  const colMeaning = CONTENT_W - colMetric - colValue - colTarget - colStatus;

  // Table header
  doc.rect(MARGIN_X, y, CONTENT_W, 18).fill(COLOR_DARK_SURFACE);
  const hx = MARGIN_X;
  doc.font("sansBold").fontSize(7).fillColor(COLOR_GOLD);
  doc.text("INDICATEUR", hx + 6, y + 5.5, { width: colMetric - 8 });
  doc.text("MESURE", hx + colMetric, y + 5.5, { width: colValue });
  doc.text("CIBLE", hx + colMetric + colValue, y + 5.5, { width: colTarget });
  doc.text("SIGNIFICATION", hx + colMetric + colValue + colTarget, y + 5.5, { width: colMeaning - 6 });
  doc.text("STATUT", hx + CONTENT_W - colStatus, y + 5.5, { width: colStatus - 6, align: "center" });
  y += 18;

  for (let i = 0; i < speedChecks.length; i++) {
    const check = speedChecks[i];
    const meta = getMetricMetaFr(check.id);
    const valFr = formatMetricValueFr(check.detail);
    const badge = getStatusColors(check.status);

    const rowH = Math.max(
      19,
      measureMixedText(doc, meta.meaningFr, colMeaning - 8, cfg.smallSize - 0.1, false, 1.05) + 7,
    );
    const rowBg = i % 2 === 0 ? COLOR_WHITE : COLOR_CARD_BG;
    doc.rect(MARGIN_X, y, CONTENT_W, rowH).fillAndStroke(rowBg, COLOR_BORDER);

    drawMixedText(doc, meta.labelFr, hx + 6, y + 5, colMetric - 10, cfg.smallSize, COLOR_TEXT, true, 1.1, tracker);
    drawMixedText(doc, valFr, hx + colMetric, y + 5, colValue - 4, cfg.smallSize + 0.3, COLOR_TEXT, true, 1.1, tracker);
    drawMixedText(doc, meta.targetFr, hx + colMetric + colValue, y + 5, colTarget - 4, cfg.smallSize, COLOR_MUTED, false, 1.1, tracker);
    drawMixedText(
      doc,
      meta.meaningFr,
      hx + colMetric + colValue + colTarget,
      y + 5,
      colMeaning - 8,
      cfg.smallSize - 0.1,
      COLOR_MUTED,
      false,
      1.1,
      tracker,
    );

    const pillX = hx + CONTENT_W - colStatus + 5;
    const pillY = y + Math.round((rowH - 13) / 2);
    doc
      .roundedRect(pillX, pillY, colStatus - 11, 13, 3)
      .fillAndStroke(badge.bg, badge.border);
    doc
      .font("sansBold")
      .fontSize(6.6)
      .fillColor(badge.text)
      .text(badge.label, pillX, pillY + 3.2, { width: colStatus - 11, align: "center" });

    y += rowH;
  }

  return y;
}

function drawTechnicalLedger(
  doc: PDFKit.PDFDocument,
  y: number,
  checks: TechnicalCheckResult[],
  cfg: DensityConfig,
  allowArabic: boolean,
  tracker: TextTracker,
  heading = "Vérifications techniques observées (HTML)",
): number {
  if (!checks.length) return y;

  doc
    .font("sansBold")
    .fontSize(9.5)
    .fillColor(COLOR_TEXT)
    .text(heading, MARGIN_X, y);
  y += 14;

  const colLabel = 148;
  const colStatus = 74;
  const colDetail = CONTENT_W - colLabel - colStatus;

  doc.rect(MARGIN_X, y, CONTENT_W, 17).fill(COLOR_DARK_SURFACE);
  doc.font("sansBold").fontSize(7).fillColor(COLOR_GOLD);
  doc.text("CONTRÔLE", MARGIN_X + 6, y + 5, { width: colLabel - 8 });
  doc.text("CONSTAT CLIENT", MARGIN_X + colLabel, y + 5, { width: colDetail - 8 });
  doc.text("STATUT", MARGIN_X + CONTENT_W - colStatus, y + 5, { width: colStatus - 6, align: "center" });
  y += 17;

  for (let i = 0; i < checks.length; i++) {
    const check = checks[i];
    const tr = translateTechnicalCheckFr(check, { allowArabic });
    const badge = getStatusColors(check.status);

    const labelH = measureMixedText(doc, tr.labelFr, colLabel - 10, cfg.smallSize, true, 1.05);
    const detailH = measureMixedText(doc, tr.detailFr, colDetail - 10, cfg.smallSize - 0.1, false, 1.05);
    const rowH = Math.max(17, Math.max(labelH, detailH) + 6);

    const rowBg = i % 2 === 0 ? COLOR_WHITE : COLOR_CARD_BG;
    doc.rect(MARGIN_X, y, CONTENT_W, rowH).fillAndStroke(rowBg, COLOR_BORDER);

    drawMixedText(doc, tr.labelFr, MARGIN_X + 6, y + 4.5, colLabel - 10, cfg.smallSize, COLOR_TEXT, true, 1.1, tracker);
    drawMixedText(doc, tr.detailFr, MARGIN_X + colLabel, y + 4.5, colDetail - 10, cfg.smallSize - 0.1, COLOR_MUTED, false, 1.1, tracker);

    const pillX = MARGIN_X + CONTENT_W - colStatus + 5;
    const pillY = y + Math.round((rowH - 13) / 2);
    doc
      .roundedRect(pillX, pillY, colStatus - 11, 13, 3)
      .fillAndStroke(badge.bg, badge.border);
    doc
      .font("sansBold")
      .fontSize(6.6)
      .fillColor(badge.text)
      .text(badge.label, pillX, pillY + 3.2, { width: colStatus - 11, align: "center" });

    y += rowH;
  }

  return y;
}

function measureFindingCardHeight(
  doc: PDFKit.PDFDocument,
  finding: Finding,
  cfg: DensityConfig,
  allowArabic: boolean,
  screenshots?: AuditReport["screenshots"],
): {
  totalH: number;
  titleText: string;
  evidenceText: string;
  impactText: string;
  fixText: string;
  badgeLabel: string;
  badgeW: number;
  evH: number;
  boxH: number;
  thumbBuf: Buffer | null;
  thumbLabel: string;
} {
  const innerW = CONTENT_W - 20;
  const halfW = (innerW - 8) / 2;

  const matchedShot = finding.screenshotId
    ? screenshots?.find((s) => s.id === finding.screenshotId)
    : undefined;
  const thumbBuf = matchedShot ? extractScreenshotBuffer(matchedShot.dataUrl) : null;
  const thumbW = thumbBuf ? 58 : 0;
  const evTextW = thumbBuf ? innerW - 14 - thumbW - 8 : innerW - 14;

  const titleText = formatMetricValueFr(removeEllipses(sanitizeTerms(finding.titleFr)));
  const evidenceText = sanitizeFindingEvidenceFr(finding, { allowArabic });
  const impactText = ensureSentencePeriod(formatMetricValueFr(removeEllipses(sanitizeTerms(finding.impactFr))));
  const fixText = sanitizeFindingFixFr(finding);

  const badgeLabel = formatSeverityConfidenceFr(finding.severity, finding.confidence);
  doc.font("sansBold").fontSize(6.8);
  const badgeW = Math.min(188, doc.widthOfString(badgeLabel) + 14);

  const titleH = measureMixedText(doc, `1. ${titleText}`, innerW - badgeW - 8, 9.6, true, 1.15);
  const evTextH = measureMixedText(doc, evidenceText, evTextW, cfg.smallSize + 0.3, false, cfg.lineGap);
  const evH = Math.max(evTextH + 17, thumbBuf ? 62 : 0);

  const impactH = measureMixedText(doc, impactText, halfW - 12, cfg.smallSize + 0.1, false, cfg.lineGap);
  const fixH = measureMixedText(doc, fixText, halfW - 12, cfg.smallSize + 0.1, false, cfg.lineGap);
  const boxH = Math.max(impactH, fixH) + 21;

  const totalH = cfg.cardPad + Math.max(16, titleH) + 6 + evH + 6 + boxH + cfg.cardPad;
  const thumbLabel = matchedShot
    ? `Capture ${matchedShot.viewport === "mobile" ? "mobile" : "bureau"}`
    : "Capture observée";
  return { totalH, titleText, evidenceText, impactText, fixText, badgeLabel, badgeW, evH, boxH, thumbBuf, thumbLabel };
}

function drawFindingCard(
  doc: PDFKit.PDFDocument,
  finding: Finding,
  displayNumber: number,
  y: number,
  cfg: DensityConfig,
  allowArabic: boolean,
  tracker: TextTracker,
  screenshots?: AuditReport["screenshots"],
): number {
  const m = measureFindingCardHeight(doc, finding, cfg, allowArabic, screenshots);
  const innerW = CONTENT_W - 20;
  const halfW = (innerW - 8) / 2;
  const thumbW = m.thumbBuf ? 58 : 0;
  const evTextW = m.thumbBuf ? innerW - 14 - thumbW - 8 : innerW - 14;

  doc.roundedRect(MARGIN_X, y, CONTENT_W, m.totalH, 6).fillAndStroke(COLOR_WHITE, COLOR_BORDER);
  doc.rect(MARGIN_X, y + 6, 3, m.totalH - 12).fill(COLOR_GOLD);

  let cy = y + cfg.cardPad;

  // Explicit severity & confidence badge
  const badgeX = MARGIN_X + CONTENT_W - 10 - m.badgeW;
  doc.roundedRect(badgeX, cy - 1, m.badgeW, 14, 3).fill(COLOR_DARK_SURFACE);
  tracker.items.push(m.badgeLabel);
  doc
    .font("sansBold")
    .fontSize(6.8)
    .fillColor(COLOR_GOLD)
    .text(m.badgeLabel, badgeX, cy + 2.8, { width: m.badgeW, align: "center" });

  cy = drawMixedText(
    doc,
    `${displayNumber}. ${m.titleText}`,
    MARGIN_X + 11,
    cy,
    innerW - m.badgeW - 8,
    9.6,
    COLOR_TEXT,
    true,
    1.15,
    tracker,
  );
  cy += 6;

  // Evidence panel (with optional Playwright thumbnail beside finding evidence)
  doc.roundedRect(MARGIN_X + 10, cy, innerW, m.evH, 4).fillAndStroke(COLOR_CARD_BG, COLOR_BORDER);
  doc
    .font("sansBold")
    .fontSize(6.7)
    .fillColor(COLOR_MUTED)
    .text("PREUVE OBSERVÉE / MESURÉE", MARGIN_X + 17, cy + 4.5, { width: evTextW });
  drawMixedText(
    doc,
    m.evidenceText,
    MARGIN_X + 17,
    cy + 13.5,
    evTextW,
    cfg.smallSize + 0.3,
    COLOR_TEXT,
    false,
    cfg.lineGap,
    tracker,
  );

  if (m.thumbBuf) {
    const tx = MARGIN_X + 10 + innerW - thumbW - 5;
    const ty = cy + 4;
    const th = m.evH - 14;
    doc.roundedRect(tx, ty, thumbW, th, 3).fillAndStroke("#FFFFFF", COLOR_BORDER);
    try {
      doc.save();
      doc.roundedRect(tx + 0.5, ty + 0.5, thumbW - 1, th - 1, 2.5).clip();
      doc.image(m.thumbBuf, tx, ty, { width: thumbW });
      doc.restore();
    } catch {
      // keep bordered placeholder silently if image decode fails
    }
    doc
      .font("sans")
      .fontSize(5.8)
      .fillColor(COLOR_MUTED)
      .text(m.thumbLabel, tx, cy + m.evH - 8.5, { width: thumbW, align: "center" });
  }

  cy += m.evH + 6;

  // Impact box
  doc.roundedRect(MARGIN_X + 10, cy, halfW, m.boxH, 4).fillAndStroke(COLOR_FAIL_BG, COLOR_FAIL_BORDER);
  doc
    .font("sansBold")
    .fontSize(7.3)
    .fillColor(COLOR_FAIL_TEXT)
    .text("Impact", MARGIN_X + 16, cy + 5);
  drawMixedText(
    doc,
    m.impactText,
    MARGIN_X + 16,
    cy + 15,
    halfW - 12,
    cfg.smallSize + 0.1,
    COLOR_TEXT,
    false,
    cfg.lineGap,
    tracker,
  );

  // Correction proposée box
  const fixX = MARGIN_X + 10 + halfW + 8;
  doc.roundedRect(fixX, cy, halfW, m.boxH, 4).fillAndStroke(COLOR_WARN_BG, COLOR_WARN_BORDER);
  doc
    .font("sansBold")
    .fontSize(7.3)
    .fillColor(COLOR_WARN_TEXT)
    .text("Correction proposée", fixX + 6, cy + 5);
  drawMixedText(
    doc,
    m.fixText,
    fixX + 6,
    cy + 15,
    halfW - 12,
    cfg.smallSize + 0.1,
    COLOR_TEXT,
    false,
    cfg.lineGap,
    tracker,
  );

  return y + m.totalH;
}

function drawDiagnosticCallout(
  doc: PDFKit.PDFDocument,
  y: number,
  report: AuditReport,
  cfg: DensityConfig,
  tracker: TextTracker,
): number {
  const lcpFinding = report.findings.find((f) => f.id === "tech-lcp");
  if (!lcpFinding) return y;

  const diagItem = lcpFinding.evidence.find(
    (e) => !/LCP|performance/i.test(e.label) && e.source === "measured",
  );
  const tr = diagItem
    ? translateDiagnosticFr(diagItem.label, diagItem.detail)
    : {
        labelFr: "Diagnostic Lighthouse : cause précise non isolée",
        explanationFr:
          "Les données PageSpeed retournées ne désignent pas de cause technique unique ; l'élément principal visible sur mobile devra être inspecté directement dans Lighthouse.",
      };

  const innerW = CONTENT_W - 22;
  const textH = measureMixedText(doc, tr.explanationFr, innerW, cfg.smallSize + 0.2, false, cfg.lineGap);
  const boxH = 22 + textH + 8;

  doc.roundedRect(MARGIN_X, y, CONTENT_W, boxH, 5).fillAndStroke(COLOR_CARD_BG, COLOR_BORDER);
  doc.rect(MARGIN_X, y + 6, 3, boxH - 12).fill(COLOR_GOLD);
  drawMixedText(doc, tr.labelFr, MARGIN_X + 12, y + 7, innerW, cfg.smallSize + 0.5, COLOR_TEXT, true, 1.15, tracker);
  drawMixedText(doc, tr.explanationFr, MARGIN_X + 12, y + 20, innerW, cfg.smallSize + 0.2, COLOR_MUTED, false, cfg.lineGap, tracker);

  return y + boxH;
}

function drawPositivesSection(
  doc: PDFKit.PDFDocument,
  y: number,
  report: AuditReport,
  cfg: DensityConfig,
  allowArabic: boolean,
  tracker: TextTracker,
): number {
  const positives = report.positives.slice(0, 3);
  if (!positives.length) return y;

  const items = positives.map((p) => sanitizePositiveForClientFr(p, { allowArabic }));
  const innerW = CONTENT_W - 24;
  const linesH = items.reduce((acc, item) => {
    const tH = measureMixedText(doc, `• ${item.titleFr}`, innerW, cfg.smallSize + 0.3, true, 1.05);
    const dH = measureMixedText(doc, item.detailFr, innerW - 8, cfg.smallSize, false, cfg.lineGap);
    const qH = item.arabicQuote
      ? measureMixedText(doc, item.arabicQuote, innerW - 84, cfg.smallSize + 0.2, false, 1.05) + 8
      : 0;
    return acc + tH + dH + qH + 4;
  }, 0);
  const boxH = 21 + linesH + 5;

  doc.roundedRect(MARGIN_X, y, CONTENT_W, boxH, 5).fillAndStroke(COLOR_PASS_BG, COLOR_PASS_BORDER);
  doc
    .font("sansBold")
    .fontSize(8.8)
    .fillColor(COLOR_PASS_TEXT)
    .text("Ce qui fonctionne déjà (à ne pas toucher)", MARGIN_X + 11, y + 6.5);

  let py = y + 20;
  for (const item of items) {
    py = drawMixedText(doc, `• ${item.titleFr}`, MARGIN_X + 11, py, innerW, cfg.smallSize + 0.3, COLOR_PASS_TEXT, true, 1.05, tracker);
    py = drawMixedText(doc, item.detailFr, MARGIN_X + 19, py + 0.5, innerW - 8, cfg.smallSize, COLOR_TEXT, false, cfg.lineGap, tracker);
    if (item.arabicQuote) {
      const qy = py + 1.5;
      const chipH = Math.max(
        15,
        measureMixedText(doc, item.arabicQuote, innerW - 108, cfg.smallSize + 0.1, false, 1.05) + 6,
      );
      doc
        .roundedRect(MARGIN_X + 19, qy, innerW - 8, chipH, 3)
        .fillAndStroke("#FFFFFF", COLOR_PASS_BORDER);
      doc
        .font("sansBold")
        .fontSize(6.5)
        .fillColor(COLOR_MUTED)
        .text("LIBELLÉ OBSERVÉ :", MARGIN_X + 25, qy + 4.5, { width: 82 });
      drawMixedText(
        doc,
        item.arabicQuote,
        MARGIN_X + 105,
        qy + 2.5,
        innerW - 102,
        cfg.smallSize + 0.2,
        COLOR_TEXT,
        false,
        1.05,
        tracker,
      );
      py = qy + chipH + 1;
    }
    py += 3;
  }

  return y + boxH;
}

function drawQuickFixesSection(
  doc: PDFKit.PDFDocument,
  y: number,
  topFixes: Finding[],
  cfg: DensityConfig,
  tracker: TextTracker,
): number {
  const quickItems = topFixes.filter((f) => f.isQuickFix);
  const bullets = quickItems.length
    ? quickItems.map((f) => {
        const effortNote =
          f.estimatedEffort && !isLikelyEnglishProse(f.estimatedEffort)
            ? ` (${removeEllipses(f.estimatedEffort)}).`
            : "";
        return `• ${sanitizeFindingFixFr(f)}${effortNote}`;
      })
    : [
        "• Aucune correction isolée classée en ajustement rapide ; le plan par phases ci-dessous détaille les priorités.",
      ];

  const innerW = CONTENT_W - 22;
  const textH = bullets.reduce(
    (acc, b) => acc + measureMixedText(doc, b, innerW, cfg.smallSize + 0.1, false, cfg.lineGap) + 3,
    0,
  );
  const boxH = 22 + textH + 6;

  doc.roundedRect(MARGIN_X, y, CONTENT_W, boxH, 5).fillAndStroke(COLOR_CARD_BG, COLOR_BORDER);
  doc
    .font("sansBold")
    .fontSize(9)
    .fillColor(COLOR_TEXT)
    .text("Corrections rapides", MARGIN_X + 10, y + 7);

  let qy = y + 21;
  for (const b of bullets) {
    qy = drawMixedText(doc, b, MARGIN_X + 10, qy, innerW, cfg.smallSize + 0.1, COLOR_TEXT, false, cfg.lineGap, tracker);
    qy += 3;
  }

  return y + boxH;
}

function drawPhasedPlanSection(
  doc: PDFKit.PDFDocument,
  y: number,
  topFixes: Finding[],
  cfg: DensityConfig,
  tracker: TextTracker,
): number {
  type PhaseRow = { tag: string; title: string; detail: string };
  const phases: PhaseRow[] = [];

  if (topFixes[0]) {
    phases.push({
      tag: "PHASE 1",
      title: formatMetricValueFr(removeEllipses(sanitizeTerms(topFixes[0].titleFr))),
      detail: sanitizeFindingFixFr(topFixes[0]),
    });
  }
  if (topFixes[1]) {
    phases.push({
      tag: "PHASE 2",
      title: formatMetricValueFr(removeEllipses(sanitizeTerms(topFixes[1].titleFr))),
      detail: sanitizeFindingFixFr(topFixes[1]),
    });
  }
  if (topFixes[2]) {
    phases.push({
      tag: "PHASE 3",
      title: formatMetricValueFr(removeEllipses(sanitizeTerms(topFixes[2].titleFr))),
      detail: sanitizeFindingFixFr(topFixes[2]),
    });
  } else {
    phases.push({
      tag: topFixes.length === 1 ? "PHASE 2" : "PHASE 3",
      title: "Contrôle après mise en ligne",
      detail:
        "Relancer une mesure mobile PageSpeed Insights et vérifier l'affichage des modifications sur téléphone après déploiement.",
    });
  }

  doc
    .font("sansBold")
    .fontSize(9.5)
    .fillColor(COLOR_TEXT)
    .text("Plan d'action par phases", MARGIN_X, y);
  y += 14;

  const tagColW = 54;
  const textW = CONTENT_W - tagColW - 22;

  for (const phase of phases) {
    const tH = measureMixedText(doc, phase.title, textW, cfg.smallSize + 0.5, true, 1.1);
    const dH = measureMixedText(doc, phase.detail, textW, cfg.smallSize, false, cfg.lineGap);
    const rowH = Math.max(30, tH + dH + 13);

    doc.roundedRect(MARGIN_X, y, CONTENT_W, rowH, 4).fillAndStroke(COLOR_WHITE, COLOR_BORDER);
    doc
      .roundedRect(MARGIN_X + 7, y + 7, tagColW - 4, 15, 3)
      .fill(COLOR_DARK_SURFACE);
    tracker.items.push(phase.tag);
    doc
      .font("sansBold")
      .fontSize(6.8)
      .fillColor(COLOR_GOLD)
      .text(phase.tag, MARGIN_X + 7, y + 11, { width: tagColW - 4, align: "center" });

    const ty = drawMixedText(doc, phase.title, MARGIN_X + tagColW + 11, y + 6, textW, cfg.smallSize + 0.5, COLOR_TEXT, true, 1.1, tracker);
    drawMixedText(doc, phase.detail, MARGIN_X + tagColW + 11, ty + 1, textW, cfg.smallSize, COLOR_MUTED, false, cfg.lineGap, tracker);

    y += rowH + 5;
  }

  return y - 5;
}

function drawCtaBox(doc: PDFKit.PDFDocument, y: number, tracker: TextTracker): number {
  const ctaH = 74;
  doc.roundedRect(MARGIN_X, y, CONTENT_W, ctaH, 6).fill(COLOR_BLACK);
  doc.rect(MARGIN_X, y + 6, 3.5, ctaH - 12).fill(COLOR_GOLD);

  doc
    .font("sansBold")
    .fontSize(10)
    .fillColor(COLOR_GOLD)
    .text("Prochaine étape", MARGIN_X + 14, y + 9);

  const ctaQuestion =
    "Souhaitez-vous que je vous envoie le tarif de la Phase 1 ou qu'on échange 10 minutes sur ces points ?";
  tracker.items.push(ctaQuestion);
  doc
    .font("sans")
    .fontSize(8.2)
    .fillColor(COLOR_WHITE)
    .text(ctaQuestion, MARGIN_X + 14, y + 23.5, { width: CONTENT_W - 28 });

  const emailLabel = `Répondre par e-mail : ${CONTACT_EMAIL}`;
  const waLabel = `Écrire sur WhatsApp : ${CONTACT_WHATSAPP_DISPLAY}`;
  doc
    .font("sansBold")
    .fontSize(8.3)
    .fillColor(COLOR_GOLD)
    .text(emailLabel, MARGIN_X + 14, y + 40.5, {
      link: `mailto:${CONTACT_EMAIL}`,
      underline: true,
    });
  doc
    .font("sansBold")
    .fontSize(8.3)
    .fillColor(COLOR_GOLD)
    .text(waLabel, MARGIN_X + 275, y + 40.5, {
      link: CONTACT_WHATSAPP_URL,
      underline: true,
    });

  doc
    .font("sans")
    .fontSize(7.5)
    .fillColor("#D4D4D8")
    .text("Younes Mazouz — Code by Emazouz", MARGIN_X + 14, y + 57);

  return y + ctaH;
}

function drawMethodologyAndOwnership(
  doc: PDFKit.PDFDocument,
  y: number,
  scopeDisplay: string,
  report: AuditReport,
  cfg: DensityConfig,
  tracker: TextTracker,
): number {
  const methodText =
    report.speed.status === "measured"
      ? `Méthodologie & portée (${scopeDisplay}) : la performance mobile et les indicateurs Core Web Vitals (LCP, FCP, TBT, CLS, Speed Index) sont mesurés via l'API Google PageSpeed Insights. La clarté du message et la prochaine étape visiteur sont évaluées qualitativement à partir du HTML observé (hors exécution JavaScript multi-pages et sans données de trafic ou de conversion).`
      : `Méthodologie & portée (${scopeDisplay}) : la vitesse mobile n'a pas pu être mesurée lors de ce scan. La clarté du message et la prochaine étape visiteur sont évaluées qualitativement à partir du HTML observé (hors exécution JavaScript multi-pages et sans données de trafic ou de conversion).`;

  const yAfterMethod = drawMixedText(
    doc,
    methodText,
    MARGIN_X,
    y,
    CONTENT_W,
    cfg.smallSize - 0.1,
    COLOR_MUTED,
    false,
    cfg.lineGap,
    tracker,
  );
  return drawMixedText(
    doc,
    OWNERSHIP_STATEMENT,
    MARGIN_X,
    yAfterMethod + 4,
    CONTENT_W,
    cfg.smallSize + 0.1,
    COLOR_TEXT,
    true,
    cfg.lineGap,
    tracker,
  );
}

function renderOnePageAudit(
  doc: PDFKit.PDFDocument,
  report: AuditReport,
  prospect: ProspectInfo,
  topFixes: Finding[],
  cfg: DensityConfig,
  allowArabic: boolean,
): { overflow: boolean; fillRatios: number[]; tracker: TextTracker } {
  const tracker: TextTracker = { items: [], pageNumberLabels: [] };
  const companyDisplay = removeEllipses(
    sanitizeTerms(prospect.companyName.trim() || report.domain),
  );
  const scopeDisplay = formatScopeFr(prospect.auditedScope, report.defaultScope);
  const cityOrType = removeEllipses(sanitizeTerms(prospect.cityOrBusinessType.trim()));
  const screenshotBuf = extractScreenshotBuffer(report.screenshotDataUrl);
  const compactCfg: DensityConfig = {
    ...cfg,
    bodySize: Math.min(cfg.bodySize, 7.6),
    smallSize: Math.min(cfg.smallSize, 6.8),
    cardPad: 6,
    sectionGap: 7,
    lineGap: 1.0,
    screenshotW: 112,
    screenshotH: 132,
  };

  doc.addPage({ size: "A4", margin: 0 });
  doc.rect(0, 0, A4_WIDTH, A4_HEIGHT).fill(COLOR_WHITE);

  // Compact text-only header (no logo / no EM tile)
  let y = drawHeader(doc, companyDisplay, scopeDisplay, report.auditDateDisplay, tracker) + compactCfg.sectionGap;

  // 1-row 4-column metadata strip (saves vertical height cleanly on focused 1-page audits)
  const metaW = (CONTENT_W - 12) / 4;
  const companyMeta = cityOrType ? `${companyDisplay} (${cityOrType})` : companyDisplay;
  const metaCells = [
    { label: "ENTREPRISE", val: companyMeta, bold: true },
    { label: "SITE AUDITÉ", val: cleanSpaces(report.url), bold: false },
    { label: "DATE D'AUDIT", val: report.auditDateDisplay, bold: true },
    { label: "PRÉPARÉ PAR", val: "Younes Mazouz — Code by Emazouz", bold: false },
  ];
  const metaH =
    Math.max(
      ...metaCells.map((c) => measureMixedText(doc, c.val, metaW - 10, 6.8, c.bold, 1.05)),
    ) + 18;
  metaCells.forEach((c, idx) => {
    const cx = MARGIN_X + idx * (metaW + 4);
    doc.roundedRect(cx, y, metaW, metaH, 4).fillAndStroke(COLOR_CARD_BG, COLOR_BORDER);
    doc.font("sansBold").fontSize(6).fillColor(COLOR_MUTED).text(c.label, cx + 5, y + 4.5, { width: metaW - 10 });
    drawMixedText(doc, c.val, cx + 5, y + 12.5, metaW - 10, 6.8, COLOR_TEXT, c.bold, 1.05, tracker);
  });
  y += metaH + compactCfg.sectionGap;

  y = drawResumeSection(doc, y, report, topFixes, screenshotBuf, compactCfg, allowArabic, tracker) + compactCfg.sectionGap;
  y = drawAssessmentCards(doc, y, report, compactCfg, allowArabic, tracker) + compactCfg.sectionGap;

  if (topFixes[0]) {
    y = drawFindingCard(doc, topFixes[0], 1, y, compactCfg, allowArabic, tracker, report.screenshots) + compactCfg.sectionGap;
  }

  y = drawPositivesSection(doc, y, report, compactCfg, allowArabic, tracker) + compactCfg.sectionGap;
  y = drawQuickFixesSection(doc, y, topFixes, compactCfg, tracker) + compactCfg.sectionGap;
  y = drawPhasedPlanSection(doc, y, topFixes, compactCfg, tracker) + compactCfg.sectionGap;
  y = drawCtaBox(doc, y, tracker) + compactCfg.sectionGap;
  y = drawMethodologyAndOwnership(doc, y, scopeDisplay, report, compactCfg, tracker);

  const overflow = y > PAGE_BOTTOM_Y;
  drawFooter(doc, 1, 1, tracker);

  return {
    overflow,
    fillRatios: [Math.min(1, y / PAGE_BOTTOM_Y)],
    tracker,
  };
}

function renderTwoPageAudit(
  doc: PDFKit.PDFDocument,
  report: AuditReport,
  prospect: ProspectInfo,
  topFixes: Finding[],
  cfg: DensityConfig,
  allowArabic: boolean,
): { overflow: boolean; fillRatios: number[]; tracker: TextTracker } {
  const tracker: TextTracker = { items: [], pageNumberLabels: [] };
  const companyDisplay = removeEllipses(
    sanitizeTerms(prospect.companyName.trim() || report.domain),
  );
  const scopeDisplay = formatScopeFr(prospect.auditedScope, report.defaultScope);
  const cityOrType = removeEllipses(sanitizeTerms(prospect.cityOrBusinessType.trim()));
  const screenshotBuf = extractScreenshotBuffer(report.screenshotDataUrl);
  const htmlChecks = report.technicalChecks.filter(
    (c) => c.id !== "speed" && !c.id.startsWith("speed-"),
  );

  // ================= PAGE 1 =================
  doc.addPage({ size: "A4", margin: 0 });
  doc.rect(0, 0, A4_WIDTH, A4_HEIGHT).fill(COLOR_WHITE);

  let y1 = drawHeader(doc, companyDisplay, scopeDisplay, report.auditDateDisplay, tracker) + cfg.sectionGap;
  y1 = drawMetadataGrid(doc, y1, companyDisplay, cityOrType, report.url, report.auditDateDisplay, tracker) + cfg.sectionGap;
  y1 = drawResumeSection(doc, y1, report, topFixes, screenshotBuf, cfg, allowArabic, tracker) + cfg.sectionGap;
  y1 = drawAssessmentCards(doc, y1, report, cfg, allowArabic, tracker) + cfg.sectionGap;

  let placedOnPage1 = 0;

  if (topFixes.length === 1) {
    // Rich 1-finding layout: Page 1 gets Performance Metrics Table + Diagnostic/Context OR Finding #1 if no screenshot/metrics
    if (cfg.includeMetricsTable && report.speed.status === "measured") {
      y1 = drawMeasuredMetricsTable(doc, y1, report, cfg, tracker) + cfg.sectionGap;
      if (screenshotBuf) {
        y1 = drawDiagnosticCallout(doc, y1, report, cfg, tracker);
        const f1Measure = measureFindingCardHeight(doc, topFixes[0], cfg, allowArabic, report.screenshots);
        // If there is ample vertical room left on Page 1, place Finding #1 here too; otherwise give it full focus at top of Page 2
        if (y1 + cfg.sectionGap + f1Measure.totalH <= PAGE_BOTTOM_Y) {
          y1 += cfg.sectionGap;
          y1 = drawFindingCard(doc, topFixes[0], 1, y1, cfg, allowArabic, tracker, report.screenshots);
          placedOnPage1 = 1;
        }
      } else {
        y1 = drawFindingCard(doc, topFixes[0], 1, y1, cfg, allowArabic, tracker, report.screenshots);
        placedOnPage1 = 1;
      }
    } else {
      y1 = drawFindingCard(doc, topFixes[0], 1, y1, cfg, allowArabic, tracker, report.screenshots);
      placedOnPage1 = 1;
    }
  } else {
    // 2 or 3 findings: place metrics table compactly if room + finding #1 (and #2 if 3 findings and fits comfortably)
    const f1H = measureFindingCardHeight(doc, topFixes[0], cfg, allowArabic, report.screenshots).totalH;
    if (
      cfg.includeMetricsTable &&
      report.speed.status === "measured" &&
      y1 + 152 + cfg.sectionGap + f1H <= PAGE_BOTTOM_Y
    ) {
      y1 = drawMeasuredMetricsTable(doc, y1, report, cfg, tracker) + cfg.sectionGap;
    }

    doc
      .font("sansBold")
      .fontSize(9.8)
      .fillColor(COLOR_TEXT)
      .text(`Constats prioritaires (${topFixes.length})`, MARGIN_X, y1);
    y1 += 14;

    y1 = drawFindingCard(doc, topFixes[0], 1, y1, cfg, allowArabic, tracker, report.screenshots);
    placedOnPage1 = 1;

    if (topFixes.length === 3) {
      const f2H = measureFindingCardHeight(doc, topFixes[1], cfg, allowArabic, report.screenshots).totalH;
      if (y1 + cfg.sectionGap + f2H <= PAGE_BOTTOM_Y) {
        y1 += cfg.sectionGap;
        y1 = drawFindingCard(doc, topFixes[1], 2, y1, cfg, allowArabic, tracker, report.screenshots);
        placedOnPage1 = 2;
      }
    }
  }

  const page1Overflow = y1 > PAGE_BOTTOM_Y;
  drawFooter(doc, 1, 2, tracker);

  // ================= PAGE 2 =================
  doc.addPage({ size: "A4", margin: 0 });
  doc.rect(0, 0, A4_WIDTH, A4_HEIGHT).fill(COLOR_WHITE);

  let y2 = drawCompactPage2Header(doc, companyDisplay, tracker) + cfg.sectionGap;

  // Remaining priority findings
  const remaining = topFixes.slice(placedOnPage1);
  if (remaining.length > 0) {
    doc
      .font("sansBold")
      .fontSize(9.8)
      .fillColor(COLOR_TEXT)
      .text(
        placedOnPage1 === 0 ? "Constat prioritaire" : "Suite des constats prioritaires",
        MARGIN_X,
        y2,
      );
    y2 += 14;

    for (let i = 0; i < remaining.length; i++) {
      y2 = drawFindingCard(doc, remaining[i], placedOnPage1 + i + 1, y2, cfg, allowArabic, tracker, report.screenshots);
      y2 += cfg.sectionGap;
    }
  }

  // Technical HTML checks ledger on Page 2 when room allows (adds real verified value for 1- and 2-finding reports!)
  if (cfg.includeFullLedger && htmlChecks.length > 0 && topFixes.length <= 2) {
    y2 = drawTechnicalLedger(doc, y2, htmlChecks, cfg, allowArabic, tracker) + cfg.sectionGap;
  }

  // Positives
  y2 = drawPositivesSection(doc, y2, report, cfg, allowArabic, tracker) + cfg.sectionGap;

  // Quick fixes
  y2 = drawQuickFixesSection(doc, y2, topFixes, cfg, tracker) + cfg.sectionGap;

  // Phased plan (each phase on its own row/card!)
  y2 = drawPhasedPlanSection(doc, y2, topFixes, cfg, tracker) + cfg.sectionGap;

  // Optional compact metrics table on Page 2 if 3 findings and metrics didn't fit Page 1
  if (
    topFixes.length === 3 &&
    placedOnPage1 === 2 &&
    cfg.includeMetricsTable &&
    report.speed.status === "measured"
  ) {
    const estTableH = 148;
    if (y2 + estTableH + 74 + 55 <= PAGE_BOTTOM_Y) {
      y2 = drawMeasuredMetricsTable(doc, y2, report, cfg, tracker) + cfg.sectionGap;
    }
  }

  // Black CTA Box
  y2 = drawCtaBox(doc, y2, tracker) + cfg.sectionGap;

  // Methodology & single ownership statement
  y2 = drawMethodologyAndOwnership(doc, y2, scopeDisplay, report, cfg, tracker);

  const page2Overflow = y2 > PAGE_BOTTOM_Y;
  drawFooter(doc, 2, 2, tracker);

  return {
    overflow: page1Overflow || page2Overflow,
    fillRatios: [Math.min(1, y1 / PAGE_BOTTOM_Y), Math.min(1, y2 / PAGE_BOTTOM_Y)],
    tracker,
  };
}

function collectAllSourceStrings(report: AuditReport, prospect: ProspectInfo): string {
  return [
    prospect.companyName,
    prospect.cityOrBusinessType,
    report.clarity.evidence.map((e) => e.detail).join(" "),
    report.nextStep.evidence.map((e) => e.detail).join(" "),
    report.findings.map((f) => `${f.titleFr} ${f.evidenceSummaryFr}`).join(" "),
    report.positives.map((p) => `${p.titleFr} ${p.detailFr} ${p.evidence.detail}`).join(" "),
    report.technicalChecks.map((c) => c.detail).join(" "),
  ].join(" ");
}

function validateRenderedPdfContent(
  doc: PDFKit.PDFDocument,
  tracker: TextTracker,
  pageCount: number,
  pageFillRatios: number[],
  overflow: boolean,
  arabicMode: GeneratedPdfResult["arabicMode"],
): string[] {
  const warnings: string[] = [];

  if (overflow) {
    warnings.push("Generated PDF content exceeded safe page boundaries.");
  }

  for (let i = 0; i < pageFillRatios.length; i++) {
    if (pageFillRatios[i] < 0.72) {
      warnings.push(
        `Page ${i + 1}/${pageCount} has ${Math.round((1 - pageFillRatios[i]) * 100)}% unused vertical space.`,
      );
    }
  }

  for (let i = 0; i < pageCount; i++) {
    const expected = `Page ${i + 1}/${pageCount}`;
    if (tracker.pageNumberLabels[i] !== expected) {
      warnings.push(`Page numbering mismatch: expected '${expected}', got '${tracker.pageNumberLabels[i]}'.`);
    }
  }

  const ownershipCount = tracker.items.filter((t) => t === OWNERSHIP_STATEMENT).length;
  if (ownershipCount !== 1) {
    warnings.push(`Ownership statement appeared ${ownershipCount} time(s) instead of once.`);
  }

  doc.font("sans");
  const sansFontObj = (doc as unknown as { _font?: FontWithGlyphs })._font?.font;
  doc.font("arabic");
  const arabicFontObj = (doc as unknown as { _font?: FontWithGlyphs })._font?.font;

  for (const text of tracker.items) {
    if (TRUNCATION_ELLIPSIS_RE.test(text)) {
      warnings.push(`Client-facing PDF text contains a truncation ellipsis: "${text.slice(0, 80)}"`);
    }
    if (RAW_INTERNAL_EVIDENCE_RE.test(text)) {
      warnings.push(`Client-facing PDF text contains raw internal evidence: "${text.slice(0, 80)}"`);
    }
    if (isLikelyEnglishProse(text)) {
      warnings.push(`Client-facing PDF text contains untranslated English prose: "${text.slice(0, 80)}"`);
    }
    if (arabicMode === "french-description" && ARABIC_CHAR_RE.test(text)) {
      warnings.push("Arabic text remained in PDF after fallback to French description mode.");
    }
    // Universal glyph check (catches any tofu box across both NotoSans and NotoSansArabic!)
    for (const seg of splitScriptSegments(text)) {
      const fObj = seg.isArabic ? arabicFontObj : sansFontObj;
      if (typeof fObj?.hasGlyphForCodePoint === "function") {
        for (const ch of seg.text) {
          const cp = ch.codePointAt(0);
          if (cp !== undefined && cp > 31 && !fObj.hasGlyphForCodePoint(cp)) {
            warnings.push(`Missing glyph U+${cp.toString(16).toUpperCase()} ('${ch}') in ${seg.isArabic ? "NotoSansArabic" : "NotoSans"}`);
            break;
          }
        }
      }
    }
  }

  return warnings;
}

async function collectPdfBuffer(doc: PDFKit.PDFDocument): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    doc.end();
  });
}

export async function generateAuditPdf(
  report: AuditReport,
  prospect: ProspectInfo,
  options?: { now?: Date; emailText?: string; pdfAttached?: boolean },
): Promise<GeneratedPdfResult> {
  const topFixes = selectTopFindings(report.findings);
  if (topFixes.length === 0) {
    throw new Error(
      "No confirmed priority findings — cannot generate a misleading sales PDF.",
    );
  }

  const companyOrDomain = prospect.companyName.trim() || report.domain;
  const filename = buildPdfFilename(companyOrDomain, report.domain);

  // Detect Arabic glyph coverage inside embedded NotoSansArabic before rendering
  const probeDoc = createConfiguredDocument(companyOrDomain);
  const allTextSample = collectAllSourceStrings(report, prospect);
  const hasArabicInSource = ARABIC_CHAR_RE.test(allTextSample);
  const allowArabic = hasArabicInSource ? hasAllArabicGlyphs(probeDoc, allTextSample) : false;
  const arabicMode: GeneratedPdfResult["arabicMode"] = !hasArabicInSource
    ? "none"
    : allowArabic
      ? "embedded-font"
      : "french-description";
  probeDoc.end();

  // Decide adaptive layout: 1 page when 1 finding and no measured metrics table/screenshot to fill 2 pages
  const hasRichOneFindingData =
    report.speed.status === "measured" || Boolean(report.screenshotDataUrl);
  const useSinglePageFirst = topFixes.length === 1 && !hasRichOneFindingData;

  const attempts: { pages: 1 | 2; level: DensityLevel }[] = useSinglePageFirst
    ? [
        { pages: 1, level: 0 },
        { pages: 1, level: 1 },
        { pages: 1, level: 2 },
        { pages: 2, level: 0 },
      ]
    : [
        { pages: 2, level: 0 },
        { pages: 2, level: 1 },
        { pages: 2, level: 2 },
      ];

  let bestResult: GeneratedPdfResult | null = null;

  for (const attempt of attempts) {
    const doc = createConfiguredDocument(companyOrDomain);
    const rendered =
      attempt.pages === 1
        ? renderOnePageAudit(doc, report, prospect, topFixes, getDensityConfig(attempt.level, topFixes.length), allowArabic)
        : renderTwoPageAudit(doc, report, prospect, topFixes, getDensityConfig(attempt.level, topFixes.length), allowArabic);

    const range = doc.bufferedPageRange();
    const buffer = await collectPdfBuffer(doc);
    const warnings = validateRenderedPdfContent(
      doc,
      rendered.tracker,
      range.count,
      rendered.fillRatios,
      rendered.overflow,
      arabicMode,
    );

    const candidate: GeneratedPdfResult = {
      buffer,
      filename,
      pageCount: range.count,
      includedFindingIds: topFixes.map((f) => f.id),
      pageFillRatios: rendered.fillRatios,
      pageNumberLabels: rendered.tracker.pageNumberLabels,
      hasGeneratedLogo: false,
      arabicMode,
      renderedTexts: rendered.tracker.items,
      validationWarnings: warnings,
    };

    bestResult = candidate;

    // Accept the first attempt with exact expected page count and zero overflow/warnings
    if (range.count === attempt.pages && !rendered.overflow && warnings.length === 0) {
      break;
    }
    // If only warning is blank space on 2-page 1-finding report, try 1-page compact layout next
    if (
      topFixes.length === 1 &&
      attempt.pages === 2 &&
      !rendered.overflow &&
      warnings.every((w) => /unused vertical space/i.test(w))
    ) {
      const singleDoc = createConfiguredDocument(companyOrDomain);
      const singleRendered = renderOnePageAudit(
        singleDoc,
        report,
        prospect,
        topFixes,
        getDensityConfig(1, 1),
        allowArabic,
      );
      const singleRange = singleDoc.bufferedPageRange();
      const singleBuf = await collectPdfBuffer(singleDoc);
      const singleWarnings = validateRenderedPdfContent(
        singleDoc,
        singleRendered.tracker,
        singleRange.count,
        singleRendered.fillRatios,
        singleRendered.overflow,
        arabicMode,
      );
      if (singleRange.count === 1 && !singleRendered.overflow && singleWarnings.length <= warnings.length) {
        bestResult = {
          buffer: singleBuf,
          filename,
          pageCount: singleRange.count,
          includedFindingIds: topFixes.map((f) => f.id),
          pageFillRatios: singleRendered.fillRatios,
          pageNumberLabels: singleRendered.tracker.pageNumberLabels,
          hasGeneratedLogo: false,
          arabicMode,
          renderedTexts: singleRendered.tracker.items,
          validationWarnings: singleWarnings,
        };
        break;
      }
    }
  }

  if (!bestResult) {
    throw new Error("PDF generation produced no output.");
  }

  // Final report + PDF cross-validation
  const reportValidation = validateReport(report, {
    prospect,
    pdfFindingIds: bestResult.includedFindingIds,
    pdfPageCount: bestResult.pageCount,
    emailText: options?.emailText,
    pdfAttached: options?.pdfAttached,
    now: options?.now,
    pdfValidationWarnings: bestResult.validationWarnings,
  });

  if (!reportValidation.valid) {
    throw new Error(`Consistency check failed: ${reportValidation.errors.join(" | ")}`);
  }

  return bestResult;
}
