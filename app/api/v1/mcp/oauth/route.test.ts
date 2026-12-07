import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("node:dns/promises", () => ({
  lookup: async (host: string) => [{ address: host.startsWith("internal") ? "10.0.0.9" : "93.184.216.34", family: 4 }],
}));

import { POST } from "./route";

const req = (body: unknown, host = "atlas.example") =>
  new Request("https://atlas.example/api/v1/mcp/oauth", { method: "POST", body: JSON.stringify(body), headers: { host } }) as any;

describe("POST /api/v1/mcp/oauth", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("discovers via WWW-Authenticate, PRM and RFC 8414 metadata", async () => {
    const seen: string[] = [];
    globalThis.fetch = vi.fn(async (u: any) => {
      const url = String(u);
      seen.push(url);
      if (url === "https://mcp.x.com/mcp")
        return new Response("", { status: 401, headers: { "www-authenticate": 'Bearer resource_metadata="https://mcp.x.com/.well-known/oauth-protected-resource/mcp"' } });
      if (url.endsWith("/oauth-protected-resource/mcp"))
        return Response.json({ resource: "https://mcp.x.com/mcp", authorization_servers: ["https://auth.x.com"], scopes_supported: ["read"] });
      if (url === "https://auth.x.com/.well-known/oauth-authorization-server")
        return Response.json({ issuer: "https://auth.x.com", authorization_endpoint: "https://auth.x.com/authorize", token_endpoint: "https://auth.x.com/token", registration_endpoint: "https://auth.x.com/register", authorization_response_iss_parameter_supported: true });
      return new Response("", { status: 404 });
    }) as any;
    const res = await POST(req({ action: "discover", serverUrl: "https://mcp.x.com/mcp" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      resource: "https://mcp.x.com/mcp",
      issuer: "https://auth.x.com",
      tokenEndpoint: "https://auth.x.com/token",
      scope: "read",
      issParameterSupported: true,
    });
  });

  it("falls back to OIDC discovery and to the server origin when there is no PRM", async () => {
    globalThis.fetch = vi.fn(async (u: any) => {
      const url = String(u);
      if (url === "https://old.x.com/mcp") return new Response("", { status: 401 });
      if (url === "https://old.x.com/.well-known/openid-configuration")
        return Response.json({ issuer: "https://old.x.com", authorization_endpoint: "https://old.x.com/a", token_endpoint: "https://old.x.com/t" });
      return new Response("", { status: 404 });
    }) as any;
    const res = await POST(req({ action: "discover", serverUrl: "https://old.x.com/mcp" }));
    expect(await res.json()).toMatchObject({ issuer: "https://old.x.com", resource: "https://old.x.com/mcp" });
  });

  it("says when a connector needs no sign-in", async () => {
    globalThis.fetch = vi.fn(async () => Response.json({ jsonrpc: "2.0", id: 1, result: {} })) as any;
    const res = await POST(req({ action: "discover", serverUrl: "https://open.x.com/mcp" }));
    expect(res.status).toBe(409);
  });

  it("refuses private targets before fetching", async () => {
    globalThis.fetch = vi.fn() as any;
    expect((await POST(req({ action: "discover", serverUrl: "https://internal.corp/mcp" }))).status).toBe(502);
    expect((await POST(req({ action: "token", tokenEndpoint: "http://127.0.0.1/token", form: "grant_type=refresh_token" }))).status).toBe(502);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("registers a public client with this origin's callback, and only this origin", async () => {
    let sent: any;
    globalThis.fetch = vi.fn(async (_u: any, init: any) => {
      sent = JSON.parse(init.body);
      return Response.json({ client_id: "abc" }, { status: 201 });
    }) as any;
    const res = await POST(req({ action: "register", registrationEndpoint: "https://auth.x.com/register", origin: "https://atlas.example" }));
    expect(await res.json()).toEqual({ clientId: "abc" });
    expect(sent.redirect_uris).toEqual(["https://atlas.example/connectors/callback"]);
    expect((await POST(req({ action: "register", registrationEndpoint: "https://auth.x.com/register", origin: "https://evil.com" }))).status).toBe(400);
  });

  it("exchanges a code and refuses client secrets and other grants", async () => {
    globalThis.fetch = vi.fn(async () => Response.json({ access_token: "at", token_type: "bearer", expires_in: 60 })) as any;
    const ok = await POST(req({ action: "token", tokenEndpoint: "https://auth.x.com/token", form: "grant_type=authorization_code&code=c&code_verifier=v&client_id=abc" }));
    expect(await ok.json()).toMatchObject({ accessToken: "at" });
    expect((await POST(req({ action: "token", tokenEndpoint: "https://auth.x.com/token", form: "grant_type=password" }))).status).toBe(400);
    expect((await POST(req({ action: "token", tokenEndpoint: "https://auth.x.com/token", form: "grant_type=authorization_code&client_secret=s" }))).status).toBe(400);
  });
});
