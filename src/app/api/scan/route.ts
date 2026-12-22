import { collect } from "@/lib/collect";
import { speedScore } from "@/lib/speed";
import { analyze } from "@/lib/analyze";

export const maxDuration = 90;

export async function POST(request: Request) {
  try {
    const { url } = await request.json();
    const page = await collect(url);
    const speed = await speedScore(page.url);
    const ai = await analyze(page, speed);
    return Response.json({ url: page.url, ...ai });
  } catch (error) {
    console.error(error);
    return Response.json(
      { error: "Scan failed. Check the address and try again." },
      { status: 400 },
    );
  }
}
