"use client";
import { useState } from "react";
import { button, inputField } from "./types";

export function UrlInputForm({
  onSubmit,
  isScanning = false,
}: {
  onSubmit: (url: string) => void;
  isScanning?: boolean;
}) {
  const [value, setValue] = useState("");
  const [error, setError] = useState("");

  function submit(e: React.FormEvent) {
    e.preventDefault();
    try {
      const url = new URL(
        /^https?:\/\//i.test(value.trim()) ? value.trim() : `https://${value.trim()}`,
      );
      if (!url.hostname.includes(".")) throw new Error();
      setError("");
      onSubmit(url.href);
    } catch {
      setError("Enter a valid website address, like example.com");
    }
  }

  return (
    <form onSubmit={submit} className="space-y-2.5">
      <div className="flex flex-col gap-2.5 sm:flex-row">
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-label="Website URL"
          placeholder="example.com"
          className={`${inputField} min-w-0 flex-1`}
          disabled={isScanning}
        />
        <button
          type="submit"
          disabled={isScanning}
          className={`${button} w-full shrink-0 sm:w-auto`}
        >
          {isScanning ? "Scanning…" : "Scan website"}
        </button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}
    </form>
  );
}
