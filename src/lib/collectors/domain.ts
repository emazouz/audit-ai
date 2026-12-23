import { resolve4, resolve6, resolveCname } from "node:dns/promises";
import tls from "node:tls";
import { load } from "cheerio";
import type { CollectedEvidence } from "@/components/audit/types";
import { assertPublicUrl, type RedirectHop, safeFetch } from "../safeFetch";

export type DnsRecordSummary = {
  hostname: string;
  a: string[];
  aaaa: string[];
  cname: string[];
  nxdomain: boolean;
  error?: string;
};

export type TlsInfo = {
  hostname: string;
  valid: boolean;
  authorized: boolean;
  hostnameMatch: boolean;
  authorizationError?: string;
  validTo?: string;
  daysRemaining?: number;
  issuer?: string;
  error?: string;
};

export type VariantProbe = {
  label: "entered" | "https" | "http" | "www" | "apex";
  requestedUrl: string;
  finalUrl?: string;
  statusCode: number | null;
  redirectChain: RedirectHop[];
  responseTimeMs: number;
  redirectedToHttps?: boolean;
  parkedOrComingSoon?: string | null;
  timedOut?: boolean;
  nxdomain?: boolean;
  error?: string;
  htmlBody?: string;
  pageTitle?: string;
};

export type DomainCollectorResult = {
  enteredUrl: string;
  primaryUrl: string;
  primaryHtml: string;
  primaryTitle: string;
  apexHost: string;
  wwwHost: string;
  dns: DnsRecordSummary[];
  tls: TlsInfo | null;
  variants: VariantProbe[];
  evidence: CollectedEvidence[];
  notVerifiedReason?: string;
};

const PARKED_PATTERNS: readonly { pattern: RegExp; label: string }[] = [
  { pattern: /\bdomain\s+is\s+for\s+sale\b|\bbuy\s+this\s+domain\b/i, label: "Domain for sale / parked page" },
  { pattern: /\bparked\s+(?:free|domain)|sedo\s+domain\s+parking|godaddy\s+parking/i, label: "Parked domain page" },
  { pattern: /\bwelcome\s+to\s+nginx!?|\bapache2\s+(?:ubuntu|debian)\s+default\s+page\b/i, label: "Default web server page" },
  { pattern: /\bcpanel\s+default|website\s+coming\s+soon|site\s+en\s+construction|bient[ôo]t\s+disponible\b/i, label: "Coming soon / placeholder hosting page" },
  { pattern: /\baccount\s+suspended|this\s+account\s+has\s+been\s+suspended\b/i, label: "Suspended hosting account page" },
];

export function detectParkedOrComingSoon(html: string): {
  reason: string | null;
  title: string;
} {
  const $ = load(html.slice(0, 250_000));
  const title = $("title").first().text().replace(/\s+/g, " ").trim();
  $("script, style, noscript").remove();
  const text = $("body").text().replace(/\s+/g, " ").trim();
  const combined = `${title} ${text.slice(0, 2500)}`;

  // Avoid false positives on real rich sites (> 1200 chars of real copy) unless title explicitly says suspended/parked/default
  for (const { pattern, label } of PARKED_PATTERNS) {
    if (pattern.test(title)) {
      return { reason: label, title };
    }
    if (text.length < 1100 && pattern.test(combined)) {
      return { reason: label, title };
    }
  }
  return { reason: null, title };
}

export async function resolveDnsHost(
  hostname: string,
  impl?: {
    resolve4?: (hostname: string) => Promise<string[]>;
    resolve6?: (hostname: string) => Promise<string[]>;
    resolveCname?: (hostname: string) => Promise<string[]>;
  },
): Promise<DnsRecordSummary> {
  const r4 = impl?.resolve4 ?? resolve4;
  const r6 = impl?.resolve6 ?? resolve6;
  const rCname = impl?.resolveCname ?? resolveCname;

  const [aRes, aaaaRes, cnameRes] = await Promise.allSettled([
    r4(hostname),
    r6(hostname),
    rCname(hostname),
  ]);

  const a = aRes.status === "fulfilled" ? aRes.value : [];
  const aaaa = aaaaRes.status === "fulfilled" ? aaaaRes.value : [];
  const cname = cnameRes.status === "fulfilled" ? cnameRes.value : [];

  const codes = [aRes, aaaaRes, cnameRes]
    .filter((r): r is PromiseRejectedResult => r.status === "rejected")
    .map((r) => (r.reason as { code?: string })?.code ?? "");

  const nxdomain =
    a.length === 0 &&
    aaaa.length === 0 &&
    cname.length === 0 &&
    codes.some((c) => c === "ENOTFOUND" || c === "ENODATA");

  const error =
    a.length === 0 && aaaa.length === 0 && !nxdomain && codes.length
      ? codes.filter(Boolean).join(", ")
      : undefined;

  return { hostname, a, aaaa, cname, nxdomain, error };
}

export async function inspectTls(
  hostname: string,
  port = 443,
  timeoutMs = 6000,
): Promise<TlsInfo> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (info: TlsInfo) => {
      if (settled) return;
      settled = true;
      resolve(info);
    };

    try {
      const socket = tls.connect(
        {
          host: hostname,
          port,
          servername: hostname,
          rejectUnauthorized: false,
        },
        () => {
          try {
            const cert = socket.getPeerCertificate();
            const authorized = socket.authorized;
            const authErr = socket.authorizationError
              ? String(socket.authorizationError)
              : undefined;

            let hostnameMatch = true;
            if (cert && Object.keys(cert).length > 0) {
              const idErr = tls.checkServerIdentity(
                hostname,
                cert as unknown as tls.PeerCertificate,
              );
              if (idErr) hostnameMatch = false;
            } else {
              hostnameMatch = false;
            }

            let validTo: string | undefined;
            let daysRemaining: number | undefined;
            if (cert?.valid_to) {
              const expiryMs = Date.parse(cert.valid_to);
              if (Number.isFinite(expiryMs)) {
                validTo = new Date(expiryMs).toISOString().slice(0, 10);
                daysRemaining = Math.floor(
                  (expiryMs - Date.now()) / (1000 * 60 * 60 * 24),
                );
              }
            }

            const issuer =
              typeof cert?.issuer?.O === "string"
                ? cert.issuer.O
                : typeof cert?.issuer?.CN === "string"
                  ? cert.issuer.CN
                  : undefined;

            const notExpired = daysRemaining === undefined || daysRemaining >= 0;
            const valid = authorized && hostnameMatch && notExpired;

            socket.end();
            finish({
              hostname,
              valid,
              authorized,
              hostnameMatch,
              authorizationError: authErr,
              validTo,
              daysRemaining,
              issuer,
            });
          } catch (err) {
            socket.destroy();
            finish({
              hostname,
              valid: false,
              authorized: false,
              hostnameMatch: false,
              error: err instanceof Error ? err.message : "TLS inspection error",
            });
          }
        },
      );

      socket.setTimeout(timeoutMs, () => {
        socket.destroy();
        finish({
          hostname,
          valid: false,
          authorized: false,
          hostnameMatch: false,
          error: `TLS handshake timed out after ${timeoutMs}ms`,
        });
      });

      socket.on("error", (err) => {
        socket.destroy();
        finish({
          hostname,
          valid: false,
          authorized: false,
          hostnameMatch: false,
          error: err.message,
        });
      });
    } catch (err) {
      finish({
        hostname,
        valid: false,
        authorized: false,
        hostnameMatch: false,
        error: err instanceof Error ? err.message : "TLS connection failed",
      });
    }
  });
}

function classifyError(error: unknown): {
  timedOut: boolean;
  nxdomain: boolean;
  message: string;
} {
  const msg = error instanceof Error ? error.message : String(error);
  const causeCode =
    error instanceof Error && "cause" in error
      ? ((error.cause as { code?: string })?.code ?? "")
      : "";

  const timedOut =
    (error instanceof DOMException &&
      (error.name === "TimeoutError" || error.name === "AbortError")) ||
    /timeout|aborted|ETIMEDOUT/i.test(`${msg} ${causeCode}`);

  const nxdomain = /ENOTFOUND|EAI_AGAIN|NXDOMAIN|no addresses/i.test(
    `${msg} ${causeCode}`,
  );

  return { timedOut, nxdomain, message: msg };
}

function computeHostVariants(hostname: string): {
  apexHost: string;
  wwwHost: string;
  hasSeparateWww: boolean;
} {
  const lower = hostname.toLowerCase().replace(/\.$/, "");
  if (lower.startsWith("www.")) {
    return {
      apexHost: lower.slice(4),
      wwwHost: lower,
      hasSeparateWww: true,
    };
  }
  const labels = lower.split(".");
  // For standard apex (example.com / example.co.ma), also test www.<host>
  const isApexLike =
    labels.length === 2 ||
    (labels.length === 3 &&
      /^(co|com|org|net|gov|ac|edu)$/i.test(labels[1]) &&
      labels[2].length === 2);
  return {
    apexHost: lower,
    wwwHost: isApexLike ? `www.${lower}` : lower,
    hasSeparateWww: isApexLike,
  };
}

export async function collectDomainAndAvailability(
  rawInput: string,
  deps?: {
    fetchImpl?: typeof fetch;
    dnsImpl?: {
      resolve4?: (hostname: string) => Promise<string[]>;
      resolve6?: (hostname: string) => Promise<string[]>;
      resolveCname?: (hostname: string) => Promise<string[]>;
    };
    tlsInspector?: typeof inspectTls;
    dnsCache?: Map<string, boolean>;
    skipSsrfCheck?: boolean;
  },
): Promise<DomainCollectorResult> {
  const normalizedInput = /^https?:\/\//i.test(rawInput.trim())
    ? rawInput.trim()
    : `https://${rawInput.trim()}`;
  const entered = new URL(normalizedInput);
  if (!deps?.skipSsrfCheck) {
    await assertPublicUrl(entered, deps?.dnsCache);
  }

  const { apexHost, wwwHost, hasSeparateWww } = computeHostVariants(
    entered.hostname,
  );
  const pathSuffix = `${entered.pathname}${entered.search}`;

  const dnsHosts = hasSeparateWww ? [apexHost, wwwHost] : [entered.hostname];
  const dnsResults = await Promise.all(
    dnsHosts.map((h) => resolveDnsHost(h, deps?.dnsImpl)),
  );

  // Build ordered unique probe targets
  const targets: { label: VariantProbe["label"]; url: string }[] = [
    { label: "entered", url: entered.href },
  ];
  const addTarget = (label: VariantProbe["label"], url: string) => {
    if (!targets.some((t) => t.url === url)) {
      targets.push({ label, url });
    }
  };
  addTarget("https", `https://${entered.hostname}${pathSuffix}`);
  addTarget("http", `http://${entered.hostname}${pathSuffix}`);
  if (hasSeparateWww) {
    addTarget("www", `https://${wwwHost}${pathSuffix}`);
    addTarget("apex", `https://${apexHost}${pathSuffix}`);
  }

  async function probeVariant(target: {
    label: VariantProbe["label"];
    url: string;
  }): Promise<VariantProbe> {
    const start = Date.now();
    const targetHost = new URL(target.url).hostname.toLowerCase();
    const matchingDns = dnsResults.find((d) => d.hostname === targetHost);
    if (matchingDns?.nxdomain) {
      return {
        label: target.label,
        requestedUrl: target.url,
        statusCode: null,
        redirectChain: [],
        responseTimeMs: Date.now() - start,
        nxdomain: true,
        error: `DNS NXDOMAIN (${targetHost} does not resolve)`,
      };
    }

    try {
      const res = await safeFetch(target.url, {
        method: "GET",
        timeoutMs: 11_000,
        maxRedirects: 6,
        readBody: true,
        maxBytes: 600_000,
        retriesOnTimeout: 1,
        dnsCache: deps?.dnsCache,
        fetchImpl: deps?.fetchImpl,
        skipSsrfCheck: deps?.skipSsrfCheck,
      });

      const body = res.textBody ?? "";
      const parked = detectParkedOrComingSoon(body);
      const redirectedToHttps =
        target.url.startsWith("http://") && res.url.protocol === "https:";

      return {
        label: target.label,
        requestedUrl: target.url,
        finalUrl: res.url.href,
        statusCode: res.res.status,
        redirectChain: res.redirectChain,
        responseTimeMs: res.responseTimeMs,
        redirectedToHttps,
        parkedOrComingSoon: parked.reason,
        htmlBody: body,
        pageTitle: parked.title,
      };
    } catch (err) {
      const info = classifyError(err);
      return {
        label: target.label,
        requestedUrl: target.url,
        statusCode: null,
        redirectChain: [],
        responseTimeMs: Date.now() - start,
        timedOut: info.timedOut,
        nxdomain: info.nxdomain,
        error: info.message,
      };
    }
  }

  const variants = await Promise.all(targets.map(probeVariant));

  // Choose primary working variant (prefer entered if 2xx-3xx, else https, else www/apex 2xx)
  const enteredProbe = variants[0];
  const workingVariant =
    (enteredProbe.statusCode && enteredProbe.statusCode < 400
      ? enteredProbe
      : undefined) ??
    variants.find(
      (v) =>
        v.finalUrl?.startsWith("https://") &&
        v.statusCode !== null &&
        v.statusCode >= 200 &&
        v.statusCode < 400,
    ) ??
    variants.find(
      (v) => v.statusCode !== null && v.statusCode >= 200 && v.statusCode < 400,
    ) ??
    enteredProbe;

  const primaryUrl = workingVariant.finalUrl ?? workingVariant.requestedUrl;
  const primaryHtml = workingVariant.htmlBody ?? "";
  const primaryTitle = workingVariant.pageTitle ?? "";

  // TLS inspection on the primary HTTPS host (if reachable)
  let tlsInfo: TlsInfo | null = null;
  const primaryHost = new URL(primaryUrl).hostname;
  const primaryDns = dnsResults.find((d) => d.hostname === primaryHost);
  if (!primaryDns?.nxdomain && !deps?.skipSsrfCheck) {
    const inspector = deps?.tlsInspector ?? inspectTls;
    tlsInfo = await inspector(primaryHost);
  } else if (deps?.tlsInspector) {
    tlsInfo = await deps.tlsInspector(primaryHost);
  }

  // Generate structured Domain & availability evidence
  const evidence: CollectedEvidence[] = [];

  // 1. Primary entered URL availability
  if (enteredProbe.statusCode === null) {
    const isUncertain = Boolean(enteredProbe.timedOut && !enteredProbe.nxdomain);
    const otherWorking = variants.find(
      (v) =>
        v.requestedUrl !== enteredProbe.requestedUrl &&
        v.statusCode !== null &&
        v.statusCode < 400,
    );

    if (enteredProbe.nxdomain && otherWorking) {
      evidence.push({
        id: "ev-domain-entered-nxdomain-variant-ok",
        group: "domain",
        category: "technical",
        subCategory: "domain-availability",
        status: "Confirmed",
        sourceUrl: enteredProbe.requestedUrl,
        observedText: `${enteredProbe.requestedUrl} returns NXDOMAIN while ${otherWorking.finalUrl ?? otherWorking.requestedUrl} returns HTTP ${otherWorking.statusCode}.`,
        statusCode: null,
        method: "deterministic",
        severity: "critical",
        confidence: "high",
        commercialImpact:
          "Visitors typing the non-www or entered domain hit a dead browser error instead of reaching the website.",
        suggestedFix:
          "Configure DNS A/AAAA/CNAME records and a 301 redirect from the failing host variant to the canonical working URL.",
        requiresHumanConfirmation: false,
        titleEn: "Domain variant fails DNS resolution while alternate host works",
        titleFr: "Une variante du domaine ne répond pas en DNS alors que l'autre fonctionne",
        evidenceSummaryFr: `${enteredProbe.requestedUrl} renvoie une erreur DNS (NXDOMAIN) alors que ${otherWorking.finalUrl ?? otherWorking.requestedUrl} répond en HTTP ${otherWorking.statusCode}.`,
        impactFr:
          "Les visiteurs qui saisissent l'adresse sans préfixe ou sous cette variante tombent sur une page d'erreur navigateur.",
        recommendedFixFr:
          "Configurer les enregistrements DNS manquants et rediriger en 301 vers l'adresse principale active.",
        isQuickFix: true,
        rootProblemKey: "domain-variant-broken",
      });
    } else {
      evidence.push({
        id: "ev-domain-entered-unreachable",
        group: "domain",
        category: "technical",
        subCategory: "domain-availability",
        status: isUncertain ? "Not verified" : "Confirmed",
        sourceUrl: enteredProbe.requestedUrl,
        observedText: `${enteredProbe.requestedUrl} failed after retry: ${enteredProbe.error ?? "unreachable"}.`,
        statusCode: null,
        method: "deterministic",
        severity: isUncertain ? "medium" : "critical",
        confidence: isUncertain ? "low" : "high",
        commercialImpact: isUncertain
          ? "The server timed out during automated checks; manual verification is needed before reporting an outage."
          : "The entered website address is unreachable for visitors.",
        suggestedFix:
          "Verify DNS configuration, hosting availability, and HTTPS server routing.",
        requiresHumanConfirmation: isUncertain,
        titleEn: isUncertain
          ? "Domain timed out during verification (needs manual confirmation)"
          : "Entered domain failed to respond",
        titleFr: isUncertain
          ? "Délai de réponse dépassé sur le domaine (à vérifier manuellement)"
          : "Le domaine saisi ne répond pas",
        evidenceSummaryFr: `${enteredProbe.requestedUrl} n'a pas répondu après nouvelle tentative (${enteredProbe.error ?? "erreur réseau"}).`,
        impactFr:
          "Si cette indisponibilité se confirme hors environnement de test, aucun visiteur ne peut accéder au site.",
        recommendedFixFr:
          "Vérifier l'état de l'hébergement, la zone DNS et la configuration du serveur web.",
        isQuickFix: false,
        rootProblemKey: "domain-unreachable",
      });
    }
  } else if (enteredProbe.statusCode >= 400) {
    evidence.push({
      id: "ev-domain-entered-http-error",
      group: "domain",
      category: "technical",
      subCategory: "domain-availability",
      status: enteredProbe.statusCode === 403 ? "Not verified" : "Confirmed",
      sourceUrl: enteredProbe.requestedUrl,
      pageTitle: enteredProbe.pageTitle,
      observedText: `${enteredProbe.requestedUrl} returned HTTP ${enteredProbe.statusCode} (final URL: ${enteredProbe.finalUrl ?? enteredProbe.requestedUrl}).`,
      statusCode: enteredProbe.statusCode,
      method: "deterministic",
      severity: enteredProbe.statusCode === 403 ? "medium" : "critical",
      confidence: enteredProbe.statusCode === 403 ? "low" : "high",
      commercialImpact:
        enteredProbe.statusCode === 403
          ? "Automated requests received HTTP 403 (possible bot/WAF protection); requires manual browser confirmation."
          : "Visitors landing on the main URL receive an HTTP error page instead of the business website.",
      suggestedFix:
        enteredProbe.statusCode === 403
          ? "Confirm manually in a standard browser whether real visitors can view the homepage."
          : "Fix server routing or application errors so the primary URL returns HTTP 200.",
      requiresHumanConfirmation: enteredProbe.statusCode === 403,
      titleEn:
        enteredProbe.statusCode === 403
          ? "Homepage returned HTTP 403 (possible bot protection — not verified)"
          : `Homepage returned HTTP ${enteredProbe.statusCode}`,
      titleFr:
        enteredProbe.statusCode === 403
          ? "La page d'accueil renvoie HTTP 403 (protection anti-bot probable)"
          : `La page d'accueil renvoie une erreur HTTP ${enteredProbe.statusCode}`,
      evidenceSummaryFr: `${enteredProbe.requestedUrl} a retourné le code HTTP ${enteredProbe.statusCode}.`,
      impactFr:
        "Une erreur serveur ou d'accès sur l'URL principale bloque l'entrée des visiteurs.",
      recommendedFixFr:
        "Vérifier les règles de pare-feu ou le routage serveur sur l'URL d'entrée.",
      isQuickFix: false,
      rootProblemKey: "domain-http-error",
    });
  } else {
    evidence.push({
      id: "ev-domain-entered-ok",
      group: "domain",
      category: "technical",
      subCategory: "domain-availability",
      status: "Pass",
      sourceUrl: primaryUrl,
      pageTitle: primaryTitle,
      observedText: `${enteredProbe.requestedUrl} resolved to ${primaryUrl} with HTTP ${workingVariant.statusCode} in ${workingVariant.responseTimeMs} ms (${workingVariant.redirectChain.length} redirect hop(s)).`,
      statusCode: workingVariant.statusCode,
      metricValue: `${workingVariant.responseTimeMs} ms`,
      method: "deterministic",
      severity: "low",
      confidence: "high",
      commercialImpact: "Primary domain resolves cleanly.",
      suggestedFix: "Keep current DNS and routing active.",
      requiresHumanConfirmation: false,
      isPositive: true,
      titleEn: "Primary domain responds normally",
      titleFr: "Domaine principal accessible",
      evidenceSummaryFr: `Réponse HTTP ${workingVariant.statusCode} en ${workingVariant.responseTimeMs} ms sur ${primaryUrl}.`,
      impactFr: "Les visiteurs accèdent directement au site sans erreur de domaine.",
      recommendedFixFr: "Conserver le routage actuel.",
    });
  }

  // 2. Check www vs non-www discrepancy when both were tested
  if (hasSeparateWww) {
    const findHttpsVariant = (targetHost: string) =>
      variants.find((v) => {
        try {
          const u = new URL(v.requestedUrl);
          return u.protocol === "https:" && u.hostname.toLowerCase() === targetHost;
        } catch {
          return false;
        }
      });
    const wwwProbe = findHttpsVariant(wwwHost);
    const apexProbe = findHttpsVariant(apexHost);
    if (wwwProbe && apexProbe) {
      const wwwOk = wwwProbe.statusCode !== null && wwwProbe.statusCode < 400;
      const apexOk = apexProbe.statusCode !== null && apexProbe.statusCode < 400;

      if (wwwOk && !apexOk) {
        evidence.push({
          id: "ev-domain-apex-fails",
          group: "domain",
          category: "technical",
          subCategory: "www-nonwww",
          status: apexProbe.timedOut && !apexProbe.nxdomain ? "Not verified" : "Confirmed",
          sourceUrl: apexProbe.requestedUrl,
          observedText: `${apexProbe.requestedUrl} fails (${apexProbe.error ?? `HTTP ${apexProbe.statusCode}`}) while ${wwwProbe.finalUrl ?? wwwProbe.requestedUrl} returns HTTP ${wwwProbe.statusCode}.`,
          statusCode: apexProbe.statusCode,
          method: "deterministic",
          severity: "critical",
          confidence: apexProbe.timedOut && !apexProbe.nxdomain ? "low" : "high",
          commercialImpact:
            "Anyone typing the domain without 'www.' cannot reach the website.",
          suggestedFix:
            "Add DNS records for the apex domain and configure a permanent 301 redirect to the canonical www URL.",
          requiresHumanConfirmation: Boolean(apexProbe.timedOut && !apexProbe.nxdomain),
          titleEn: "Non-www (apex) domain fails while www works",
          titleFr: `Le domaine sans « www » (${apexHost}) échoue alors que « www » fonctionne`,
          evidenceSummaryFr: `${apexProbe.requestedUrl} échoue (${apexProbe.error ?? `HTTP ${apexProbe.statusCode}`}) tandis que ${wwwProbe.finalUrl ?? wwwProbe.requestedUrl} répond en HTTP ${wwwProbe.statusCode}.`,
          impactFr:
            "Les visiteurs ou cartes de visite utilisant l'adresse courte sans « www » aboutissent sur une erreur.",
          recommendedFixFr:
            "Configurer l'enregistrement DNS racine et rediriger automatiquement en 301 vers la version principale.",
          isQuickFix: true,
          rootProblemKey: "domain-variant-broken",
        });
      } else if (apexOk && !wwwOk) {
        evidence.push({
          id: "ev-domain-www-fails",
          group: "domain",
          category: "technical",
          subCategory: "www-nonwww",
          status: wwwProbe.timedOut && !wwwProbe.nxdomain ? "Not verified" : "Confirmed",
          sourceUrl: wwwProbe.requestedUrl,
          observedText: `${wwwProbe.requestedUrl} fails (${wwwProbe.error ?? `HTTP ${wwwProbe.statusCode}`}) while ${apexProbe.finalUrl ?? apexProbe.requestedUrl} returns HTTP ${apexProbe.statusCode}.`,
          statusCode: wwwProbe.statusCode,
          method: "deterministic",
          severity: "high",
          confidence: wwwProbe.timedOut && !wwwProbe.nxdomain ? "low" : "high",
          commercialImpact:
            "Visitors typing 'www.' before the domain fail to reach the site.",
          suggestedFix:
            "Configure a CNAME/A record for www and redirect it in 301 to the apex domain.",
          requiresHumanConfirmation: Boolean(wwwProbe.timedOut && !wwwProbe.nxdomain),
          titleEn: "www subdomain fails while non-www works",
          titleFr: `La variante « www » (${wwwHost}) échoue alors que le domaine racine fonctionne`,
          evidenceSummaryFr: `${wwwProbe.requestedUrl} échoue (${wwwProbe.error ?? `HTTP ${wwwProbe.statusCode}`}) tandis que ${apexProbe.finalUrl ?? apexProbe.requestedUrl} répond en HTTP ${apexProbe.statusCode}.`,
          impactFr:
            "Les visiteurs qui tapent « www. » devant l'adresse tombent sur une page introuvable.",
          recommendedFixFr:
            "Ajouter l'enregistrement DNS pour « www » avec une redirection 301 vers le domaine principal.",
          isQuickFix: true,
          rootProblemKey: "domain-variant-broken",
        });
      } else if (wwwOk && apexOk) {
        evidence.push({
          id: "ev-domain-www-apex-ok",
          group: "domain",
          category: "technical",
          subCategory: "www-nonwww",
          status: "Pass",
          sourceUrl: primaryUrl,
          observedText: `Both ${apexHost} (HTTP ${apexProbe.statusCode}) and ${wwwHost} (HTTP ${wwwProbe.statusCode}) resolve cleanly.`,
          method: "deterministic",
          severity: "low",
          confidence: "high",
          commercialImpact: "Both www and non-www variants are reachable.",
          suggestedFix: "Keep canonical redirect active.",
          requiresHumanConfirmation: false,
          isPositive: true,
          titleEn: "Both www and non-www variants resolve",
          titleFr: "Variantes www et sans www opérationnelles",
          evidenceSummaryFr: `Les deux variantes (${apexHost} et ${wwwHost}) répondent correctement.`,
          impactFr: "Les visiteurs arrivent sur le site quelle que soit la saisie de l'adresse.",
          recommendedFixFr: "Conserver la redirection canonique active.",
        });
      }
    }
  }

  // 3. HTTP -> HTTPS redirect check (skipped on local loopback test fixtures without TLS)
  const isLocalFixtureHost =
    Boolean(deps?.skipSsrfCheck) &&
    /^(127\.0\.0\.1|localhost|\[?::1\]?)$/i.test(entered.hostname);
  const httpProbe = variants.find((v) => v.requestedUrl.startsWith("http://"));
  if (!isLocalFixtureHost && httpProbe && httpProbe.statusCode !== null && httpProbe.statusCode < 400) {
    if (!httpProbe.redirectedToHttps && !httpProbe.finalUrl?.startsWith("https://")) {
      evidence.push({
        id: "ev-domain-http-no-redirect",
        group: "domain",
        category: "technical",
        subCategory: "http-https",
        status: "Confirmed",
        sourceUrl: httpProbe.requestedUrl,
        observedText: `${httpProbe.requestedUrl} returned HTTP ${httpProbe.statusCode} directly at ${httpProbe.finalUrl} without redirecting to HTTPS.`,
        statusCode: httpProbe.statusCode,
        method: "deterministic",
        severity: "critical",
        confidence: "high",
        commercialImpact:
          "Visitors reaching the HTTP version see a 'Not Secure' browser warning instead of being redirected to HTTPS.",
        suggestedFix:
          "Force an automatic 301 redirect from HTTP to HTTPS across all URLs.",
        requiresHumanConfirmation: false,
        titleEn: "HTTP URL does not redirect to HTTPS",
        titleFr: "La version HTTP ne redirige pas automatiquement vers HTTPS",
        evidenceSummaryFr: `${httpProbe.requestedUrl} renvoie HTTP ${httpProbe.statusCode} sans redirection vers HTTPS.`,
        impactFr:
          "Les navigateurs affichent un avertissement « Non sécurisé » aux visiteurs qui accèdent au site en HTTP.",
        recommendedFixFr:
          "Mettre en place une redirection permanente 301 de HTTP vers HTTPS sur le serveur.",
        isQuickFix: true,
        rootProblemKey: "http-no-https-redirect",
      });
    } else {
      evidence.push({
        id: "ev-domain-https-redirect-ok",
        group: "domain",
        category: "technical",
        subCategory: "http-https",
        status: "Pass",
        sourceUrl: httpProbe.requestedUrl,
        observedText: `${httpProbe.requestedUrl} redirects cleanly to ${httpProbe.finalUrl} (HTTP ${httpProbe.statusCode}).`,
        statusCode: httpProbe.statusCode,
        method: "deterministic",
        severity: "low",
        confidence: "high",
        commercialImpact: "All HTTP requests upgrade to HTTPS.",
        suggestedFix: "Keep HTTPS redirect active.",
        requiresHumanConfirmation: false,
        isPositive: true,
        titleEn: "HTTP redirects to HTTPS",
        titleFr: "Redirection HTTP vers HTTPS active",
        evidenceSummaryFr: `Les requêtes HTTP redirigent vers ${httpProbe.finalUrl}.`,
        impactFr: "La navigation est automatiquement sécurisée.",
        recommendedFixFr: "Conserver cette redirection.",
      });
    }
  }

  // 4. TLS validity / expiry / hostname match
  if (tlsInfo) {
    if (!tlsInfo.valid) {
      const isTimeoutOnly = Boolean(tlsInfo.error && /timed out/i.test(tlsInfo.error));
      evidence.push({
        id: "ev-domain-tls-invalid",
        group: "domain",
        category: "technical",
        subCategory: "tls-certificate",
        status: isTimeoutOnly ? "Not verified" : "Confirmed",
        sourceUrl: primaryUrl,
        observedText: tlsInfo.error
          ? `TLS check error on ${tlsInfo.hostname}: ${tlsInfo.error}`
          : `TLS certificate issue on ${tlsInfo.hostname}: authorized=${tlsInfo.authorized}, hostnameMatch=${tlsInfo.hostnameMatch}, validTo=${tlsInfo.validTo ?? "unknown"}, error=${tlsInfo.authorizationError ?? "none"}.`,
        method: "deterministic",
        severity: isTimeoutOnly ? "medium" : "critical",
        confidence: isTimeoutOnly ? "low" : "high",
        commercialImpact: isTimeoutOnly
          ? "TLS check timed out and needs manual confirmation."
          : "An invalid or expired SSL/TLS certificate triggers full-screen browser security warnings that block visitors.",
        suggestedFix:
          "Install or renew a valid SSL/TLS certificate matching all served hostnames (apex and www).",
        requiresHumanConfirmation: isTimeoutOnly,
        titleEn: isTimeoutOnly
          ? "TLS certificate check timed out (not verified)"
          : "Invalid or expired SSL/TLS certificate",
        titleFr: isTimeoutOnly
          ? "Vérification du certificat SSL/TLS expirée (non vérifiée)"
          : "Certificat SSL/TLS invalide, expiré ou non concordant",
        evidenceSummaryFr: tlsInfo.error
          ? `Erreur lors de la vérification TLS sur ${tlsInfo.hostname} (${tlsInfo.error}).`
          : `Certificat SSL sur ${tlsInfo.hostname} : valide=${tlsInfo.authorized}, correspondance nom=${tlsInfo.hostnameMatch}, expiration=${tlsInfo.validTo ?? "inconnue"}.`,
        impactFr:
          "Un certificat SSL invalide bloque l'accès au site avec une alerte de sécurité pleine page.",
        recommendedFixFr:
          "Renouveler ou reconfigurer le certificat SSL pour couvrir le domaine principal et sa variante www.",
        isQuickFix: false,
        rootProblemKey: "tls-invalid",
      });
    } else if (
      typeof tlsInfo.daysRemaining === "number" &&
      tlsInfo.daysRemaining <= 14
    ) {
      evidence.push({
        id: "ev-domain-tls-expiring-soon",
        group: "domain",
        category: "technical",
        subCategory: "tls-certificate",
        status: "Warning",
        sourceUrl: primaryUrl,
        observedText: `TLS certificate for ${tlsInfo.hostname} expires on ${tlsInfo.validTo} (${tlsInfo.daysRemaining} day(s) remaining).`,
        method: "deterministic",
        severity: "medium",
        confidence: "high",
        commercialImpact:
          "If auto-renewal fails within days, browsers will block visitors with a security warning.",
        suggestedFix: "Verify SSL certificate auto-renewal on hosting/CDN.",
        requiresHumanConfirmation: true,
        titleEn: `SSL certificate expires in ${tlsInfo.daysRemaining} day(s)`,
        titleFr: `Certificat SSL proche de l'expiration (${tlsInfo.daysRemaining} jours)`,
        evidenceSummaryFr: `Le certificat SSL expire le ${tlsInfo.validTo} (${tlsInfo.daysRemaining} jour(s) restants).`,
        impactFr:
          "Si le renouvellement automatique échoue, le site deviendra inaccessible avec une alerte de sécurité.",
        recommendedFixFr:
          "Contrôler le renouvellement automatique SSL chez l'hébergeur.",
        isQuickFix: true,
      });
    } else {
      evidence.push({
        id: "ev-domain-tls-ok",
        group: "domain",
        category: "technical",
        subCategory: "tls-certificate",
        status: "Pass",
        sourceUrl: primaryUrl,
        observedText: `Valid TLS certificate on ${tlsInfo.hostname}${tlsInfo.validTo ? ` until ${tlsInfo.validTo}` : ""}${tlsInfo.issuer ? ` (${tlsInfo.issuer})` : ""}.`,
        method: "deterministic",
        severity: "low",
        confidence: "high",
        commercialImpact: "Valid HTTPS encryption builds visitor trust.",
        suggestedFix: "Keep SSL auto-renewal active.",
        requiresHumanConfirmation: false,
        isPositive: true,
        titleEn: "Valid SSL/TLS certificate",
        titleFr: "Certificat SSL/TLS valide",
        evidenceSummaryFr: `Certificat SSL valide sur ${tlsInfo.hostname}${tlsInfo.validTo ? ` jusqu'au ${tlsInfo.validTo}` : ""}.`,
        impactFr: "La connexion est chiffrée sans alerte navigateur.",
        recommendedFixFr: "Maintenir le renouvellement automatique.",
      });
    }
  }

  // 5. Parked / Coming soon / Default hosting page
  if (workingVariant.parkedOrComingSoon) {
    evidence.push({
      id: "ev-domain-parked-placeholder",
      group: "domain",
      category: "technical",
      subCategory: "parked-domain",
      status: "Confirmed",
      sourceUrl: primaryUrl,
      pageTitle: primaryTitle,
      observedText: `Detected ${workingVariant.parkedOrComingSoon} on ${primaryUrl} (title: "${primaryTitle}").`,
      statusCode: workingVariant.statusCode,
      method: "deterministic",
      severity: "critical",
      confidence: "high",
      commercialImpact:
        "The domain displays a parked, default hosting, or coming-soon placeholder instead of a live business website.",
      suggestedFix:
        "Publish the active website files or fix DNS pointing to the live hosting server.",
      requiresHumanConfirmation: false,
      titleEn: workingVariant.parkedOrComingSoon,
      titleFr: "Page de domaine parqué, hébergement par défaut ou « bientôt disponible »",
      evidenceSummaryFr: `Contenu détecté sur ${primaryUrl} : ${workingVariant.parkedOrComingSoon} (titre : « ${primaryTitle || "aucun"} »).`,
      impactFr:
        "Le site ne présente aucune offre réelle aux visiteurs et empêche toute prise de contact.",
      recommendedFixFr:
        "Déployer le site actif sur ce domaine ou corriger le pointage DNS vers l'hébergement actif.",
      isQuickFix: false,
      rootProblemKey: "domain-parked",
    });
  }

  return {
    enteredUrl: entered.href,
    primaryUrl,
    primaryHtml,
    primaryTitle,
    apexHost,
    wwwHost,
    dns: dnsResults,
    tls: tlsInfo,
    variants,
    evidence,
  };
}
