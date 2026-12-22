"use client";
import { card, inputField, type ProspectInfo } from "./types";

export function ProspectInputs({
  prospect,
  inferredCompanyConfidence,
  onChange,
}: {
  prospect: ProspectInfo;
  inferredCompanyConfidence: "high" | "low";
  onChange: (next: ProspectInfo) => void;
}) {
  const update = (key: keyof ProspectInfo, value: string) => {
    onChange({ ...prospect, [key]: value });
  };

  return (
    <section className={`${card} space-y-4`} aria-labelledby="prospect-heading">
      <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2
            id="prospect-heading"
            className="text-lg font-semibold text-[#F4F4F5]"
          >
            Prospect &amp; outreach context
          </h2>
          <p className="text-xs text-white/65">
            Optional fields to personalize the subject, French email, and audit PDF. Leave contact name blank to use a generic greeting.
          </p>
        </div>
        <span className="w-fit rounded-full border border-white/12 bg-white/5 px-2.5 py-0.5 text-[11px] text-white/70">
          {prospect.contactName.trim()
            ? `Greeting: Bonjour ${prospect.contactName.trim()},`
            : "Greeting: Bonjour,"}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <label
            htmlFor="prospect-company"
            className="block text-xs font-medium text-white/80"
          >
            Company name
          </label>
          <input
            id="prospect-company"
            value={prospect.companyName}
            onChange={(e) => update("companyName", e.target.value)}
            placeholder={
              inferredCompanyConfidence === "high"
                ? "Auto-detected from site"
                : "Optional (e.g., Chez Ismaël)"
            }
            className={inputField}
          />
        </div>

        <div className="space-y-1">
          <label
            htmlFor="prospect-contact"
            className="block text-xs font-medium text-white/80"
          >
            Contact person&apos;s name
          </label>
          <input
            id="prospect-contact"
            value={prospect.contactName}
            onChange={(e) => update("contactName", e.target.value)}
            placeholder="Optional — leave blank if unknown"
            className={inputField}
          />
        </div>

        <div className="space-y-1">
          <label
            htmlFor="prospect-email"
            className="block text-xs font-medium text-white/80"
          >
            Recipient email
          </label>
          <input
            id="prospect-email"
            type="email"
            value={prospect.recipientEmail}
            onChange={(e) => update("recipientEmail", e.target.value)}
            placeholder="Optional (e.g., contact@entreprise.ma)"
            className={inputField}
          />
        </div>

        <div className="space-y-1">
          <label
            htmlFor="prospect-city-type"
            className="block text-xs font-medium text-white/80"
          >
            City or business type
          </label>
          <input
            id="prospect-city-type"
            value={prospect.cityOrBusinessType}
            onChange={(e) => update("cityOrBusinessType", e.target.value)}
            placeholder="Optional — only fill if known"
            className={inputField}
          />
        </div>

        <div className="space-y-1 sm:col-span-2">
          <label
            htmlFor="prospect-scope"
            className="block text-xs font-medium text-white/80"
          >
            Audited pages / scope
          </label>
          <input
            id="prospect-scope"
            value={prospect.auditedScope}
            onChange={(e) => update("auditedScope", e.target.value)}
            placeholder="Page d'accueil"
            className={inputField}
          />
        </div>
      </div>
    </section>
  );
}
