"use client";
import { useState } from "react";
import { buildPdfFilename } from "@/lib/emailUtils";
import {
  button,
  card,
  type AuditReport,
  type ProspectInfo,
} from "./types";

export function PdfExport({
  report,
  prospect,
  emailText,
  pdfAttached,
  approved,
  validationErrors,
  onPageCount,
}: {
  report: AuditReport;
  prospect: ProspectInfo;
  emailText: string;
  pdfAttached: boolean;
  approved: boolean;
  validationErrors: string[];
  onPageCount?: (count: number) => void;
}) {
  const [downloading, setDownloading] = useState(false);
  const [lastPageCount, setLastPageCount] = useState<number | null>(null);
  const [error, setError] = useState("");

  const hasFindings = report.topFixIds.length > 0;
  const hasErrors = validationErrors.length > 0;
  const canDownload = hasFindings && approved && !hasErrors && !downloading;
  const filename = buildPdfFilename(prospect.companyName, report.domain);

  async function handleDownload() {
    if (!canDownload) return;
    setDownloading(true);
    setError("");

    try {
      const res = await fetch("/api/pdf", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ report, prospect, emailText, pdfAttached }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || "PDF generation failed.");
        return;
      }

      const countHeader = Number(res.headers.get("x-pdf-page-count"));
      if (Number.isFinite(countHeader) && countHeader > 0) {
        setLastPageCount(countHeader);
        onPageCount?.(countHeader);
      }

      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(objectUrl);
    } catch {
      setError("PDF download failed. Try again.");
    } finally {
      setDownloading(false);
    }
  }

  return (
    <section className={`${card} space-y-3`} aria-labelledby="pdf-export-heading">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2
            id="pdf-export-heading"
            className="text-base font-semibold text-[#F4F4F5]"
          >
            {lastPageCount ? `Audit PDF (${lastPageCount} page${lastPageCount > 1 ? "s" : ""}, A4)` : "Audit PDF (adaptive 1–2 pages, A4)"}
          </h2>
          <p className="mt-0.5 text-xs text-white/65">
            {hasFindings
              ? `Filename: ${filename} · Derived from the same ${report.topFixIds.length} canonical priority finding(s).`
              : "No confirmed priority findings — sales PDF generation is disabled to avoid sending an empty or misleading audit."}
          </p>
        </div>

        <button
          type="button"
          onClick={handleDownload}
          disabled={!canDownload}
          className={`${button} shrink-0`}
        >
          {downloading ? "Generating PDF…" : "Download PDF"}
        </button>
      </div>

      {!hasFindings && (
        <p className="rounded-lg border border-[#FED409]/30 bg-[#FED409]/10 px-3 py-2 text-xs text-[#FED409]">
          No confirmed findings were flagged in the checks that ran. An outreach PDF will not be generated.
        </p>
      )}

      {hasFindings && !approved && !hasErrors && (
        <p className="text-xs text-white/55">
          Confirm the review checklist below to enable PDF download.
        </p>
      )}

      {error && (
        <p role="alert" className="text-xs text-red-400">
          {error}
        </p>
      )}
    </section>
  );
}
