export function ScanProgress({ steps, current }: { steps: string[]; current: number }) {
  return (
    <ol className="space-y-2" aria-live="polite">
      {steps.map((step, i) => (
        <li key={step} className={i > current ? "opacity-40" : ""}>
          {i < current ? "✓" : i === current ? "●" : "○"} {step}
        </li>
      ))}
    </ol>
  );
}
