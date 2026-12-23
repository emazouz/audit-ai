"use client";
import { useState } from "react";
import { sanitizeTerms } from "@/lib/emailUtils";
import {
  button,
  card,
  inputField,
  secondaryButton,
  type CandidateFinding,
  type CapturedScreenshot,
  type FindingCategory,
  type Severity,
} from "./types";
import type { ManualFindingInput } from "@/lib/reportDerivation";

function statusPill(status: CandidateFinding["approvalStatus"]) {
  if (status === "approved") {
    return "border-emerald-500/45 bg-emerald-500/20 text-emerald-200";
  }
  if (status === "rejected") {
    return "border-white/15 bg-white/8 text-white/45";
  }
  return "border-[#FED409]/45 bg-[#FED409]/15 text-[#FED409]";
}

export function CandidateReview({
  candidates,
  screenshots,
  defaultUrl,
  onUpdateCandidates,
  onAddManual,
}: {
  candidates: CandidateFinding[];
  screenshots: CapturedScreenshot[];
  defaultUrl: string;
  onUpdateCandidates: (next: CandidateFinding[]) => void;
  onAddManual: (input: ManualFindingInput) => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<{
    titleFr: string;
    evidenceSummaryFr: string;
    impactFr: string;
    recommendedFixFr: string;
  }>({
    titleFr: "",
    evidenceSummaryFr: "",
    impactFr: "",
    recommendedFixFr: "",
  });

  const [showManualForm, setShowManualForm] = useState(false);
  const [manual, setManual] = useState<ManualFindingInput>({
    title: "",
    observedEvidence: "",
    sourceUrl: defaultUrl,
    impact: "",
    recommendedFix: "",
    category: "conversion" as FindingCategory,
    severity: "high" as Severity,
  });

  const approvedCount = candidates.filter((c) => c.approvalStatus === "approved").length;
  const screenshotById = new Map(screenshots.map((s) => [s.id, s]));

  function setStatus(id: string, nextStatus: CandidateFinding["approvalStatus"]) {
    onUpdateCandidates(
      candidates.map((c) => (c.id === id ? { ...c, approvalStatus: nextStatus } : c)),
    );
  }

  function startEdit(c: CandidateFinding) {
    setEditingId(c.id);
    setEditDraft({
      titleFr: c.titleFr,
      evidenceSummaryFr: c.evidenceSummaryFr,
      impactFr: c.impactFr,
      recommendedFixFr: c.recommendedFixFr,
    });
  }

  function saveEdit(id: string) {
    const titleClean = sanitizeTerms(editDraft.titleFr.trim());
    const evClean = sanitizeTerms(editDraft.evidenceSummaryFr.trim());
    const impClean = sanitizeTerms(editDraft.impactFr.trim());
    const fixClean = sanitizeTerms(editDraft.recommendedFixFr.trim());
    if (!titleClean || !evClean || !impClean || !fixClean) return;

    onUpdateCandidates(
      candidates.map((c) =>
        c.id === id
          ? {
              ...c,
              edited: true,
              titleFr: titleClean,
              evidenceSummaryFr: evClean,
              impactFr: impClean,
              recommendedFixFr: fixClean,
              problemSentenceFr: `En revanche, j'ai relevé : ${titleClean} (${evClean}).`,
              improvementPhraseFr: titleClean,
            }
          : c,
      ),
    );
    setEditingId(null);
  }

  function approveTopConfirmed() {
    let quota = 3 - approvedCount;
    if (quota <= 0) return;
    onUpdateCandidates(
      candidates.map((c) => {
        if (c.approvalStatus === "pending" && c.status === "Confirmed" && quota > 0) {
          quota--;
          return { ...c, approvalStatus: "approved" };
        }
        return c;
      }),
    );
  }

  function clearApprovals() {
    onUpdateCandidates(
      candidates.map((c) => ({
        ...c,
        approvalStatus: c.isManual ? "approved" : "pending",
      })),
    );
  }

  function submitManual(e: React.FormEvent) {
    e.preventDefault();
    if (
      !manual.title.trim() ||
      !manual.observedEvidence.trim() ||
      !manual.impact.trim() ||
      !manual.recommendedFix.trim()
    ) {
      return;
    }
    onAddManual(manual);
    setManual({
      title: "",
      observedEvidence: "",
      sourceUrl: defaultUrl,
      impact: "",
      recommendedFix: "",
      category: "conversion",
      severity: "high",
    });
    setShowManualForm(false);
  }

  return (
    <section className={`${card} space-y-4`} aria-labelledby="candidate-review-heading">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-[#FED409]">
            Human Confirmation Gate
          </p>
          <h2 id="candidate-review-heading" className="mt-1 text-base font-semibold text-[#F4F4F5]">
            Review Candidate Findings ({candidates.length} detected · {approvedCount} approved)
          </h2>
          <p className="mt-0.5 text-xs text-white/65">
            Only approved findings enter Top Fixes, subject lines, French email, and the A4 PDF (top 3 by commercial priority). Reject noise or add a manual observation below.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={approveTopConfirmed}
            disabled={approvedCount >= 3 || !candidates.some((c) => c.approvalStatus === "pending" && c.status === "Confirmed")}
            className={`${secondaryButton} px-3 py-1.5 text-xs`}
          >
            Approve top confirmed
          </button>
          <button
            type="button"
            onClick={clearApprovals}
            disabled={approvedCount === 0}
            className={`${secondaryButton} px-3 py-1.5 text-xs`}
          >
            Reset
          </button>
          <button
            type="button"
            onClick={() => setShowManualForm((v) => !v)}
            className={`${button} px-3 py-1.5 text-xs`}
          >
            {showManualForm ? "Close manual form" : "+ Add manual finding"}
          </button>
        </div>
      </div>

      {screenshots.length > 0 && (
        <div className="rounded-lg border border-white/10 bg-[#121212] p-3">
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-white/60">
            Playwright Viewport Captures ({screenshots.length})
          </p>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            {screenshots.map((shot) => (
              <div
                key={shot.id}
                className="overflow-hidden rounded border border-white/10 bg-[#0A0A0A]"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={shot.dataUrl}
                  alt={shot.label}
                  className="h-28 w-full object-cover object-top"
                />
                <p className="truncate px-2 py-1 text-[10px] text-white/65">{shot.label}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {showManualForm && (
        <form
          onSubmit={submitManual}
          className="space-y-3 rounded-lg border border-[#FED409]/40 bg-[#13120B] p-4"
        >
          <h3 className="text-sm font-semibold text-[#FED409]">Add Manually Confirmed Finding</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <input
              type="text"
              required
              placeholder="Client-facing French title"
              value={manual.title}
              onChange={(e) => setManual({ ...manual, title: e.target.value })}
              className={inputField}
            />
            <input
              type="url"
              required
              placeholder="Source page URL"
              value={manual.sourceUrl}
              onChange={(e) => setManual({ ...manual, sourceUrl: e.target.value })}
              className={inputField}
            />
          </div>
          <textarea
            required
            rows={2}
            placeholder="Exact observed evidence / quote / metric"
            value={manual.observedEvidence}
            onChange={(e) => setManual({ ...manual, observedEvidence: e.target.value })}
            className={inputField}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <input
              type="text"
              required
              placeholder="Commercial impact (French)"
              value={manual.impact}
              onChange={(e) => setManual({ ...manual, impact: e.target.value })}
              className={inputField}
            />
            <input
              type="text"
              required
              placeholder="Proposed correction (French)"
              value={manual.recommendedFix}
              onChange={(e) => setManual({ ...manual, recommendedFix: e.target.value })}
              className={inputField}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex gap-2">
              <select
                value={manual.category}
                onChange={(e) =>
                  setManual({ ...manual, category: e.target.value as FindingCategory })
                }
                className="rounded-lg border border-white/15 bg-[#121212] px-3 py-1.5 text-xs text-[#F4F4F5]"
              >
                <option value="conversion">Conversion</option>
                <option value="technical">Technical</option>
              </select>
              <select
                value={manual.severity}
                onChange={(e) =>
                  setManual({ ...manual, severity: e.target.value as Severity })
                }
                className="rounded-lg border border-white/15 bg-[#121212] px-3 py-1.5 text-xs text-[#F4F4F5]"
              >
                <option value="critical">Critical</option>
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
            </div>
            <button type="submit" className={button}>
              Save &amp; Approve Finding
            </button>
          </div>
        </form>
      )}

      {candidates.length === 0 ? (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm text-emerald-100">
          No candidate problems detected across the automated collectors. You can add a manual finding if you spotted something manually, or conclude cleanly with zero confirmed priority issues.
        </div>
      ) : (
        <ul className="space-y-3">
          {candidates.map((c, idx) => {
            const shot = c.screenshotId ? screenshotById.get(c.screenshotId) : undefined;
            const isEditing = editingId === c.id;

            return (
              <li
                key={c.id}
                className={`rounded-lg border p-4 transition ${
                  c.approvalStatus === "approved"
                    ? "border-emerald-500/45 bg-emerald-500/8"
                    : c.approvalStatus === "rejected"
                      ? "border-white/8 bg-[#0A0A0A] opacity-55"
                      : "border-white/15 bg-[#121212]"
                }`}
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide">
                      <span className="rounded bg-[#1E1E1E] px-2 py-0.5 text-[#FED409]">
                        #{idx + 1} · Tier {c.rankTier}
                      </span>
                      <span className={`rounded-full border px-2 py-0.5 ${statusPill(c.approvalStatus)}`}>
                        {c.approvalStatus}
                      </span>
                      <span className="rounded bg-white/8 px-2 py-0.5 text-white/70">
                        {c.status}
                      </span>
                      <span className="rounded bg-white/8 px-2 py-0.5 text-white/70">
                        {c.category} · {c.severity} · conf: {c.confidence}
                      </span>
                      {c.edited && (
                        <span className="rounded bg-sky-500/20 px-2 py-0.5 text-sky-200">
                          Edited
                        </span>
                      )}
                    </div>

                    <h3 className="text-sm font-semibold text-[#F4F4F5]">{c.title}</h3>
                    <p className="break-all text-[11px] text-white/55">
                      Source: {c.sourceUrl}
                      {c.screenshotRegion ? ` · Region: ${c.screenshotRegion}` : ""}
                    </p>

                    <div className="space-y-1 rounded border border-white/10 bg-[#0A0A0A] p-2.5 text-xs">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-[#FED409]">
                        Exact Evidence ({c.evidence.length})
                      </p>
                      {c.evidence.map((ev, evIdx) => (
                        <p key={`${c.id}-ev-${evIdx}`} className="break-words text-white/85">
                          <span className="text-white/50">[{ev.source}] {ev.label}:</span>{" "}
                          {ev.detail}
                        </p>
                      ))}
                    </div>

                    {isEditing ? (
                      <div className="space-y-2 rounded border border-[#FED409]/35 bg-[#0A0A0A] p-3">
                        <label className="block text-[11px] text-white/65">
                          French title
                          <input
                            type="text"
                            value={editDraft.titleFr}
                            onChange={(e) =>
                              setEditDraft({ ...editDraft, titleFr: e.target.value })
                            }
                            className={`${inputField} mt-1`}
                          />
                        </label>
                        <label className="block text-[11px] text-white/65">
                          Client-facing French evidence summary
                          <textarea
                            rows={2}
                            value={editDraft.evidenceSummaryFr}
                            onChange={(e) =>
                              setEditDraft({
                                ...editDraft,
                                evidenceSummaryFr: e.target.value,
                              })
                            }
                            className={`${inputField} mt-1`}
                          />
                        </label>
                        <label className="block text-[11px] text-white/65">
                          French commercial impact
                          <input
                            type="text"
                            value={editDraft.impactFr}
                            onChange={(e) =>
                              setEditDraft({ ...editDraft, impactFr: e.target.value })
                            }
                            className={`${inputField} mt-1`}
                          />
                        </label>
                        <label className="block text-[11px] text-white/65">
                          Proposed French fix
                          <input
                            type="text"
                            value={editDraft.recommendedFixFr}
                            onChange={(e) =>
                              setEditDraft({ ...editDraft, recommendedFixFr: e.target.value })
                            }
                            className={`${inputField} mt-1`}
                          />
                        </label>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => saveEdit(c.id)}
                            className={`${button} px-3 py-1.5 text-xs`}
                          >
                            Save French copy
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            className={`${secondaryButton} px-3 py-1.5 text-xs`}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-1 text-xs text-white/75">
                        <p className="break-words">
                          <span className="font-semibold text-white">FR Title:</span> {c.titleFr}
                        </p>
                        <p className="break-words">
                          <span className="font-semibold text-white">FR Constat:</span>{" "}
                          {c.evidenceSummaryFr}
                        </p>
                        <p className="break-words">
                          <span className="font-semibold text-white">FR Impact:</span> {c.impactFr}
                        </p>
                        <p className="break-words">
                          <span className="font-semibold text-white">FR Correction:</span>{" "}
                          {c.recommendedFixFr}
                        </p>
                      </div>
                    )}
                  </div>

                  <div className="flex shrink-0 flex-col items-end gap-2">
                    {shot && (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img
                        src={shot.dataUrl}
                        alt={shot.label}
                        className="h-24 w-32 rounded border border-white/15 object-cover object-top"
                      />
                    )}
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => setStatus(c.id, "approved")}
                        className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                          c.approvalStatus === "approved"
                            ? "bg-emerald-500 text-[#060606]"
                            : "bg-[#FED409] text-[#121212] hover:bg-[#ffe042]"
                        }`}
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => setStatus(c.id, "rejected")}
                        className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition ${
                          c.approvalStatus === "rejected"
                            ? "border-red-400/50 bg-red-500/20 text-red-200"
                            : "border-white/15 bg-[#181818] text-white/70 hover:border-white/30"
                        }`}
                      >
                        Reject
                      </button>
                      <button
                        type="button"
                        onClick={() => (isEditing ? setEditingId(null) : startEdit(c))}
                        className="rounded-md border border-white/15 bg-[#181818] px-2.5 py-1.5 text-xs text-white/75 hover:border-[#FED409]/50"
                      >
                        Edit
                      </button>
                    </div>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
