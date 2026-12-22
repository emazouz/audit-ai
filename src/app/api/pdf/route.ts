import type { AuditReport, ProspectInfo } from "@/components/audit/types";
import { generateAuditPdf } from "@/lib/generatePdf";

export const maxDuration = 30;

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      report?: AuditReport;
      prospect?: ProspectInfo;
      emailText?: string;
      pdfAttached?: boolean;
    };

    if (!body?.report || !body?.prospect) {
      return Response.json(
        { error: "Missing audit report or prospect details." },
        { status: 400 },
      );
    }

    const result = await generateAuditPdf(body.report, body.prospect, {
      emailText: body.emailText,
      pdfAttached: body.pdfAttached,
    });

    return new Response(new Uint8Array(result.buffer), {
      status: 200,
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `attachment; filename="${result.filename}"`,
        "x-pdf-page-count": String(result.pageCount),
        "x-pdf-arabic-mode": result.arabicMode,
        "x-pdf-fill-ratios": result.pageFillRatios
          .map((r) => Math.round(r * 100))
          .join(","),
        "cache-control": "no-store",
      },
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "PDF generation failed.";
    return Response.json({ error: message }, { status: 400 });
  }
}
