import assert from "node:assert/strict";
import test from "node:test";
import type { CollectedEvidence } from "@/components/audit/types";
import { analyzeSiteContent } from "@/lib/collectors/content";
import { crawlSite, parseHtmlPage } from "@/lib/collectors/crawler";
import { collectDomainAndAvailability } from "@/lib/collectors/domain";
import { checkLinksImagesButtonsForms } from "@/lib/collectors/linksAndAssets";
import { approvedCandidatesToFindings, buildRankedCandidates } from "@/lib/ranking";
import { assertPublicUrl, isPrivateIPv4, isPrivateIPv6 } from "@/lib/safeFetch";

function mockResponse(
  body: string,
  init: { status?: number; headers?: Record<string, string>; url?: string } = {},
): Response {
  const res = new Response(body, {
    status: init.status ?? 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      ...(init.headers ?? {}),
    },
  });
  if (init.url) {
    Object.defineProperty(res, "url", { value: init.url, configurable: true });
  }
  return res;
}

test("SSRF guard rejects localhost, private IPs, metadata, credentials, and non-HTTP schemes", async () => {
  assert.equal(isPrivateIPv4("127.0.0.1"), true);
  assert.equal(isPrivateIPv4("10.0.0.5"), true);
  assert.equal(isPrivateIPv4("169.254.169.254"), true);
  assert.equal(isPrivateIPv4("192.168.1.10"), true);
  assert.equal(isPrivateIPv4("8.8.8.8"), false);

  assert.equal(isPrivateIPv6("::1"), true);
  assert.equal(isPrivateIPv6("fe80::1"), true);
  assert.equal(isPrivateIPv6("fc00::1"), true);
  assert.equal(isPrivateIPv6("::ffff:127.0.0.1"), true);
  assert.equal(isPrivateIPv6("2606:4700:4700::1111"), false);

  await assert.rejects(() => assertPublicUrl("http://localhost:3000"));
  await assert.rejects(() => assertPublicUrl("http://127.0.0.1"));
  await assert.rejects(() => assertPublicUrl("http://169.254.169.254/latest/meta-data/"));
  await assert.rejects(() => assertPublicUrl("http://[::1]/"));
  await assert.rejects(() => assertPublicUrl("file:///etc/passwd"));
  await assert.rejects(() => assertPublicUrl("https://user:pass@example.com"));
  await assert.rejects(() => assertPublicUrl("https://example.com:8443"));
});

test("Domain collector detects non-www NXDOMAIN when www works and HTTP lacking HTTPS redirect", async () => {
  const validHtml =
    "<html><head><title>Atlas Riad</title></head><body><h1>Bienvenue au Riad Atlas</h1><p>Réservez votre séjour à Marrakech avec un service attentionné et des suites authentiques toute l'année.</p></body></html>";

  const fakeFetch: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://www.atlas-example.ma")) {
      return mockResponse(validHtml, { status: 200, url: "https://www.atlas-example.ma/" });
    }
    if (url.startsWith("http://www.atlas-example.ma") || url.startsWith("http://atlas-example.ma")) {
      // Responds 200 directly on HTTP without redirecting to HTTPS
      return mockResponse(validHtml, { status: 200, url });
    }
    if (url.startsWith("https://atlas-example.ma")) {
      const err = new Error("getaddrinfo ENOTFOUND atlas-example.ma") as Error & { code?: string };
      err.code = "ENOTFOUND";
      throw err;
    }
    throw new Error(`Unexpected URL ${url}`);
  };

  const res = await collectDomainAndAvailability("https://www.atlas-example.ma", {
    fetchImpl: fakeFetch,
    skipSsrfCheck: true,
    dnsImpl: {
      resolve4: async (host) => {
        if (host === "atlas-example.ma") {
          const e = new Error("queryA ENOTFOUND atlas-example.ma") as Error & { code?: string };
          e.code = "ENOTFOUND";
          throw e;
        }
        return ["203.0.113.10"];
      },
      resolve6: async () => [],
      resolveCname: async () => [],
    },
    tlsInspector: async (host) => ({
      hostname: host,
      valid: true,
      authorized: true,
      hostnameMatch: true,
      validTo: "2027-06-01",
      daysRemaining: 160,
    }),
  });

  const apexFail = res.evidence.find((e) => e.id === "ev-domain-apex-fails");
  assert.ok(apexFail, "Should report non-www failure while www works");
  assert.equal(apexFail.status, "Confirmed");
  assert.equal(apexFail.subCategory, "www-nonwww");

  const httpNoRedirect = res.evidence.find((e) => e.id === "ev-domain-http-no-redirect");
  assert.ok(httpNoRedirect, "Should report HTTP not redirecting to HTTPS");
});

test("Domain collector labels persistent timeout as Not verified and detects parked domain", async () => {
  const parkedHtml =
    "<html><head><title>Domain is for sale</title></head><body><h1>Buy this domain today</h1><p>Parked free.</p></body></html>";

  const fakeFetch: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://parked-example.ma")) {
      return mockResponse(parkedHtml, { status: 200, url: "https://parked-example.ma/" });
    }
    throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
  };

  const res = await collectDomainAndAvailability("https://parked-example.ma", {
    fetchImpl: fakeFetch,
    skipSsrfCheck: true,
    dnsImpl: {
      resolve4: async () => ["203.0.113.20"],
      resolve6: async () => [],
      resolveCname: async () => [],
    },
    tlsInspector: async (host) => ({
      hostname: host,
      valid: true,
      authorized: true,
      hostnameMatch: true,
      daysRemaining: 90,
    }),
  });

  const parked = res.evidence.find((e) => e.id === "ev-domain-parked-placeholder");
  assert.ok(parked, "Should detect parked domain");

  const wwwTimeout = res.evidence.find((e) => e.id === "ev-domain-www-fails");
  assert.ok(wwwTimeout, "Should record failed www probe");
  assert.equal(wwwTimeout.status, "Not verified", "Timeout should be marked Not verified");
});

test("Crawler respects robots.txt, detects internal /booking 404, soft-404, and duplicate title", async () => {
  const homeHtml = `
    <html lang="fr">
      <head><title>Salon Atlas — Accueil</title><meta name="description" content="Description complète du salon Atlas à Casablanca avec soins et hammam."></head>
      <body>
        <header><nav>
          <a href="/booking">Réserver en ligne</a>
          <a href="/private-admin">Admin privé</a>
          <a href="/soins">Nos soins</a>
          <a href="/old-page">Ancienne offre</a>
        </nav></header>
        <main><h1>Soins et Hammam à Casablanca</h1><p>Bienvenue chez Salon Atlas.</p></main>
      </body>
    </html>
  `;
  const soinsHtml = `
    <html lang="fr">
      <head><title>Salon Atlas — Accueil</title></head>
      <body><main><h1>Nos soins visage et corps</h1><p>Un large choix de rituels bien-être pour vous détendre pleinement.</p></main></body>
    </html>
  `;
  const soft404Html = `
    <html lang="fr">
      <head><title>Page introuvable</title></head>
      <body><main><h1>404 Page not found</h1><p>Désolé, cette page n'existe pas.</p></main></body>
    </html>
  `;

  let privateAdminFetched = false;
  const fakeFetch: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/robots.txt")) {
      return mockResponse("User-agent: *\nDisallow: /private-admin\n", {
        status: 200,
        headers: { "content-type": "text/plain" },
        url,
      });
    }
    if (url.endsWith("/sitemap.xml")) {
      return mockResponse("Not Found", { status: 404, url });
    }
    if (url.endsWith("/private-admin")) {
      privateAdminFetched = true;
      return mockResponse("<html><body>Secret</body></html>", { status: 200, url });
    }
    if (url.endsWith("/booking")) {
      return mockResponse("<html><title>404</title><body>Not found</body></html>", {
        status: 404,
        url,
      });
    }
    if (url.endsWith("/soins")) {
      return mockResponse(soinsHtml, { status: 200, url });
    }
    if (url.endsWith("/old-page")) {
      return mockResponse(soft404Html, { status: 200, url });
    }
    return mockResponse(homeHtml, { status: 200, url });
  };

  const crawled = await crawlSite("https://salon-atlas.ma/", homeHtml, 200, {
    fetchImpl: fakeFetch,
    skipSsrfCheck: true,
  });

  assert.equal(privateAdminFetched, false, "Crawler must respect Disallow in robots.txt");
  assert.ok(crawled.robotsBlockedPaths.includes("/private-admin"));

  const booking404 = crawled.evidence.find(
    (e) => e.subCategory === "broken-conversion-page" && e.statusCode === 404,
  );
  assert.ok(booking404, "Should detect internal /booking 404");
  assert.equal(booking404.severity, "critical");

  const soft404 = crawled.evidence.find((e) => e.subCategory === "soft-404");
  assert.ok(soft404, "Should detect soft-404 page");

  const dupTitle = crawled.evidence.find((e) => e.subCategory === "duplicate-meta");
  assert.ok(dupTitle, "Should detect duplicate <title> across homepage and /soins");
});

test("Links collector detects dead WhatsApp, empty CTA href, tel mismatch, broken image, and marks 403 uncertain", async () => {
  const html = `
    <html lang="fr">
      <head><title>Spa Test</title></head>
      <body>
        <main>
          <h1>Spa Test</h1>
          <a href="https://wa.me/00000000">Réserver sur WhatsApp</a>
          <a href="#">Prendre rendez-vous</a>
          <a href="tel:+212611223344">Appelez le +212 699 88 77 66</a>
          <a href="https://external-booking.example/reserve">Réserver partenaire</a>
          <a href="https://protected.example/club">Espace partenaire</a>
          <img src="https://spa-test.ma/images/missing.jpg" alt="Photo spa">
        </main>
      </body>
    </html>
  `;
  const page = parseHtmlPage(
    "https://spa-test.ma/",
    "https://spa-test.ma/",
    0,
    200,
    120,
    0,
    "text/html",
    html,
    "home",
  );

  const fakeFetch: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("missing.jpg")) {
      return mockResponse("", { status: 404, headers: { "content-type": "text/plain" }, url });
    }
    if (url.includes("protected.example")) {
      return mockResponse("Blocked", { status: 403, url });
    }
    if (url.includes("external-booking.example")) {
      return mockResponse("OK", { status: 200, url });
    }
    return mockResponse("OK", { status: 200, url });
  };

  const result = await checkLinksImagesButtonsForms([page], {
    fetchImpl: fakeFetch,
    skipSsrfCheck: true,
  });

  assert.ok(result.evidence.some((e) => e.subCategory === "dead-whatsapp"));
  assert.ok(result.evidence.some((e) => e.subCategory === "dead-cta-href"));
  assert.ok(result.evidence.some((e) => e.subCategory === "contact-mismatch"));
  assert.ok(result.evidence.some((e) => e.subCategory === "broken-image" && e.statusCode === 404));
  const forbidden = result.evidence.find((e) => e.linkDestination?.includes("protected.example"));
  assert.ok(forbidden, "Should log 403 bot protection");
  assert.equal(forbidden.status, "Not verified");
});

test("Content collector finds duplicate sections, contradictory prices, placeholders, typos, and ignores footer copyright year", () => {
  const html = `
    <html lang="fr">
      <head><title>Riad Dar Test</title></head>
      <body>
        <header><nav><a href="">Spa & Hammam</a></nav></header>
        <main>
          <section>
            <h2>Menu Déjeuner</h2>
            <p>Entrée marocaine, tagine poulet citron et pâtisserie orientale servis chaque midi dans le patio fleuri.</p>
            <p>Massage relaxant : 200-300 DH pour une séance complète de bien-être.</p>
            <p>0 clients satisfaits · Offre spéciale valable en 2022 pour nos visiteurs.</p>
            <p>Réservation en ligne disponible pour tous nos soins avec acceuil personnalisé.</p>
          </section>
          <section>
            <h2>Menu Déjeuner (Copie)</h2>
            <p>Entrée marocaine, tagine poulet citron et pâtisserie orientale servis chaque midi dans le patio fleuri.</p>
            <p>Massage relaxant : 250-400 DH pour une séance complète de bien-être.</p>
            <p>Lorem ipsum dolor sit amet, consectetur adipiscing elit.</p>
          </section>
        </main>
        <footer><p>Copyright © 2021 Riad Dar Test</p></footer>
      </body>
    </html>
  `;
  const page = parseHtmlPage(
    "https://riad-test.ma/",
    "https://riad-test.ma/",
    0,
    200,
    90,
    0,
    "text/html",
    html,
    "home",
  );

  const res = analyzeSiteContent([page], { currentYear: 2026 });
  assert.ok(res.evidence.some((e) => e.subCategory === "duplicate-content"));
  const priceContra = res.evidence.find((e) => e.subCategory === "price-contradiction");
  assert.ok(priceContra, "Should catch contradictory prices for Massage relaxant");
  assert.ok(priceContra.observedText.includes("200-300") && priceContra.observedText.includes("250-400"));
  assert.ok(res.evidence.some((e) => e.subCategory === "placeholder-content"));
  assert.ok(res.evidence.some((e) => e.subCategory === "spelling"));
  assert.ok(res.evidence.some((e) => e.subCategory === "category-mismatch"));
  assert.ok(res.evidence.some((e) => e.subCategory === "misleading-claim"));

  const outdated = res.evidence.find((e) => e.subCategory === "outdated-content");
  assert.ok(outdated, "Should flag body 2022 offer");
  assert.ok(!outdated.observedText.includes("2021"), "Should NOT flag copyright footer year 2021");
});

test("Ranking strictly prioritizes domain/booking > price contradiction > dead link > missing price > duplicate/typo > layout > LCP > SEO, and filters strictly approved", () => {
  const mkEv = (id: string, subCategory: CollectedEvidence["subCategory"], rootProblemKey?: string): CollectedEvidence => ({
    id,
    group: "content",
    category: "conversion",
    subCategory,
    status: "Confirmed",
    sourceUrl: "https://example.ma/",
    observedText: `Evidence for ${subCategory}`,
    method: "deterministic",
    severity: "medium",
    confidence: "high",
    commercialImpact: "Impact",
    suggestedFix: "Fix",
    requiresHumanConfirmation: false,
    titleEn: subCategory,
    titleFr: subCategory,
    evidenceSummaryFr: subCategory,
    impactFr: "Impact FR",
    recommendedFixFr: "Correction FR",
    rootProblemKey,
  });

  const evidence: CollectedEvidence[] = [
    mkEv("ev-seo", "seo-meta"),
    mkEv("ev-lcp", "lcp"),
    mkEv("ev-layout", "horizontal-overflow"),
    mkEv("ev-dup", "duplicate-content"),
    mkEv("ev-missing", "missing-prices"),
    mkEv("ev-wa", "dead-whatsapp"),
    mkEv("ev-price", "price-contradiction"),
    mkEv("ev-book", "broken-conversion-page"),
    mkEv("ev-book-dup", "broken-page", "same-root"),
    mkEv("ev-book-primary", "broken-conversion-page", "same-root"),
  ];

  const candidates = buildRankedCandidates(evidence);
  const subOrder = candidates.map((c) => c.subCategory);

  assert.equal(subOrder[0], "broken-conversion-page");
  assert.ok(subOrder.indexOf("price-contradiction") < subOrder.indexOf("dead-whatsapp"));
  assert.ok(subOrder.indexOf("dead-whatsapp") < subOrder.indexOf("missing-prices"));
  assert.ok(subOrder.indexOf("missing-prices") < subOrder.indexOf("duplicate-content"));
  assert.ok(subOrder.indexOf("duplicate-content") < subOrder.indexOf("horizontal-overflow"));
  assert.ok(subOrder.indexOf("horizontal-overflow") < subOrder.indexOf("lcp"));
  assert.ok(subOrder.indexOf("lcp") < subOrder.indexOf("seo-meta"));

  // Deduplication check
  const deduped = candidates.filter((c) => c.supportingEvidenceIds.includes("ev-book-dup"));
  assert.equal(deduped.length, 1, "Should aggregate supportingEvidenceIds under stronger rootProblemKey");

  // Strict approval filter check
  assert.equal(approvedCandidatesToFindings(candidates).length, 0);
  candidates[0].approvalStatus = "approved";
  const approved = approvedCandidatesToFindings(candidates);
  assert.equal(approved.length, 1);
  assert.equal(approved[0].primaryEvidenceId, candidates[0].primaryEvidenceId);
});
