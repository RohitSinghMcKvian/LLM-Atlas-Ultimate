// MCP authorization, the pure half: discovery URLs, metadata validation,
// client-registration choice, token-response parsing and the RFC 9207 issuer
// check. The network half is app/api/v1/mcp/oauth (discovery, registration and
// token exchange, server-side because authorization servers rarely send CORS
// headers) and lib/mcp/oauth-flow.ts (the browser popup).
//
// Follows the MCP authorization spec (2025-06-18, carried into 2026-07-28):
//   1. The MCP server answers 401 with `WWW-Authenticate: Bearer
//      resource_metadata="…"` (RFC 9728). Without the header, the client falls
//      back to /.well-known/oauth-protected-resource.
//   2. Protected-resource metadata names the authorization server(s).
//   3. Authorization-server metadata comes from RFC 8414, with OpenID Connect
//      discovery as a fallback. Clients must try both.
//   4. Client id: a Client ID Metadata Document when the server supports it,
//      dynamic client registration (RFC 7591) for older servers, or a
//      pre-registered id the user enters.
//   5. Authorization code + PKCE S256 + RFC 8707 `resource`, with the RFC 9207
//      `iss` parameter checked on the way back.

import { z } from "zod";

/** Parse `WWW-Authenticate: Bearer k="v", k2=v2`. Only the Bearer challenge is read. */
export function parseWwwAuthenticate(header: string | null | undefined): {
  resourceMetadata?: string;
  scope?: string;
  error?: string;
} {
  if (!header) return {};
  const m = header.match(/Bearer\s+(.*)$/i);
  if (!m) return {};
  const out: Record<string, string> = {};
  const re = /([a-zA-Z_]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,]+))/g;
  let p: RegExpExecArray | null;
  while ((p = re.exec(m[1]))) out[p[1].toLowerCase()] = (p[2] ?? p[3] ?? "").replace(/\\(.)/g, "$1");
  return { resourceMetadata: out.resource_metadata, scope: out.scope, error: out.error };
}

/**
 * Where protected-resource metadata may live for an MCP server URL, most
 * specific first (RFC 9728 §3.1 path insertion, then the origin root).
 */
export function protectedResourceMetadataUrls(serverUrl: string): string[] {
  const u = new URL(serverUrl);
  const path = u.pathname.replace(/\/+$/, "");
  const urls = [];
  if (path && path !== "/") urls.push(`${u.origin}/.well-known/oauth-protected-resource${path}`);
  urls.push(`${u.origin}/.well-known/oauth-protected-resource`);
  return urls;
}

/**
 * Where authorization-server metadata may live for an issuer, in the order the
 * MCP spec gives: RFC 8414 with path insertion, OIDC with path insertion, OIDC
 * with the path appended. An issuer without a path tries the two root forms.
 */
export function authServerMetadataUrls(issuer: string): string[] {
  const u = new URL(issuer);
  const path = u.pathname.replace(/\/+$/, "");
  if (!path || path === "/") {
    return [`${u.origin}/.well-known/oauth-authorization-server`, `${u.origin}/.well-known/openid-configuration`];
  }
  return [
    `${u.origin}/.well-known/oauth-authorization-server${path}`,
    `${u.origin}/.well-known/openid-configuration${path}`,
    `${u.origin}${path}/.well-known/openid-configuration`,
  ];
}

export const protectedResourceMetadata = z.object({
  resource: z.string().url().optional(),
  authorization_servers: z.array(z.string().url()).min(1),
  scopes_supported: z.array(z.string()).optional(),
});
export type ProtectedResourceMetadata = z.infer<typeof protectedResourceMetadata>;

export const authServerMetadata = z.object({
  issuer: z.string().url(),
  authorization_endpoint: z.string().url(),
  token_endpoint: z.string().url(),
  registration_endpoint: z.string().url().optional(),
  scopes_supported: z.array(z.string()).optional(),
  code_challenge_methods_supported: z.array(z.string()).optional(),
  client_id_metadata_document_supported: z.boolean().optional(),
  authorization_response_iss_parameter_supported: z.boolean().optional(),
});
export type AuthServerMetadata = z.infer<typeof authServerMetadata>;

/** What the browser needs to run the flow, assembled by the discovery route. */
export interface OAuthDiscovery {
  /** Audience for the token (RFC 8707). */
  resource: string;
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  scope?: string;
  cimdSupported: boolean;
  issParameterSupported: boolean;
}

/**
 * Combine the two metadata documents. Refuses an authorization server that
 * advertises PKCE methods without S256 (the spec requires S256), and an
 * issuer that does not match the URL it was discovered from — the metadata
 * mix-up defence RFC 8414 §3.3 asks for.
 */
export function buildDiscovery(
  serverUrl: string,
  prm: ProtectedResourceMetadata | null,
  as: AuthServerMetadata,
  expectedIssuer: string,
  challengeScope?: string,
): OAuthDiscovery | { error: string } {
  if (normalizeIssuer(as.issuer) !== normalizeIssuer(expectedIssuer)) {
    return { error: "The authorization server's metadata names a different issuer. Sign-in was stopped." };
  }
  const methods = as.code_challenge_methods_supported;
  if (methods && !methods.includes("S256")) {
    return { error: "The authorization server does not support PKCE with S256, which MCP requires." };
  }
  const scopes = challengeScope ?? prm?.scopes_supported?.join(" ");
  return {
    resource: canonicalResource(prm?.resource ?? serverUrl),
    issuer: as.issuer,
    authorizationEndpoint: as.authorization_endpoint,
    tokenEndpoint: as.token_endpoint,
    registrationEndpoint: as.registration_endpoint,
    scope: scopes || undefined,
    cimdSupported: as.client_id_metadata_document_supported === true,
    issParameterSupported: as.authorization_response_iss_parameter_supported === true,
  };
}

function normalizeIssuer(s: string): string {
  return s.replace(/\/+$/, "");
}

/** Canonical resource URI: no fragment, no trailing slash on a bare origin. */
export function canonicalResource(url: string): string {
  const u = new URL(url);
  u.hash = "";
  const s = u.toString();
  return u.pathname === "/" && !u.search ? s.replace(/\/$/, "") : s;
}

export type RegistrationKind = "cimd" | "dcr" | "manual";

/**
 * How to get a client id. A Client ID Metadata Document needs the app to be
 * reachable by the authorization server over https, so a local dev server
 * falls through to registration.
 */
export function chooseRegistration(d: Pick<OAuthDiscovery, "cimdSupported" | "registrationEndpoint">, appOrigin: string): RegistrationKind {
  const publicHttps = /^https:\/\//.test(appOrigin) && !/^https:\/\/(localhost|127\.|\[::1\])/.test(appOrigin);
  if (d.cimdSupported && publicHttps) return "cimd";
  if (d.registrationEndpoint) return "dcr";
  return "manual";
}

export const CLIENT_NAME = "LLM Atlas";

/** The client metadata Atlas presents, as a CIMD body or an RFC 7591 request. */
export function clientMetadata(appOrigin: string) {
  return {
    client_name: CLIENT_NAME,
    redirect_uris: [redirectUri(appOrigin)],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}

export function redirectUri(appOrigin: string): string {
  return `${appOrigin.replace(/\/+$/, "")}/connectors/callback`;
}

export function clientMetadataUrl(appOrigin: string): string {
  return `${appOrigin.replace(/\/+$/, "")}/api/v1/mcp/oauth/client`;
}

export const tokenResponse = z.object({
  access_token: z.string().min(1),
  token_type: z.string().optional(),
  expires_in: z.coerce.number().optional(),
  refresh_token: z.string().optional(),
  scope: z.string().optional(),
});

export interface Tokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
}

export function parseTokenResponse(raw: unknown, now = Date.now()): Tokens | { error: string } {
  const r = tokenResponse.safeParse(raw);
  if (!r.success) {
    const err = (raw as { error_description?: string; error?: string } | null) ?? null;
    return { error: err?.error_description || err?.error || "The token response was not understood." };
  }
  if (r.data.token_type && r.data.token_type.toLowerCase() !== "bearer") {
    return { error: `Unsupported token type: ${r.data.token_type}.` };
  }
  return {
    accessToken: r.data.access_token,
    refreshToken: r.data.refresh_token,
    expiresAt: r.data.expires_in && r.data.expires_in > 0 ? now + r.data.expires_in * 1000 : undefined,
  };
}

/**
 * RFC 9207: when the authorization response carries `iss`, it must be the
 * issuer we sent the user to; when the server says it always sends one, a
 * missing `iss` is refused too. Stops a malicious server's code being
 * redeemed at an honest server's token endpoint (mix-up attack).
 */
export function checkIssuer(callbackUrl: string, issuer: string, required: boolean): string | null {
  const iss = new URL(callbackUrl).searchParams.get("iss");
  if (iss == null) return required ? "The authorization response is missing its issuer. Sign-in was stopped." : null;
  return normalizeIssuer(iss) === normalizeIssuer(issuer) ? null : "The authorization response came from a different issuer. Sign-in was stopped.";
}
