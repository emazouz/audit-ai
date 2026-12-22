export type SpeedMetricId =
  | "performance"
  | "lcp"
  | "fcp"
  | "tbt"
  | "cls"
  | "speed-index";

export type MetricStatus = "pass" | "warning" | "fail";

export type SpeedMetricDetail = {
  id: SpeedMetricId;
  label: string;
  displayValue: string;
  numericValue: number | null;
  status: MetricStatus;
};

export type SpeedDiagnostic = {
  id: string;
  title: string;
  displayValue: string;
};

export type SpeedResult = {
  score: number | null;
  status: "measured" | "not-measured";
  metrics: SpeedMetricDetail[];
  diagnostics: SpeedDiagnostic[];
  screenshotDataUrl: string | null;
  reason?: string;
};

type AuditSpec = {
  lighthouseKey: string;
  id: Exclude<SpeedMetricId, "performance">;
  label: string;
  goodMax: number;
  warningMax: number;
  isUnitless?: boolean;
};

const CORE_AUDITS: readonly AuditSpec[] = [
  {
    lighthouseKey: "largest-contentful-paint",
    id: "lcp",
    label: "Largest Contentful Paint (LCP)",
    goodMax: 2500,
    warningMax: 4000,
  },
  {
    lighthouseKey: "first-contentful-paint",
    id: "fcp",
    label: "First Contentful Paint (FCP)",
    goodMax: 1800,
    warningMax: 3000,
  },
  {
    lighthouseKey: "total-blocking-time",
    id: "tbt",
    label: "Total Blocking Time (TBT)",
    goodMax: 200,
    warningMax: 600,
  },
  {
    lighthouseKey: "cumulative-layout-shift",
    id: "cls",
    label: "Cumulative Layout Shift (CLS)",
    goodMax: 0.1,
    warningMax: 0.25,
    isUnitless: true,
  },
  {
    lighthouseKey: "speed-index",
    id: "speed-index",
    label: "Speed Index",
    goodMax: 3400,
    warningMax: 5800,
  },
];

const DIAGNOSTIC_KEYS: readonly [string, string][] = [
  ["render-blocking-resources", "Render-blocking resources"],
  ["server-response-time", "Initial server response time"],
  ["lcp-lazy-loaded", "LCP image lazy-loaded"],
  ["largest-contentful-paint-element", "Largest Contentful Paint element"],
  ["uses-optimized-images", "Efficient image encoding"],
  ["modern-image-formats", "Next-gen image formats"],
  ["unused-javascript", "Unused JavaScript"],
  ["unused-css-rules", "Unused CSS"],
  ["uses-text-compression", "Text compression"],
];

type RawAudit = {
  score?: unknown;
  numericValue?: unknown;
  displayValue?: unknown;
  title?: unknown;
  details?: { overallSavingsMs?: unknown; data?: unknown };
};

function extractScreenshotDataUrl(
  audits: Record<string, RawAudit | undefined>,
): string | null {
  const raw = audits["final-screenshot"]?.details?.data;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (
    /^data:image\/(png|jpeg|jpg);base64,[A-Za-z0-9+/=]+$/i.test(trimmed) &&
    trimmed.length <= 1_500_000
  ) {
    return trimmed;
  }
  return null;
}

function parseDisplayNumber(
  rawNumeric: unknown,
  displayValue: string,
  isUnitless: boolean,
): number | null {
  if (typeof rawNumeric === "number" && Number.isFinite(rawNumeric)) {
    return rawNumeric;
  }
  const clean = displayValue.replace(/,/g, "").trim();
  const match = clean.match(/([0-9]+(?:\.[0-9]+)?)\s*(ms|s)?/i);
  if (!match) return null;
  const num = Number(match[1]);
  if (!Number.isFinite(num)) return null;
  if (isUnitless) return num;
  const unit = (match[2] ?? "").toLowerCase();
  if (unit === "ms") return num;
  if (unit === "s") return num * 1000;
  return num;
}

function classifyMetric(
  numericValue: number | null,
  rawScore: unknown,
  goodMax: number,
  warningMax: number,
): MetricStatus {
  if (numericValue !== null) {
    if (numericValue <= goodMax) return "pass";
    if (numericValue <= warningMax) return "warning";
    return "fail";
  }
  if (typeof rawScore === "number") {
    if (rawScore >= 0.9) return "pass";
    if (rawScore >= 0.5) return "warning";
    return "fail";
  }
  return "pass";
}

export function parsePageSpeedResponse(data: unknown): SpeedResult {
  const lighthouse = (
    data as {
      lighthouseResult?: {
        categories?: { performance?: { score?: unknown } };
        audits?: Record<string, RawAudit | undefined>;
      };
    } | null
  )?.lighthouseResult;

  const rawPerfScore = lighthouse?.categories?.performance?.score;
  if (typeof rawPerfScore !== "number" || !Number.isFinite(rawPerfScore)) {
    return {
      score: null,
      status: "not-measured",
      metrics: [],
      diagnostics: [],
      screenshotDataUrl: null,
      reason: "PageSpeed Insights response omitted mobile performance score",
    };
  }

  const score = Math.round(rawPerfScore * 100);
  const audits = lighthouse?.audits ?? {};

  const parsedCore: SpeedMetricDetail[] = [];
  for (const spec of CORE_AUDITS) {
    const audit = audits[spec.lighthouseKey];
    if (!audit) continue;
    const displayValue =
      typeof audit.displayValue === "string" ? audit.displayValue.trim() : "";
    const numericValue = parseDisplayNumber(
      audit.numericValue,
      displayValue,
      Boolean(spec.isUnitless),
    );
    if (!displayValue && numericValue === null) continue;

    const formattedDisplay =
      displayValue ||
      (spec.isUnitless
        ? String(numericValue)
        : numericValue! >= 1000
          ? `${(numericValue! / 1000).toFixed(1)} s`
          : `${Math.round(numericValue!)} ms`);

    parsedCore.push({
      id: spec.id,
      label: spec.label,
      displayValue: formattedDisplay,
      numericValue,
      status: classifyMetric(
        numericValue,
        audit.score,
        spec.goodMax,
        spec.warningMax,
      ),
    });
  }

  const hasWeakCoreMetric = parsedCore.some(
    (m) => m.status === "warning" || m.status === "fail",
  );
  const perfStatus: MetricStatus =
    score < 50
      ? "fail"
      : score < 90 || hasWeakCoreMetric
        ? "warning"
        : "pass";

  const metrics: SpeedMetricDetail[] = [
    {
      id: "performance",
      label: "Lighthouse Mobile Performance",
      displayValue: `${score}/100`,
      numericValue: score,
      status: perfStatus,
    },
    ...parsedCore,
  ];

  const diagnostics: SpeedDiagnostic[] = [];
  for (const [key, fallbackTitle] of DIAGNOSTIC_KEYS) {
    const audit = audits[key];
    if (!audit) continue;
    const auditScore = typeof audit.score === "number" ? audit.score : null;
    const displayValue =
      typeof audit.displayValue === "string" ? audit.displayValue.trim() : "";
    const savingsMs =
      typeof audit.details?.overallSavingsMs === "number"
        ? audit.details.overallSavingsMs
        : 0;
    const isFlagged =
      (auditScore !== null && auditScore < 0.9 && (displayValue || savingsMs > 0)) ||
      (key === "lcp-lazy-loaded" && auditScore === 0) ||
      (key === "largest-contentful-paint-element" && displayValue.length > 0);

    if (!isFlagged) continue;

    diagnostics.push({
      id: key,
      title:
        typeof audit.title === "string" && audit.title.trim()
          ? audit.title.trim()
          : fallbackTitle,
      displayValue:
        displayValue ||
        (savingsMs > 0 ? `Potential savings of ${Math.round(savingsMs)} ms` : "Flagged by Lighthouse"),
    });
  }

  return {
    score,
    status: "measured",
    metrics,
    diagnostics,
    screenshotDataUrl: extractScreenshotDataUrl(audits),
  };
}

export async function speedScore(url: string): Promise<SpeedResult> {
  const api = new URL("https://www.googleapis.com/pagespeedonline/v5/runPagespeed");
  api.searchParams.set("url", url);
  api.searchParams.set("strategy", "mobile");
  if (process.env.PAGESPEED_API_KEY) {
    api.searchParams.set("key", process.env.PAGESPEED_API_KEY);
  }

  try {
    const res = await fetch(api, { signal: AbortSignal.timeout(40000) });
    if (!res.ok) {
      return {
        score: null,
        status: "not-measured",
        metrics: [],
        diagnostics: [],
        screenshotDataUrl: null,
        reason: `PageSpeed Insights API returned HTTP ${res.status}`,
      };
    }

    const data = await res.json();
    return parsePageSpeedResponse(data);
  } catch (error) {
    const timedOut =
      error instanceof DOMException && error.name === "TimeoutError";
    return {
      score: null,
      status: "not-measured",
      metrics: [],
      diagnostics: [],
      screenshotDataUrl: null,
      reason: timedOut
        ? "PageSpeed Insights API request timed out after 40s"
        : "PageSpeed Insights API request failed or was unreachable",
    };
  }
}
