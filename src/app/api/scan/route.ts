import { runDeepAudit } from "@/lib/deepAudit";

export const maxDuration = 120;

export async function POST(request: Request) {
  let wantsStream = false;
  let url = "";

  try {
    const reqUrl = new URL(request.url);
    wantsStream =
      reqUrl.searchParams.get("stream") === "1" ||
      (request.headers.get("accept") ?? "").includes("application/x-ndjson");

    const body = (await request.json()) as { url?: unknown };
    url = typeof body?.url === "string" ? body.url.trim() : "";
    if (!url) {
      return Response.json(
        { error: "Please enter a valid website URL." },
        { status: 400 },
      );
    }
  } catch {
    return Response.json({ error: "Invalid request payload." }, { status: 400 });
  }

  if (!wantsStream) {
    try {
      const report = await runDeepAudit(url);
      return Response.json(report);
    } catch (error) {
      console.error("Scan failed:", error);
      const message =
        error instanceof Error && /not allowed|invalid url|scheme/i.test(error.message)
          ? error.message
          : "Scan failed. Check the address and try again.";
      return Response.json({ error: message }, { status: 400 });
    }
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const writeLine = (payload: unknown) => {
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(payload)}\n`));
        } catch {
          // client disconnected
        }
      };

      try {
        const report = await runDeepAudit(url, {
          onProgress: (event) => {
            writeLine({ type: "progress", event });
          },
        });
        writeLine({ type: "result", report });
      } catch (error) {
        const message =
          error instanceof Error && /not allowed|invalid url|scheme/i.test(error.message)
            ? error.message
            : error instanceof Error
              ? error.message
              : "Scan failed. Check the address and try again.";
        writeLine({ type: "error", error: message });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
