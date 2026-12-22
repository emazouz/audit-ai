import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "SITE Audit AI | Code by Emazouz",
  description:
    "Audit website speed, messaging clarity, and visitor next step with evidence-backed technical checks, conversion opportunities, and a tailored outreach draft.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full antialiased dark">
      <body className="min-h-full bg-[#060606] text-[#F4F4F5] flex flex-col">
        {children}
      </body>
    </html>
  );
}
