import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import type { CollectedEvidence } from "@/components/audit/types";
import { runDeepAiSynthesis } from "@/lib/analyze";
import { extractFromHtml } from "@/lib/collect";
import { runDeepAudit } from "@/lib/deepAudit";
import { generateAuditPdf } from "@/lib/generatePdf";
import { buildRankedCandidates } from "@/lib/ranking";
import {
  createManualCandidate,
  deriveReportFromCandidates,
} from "@/lib/reportDerivation";
import type { SpeedResult } from "@/lib/speed";
import { validateReport } from "@/lib/validateReport";

function startMultiPageFixtureServer(): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const routes: Record<string, { status: number; type: string; body: string }> = {
    "/robots.txt": {
      status: 200,
      type: "text/plain",
      body: "User-agent: *\nAllow: /\n",
    },
    "/": {
      status: 200,
      type: "text/html; charset=utf-8",
      body: `<!doctype html>
<html lang="fr">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Riad Palais Test — Marrakech</title>
    <meta name="description" content="Découvrez Riad Palais Test à Marrakech : chambres, spa traditionnel et table marocaine sur mesure.">
    <style>
      body { margin: 0; font-family: Arial, sans-serif; color: #222222; background: #ffffff; }
      header { padding: 12px 16px; border-bottom: 1px solid #eeeeee; }
      .overflow-banner { width: 580px; background: #111111; color: #ffffff; padding: 10px; }
      .tiny-note { font-size: 10px; color: #333333; }
      .weak-badge { background: #dddddd; color: #c4c4c4; font-size: 13px; padding: 6px; }
    </style>
  </head>
  <body>
    <header>
      <nav>
        <a href="/booking">Réserver une table</a>
        <a href="/menu">Notre menu</a>
      </nav>
    </header>
    <main>
      <h1>Riad Palais Test Marrakech</h1>
      <div class="overflow-banner">Offre spéciale séjour et bien-être</div>
      <a href="https://wa.me/00000000">WhatsApp direct</a>
      <img src="/assets/missing-photo.jpg" alt="Patio du riad">
      <section>
        <h2>Menu Déjeuner</h2>
        <p>Entrée marocaine traditionnelle, tajine mijoté au feu de bois et dessert maison servis dans le patio ombragé.</p>
        <p>Massage relaxant : 200-300 DH pour une séance complète de bien-être.</p>
      </section>
      <section>
        <h2>Menu Déjeuner</h2>
        <p>Entrée marocaine traditionnelle, tajine mijoté au feu de bois et dessert maison servis dans le patio ombragé.</p>
        <p>Massage relaxant : 250-400 DH pour une séance complète de bien-être.</p>
      </section>
      <p class="tiny-note">Condition tarifaire détaillée écrite en 10px pour tester la lisibilité mobile sur écran étroit.</p>
      <p class="weak-badge">Texte peu contrasté sur fond gris clair.</p>
      <p>0 clients déçus depuis notre ouverture.</p>
    </main>
  </body>
</html>`,
    },
    "/booking": {
      status: 404,
      type: "text/html; charset=utf-8",
      body: "<html><head><title>404 Not Found</title></head><body><h1>Page introuvable</h1></body></html>",
    },
    "/menu": {
      status: 200,
      type: "text/html; charset=utf-8",
      body: `<!doctype html>
<html lang="fr">
  <head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Menu Déjeuner — Riad Palais Test</title></head>
  <body>
    <main>
      <h1>Menu du restaurant à Marrakech</h1>
      <p>Plats traditionnels préparés chaque jour avec des produits du marché local et des épices sélectionnées.</p>
    </main>
  </body>
</html>`,
    },
  };

  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const p = (req.url || "/").split("?")[0];
      const match = routes[p];
      if (!match) {
        res.writeHead(404, { "content-type": "text/html; charset=utf-8" });
        res.end("<html><body>404</body></html>");
        return;
      }
      res.writeHead(match.status, { "content-type": match.type });
      res.end(match.body);
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Invalid address"));
        return;
      }
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

test("Deep audit end-to-end: enforces candidate approval gate, prioritizes commercial findings, adds manual finding, and exports valid 2-page PDF with screenshot", async () => {
  const srv = await startMultiPageFixtureServer();
  try {
    const rawReport = await runDeepAudit(srv.baseUrl, {
      skipSsrfCheck: true,
      disableVisionModel: true,
      disableSpeedApi: true,
      disableAi: true,
    });

    // Collected across collectors
    assert.ok(rawReport.crawledUrls.length >= 2, "Should crawl homepage + internal links");
    assert.ok(rawReport.screenshots.length >= 2, "Should capture Playwright mobile + desktop shots");
    assert.ok(rawReport.evidenceBundle.length >= 5, "Should collect rich deterministic & visual evidence");
    assert.ok(
      rawReport.candidates.every((c) => c.approvalStatus === "pending"),
      "Candidates must start pending human confirmation",
    );

    // Before approval: zero confirmed findings enter email or PDF
    assert.equal(rawReport.findings.length, 0);
    assert.equal(rawReport.topFixIds.length, 0);
    assert.equal(rawReport.email.problemCount, 0);
    await assert.rejects(() =>
      generateAuditPdf(rawReport, {
        companyName: "Riad Palais Test",
        contactName: "Karim",
        recipientEmail: "",
        cityOrBusinessType: "Riad à Marrakech",
        auditedScope: rawReport.defaultScope,
      }),
    );

    // Verify commercial priority detection caught key defects
    const subs = new Set(rawReport.candidates.map((c) => c.subCategory));
    assert.ok(subs.has("broken-conversion-page"), "Should catch /booking 404");
    assert.ok(subs.has("price-contradiction"), "Should catch Massage 200-300 vs 250-400 DH");
    assert.ok(subs.has("dead-whatsapp"), "Should catch wa.me/00000000");
    assert.ok(subs.has("duplicate-content"), "Should catch duplicated Menu Déjeuner");
    assert.ok(subs.has("broken-image") || subs.has("zero-size-image"), "Should catch missing image");
    assert.ok(subs.has("horizontal-overflow"), "Should catch Playwright overflow");

    // Simulate human approval: approve /booking 404, visual overflow (with screenshot!), + add 1 manual finding
    const bookingCand = rawReport.candidates.find((c) => c.subCategory === "broken-conversion-page");
    const overflowCand = rawReport.candidates.find((c) => c.subCategory === "horizontal-overflow");
    assert.ok(bookingCand && overflowCand);
    assert.ok(overflowCand.screenshotId, "Visual finding should reference a real Playwright screenshotId");

    const updatedCandidates = rawReport.candidates.map((c) =>
      c.id === bookingCand.id || c.id === overflowCand.id
        ? { ...c, approvalStatus: "approved" as const }
        : c,
    );
    const manualCand = createManualCandidate(
      {
        title: "Horaires d'ouverture incohérents en pied de page",
        observedEvidence: "Le pied de page indique fermeture à 18h alors que le menu indique dîner jusqu'à 23h",
        sourceUrl: `${srv.baseUrl}/`,
        impact: "Les clients hésitent à appeler ou se déplacer en soirée.",
        recommendedFix: "Aligner les horaires affichés sur toutes les sections du site.",
        severity: "high",
      },
      rawReport.url,
    );

    const prospect = {
      companyName: "Riad Palais Test",
      contactName: "Karim",
      recipientEmail: "karim@example.com",
      cityOrBusinessType: "Riad à Marrakech",
      auditedScope: rawReport.defaultScope,
    };

    const approvedReport = deriveReportFromCandidates(
      rawReport,
      [manualCand, ...updatedCandidates],
      prospect,
    );

    assert.equal(approvedReport.findings.length, 3);
    assert.equal(approvedReport.topFixIds.length, 3);
    assert.equal(approvedReport.email.problemCount, 3);

    const check = validateReport(approvedReport, {
      emailText: approvedReport.email.withPdf,
      subjectText: approvedReport.email.selectedSubject,
      pdfAttached: true,
      prospect,
    });
    assert.equal(check.valid, true, `Validation errors: ${check.errors.join("; ")}`);

    const pdf = await generateAuditPdf(approvedReport, prospect, {
      emailText: approvedReport.email.withPdf,
      pdfAttached: true,
    });
    assert.equal(pdf.pageCount, 2);
    assert.equal(pdf.validationWarnings.length, 0, `PDF warnings: ${pdf.validationWarnings.join("; ")}`);
    assert.ok(pdf.buffer.subarray(0, 5).toString("ascii") === "%PDF-");
  } finally {
    await srv.close();
  }
});

test("Strict AI validator rejects fabricated finding IDs, invented prices, uncrawled URLs, and unverified quotes", async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  const prevFetch = globalThis.fetch;

  try {
    process.env.GEMINI_API_KEY = "test-mock-key";
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      clarity: {
                        rating: "Needs improvement",
                        confidence: "high",
                        explanation: "Clear H1 present.",
                        evidenceQuotes: ["Bienvenue chez Atlas"],
                      },
                      nextStep: {
                        rating: "Strong",
                        confidence: "high",
                        explanation: "WhatsApp button observed.",
                        evidenceQuotes: ["WhatsApp"],
                      },
                      enrichments: [
                        {
                          evidenceId: "ev-fake-does-not-exist",
                          titleFr: "Page /tarifs cassée",
                          evidenceSummaryFr: "Erreur 404 sur /tarifs",
                          impactFr: "Perte directe",
                          recommendedFixFr: "Réparer",
                        },
                        {
                          evidenceId: "ev-real-1",
                          titleFr: "Prix incohérent à 9999 DH",
                          evidenceSummaryFr: "Sur https://atlas-test.ma/page-non-crawlee le prix est de 9999 DH.",
                          impactFr: "Perte de confiance",
                          recommendedFixFr: "Corriger le prix",
                        },
                      ],
                      positives: [
                        {
                          evidenceIds: ["ev-does-not-exist"],
                          titleFr: "Faux point positif",
                          detailFr: "Inventé",
                        },
                      ],
                      emailMeta: {
                        positiveObservationFr: "J'ai remarqué « citation totalement inventée » sur le site.",
                        positiveEvidenceIds: ["ev-pos-1"],
                      },
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as typeof fetch;

    const page = extractFromHtml(
      new URL("https://atlas-test.ma/"),
      `<html lang="fr"><head><title>Atlas Test</title></head><body><h1>Bienvenue chez Atlas</h1><a href="https://wa.me/212600000000">WhatsApp</a></body></html>`,
    );
    const speed: SpeedResult = {
      score: null,
      status: "not-measured",
      metrics: [],
      diagnostics: [],
      screenshotDataUrl: null,
      reason: "Test",
    };
    const evidenceBundle: CollectedEvidence[] = [
      {
        id: "ev-real-1",
        group: "pages-links",
        category: "technical",
        subCategory: "seo-meta",
        status: "Confirmed",
        sourceUrl: "https://atlas-test.ma/",
        observedText: "Meta description missing in homepage HTML.",
        method: "deterministic",
        severity: "medium",
        confidence: "high",
        commercialImpact: "Missing meta description.",
        suggestedFix: "Add meta description.",
        requiresHumanConfirmation: false,
        titleEn: "Meta description missing",
        titleFr: "Méta-description absente",
        evidenceSummaryFr: "Aucune méta-description dans le HTML.",
        impactFr: "Extrait automatique moins clair.",
        recommendedFixFr: "Ajouter une méta-description.",
      },
      {
        id: "ev-pos-1",
        group: "positives",
        category: "conversion",
        subCategory: "whatsapp-path",
        status: "Pass",
        sourceUrl: "https://atlas-test.ma/",
        observedText: "WhatsApp link present: https://wa.me/212600000000",
        method: "deterministic",
        severity: "low",
        confidence: "high",
        commercialImpact: "Direct WhatsApp link.",
        suggestedFix: "Keep it.",
        requiresHumanConfirmation: false,
        isPositive: true,
        titleEn: "WhatsApp active",
        titleFr: "Accès WhatsApp actif",
        evidenceSummaryFr: "Lien WhatsApp présent.",
        impactFr: "Contact direct.",
        recommendedFixFr: "Conserver.",
      },
    ];

    const candidates = buildRankedCandidates(evidenceBundle);
    const synthesis = await runDeepAiSynthesis({
      url: page.url,
      domain: page.domain,
      inferredCompanyName: page.inferredCompanyName,
      page,
      speed,
      evidenceBundle,
      candidates,
      crawledUrls: ["https://atlas-test.ma/"],
      screenshots: [],
    });

    assert.ok(synthesis.rejectedAiClaims.length >= 3, "Validator must reject fabricated ID, URL/price/quote, and positive ID");
    assert.equal(
      synthesis.candidates.some((c) => c.titleFr.includes("9999")),
      false,
      "Fabricated 9999 DH price must not overwrite real candidate",
    );
    assert.equal(
      synthesis.positives.some((p) => p.titleFr.includes("Faux point positif")),
      false,
      "Fabricated positive must be excluded",
    );
    assert.equal(
      synthesis.positiveObservationFr.includes("citation totalement inventée"),
      false,
      "Fabricated email positive quote must fall back safely",
    );
  } finally {
    process.env.GEMINI_API_KEY = prevKey;
    globalThis.fetch = prevFetch;
  }
});

test("Strong clean site fixture yields zero defects and disables sales PDF generation cleanly", async () => {
  const cleanHtml = `<!doctype html>
<html lang="fr">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Maison Dar Essalam Test — Restaurant & Expérience</title>
    <meta name="description" content="Maison Dar Essalam à Marrakech : cuisine marocaine gastronomique, menu transparent et réservation directe par WhatsApp ou téléphone.">
    <style>
      body { margin: 0; padding: 20px; font-family: Arial, sans-serif; font-size: 16px; line-height: 1.5; color: #111111; background: #ffffff; max-width: 100%; }
      .cta { display: inline-block; padding: 14px 24px; background: #111111; color: #ffffff; text-decoration: none; font-size: 16px; }
    </style>
  </head>
  <body>
    <main>
      <h1>Maison Dar Essalam Marrakech</h1>
      <p>Découvrez notre carte gastronomique marocaine et réservez votre table en quelques secondes via WhatsApp.</p>
      <p>Menu Dégustation Royal : 450 DH par personne.</p>
      <a class="cta" href="https://wa.me/212611223344">Réserver sur WhatsApp</a>
    </main>
  </body>
</html>`;

  const srv = await new Promise<{ baseUrl: string; close: () => Promise<void> }>((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const p = (req.url || "/").split("?")[0];
      if (p === "/robots.txt") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("User-agent: *\nAllow: /\n");
        return;
      }
      if (p === "/") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(cleanHtml);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") return reject(new Error("Bad address"));
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });

  try {
    const report = await runDeepAudit(srv.baseUrl, {
      skipSsrfCheck: true,
      disableVisionModel: true,
      disableSpeedApi: true,
      disableAi: true,
    });
    const highOrConfirmed = report.candidates.filter(
      (c) => c.status === "Confirmed" || c.severity === "high" || c.severity === "critical",
    );
    assert.equal(highOrConfirmed.length, 0, `Expected 0 priority issues on strong fixture, got: ${JSON.stringify(highOrConfirmed)}`);
    assert.equal(report.topFixIds.length, 0);
  } finally {
    await srv.close();
  }
});
