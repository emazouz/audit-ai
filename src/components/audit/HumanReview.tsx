export function HumanReview({
  approved,
  pdfAttached,
  hasFindings,
  onChange,
}: {
  approved: boolean;
  pdfAttached: boolean;
  hasFindings: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-white/12 bg-[#121212] p-3.5 text-sm text-white/85 select-none transition hover:border-white/25">
      <input
        type="checkbox"
        checked={approved}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-4 w-4 shrink-0 rounded border-white/25 bg-[#060606] accent-[#FED409]"
      />
      <span className="leading-snug">
        {pdfAttached && hasFindings
          ? "I reviewed the report, the subject and email, and the audit PDF, and confirmed the PDF will actually be attached before sending."
          : "I reviewed the report, the subject and email, and confirmed all details before sending."}
      </span>
    </label>
  );
}
