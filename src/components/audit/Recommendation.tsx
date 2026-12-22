import { card } from "./types";

export function Recommendation({
  type,
  reason,
}: {
  type: "quick-fixes" | "rebuild";
  reason: string;
}) {
  const isRebuild = type === "rebuild";

  return (
    <section
      className={`${card} ${
        isRebuild ? "border-orange-500/35" : "border-[#FED409]/35"
      }`}
      aria-labelledby="verdict-heading"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span
          className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
            isRebuild
              ? "bg-orange-500/15 text-orange-300 border border-orange-500/35"
              : "bg-[#FED409] text-[#121212]"
          }`}
        >
          Verdict
        </span>
        <h2
          id="verdict-heading"
          className="text-lg font-semibold text-[#F4F4F5]"
        >
          {isRebuild ? "Rebuild recommended" : "Quick fixes recommended"}
        </h2>
      </div>
      <p className="mt-2 text-sm leading-relaxed text-white/80 break-words">
        {reason}
      </p>
    </section>
  );
}
