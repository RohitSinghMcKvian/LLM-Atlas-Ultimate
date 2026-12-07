import { describe, expect, it } from "vitest";
import {
  authServerMetadataUrls,
  buildDiscovery,
  canonicalResource,
  checkIssuer,
  chooseRegistration,
  clientMetadata,
  parseTokenResponse,
  parseWwwAuthenticate,
  protectedResourceMetadataUrls,
} from "./oauth";

describe("parseWwwAuthenticate", () => {
  it("reads quoted and bare params from a Bearer challenge", () => {
    expect(
      parseWwwAuthenticate('Bearer realm="mcp", resource_metadata="https://api.x.com/.well-known/oauth-protected-resource/mcp", scope="files:read files:write", error=invalid_token'),
    ).toEqual({
      resourceMetadata: "https://api.x.com/.well-known/oauth-protected-resource/mcp",
      scope: "files:read files:write",
      error: "invalid_token",
    });
  });
  it("ignores other schemes and empty headers", () => {
    expect(parseWwwAuthenticate('Basic realm="x"')).toEqual({});
    expect(parseWwwAuthenticate(null)).toEqual({});
  });
});

describe("discovery URLs", () => {
  it("protected-resource metadata: path-inserted then root", () => {
    expect(protectedResourceMetadataUrls("https://x.com/v1/mcp/")).toEqual([
      "https://x.com/.well-known/oauth-protected-resource/v1/mcp",
      "https://x.com/.well-known/oauth-protected-resource",
    ]);
    expect(protectedResourceMetadataUrls("https://x.com")).toEqual(["https://x.com/.well-known/oauth-protected-resource"]);
  });
  it("authorization-server metadata: RFC 8414 then OIDC variants", () => {
    expect(authServerMetadataUrls("https://auth.x.com")).toEqual([
      "https://auth.x.com/.well-known/oauth-authorization-server",
      "https://auth.x.com/.well-known/openid-configuration",
    ]);
    expect(authServerMetadataUrls("https://x.com/tenant1")).toEqual([
      "https://x.com/.well-known/oauth-authorization-server/tenant1",
      "https://x.com/.well-known/openid-configuration/tenant1",
      "https://x.com/tenant1/.well-known/openid-configuration",
    ]);
  });
});

const AS = {
  issuer: "https://auth.x.com",
  authorization_endpoint: "https://auth.x.com/authorize",
  token_endpoint: "https://auth.x.com/token",
  registration_endpoint: "https://auth.x.com/register",
  code_challenge_methods_supported: ["S256"],
};

describe("buildDiscovery", () => {
  it("combines metadata, preferring the challenge's scope and the PRM resource", () => {
    const d = buildDiscovery(
      "https://x.com/mcp",
      { resource: "https://x.com/mcp", authorization_servers: ["https://auth.x.com"], scopes_supported: ["a", "b"] },
      AS,
      "https://auth.x.com/",
      "a",
    );
    expect(d).toEqual({
      resource: "https://x.com/mcp",
      issuer: "https://auth.x.com",
      authorizationEndpoint: "https://auth.x.com/authorize",
      tokenEndpoint: "https://auth.x.com/token",
      registrationEndpoint: "https://auth.x.com/register",
      scope: "a",
      cimdSupported: false,
      issParameterSupported: false,
    });
  });
  it("refuses an issuer mismatch and a server without S256", () => {
    expect(buildDiscovery("https://x.com/mcp", null, { ...AS, issuer: "https://evil.com" }, "https://auth.x.com")).toHaveProperty("error");
    expect(buildDiscovery("https://x.com/mcp", null, { ...AS, code_challenge_methods_supported: ["plain"] }, "https://auth.x.com")).toHaveProperty("error");
  });
  it("canonicalises the resource", () => {
    expect(canonicalResource("https://x.com/#frag")).toBe("https://x.com");
    expect(canonicalResource("https://x.com/mcp")).toBe("https://x.com/mcp");
  });
});

describe("chooseRegistration", () => {
  it("uses CIMD only on a public https origin, then DCR, then manual", () => {
    expect(chooseRegistration({ cimdSupported: true, registrationEndpoint: "r" }, "https://atlas.example")).toBe("cimd");
    expect(chooseRegistration({ cimdSupported: true, registrationEndpoint: "r" }, "http://localhost:3000")).toBe("dcr");
    expect(chooseRegistration({ cimdSupported: true }, "https://localhost:3000")).toBe("manual");
    expect(chooseRegistration({ cimdSupported: false }, "https://atlas.example")).toBe("manual");
  });
  it("registers as a public client with the callback", () => {
    expect(clientMetadata("https://atlas.example/")).toMatchObject({
      redirect_uris: ["https://atlas.example/connectors/callback"],
      token_endpoint_auth_method: "none",
    });
  });
});

describe("parseTokenResponse", () => {
  it("parses and computes expiry", () => {
    expect(parseTokenResponse({ access_token: "a", token_type: "Bearer", expires_in: 3600, refresh_token: "r" }, 1000)).toEqual({
      accessToken: "a",
      refreshToken: "r",
      expiresAt: 1000 + 3_600_000,
    });
  });
  it("relays an OAuth error and refuses non-bearer tokens", () => {
    expect(parseTokenResponse({ error: "invalid_grant", error_description: "Code expired" })).toEqual({ error: "Code expired" });
    expect(parseTokenResponse({ access_token: "a", token_type: "mac" })).toHaveProperty("error");
  });
});

describe("checkIssuer (RFC 9207)", () => {
  it("accepts a match, refuses a mismatch, and enforces presence when advertised", () => {
    expect(checkIssuer("https://a/cb?code=1&iss=https%3A%2F%2Fauth.x.com%2F", "https://auth.x.com", true)).toBeNull();
    expect(checkIssuer("https://a/cb?code=1&iss=https%3A%2F%2Fevil.com", "https://auth.x.com", false)).toMatch(/different issuer/);
    expect(checkIssuer("https://a/cb?code=1", "https://auth.x.com", true)).toMatch(/missing/);
    expect(checkIssuer("https://a/cb?code=1", "https://auth.x.com", false)).toBeNull();
  });
});
