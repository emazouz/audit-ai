import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { parseHtmlPage } from "@/lib/collectors/crawler";
import { collectVisualAndFonts } from "@/lib/collectors/visual";

function startFixtureServer(routes: Record<string, string>): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const path = (req.url || "/").split("?")[0];
      const html = routes[path];
      if (!html) {
        res.writeHead(404, { "content-type": "text/html; charset=utf-8" });
        res.end("<html><body>Not found</body></html>");
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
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

test("Playwright visual collector detects tiny mobile text, low contrast, horizontal overflow, clipped heading, sticky obstruction, and captures screenshots", async () => {
  const html = `
    <!doctype html>
    <html lang="fr">
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <title>Test Visual Defects</title>
        <style>
          body { margin: 0; font-family: Arial, sans-serif; background: #ffffff; color: #222222; }
          .sticky-bar { position: fixed; top: 0; left: 0; right: 0; height: 90px; background: #000000; color: #ffffff; z-index: 50; }
          h1.clipped { width: 140px; overflow: hidden; white-space: nowrap; font-size: 28px; margin-top: 100px; }
          .wide-box { width: 620px; background: #eeeeee; padding: 12px; }
          .tiny-copy { font-size: 10px; line-height: 1.4; }
          .low-contrast { background: #cccccc; color: #b5b5b5; font-size: 14px; padding: 8px; }
          .cta-covered { position: fixed; top: 10px; left: 10px; padding: 12px 18px; background: #FED409; color: #121212; }
        </style>
      </head>
      <body>
        <div class="sticky-bar">Menu fixe</div>
        <main>
          <h1 class="clipped">Bienvenue dans notre restaurant gastronomique de Marrakech</h1>
          <a class="cta-covered" href="https://wa.me/212600000000">Réserver</a>
          <p class="tiny-copy">Ce texte descriptif est volontairement beaucoup trop petit pour être lu confortablement sur téléphone portable.</p>
          <p class="low-contrast">Tarif menu dégustation très peu lisible sur fond gris clair.</p>
          <div class="wide-box">Bloc trop large provoquant un défilement horizontal sur mobile 390px.</div>
        </main>
      </body>
    </html>
  `;

  const srv = await startFixtureServer({ "/": html });
  try {
    const crawledHome = parseHtmlPage(
      srv.baseUrl,
      srv.baseUrl,
      0,
      200,
      50,
      0,
      "text/html",
      html,
      "home",
    );

    const res = await collectVisualAndFonts(srv.baseUrl, [crawledHome], {
      skipSsrfCheck: true,
      disableVisionModel: true,
    });

    assert.equal(res.notVerifiedReason, undefined, `Playwright should succeed: ${res.notVerifiedReason}`);
    assert.ok(res.screenshots.length >= 2, "Should capture mobile and desktop screenshots");
    assert.ok(res.screenshots[0].dataUrl.startsWith("data:image/jpeg;base64,"));

    assert.ok(
      res.evidence.some((e) => e.subCategory === "horizontal-overflow"),
      "Should detect horizontal overflow on 390px viewport",
    );
    assert.ok(
      res.evidence.some((e) => e.subCategory === "small-body-text"),
      "Should detect 10px tiny mobile copy",
    );
    assert.ok(
      res.evidence.some((e) => e.subCategory === "weak-contrast"),
      "Should detect weak contrast (#b5b5b5 on #cccccc)",
    );
    assert.ok(
      res.evidence.some((e) => e.subCategory === "clipped-overlap"),
      "Should detect clipped H1 heading",
    );
    assert.ok(
      res.evidence.some((e) => e.subCategory === "sticky-obstruction"),
      "Should detect sticky bar covering primary CTA",
    );
  } finally {
    await srv.close();
  }
});

test("Playwright visual collector passes cleanly on healthy responsive fixture with no false layout findings", async () => {
  const html = `
    <!doctype html>
    <html lang="fr">
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <title>Site Sain — Restaurant Atlas</title>
        <style>
          body { margin: 0; padding: 20px; font-family: Arial, sans-serif; font-size: 16px; line-height: 1.5; color: #111111; background: #ffffff; max-width: 100%; box-sizing: border-box; }
          h1 { font-size: 28px; margin-bottom: 12px; color: #111111; }
          .cta { display: inline-block; padding: 14px 22px; background: #111111; color: #ffffff; text-decoration: none; border-radius: 6px; font-size: 16px; }
        </style>
      </head>
      <body>
        <main>
          <h1>Restaurant Atlas à Marrakech</h1>
          <p>Cuisine marocaine authentique préparée chaque jour avec des produits frais du marché.</p>
          <a class="cta" href="https://wa.me/212611223344">Réserver sur WhatsApp</a>
        </main>
      </body>
    </html>
  `;

  const srv = await startFixtureServer({ "/": html });
  try {
    const crawledHome = parseHtmlPage(
      srv.baseUrl,
      srv.baseUrl,
      0,
      200,
      50,
      0,
      "text/html",
      html,
      "home",
    );

    const res = await collectVisualAndFonts(srv.baseUrl, [crawledHome], {
      skipSsrfCheck: true,
      disableVisionModel: true,
    });

    assert.equal(res.notVerifiedReason, undefined);
    const badFindings = res.evidence.filter(
      (e) => !e.isPositive && e.status !== "Not verified",
    );
    assert.equal(badFindings.length, 0, `Expected 0 visual defects, got: ${JSON.stringify(badFindings)}`);
    assert.ok(res.evidence.some((e) => e.status === "Pass" && e.isPositive));
  } finally {
    await srv.close();
  }
});
