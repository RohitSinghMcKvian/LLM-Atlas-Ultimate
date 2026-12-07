import { describe, expect, it } from "vitest";
import { MODEL_KEY_HEADERS, apiAuthMode, carriesUserKey, guardApi, needsSignIn } from "./api-guard";

const user = { id: "u1", email: "a@example.com" };
const req = (headers: Record<string, string> = {}) =>
  new Request("http://localhost/api/v1/router/chat", { method: "POST", headers });

describe("apiAuthMode", () => {
  it("defaults to off", () => {
    expect(apiAuthMode(undefined)).toBe("off");
    expect(apiAuthMode("")).toBe("off");
    expect(apiAuthMode("nonsense")).toBe("off");
  });
  it("reads the named modes case-insensitively", () => {
    expect(apiAuthMode("operator")).toBe("operator");
    expect(apiAuthMode(" ALL ")).toBe("all");
  });
  it("treats truthy spellings as the strict mode", () => {
    for (const v of ["true", "1", "on", "yes"]) expect(apiAuthMode(v)).toBe("all");
  });
});

describe("needsSignIn", () => {
  it("never asks a signed-in caller", () => {
    for (const m of ["off", "operator", "all"] as const) {
      expect(needsSignIn(m, true, false)).toBe(false);
    }
  });
  it("never asks when the gate is off", () => {
    expect(needsSignIn("off", false, false)).toBe(false);
  });
  it("lets anonymous BYOK through in operator mode only", () => {
    expect(needsSignIn("operator", false, true)).toBe(false);
    expect(needsSignIn("operator", false, false)).toBe(true);
    expect(needsSignIn("all", false, true)).toBe(true);
  });
});

describe("carriesUserKey", () => {
  it("ignores blank values", () => {
    expect(carriesUserKey(req({ "x-openrouter-key": "  " }), ["x-openrouter-key"])).toBe(false);
    expect(carriesUserKey(req({ "x-openrouter-key": "sk" }), ["x-openrouter-key"])).toBe(true);
    expect(carriesUserKey(req({ "x-other": "sk" }), ["x-openrouter-key"])).toBe(false);
  });

  it("matches per-provider key headers by prefix", () => {
    expect(carriesUserKey(req({ "x-atlas-key-groq": "gsk" }), MODEL_KEY_HEADERS)).toBe(true);
    expect(carriesUserKey(req({ "x-atlas-key-groq": " " }), MODEL_KEY_HEADERS)).toBe(false);
    expect(carriesUserKey(req({ "x-atlas-other": "v" }), MODEL_KEY_HEADERS)).toBe(false);
  });
});

describe("guardApi", () => {
  it("stays open with no Supabase, whatever the mode", async () => {
    const r = await guardApi(req(), { mode: "all", authConfigured: false, getUser: async () => null });
    expect(r.ok).toBe(true);
  });

  it("returns a 401 with a stable code for an anonymous operator-funded call", async () => {
    const r = await guardApi(req(), {
      mode: "operator",
      authConfigured: true,
      getUser: async () => null,
      userKeyHeaders: ["x-openrouter-key"],
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.response.status).toBe(401);
    const body = await r.response.json();
    expect(body.code).toBe("auth_required");
    expect(body.error).toMatch(/own API key/);
  });

  it("passes anonymous BYOK in operator mode and reports byok", async () => {
    const r = await guardApi(req({ "x-openrouter-key": "sk-1" }), {
      mode: "operator",
      authConfigured: true,
      getUser: async () => null,
      userKeyHeaders: ["x-openrouter-key"],
    });
    expect(r).toEqual({ ok: true, user: null, byok: true });
  });

  it("attributes the signed-in user even when the gate is off", async () => {
    const r = await guardApi(req(), { mode: "off", authConfigured: true, getUser: async () => user });
    expect(r).toEqual({ ok: true, user, byok: false });
  });

  it("does not offer BYOK in the message when the route has no key header", async () => {
    const r = await guardApi(req(), { mode: "operator", authConfigured: true, getUser: async () => null });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect((await r.response.json()).error).toBe("Sign in to use this feature.");
  });
});
