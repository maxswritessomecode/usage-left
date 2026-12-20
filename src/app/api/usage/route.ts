import { claudeHistoryFallback, collectUsage } from "@/lib/usage/collect";
import { sampleSnapshot } from "@/lib/usage/sample";

export async function GET(request: Request) {
  const headers = {
    "Cache-Control": "private, no-store",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
  const live = process.platform === "darwin" && process.env.USAGE_LEFT_LIVE === "1";
  if (!live) return Response.json(sampleSnapshot(), { headers });

  const host = request.headers.get("host") ?? "";
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  if (
    !/^(127\.0\.0\.1|localhost)(:\d{1,5})?$/.test(host) ||
    (origin !== null && origin !== `http://${host}`) ||
    (site !== null && site !== "same-origin") ||
    request.headers.get("x-usage-left") !== "dashboard"
  ) {
    return new Response(null, { status: 403, headers });
  }

  try {
    const params = new URL(request.url).searchParams;
    if (params.get("source") === "claude-history") {
      return Response.json(await claudeHistoryFallback(), { headers });
    }
    return Response.json(await collectUsage(params.get("refresh") === "1"), { headers });
  } catch {
    return new Response(null, { status: 503, headers });
  }
}
