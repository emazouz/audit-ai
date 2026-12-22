import type { Company } from "./types";

export function FollowUpTracker({ company }: { company: Company }) {
  return (
    <p className="text-sm opacity-70">
      Sent: {company.sentAt ?? "not yet"} | Follow-up: {company.followUpAt ?? "not set"} | Reply: {company.reply ?? "none"}
    </p>
  );
}
