import type { Company } from "./types";
import { FollowUpTracker } from "./FollowUpTracker";

export function CompanyDashboard({ companies }: { companies: Company[] }) {
  if (!companies.length) return <p>No companies yet. Scan a website to add one.</p>;
  return (
    <ul className="divide-y divide-white/15">
      {companies.map((c) => (
        <li key={c.id} className="py-3">
          <strong>{c.name}</strong>: {c.status}
          <FollowUpTracker company={c} />
        </li>
      ))}
    </ul>
  );
}
