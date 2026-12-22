"use client";
import { useState } from "react";
import type { AuditReport, ProspectInfo } from "@/components/audit/types";
import {
  addAttachmentReference,
  buildEmailFromFindings,
  buildSubjectOptions,
  stripAttachmentReferences,
} from "@/lib/emailUtils";
import { validateReport } from "@/lib/validateReport";
import { UrlInputForm } from "@/components/audit/UrlInputForm";
import { ScanSummary } from "@/components/audit/ScanSummary";
import { OverallScore } from "@/components/audit/OverallScore";
import { TestScores } from "@/components/audit/TestScores";
import {
  ConversionOpportunitiesSection,
  NeedsManualVerificationSection,
  TechnicalChecksSection,
} from "@/components/audit/IssueList";
import { TopFixes } from "@/components/audit/TopFixes";
import { PositivesSection } from "@/components/audit/PositivesSection";
import { Recommendation } from "@/components/audit/Recommendation";
import { MethodologyNote } from "@/components/audit/MethodologyNote";
import { ProspectInputs } from "@/components/audit/ProspectInputs";
import { EmailDraft } from "@/components/audit/EmailDraft";
import { HumanReview } from "@/components/audit/HumanReview";
import { PdfExport } from "@/components/audit/PdfExport";

const EMPTY_PROSPECT: ProspectInfo = {
  companyName: "",
  contactName: "",
  recipientEmail: "",
  cityOrBusinessType: "",
  auditedScope: "",
};

export default function Home() {
  const [report, setReport] = useState<AuditReport | null>(null);
  const [status, setStatus] = useState("");
  const [prospect, setProspect] = useState<ProspectInfo>(EMPTY_PROSPECT);
  const [subject, setSubject] = useState("");
  const [subjectEdited, setSubjectEdited] = useState(false);
  const [pdfAttached, setPdfAttached] = useState(true);
  const [email, setEmail] = useState("");
  const [emailManuallyEdited, setEmailManuallyEdited] = useState(false);
  const [pdfPageCount, setPdfPageCount] = useState<number | undefined>(undefined);
  const [approved, setApproved] = useState(false);

  const isScanning = status === "Scanning…";

  function getTopFixes(r: AuditReport) {
    const byId = new Map(r.findings.map((f) => [f.id, f]));
    return r.topFixIds
      .map((id) => byId.get(id))
      .filter((f): f is NonNullable<typeof f> => Boolean(f));
  }

  function rebuildDraftFromState(
    r: AuditReport,
    nextProspect: ProspectInfo,
    nextPdfAttached: boolean,
    nextSubject: string,
  ) {
    const topFixes = getTopFixes(r);
    const rebuiltSubjects = buildSubjectOptions({
      brand: nextProspect.companyName.trim() || r.domain,
      topFixes,
      speedScore: r.speed.score,
      aiPrimary: r.email.subjects.primary,
      aiAlternatives: r.email.subjects.alternatives,
    });
    const built = buildEmailFromFindings({
      domain: r.domain,
      prospect: nextProspect,
      subjects: rebuiltSubjects,
      selectedSubject: nextSubject,
      positiveObservation: r.email.positiveObservation,
      topFixes,
    });
    return {
      subjects: rebuiltSubjects,
      body: nextPdfAttached ? built.withPdf : built.withoutPdf,
    };
  }

  async function scan(url: string) {
    if (isScanning) return;
    setStatus("Scanning…");
    setReport(null);
    setApproved(false);
    setEmailManuallyEdited(false);
    setSubjectEdited(false);
    setPdfPageCount(undefined);

    try {
      const res = await fetch("/api/scan", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatus(data.error || "Scan failed. Try again.");
        return;
      }

      const nextReport = data as AuditReport;
      const initialProspect: ProspectInfo = {
        companyName:
          nextReport.inferredCompanyConfidence === "high"
            ? nextReport.inferredCompanyName
            : "",
        contactName: "",
        recipientEmail: "",
        cityOrBusinessType: "",
        auditedScope: nextReport.defaultScope,
      };

      setReport(nextReport);
      setProspect(initialProspect);
      setPdfAttached(true);
      setSubject(nextReport.email.selectedSubject);
      setEmail(nextReport.email.withPdf);
      setStatus("");
    } catch {
      setStatus("Scan failed. Try again.");
    }
  }

  function handleProspectChange(nextProspect: ProspectInfo) {
    setProspect(nextProspect);
    setApproved(false);
    if (!report) return;

    const { subjects, body } = rebuildDraftFromState(
      report,
      nextProspect,
      pdfAttached,
      subject,
    );
    if (!subjectEdited) {
      setSubject(subjects.primary);
    }
    if (!emailManuallyEdited) {
      setEmail(body);
    }
  }

  function handlePdfToggle(next: boolean) {
    if (!report) return;
    if (!emailManuallyEdited) {
      const { body } = rebuildDraftFromState(report, prospect, next, subject);
      setEmail(body);
    } else if (!next) {
      setEmail(stripAttachmentReferences(email));
    } else {
      setEmail(addAttachmentReference(email, report.topFixIds.length));
    }

    setPdfAttached(next);
    setApproved(false);
  }

  function handleResetDraft() {
    if (!report) return;
    const { subjects, body } = rebuildDraftFromState(
      report,
      prospect,
      pdfAttached,
      subject,
    );
    setSubject(subjects.primary);
    setEmail(body);
    setSubjectEdited(false);
    setEmailManuallyEdited(false);
    setApproved(false);
  }

  const activeSubjectOptions = report
    ? buildSubjectOptions({
        brand: prospect.companyName.trim() || report.domain,
        topFixes: getTopFixes(report),
        speedScore: report.speed.score,
        aiPrimary: report.email.subjects.primary,
        aiAlternatives: report.email.subjects.alternatives,
      })
    : { primary: "", alternatives: ["", ""] as [string, string] };

  const technicalFindings = report
    ? report.findings.filter((f) => f.category === "technical")
    : [];
  const conversionFindings = report
    ? report.findings.filter((f) => f.category === "conversion")
    : [];

  const validation = report
    ? validateReport(report, {
        emailText: email,
        subjectText: subject,
        pdfAttached,
        prospect,
        pdfPageCount,
      })
    : { valid: true, errors: [] };

  return (
    <div className="min-h-screen bg-[#060606] text-[#F4F4F5]">
      <main className="mx-auto w-full max-w-4xl space-y-6 px-4 py-6 sm:space-y-8 sm:px-6 sm:py-10">
        <header className="space-y-2 border-b border-white/10 pb-5">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#FED409]">
            Code by Emazouz
          </p>
          <h1 className="text-2xl font-bold tracking-tight text-[#FED409] sm:text-4xl">
            SITE Audit AI
          </h1>
          <p className="max-w-2xl text-sm text-white/70">
            Targeted website audit covering measured mobile performance, qualitative clarity &amp; next-step analysis, French outreach email, and adaptive A4 PDF generation.
          </p>
        </header>

        <section aria-label="Website scan form" className="space-y-3">
          <UrlInputForm onSubmit={scan} isScanning={isScanning} />
          {status && (
            <p
              aria-live="polite"
              className={`text-sm ${
                isScanning ? "text-[#FED409]" : "text-red-400"
              }`}
            >
              {status}
            </p>
          )}
        </section>

        {report && (
          <div className="space-y-6 sm:space-y-8">
            {!validation.valid && (
              <div
                role="alert"
                className="rounded-xl border border-red-500/45 bg-red-500/12 p-4 text-sm text-red-100"
              >
                <p className="font-semibold">
                  Report consistency warning ({validation.errors.length})
                </p>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-red-200">
                  {validation.errors.map((err) => (
                    <li key={err} className="break-words">
                      {err}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <ScanSummary url={report.url} summary={report.summary} />

            <div className="space-y-4">
              <OverallScore overall={report.overall} />
              <TestScores
                speed={report.speed}
                clarity={report.clarity}
                nextStep={report.nextStep}
              />
            </div>

            <TechnicalChecksSection
              checks={report.technicalChecks}
              findings={technicalFindings}
            />

            <ConversionOpportunitiesSection
              findings={conversionFindings}
              hasTopFixes={report.topFixIds.length > 0}
            />

            <TopFixes
              findings={report.findings}
              topFixIds={report.topFixIds}
            />

            <PositivesSection positives={report.positives} />

            <NeedsManualVerificationSection
              items={report.needsManualVerification}
            />

            <Recommendation {...report.recommendation} />

            <MethodologyNote methodology={report.methodology} />

            <ProspectInputs
              prospect={prospect}
              inferredCompanyConfidence={report.inferredCompanyConfidence}
              onChange={handleProspectChange}
            />

            <EmailDraft
              subject={subject}
              subjectOptions={activeSubjectOptions}
              onSelectSubject={(s) => {
                setSubject(s);
                setSubjectEdited(true);
                setApproved(false);
              }}
              onChangeSubject={(s) => {
                setSubject(s);
                setSubjectEdited(true);
                setApproved(false);
              }}
              value={email}
              approved={approved}
              validationErrors={validation.errors}
              pdfAttached={pdfAttached}
              onTogglePdf={handlePdfToggle}
              isManuallyEdited={emailManuallyEdited || subjectEdited}
              onResetDraft={handleResetDraft}
              onChange={(v) => {
                setEmail(v);
                setEmailManuallyEdited(true);
                setApproved(false);
              }}
            >
              <HumanReview
                approved={approved}
                pdfAttached={pdfAttached}
                hasFindings={report.topFixIds.length > 0}
                onChange={setApproved}
              />
            </EmailDraft>

            <PdfExport
              report={report}
              prospect={prospect}
              emailText={email}
              pdfAttached={pdfAttached}
              approved={approved}
              validationErrors={validation.errors}
              onPageCount={setPdfPageCount}
            />
          </div>
        )}

        <footer className="border-t border-white/10 pt-5 text-xs text-white/45">
          SITE Audit AI — Code by Emazouz · {report ? `Audit date (Africa/Casablanca): ${report.auditDateDisplay}` : ""}
        </footer>
      </main>
    </div>
  );
}
