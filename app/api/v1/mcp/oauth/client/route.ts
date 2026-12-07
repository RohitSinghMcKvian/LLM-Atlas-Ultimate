import { NextRequest } from "next/server";
import { clientMetadata, clientMetadataUrl } from "@/lib/mcp/oauth";

export const dynamic = "force-dynamic";

/**
 * Atlas's OAuth Client ID Metadata Document. Under the MCP authorization spec
 * an authorization server that supports CIMD fetches this URL and treats it as
 * the client's registration, so `client_id` must equal the URL itself and the
 * redirect URI must be this deployment's callback.
 */
export function GET(req: NextRequest) {
  const proto = req.headers.get("x-forwarded-proto") ?? req.nextUrl.protocol.replace(":", "");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? req.nextUrl.host;
  const origin = `${proto}://${host}`;
  return Response.json(
    { client_id: clientMetadataUrl(origin), ...clientMetadata(origin) },
    { headers: { "cache-control": "public, max-age=3600" } },
  );
}
