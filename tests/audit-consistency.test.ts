import assert from "node:assert/strict";
import test from "node:test";
import type { AuditReport, ProspectInfo } from "@/components/audit/types";
import { buildAuditReport, type RawAnalyzeOutput } from "@/lib/analyze";
import { extractFromHtml } from "@/lib/collect";
import {
  ATTACHMENT_REFERENCE_REGEX,
  buildEmailFromFindings,
  buildPdfFilename,
  CONTACT_EMAIL,
  CONTACT_WHATSAPP_URL,
  stripAttachmentReferences,
} from "@/lib/emailUtils";
import { generateAuditPdf } from "@/lib/generatePdf";
import {
  ARABIC_CHAR_RE,
  isLikelyEnglishProse,
  RAW_INTERNAL_EVIDENCE_RE,
  TRUNCATION_ELLIPSIS_RE,
} from "@/lib/pdfTextFr";
import { getTopFixesHeading } from "@/lib/reportStatus";
import { parsePageSpeedResponse, type SpeedResult } from "@/lib/speed";
import { validateReport } from "@/lib/validateReport";

function makeFullReport(
  url: string,
  html: string,
  speed: SpeedResult,
  rawAi: RawAnalyzeOutput,
): AuditReport {
  const page = extractFromHtml(new URL(url), html);
  return {
    url: page.url,
    ...buildAuditReport(page, speed, rawAi),
  };
}

function makeHealthySpeed(
  score = 94,
  lcpMs = 1900,
  lcpDisplay = "1.9 s",
  extraDiagnostics?: Record<string, unknown>,
  screenshotDataUrl?: string,
): SpeedResult {
  const audits: Record<string, unknown> = {
    "largest-contentful-paint": {
      numericValue: lcpMs,
      displayValue: lcpDisplay,
      score: lcpMs <= 2500 ? 0.95 : lcpMs <= 4000 ? 0.65 : 0.3,
    },
    "first-contentful-paint": {
      numericValue: 1100,
      displayValue: "1.1 s",
      score: 0.98,
    },
    "total-blocking-time": {
      numericValue: 60,
      displayValue: "60 ms",
      score: 0.99,
    },
    "cumulative-layout-shift": {
      numericValue: 0.01,
      displayValue: "0.01",
      score: 1,
    },
    "speed-index": {
      numericValue: 1500,
      displayValue: "1.5 s",
      score: 0.97,
    },
    ...(extraDiagnostics ?? {}),
  };
  if (screenshotDataUrl) {
    audits["final-screenshot"] = { details: { data: screenshotDataUrl } };
  }
  return parsePageSpeedResponse({
    lighthouseResult: {
      categories: { performance: { score: score / 100 } },
      audits,
    },
  });
}

function makeProspect(overrides?: Partial<ProspectInfo>): ProspectInfo {
  return {
    companyName: "Chez Ismaël",
    contactName: "",
    recipientEmail: "",
    cityOrBusinessType: "",
    auditedScope: "Page d'accueil",
    ...overrides,
  };
}

const GOOD_HTML = `<!doctype html>
<html lang="en">
<head>
  <title>Wajdly Studio — Fast Digital Product Tools</title>
  <meta property="og:site_name" content="Wajdly Studio" />
  <meta name="description" content="Ready-to-use digital tools and automation bots built by Wajdly Studio for growing online communities." />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
</head>
<body>
  <a href="#main-content" class="skip-link">Skip to content</a>
  <a href="#main-content" class="skip-link">انتقل إلى المحتوى</a>
  <header>
    <nav>
      <a href="/">Home</a>
      <a href="#products">Products</a>
      <a href="#faq">FAQ</a>
      <a href="https://wa.me/212600000000" class="btn">Message us on WhatsApp</a>
    </nav>
  </header>
  <main id="main-content">
    <h1>Tools built to save hours on everyday setup</h1>
    <p>Launch community bots and daily store monitoring without technical setup overhead.</p>
    <a href="https://wa.me/212600000000" class="cta">Message us on WhatsApp</a>
    <a href="/products/discord-bot" class="btn">Start with Discord Bot</a>
  </main>
</body>
</html>`;

const ARABIC_HTML = `<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <title>Wajdly Studio | استوديو مستقل للمنتجات الرقمية</title>
  <meta property="og:site_name" content="Wajdly Studio" />
  <meta name="description" content="منتجات رقمية جاهزة، صُمم كل منها لحل مشكلة واضحة مع تجربة سريعة وواضحة للمستخدمين." />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
</head>
<body>
  <header>
    <nav>
      <a href="/ar">الرئيسية</a>
      <a href="/ar/products">المنتجات</a>
      <a href="https://wa.me/212663670027" class="btn">تواصل عبر واتساب</a>
    </nav>
  </header>
  <main>
    <h1>منتجات رقمية صُممت لحل مشكلات حقيقية.</h1>
    <p>نطور أدوات رقمية واضحة تساعد الفرق على إطلاق مشاريعها بسرعة.</p>
    <a href="https://wa.me/212663670027" class="cta">تواصل معنا</a>
  </main>
</body>
</html>`;

test("3 confirmed findings: subject, email, UI top fixes, and PDF all show 3", async () => {
  const htmlTwoIssues = GOOD_HTML.replace(
    /<meta name="description"[^>]*>/i,
    "",
  ).replace(/<meta name="viewport"[^>]*>/i, "");
  const speed = makeHealthySpeed(90, 3700, "3.7 s", {
    "unused-javascript": {
      score: 0.4,
      title: "Reduce unused JavaScript",
      displayValue: "Est savings of 28 KiB",
      details: { overallSavingsMs: 180 },
    },
  });

  const report = makeFullReport("https://three-issues.example/", htmlTwoIssues, speed, {
    clarity: {
      rating: "Strong",
      confidence: "high",
      explanation: "Clear headline.",
      explanationFr: "Le titre principal présente clairement la valeur du studio dès le premier écran.",
      evidenceQuotes: ["Tools built to save hours on everyday setup"],
    },
    nextStep: {
      rating: "Strong",
      confidence: "high",
      explanation: "Clear WhatsApp CTA.",
      explanationFr: "Le lien WhatsApp est directement visible et permet un contact immédiat.",
      evidenceQuotes: ["Message us on WhatsApp"],
    },
  });

  assert.equal(report.findings.length, 3);
  assert.equal(report.topFixIds.length, 3);
  assert.equal(getTopFixesHeading(report.topFixIds.length), "Top 3 fixes");
  assert.equal(report.email.problemCount, 3);
  assert.match(report.email.withPdf, /Voici les 3 points prioritaires/i);
  assert.doesNotMatch(report.email.withPdf, /score global|audit complet/i);

  const prospect = makeProspect({ companyName: "Wajdly Studio" });
  const pdf = await generateAuditPdf(report, prospect, { pdfAttached: true });
  assert.equal(pdf.includedFindingIds.length, 3);
  assert.equal(pdf.pageCount, 2);
  assert.equal(pdf.hasGeneratedLogo, false);
  assert.deepEqual(pdf.validationWarnings, [], pdf.validationWarnings.join(" | "));
  assert.deepEqual(pdf.pageNumberLabels, ["Page 1/2", "Page 2/2"]);
});

test("1 confirmed finding: singular wording everywhere, no invented extra improvements, valid PDF", async () => {
  const speed = makeHealthySpeed(90, 3700, "3.7 s", {
    "unused-javascript": {
      score: 0.4,
      title: "Reduce unused JavaScript",
      displayValue: "Est savings of 28 KiB",
      details: { overallSavingsMs: 180 },
    },
  });
  const report = makeFullReport("https://wajdly.example/", GOOD_HTML, speed, {
    clarity: {
      rating: "Strong",
      confidence: "high",
      explanation: "Clear headline.",
      explanationFr: "Le titre principal explique immédiatement ce que propose le studio.",
      evidenceQuotes: ["Tools built to save hours on everyday setup"],
    },
    nextStep: {
      rating: "Strong",
      confidence: "high",
      explanation: "Clear WhatsApp CTA.",
      explanationFr: "Un lien WhatsApp direct facilite le passage à l'action sur mobile.",
      evidenceQuotes: ["Message us on WhatsApp"],
    },
  });

  assert.equal(report.findings.length, 1);
  assert.equal(getTopFixesHeading(report.topFixIds.length), "Top fix");
  assert.equal(report.email.problemCount, 1);
  assert.match(report.email.withPdf, /Voici le point prioritaire/i);
  assert.doesNotMatch(report.email.withPdf, /les \d+ points prioritaires|deux autres/i);
  assert.doesNotMatch(report.email.withPdf, /score global|audit complet|2 pages/i);

  const prospect = makeProspect({ companyName: "Wajdly Studio" });
  const pdf = await generateAuditPdf(report, prospect, { pdfAttached: true });
  assert.equal(pdf.includedFindingIds.length, 1);
  assert.equal(pdf.hasGeneratedLogo, false);
  assert.deepEqual(pdf.validationWarnings, [], pdf.validationWarnings.join(" | "));
  // Check validator rejects email saying "2 pages" if PDF is 1 page
  const badPageCountEmail = report.email.withPdf.replace("ci-joint", "2 pages, ci-joint");
  const check = validateReport(report, {
    prospect,
    emailText: badPageCountEmail,
    pdfAttached: true,
    pdfPageCount: 1,
  });
  assert.equal(check.valid, false);
  assert.ok(check.errors.some((e) => /2 pages.*1 page/i.test(e)));
});

test("0 confirmed findings: refuses to generate a misleading sales PDF", async () => {
  const speed = makeHealthySpeed(97, 1600, "1.6 s");
  const report = makeFullReport("https://healthy.example/", GOOD_HTML, speed, {
    clarity: {
      rating: "Strong",
      confidence: "high",
      explanation: "Clear headline.",
      evidenceQuotes: ["Tools built to save hours on everyday setup"],
    },
    nextStep: {
      rating: "Strong",
      confidence: "high",
      explanation: "Clear WhatsApp CTA.",
      evidenceQuotes: ["Message us on WhatsApp"],
    },
  });

  assert.equal(report.findings.length, 0);
  await assert.rejects(
    () => generateAuditPdf(report, makeProspect({ companyName: "Healthy" })),
    /No confirmed priority findings/i,
  );
});

test("Known vs unknown contact name greeting and PDF toggle off removes all attachment wording", () => {
  const speed = makeHealthySpeed(90, 3700, "3.7 s");
  const report = makeFullReport("https://greet.example/", GOOD_HTML, speed, {
    clarity: {
      rating: "Strong",
      confidence: "high",
      explanation: "Clear headline.",
      evidenceQuotes: ["Tools built to save hours on everyday setup"],
    },
    nextStep: {
      rating: "Strong",
      confidence: "high",
      explanation: "Clear WhatsApp CTA.",
      evidenceQuotes: ["Message us on WhatsApp"],
    },
  });

  const topFixes = report.findings;
  const known = buildEmailFromFindings({
    domain: report.domain,
    prospect: { companyName: "Atelier Atlas", contactName: "Nadia" },
    subjects: report.email.subjects,
    positiveObservation: report.email.positiveObservation,
    topFixes,
  });
  assert.ok(known.withPdf.startsWith("Bonjour Nadia,"));
  assert.ok(known.withPdf.includes(CONTACT_EMAIL));
  assert.ok(known.withPdf.includes(CONTACT_WHATSAPP_URL));

  const unknown = buildEmailFromFindings({
    domain: report.domain,
    prospect: { companyName: "Atelier Atlas", contactName: "" },
    subjects: report.email.subjects,
    positiveObservation: report.email.positiveObservation,
    topFixes,
  });
  assert.ok(unknown.withPdf.startsWith("Bonjour,\n"));

  assert.equal(ATTACHMENT_REFERENCE_REGEX.test(unknown.withPdf), true);
  assert.equal(ATTACHMENT_REFERENCE_REGEX.test(unknown.withoutPdf), false);
  assert.equal(ATTACHMENT_REFERENCE_REGEX.test(stripAttachmentReferences(unknown.withPdf)), false);
  assert.equal(
    validateReport(report, {
      emailText: unknown.withPdf,
      pdfAttached: false,
      prospect: { companyName: "Atelier Atlas", contactName: "" },
    }).valid,
    false,
  );
});

test("Speed 90 with LCP 3.7s: called mobile performance (never score global), safe filenames, WhatsApp-first", async () => {
  assert.equal(buildPdfFilename("Chez Ismaël", "chezismael.ma"), "audit-chez-ismael.pdf");
  assert.equal(buildPdfFilename("", "www.wajdly.com"), "audit-wajdly.pdf");

  const speed = makeHealthySpeed(90, 3700, "3.7 s");
  const report = makeFullReport("https://wajdly.example/", GOOD_HTML, speed, {
    clarity: {
      rating: "Strong",
      confidence: "high",
      explanation: "Clear headline.",
      evidenceQuotes: ["Tools built to save hours on everyday setup"],
    },
    nextStep: {
      rating: "Weak",
      confidence: "medium",
      explanation: "No contact form on the page.",
      evidenceQuotes: ["0 <form> element(s)"],
    },
    conversionOpportunities: [
      {
        title: "Missing HTML contact form",
        severity: "high",
        confidence: "medium",
        explanation: "There is no form.",
        recommendedFix: "Add a contact form.",
        evidenceQuotes: ["0 <form> element(s)"],
      },
    ],
  });

  assert.equal(report.findings.some((f) => /form/i.test(f.title)), false);
  assert.notEqual(report.nextStep.rating, "Weak");
  assert.match(report.email.withPdf, /score de performance mobile/i);
  assert.doesNotMatch(report.email.withPdf, /score global/i);
  assert.equal("value" in report.overall, false);

  const pdf = await generateAuditPdf(report, makeProspect({ companyName: "Wajdly Studio" }));
  const joined = pdf.renderedTexts.join("\n");
  assert.doesNotMatch(joined, /score global/i);
  assert.equal(TRUNCATION_ELLIPSIS_RE.test(joined), false);
  assert.equal(RAW_INTERNAL_EVIDENCE_RE.test(joined), false);
  assert.equal(isLikelyEnglishProse(joined), false);
  assert.ok(pdf.buffer.includes(Buffer.from(`mailto:${CONTACT_EMAIL}`)));
  assert.ok(pdf.buffer.includes(Buffer.from(CONTACT_WHATSAPP_URL)));
});

test("Arabic H1 & CTA evidence renders cleanly in embedded Arabic font with zero warnings", async () => {
  const speed = makeHealthySpeed(89, 3700, "3.7 s", {
    "unused-javascript": {
      score: 0.4,
      title: "Reduce unused JavaScript",
      displayValue: "Est savings of 28 KiB",
    },
  });
  const report = makeFullReport("https://www.wajdly.com/ar", ARABIC_HTML, speed, {
    clarity: {
      rating: "Strong",
      confidence: "high",
      explanation: "The homepage clearly explains Wajdly Studio in Arabic.",
      evidenceQuotes: ["منتجات رقمية صُممت لحل مشكلات حقيقية."],
    },
    nextStep: {
      rating: "Strong",
      confidence: "high",
      explanation: "Direct WhatsApp contact buttons are visible.",
      evidenceQuotes: ["تواصل عبر واتساب"],
    },
  });

  const pdf = await generateAuditPdf(report, makeProspect({ companyName: "Wajdly Studio" }));
  assert.equal(pdf.arabicMode, "embedded-font");
  assert.ok(pdf.renderedTexts.some((t) => ARABIC_CHAR_RE.test(t)));
  assert.deepEqual(pdf.validationWarnings, [], pdf.validationWarnings.join(" | "));
});
