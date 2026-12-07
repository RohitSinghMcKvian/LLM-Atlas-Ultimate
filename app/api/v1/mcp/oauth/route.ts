import { NextRequest } from "next/server";
import { json, safeFetch } from "@/lib/mcp/safe-fetch";
import {
  authServerMetadata,
  authServerMetadataUrls,
  buildDiscovery,
  clientMetadata,
  parseTokenResponse,
  parseWwwAuthenticate,
  protectedResourceMetadata,
  protectedResourceMetadataUrls,
  type ProtectedResourceMetadata,
} from "@/lib/mcp/oauth";
import { initializeRequest, MCP_PROTOCOL_VERSION } from "@/lib/mcp/protocol";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The server half of connector sign-in (MCP authorization). Stateless: every
 * secret it handles (authorization code, PKCE verifier, tokens) passes through
 * once and is never stored or logged. Every outbound URL goes through
 * safeFetch's SSRF guard.
 *
 *  - `discover`  { serverUrl } → OAuthDiscovery
 *  - `register`  { registrationEndpoint, origin } → { clientId }   (RFC 7591)
 *  - `token`     { tokenEndpoint, form } → Tokens                  (code or refresh)
 */

function fail(error: string, status = 400) {
  return Response.json({ error }, { status });
}

async function discover(serverUrl: string) {
  // 1. Probe the server unauthenticated; a compliant one answers 401 with a
  //    pointer to its protected-resource metadata.
  let challenge: ReturnType<typeof parseWwwAuthenticate> = {};
  const probe = await safeFetch(serverUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": MCP_PROTOCOL_VERSION,
    },
    body: JSON.stringify(initializeRequest()),
  });
  if ("error" in probe) return fail(probe.error, 502);
  if (probe.status !== 401 && probe.status !== 403) {
    return fail(probe.status < 400 ? "This connector does not require sign-in." : `The connector answered HTTP ${probe.status}.`, 409);
  }
  challenge = parseWwwAuthenticate(probe.headers.get("www-authenticate"));

  // 2. Protected-resource metadata: the advertised URL, else the well-known ones.
  let prm: ProtectedResourceMetadata | null = null;
  const prmUrls = challenge.resourceMetadata ? [challenge.resourceMetadata] : protectedResourceMetadataUrls(serverUrl);
  for (const u of prmUrls) {
    const r = await safeFetch(u);
    if ("error" in r || r.status !== 200) continue;
    const parsed = protectedResourceMetadata.safeParse(json(r.text));
    if (parsed.success) {
      prm = parsed.data;
      break;
    }
  }
  // Pre-2025-06 servers had no PRM and served AS metadata from their own origin.
  const issuer = prm?.authorization_servers[0] ?? new URL(serverUrl).origin;

  // 3. Authorization-server metadata, RFC 8414 then OIDC.
  for (const u of authServerMetadataUrls(issuer)) {
    const r = await safeFetch(u);
    if ("error" in r || r.status !== 200) continue;
    const parsed = authServerMetadata.safeParse(json(r.text));
    if (!parsed.success) continue;
    const d = buildDiscovery(serverUrl, prm, parsed.data, issuer, challenge.scope);
    return "error" in d ? fail(d.error, 502) : Response.json(d);
  }
  return fail("Could not find the connector's authorization server metadata.", 502);
}

async function register(registrationEndpoint: string, origin: string) {
  const r = await safeFetch(registrationEndpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(clientMetadata(origin)),
  });
  if ("error" in r) return fail(r.error, 502);
  const body = json(r.text) as { client_id?: unknown } | null;
  if (r.status >= 300 || typeof body?.client_id !== "string") {
    return fail(`Client registration was refused (HTTP ${r.status}). Enter a client ID registered for Atlas instead.`, 502);
  }
  return Response.json({ clientId: body.client_id });
}

async function token(tokenEndpoint: string, form: string) {
  const params = new URLSearchParams(form);
  const grant = params.get("grant_type");
  if (grant !== "authorization_code" && grant !== "refresh_token") return fail("Unsupported grant type.");
  if (params.has("client_secret")) return fail("Atlas is a public client and never sends a client secret.");
  const r = await safeFetch(tokenEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: params.toString(),
  });
  if ("error" in r) return fail(r.error, 502);
  const parsed = parseTokenResponse(json(r.text));
  if ("error" in parsed) return fail(parsed.error, r.status >= 400 ? 401 : 502);
  return Response.json(parsed);
}

/** Same-origin check, with the scheme the browser actually used. */
function trustedOrigin(req: NextRequest, claimed: string): string | null {
  try {
    const o = new URL(claimed);
    return o.host === req.headers.get("host") ? o.origin : null;
  } catch {
    return null;
  }
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return fail("Invalid JSON body");
  }
  switch (body.action) {
    case "discover":
      return typeof body.serverUrl === "string" ? discover(body.serverUrl) : fail("serverUrl is required");
    case "register": {
      const origin = trustedOrigin(req, String(body.origin ?? ""));
      if (!origin) return fail("origin must be this app's origin.");
      return typeof body.registrationEndpoint === "string" ? register(body.registrationEndpoint, origin) : fail("registrationEndpoint is required");
    }
    case "token":
      return typeof body.tokenEndpoint === "string" && typeof body.form === "string"
        ? token(body.tokenEndpoint, body.form)
        : fail("tokenEndpoint and form are required");
    default:
      return fail("Unknown action.");
  }
}
