"use client";
import { useState, type ReactNode } from "react";
import {
  button,
  card,
  inputField,
  secondaryButton,
  type SubjectOptions,
} from "./types";

export function EmailDraft({
  subject,
  subjectOptions,
  onSelectSubject,
  onChangeSubject,
  value,
  onChange,
  approved,
  validationErrors,
  pdfAttached,
  onTogglePdf,
  onResetDraft,
  isManuallyEdited,
  children,
}: {
  subject: string;
  subjectOptions: SubjectOptions;
  onSelectSubject: (s: string) => void;
  onChangeSubject: (s: string) => void;
  value: string;
  onChange: (v: string) => void;
  approved: boolean;
  validationErrors: string[];
  pdfAttached: boolean;
  onTogglePdf: (next: boolean) => void;
  onResetDraft?: () => void;
  isManuallyEdited?: boolean;
  children?: ReactNode;
}) {
  const [copiedEmail, setCopiedEmail] = useState(false);
  const [copiedSubject, setCopiedSubject] = useState(false);
  const hasErrors = validationErrors.length > 0;
  const canCopy = approved && !hasErrors;

  const suggestions = [
    { label: "Primary", text: subjectOptions.primary },
    { label: "Alternative 1", text: subjectOptions.alternatives[0] },
    { label: "Alternative 2", text: subjectOptions.alternatives[1] },
  ];

  async function handleCopyEmail() {
    if (!canCopy) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedEmail(true);
      setTimeout(() => setCopiedEmail(false), 2000);
    } catch {
      setCopiedEmail(false);
    }
  }

  async function handleCopySubject() {
    if (!canCopy) return;
    try {
      await navigator.clipboard.writeText(subject);
      setCopiedSubject(true);
      setTimeout(() => setCopiedSubject(false), 2000);
    } catch {
      setCopiedSubject(false);
    }
  }

  return (
    <section className={`${card} space-y-4`} aria-labelledby="email-draft-heading">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2
            id="email-draft-heading"
            className="text-lg font-semibold text-[#F4F4F5]"
          >
            Outreach subject &amp; email (FR)
          </h2>
          <p className="mt-0.5 text-xs text-white/65">
            {pdfAttached
              ? "PDF attachment enabled — references the attached short audit PDF."
              : "PDF attachment disabled — all attachment and PDF references are removed."}
          </p>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={pdfAttached}
          onClick={() => onTogglePdf(!pdfAttached)}
          className="inline-flex w-fit shrink-0 items-center gap-2.5 rounded-lg border border-white/15 bg-[#141414] px-3 py-2 text-xs font-medium text-[#F4F4F5] transition hover:border-white/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FED409]/40"
        >
          <span>PDF will be attached</span>
          <span
            aria-hidden="true"
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
              pdfAttached ? "bg-[#FED409]" : "bg-white/20"
            }`}
          >
            <span
              className={`inline-block h-3.5 w-3.5 rounded-full transition-transform ${
                pdfAttached
                  ? "translate-x-4.5 bg-[#121212]"
                  : "translate-x-1 bg-white"
              }`}
            />
          </span>
        </button>
      </div>

      {/* Subject suggestions & editable subject field */}
      <div className="space-y-2.5 rounded-lg border border-white/10 bg-[#121212] p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label
            htmlFor="outreach-subject"
            className="text-xs font-semibold uppercase tracking-wider text-white/75"
          >
            Subject line
          </label>
          <span className="text-[11px] text-white/55">
            {subject.length} chars
          </span>
        </div>

        <div className="flex flex-col gap-1.5">
          {suggestions.map((opt) => {
            const active = subject === opt.text;
            return (
              <button
                key={`${opt.label}-${opt.text}`}
                type="button"
                onClick={() => onSelectSubject(opt.text)}
                className={`flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-left text-xs transition ${
                  active
                    ? "border-[#FED409]/60 bg-[#FED409]/10 text-[#FED409]"
                    : "border-white/10 bg-[#0B0B0B] text-white/75 hover:border-white/25"
                }`}
              >
                <span className="shrink-0 font-semibold uppercase tracking-wide text-[10px] mt-0.5">
                  {opt.label}:
                </span>
                <span className="break-words">{opt.text}</span>
              </button>
            );
          })}
        </div>

        <input
          id="outreach-subject"
          lang="fr"
          value={subject}
          onChange={(e) => onChangeSubject(e.target.value)}
          className={inputField}
          aria-label="Email subject line"
        />
      </div>

      {hasErrors && (
        <div
          role="alert"
          className="rounded-lg border border-red-500/40 bg-red-500/12 p-3 text-xs text-red-200"
        >
          <p className="font-semibold text-red-100">
            Internal consistency check failed — Copy &amp; PDF actions are disabled until resolved:
          </p>
          <ul className="mt-1.5 list-disc space-y-1 pl-4">
            {validationErrors.map((err) => (
              <li key={err} className="break-words">
                {err}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor="outreach-email-body"
            className="text-xs font-semibold uppercase tracking-wider text-white/75"
          >
            French outreach email
          </label>
          {isManuallyEdited && onResetDraft && (
            <button
              type="button"
              onClick={onResetDraft}
              className="text-xs font-medium text-[#FED409] hover:underline"
            >
              Sync draft from report &amp; prospect
            </button>
          )}
        </div>
        <textarea
          id="outreach-email-body"
          lang="fr"
          aria-label="Email draft in French"
          rows={15}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="w-full rounded-lg border border-white/15 bg-[#101010] p-3.5 text-sm leading-relaxed text-[#F4F4F5] placeholder:text-white/40 transition focus:border-[#FED409] focus:outline-none focus:ring-2 focus:ring-[#FED409]/30"
        />
      </div>

      {children}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className={secondaryButton}
          disabled={!canCopy}
          onClick={handleCopySubject}
        >
          {copiedSubject ? "Subject copied" : "Copy subject"}
        </button>

        <button
          type="button"
          className={button}
          disabled={!canCopy}
          onClick={handleCopyEmail}
        >
          {copiedEmail ? "Email copied" : "Copy email"}
        </button>

        {hasErrors ? (
          <span className="text-xs text-red-300">
            Resolve the consistency warning above to enable copying.
          </span>
        ) : (
          !approved && (
            <span className="text-xs text-white/55">
              Confirm the review checklist above to enable Copy subject, Copy email, and Download PDF.
            </span>
          )
        )}
      </div>
    </section>
  );
}
