import { card } from "./types";

export function ScreenshotPreview({ desktop, mobile }: { desktop?: string; mobile?: string }) {
  const shots = [["Desktop", desktop], ["Mobile", mobile]] as const;
  return (
    <div className="grid gap-3 sm:grid-cols-[3fr_1fr]">
      {shots.map(([label, src]) => (
        <figure key={label} className={card}>
          {src ? <img src={src} alt={`${label} screenshot`} className="w-full" />
               : <p>Screenshot could not be captured.</p>}
          <figcaption className="mt-2">{label}</figcaption>
        </figure>
      ))}
    </div>
  );
}
