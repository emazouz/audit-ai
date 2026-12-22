import { EvidenceList } from "./EvidenceList";
import {
  card,
  type QualitativeAssessment,
  type QualitativeRating,
  type SpeedAssessment,
} from "./types";

const RATING_STYLES: Record<QualitativeRating, string> = {
  Strong: "text-emerald-300",
  "Needs improvement": "text-[#FED409]",
  Weak: "text-orange-300",
  "Insufficient evidence": "text-white/65",
};

export function TestScores(props: {
  speed: SpeedAssessment;
  clarity: QualitativeAssessment;
  nextStep: QualitativeAssessment;
}) {
  const qualitativeCards = [
    ["Clarity", props.clarity],
    ["Next step", props.nextStep],
  ] as const;

  return (
    <dl className="grid grid-cols-1 gap-4 md:grid-cols-3">
      {/* Measured numeric Speed score */}
      <div className={`${card} min-w-0 flex flex-col`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <dt className="text-sm font-medium text-white/75">Speed</dt>
          <span className="rounded-full border border-white/12 bg-white/5 px-2 py-0.5 text-[11px] text-white/70">
            {props.speed.status === "measured" ? "measured" : "not measured"}
          </span>
        </div>
        <dd className="mt-2 font-bold tabular-nums">
          {props.speed.score !== null ? (
            <span className="text-3xl text-[#F4F4F5]">
              {props.speed.score}
              <span className="text-sm font-normal text-white/45">/100</span>
            </span>
          ) : (
            <span className="text-xl text-white/70">Not measured</span>
          )}
        </dd>
        <p className="mt-2 text-xs leading-relaxed text-white/75 break-words">
          {props.speed.explanation}
        </p>
        <EvidenceList items={props.speed.evidence} compact />
      </div>

      {/* Qualitative Clarity & Next step assessments */}
      {qualitativeCards.map(([name, assessment]) => (
        <div key={name} className={`${card} min-w-0 flex flex-col`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <dt className="text-sm font-medium text-white/75">{name}</dt>
            <span className="rounded-full border border-white/12 bg-white/5 px-2 py-0.5 text-[11px] text-white/70">
              qualitative · {assessment.confidence} confidence
            </span>
          </div>
          <dd
            className={`mt-2 text-2xl font-bold leading-snug ${
              RATING_STYLES[assessment.rating]
            }`}
          >
            {assessment.rating}
          </dd>
          <p className="mt-2 text-xs leading-relaxed text-white/75 break-words">
            {assessment.explanation}
          </p>
          <EvidenceList items={assessment.evidence} compact />
        </div>
      ))}
    </dl>
  );
}
