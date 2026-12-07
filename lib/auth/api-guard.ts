/**
 * Sign-in gate for the API routes that spend money.
 *
 * Page routes are gated in middleware (`lib/auth/routes.ts`), but until now no
 * `app/api/v1/*` handler asked who was calling. That is fine for a self-hosted
 * install where the operator is the only user, and it is the one thing a hosted,
 * paid deployment cannot have: an anonymous `curl` could spend the operator's
 * model keys, and there would be no user to meter or bill.
 *
 * The gate is opt-in so self-hosting stays exactly as open as it was:
 *
 *   ATLAS_REQUIRE_AUTH=off        (default) nobody is asked to sign in.
 *   ATLAS_REQUIRE_AUTH=operator   a call that would spend the operator's keys
 *                                 needs a session; a call that carries the
 *                                 caller's own key (BYOK) may stay anonymous.
 *   ATLAS_REQUIRE_AUTH=all        every gated call needs a session.
 *
 * With Supabase unconfigured there are no accounts to sign in to, so the gate
 * never closes regardless of the setting — the same rule the middleware follows.
 *
 * The decision is a pure function so it can be tested without Next or Supabase;
 * `guardApi` is the thin wrapper routes call.
 */

export type ApiAuthMode = "off" | "operator" | "all";

export interface ApiCaller {
  id: string;
  email: string | null;
}

export type ApiAccess =
  | { ok: true; user: ApiCaller | null; byok: boolean }
  | { ok: false; response: Response };

/** Parse `ATLAS_REQUIRE_AUTH`. Anything unrecognised means "off". */
export function apiAuthMode(raw: string | undefined = process.env.ATLAS_REQUIRE_AUTH): ApiAuthMode {
  const v = raw?.trim().toLowerCase();
  if (v === "operator" || v === "all") return v;
  // Common truthy spellings mean the strict setting, not the lenient one:
  // someone who wrote `true` wanted the gate closed.
  if (v === "true" || v === "1" || v === "on" || v === "yes") return "all";
  return "off";
}

/**
 * Headers that carry the caller's own model key: the legacy OpenRouter header
 * and one `x-atlas-key-<provider>` header per provider (lib/router/user-keys).
 * A trailing `*` matches any header with that prefix.
 */
export const MODEL_KEY_HEADERS = ["x-openrouter-key", "x-atlas-key-*"] as const;

/** True when any of `headers` carries a non-empty value on the request. */
export function carriesUserKey(req: Request, headers: readonly string[]): boolean {
  return headers.some((h) => {
    if (!h.endsWith("*")) return Boolean(req.headers.get(h)?.trim());
    const prefix = h.slice(0, -1).toLowerCase();
    for (const [name, value] of req.headers) {
      if (name.toLowerCase().startsWith(prefix) && value.trim()) return true;
    }
    return false;
  });
}

/** Whether a caller with this session and key situation needs to sign in. */
export function needsSignIn(mode: ApiAuthMode, signedIn: boolean, byok: boolean): boolean {
  if (signedIn || mode === "off") return false;
  if (mode === "operator") return !byok;
  return true;
}

/** The 401 body every gated route returns, so the client can handle one shape. */
export function authRequiredResponse(byokAllowed: boolean): Response {
  return Response.json(
    {
      error: byokAllowed
        ? "Sign in to use Atlas's hosted models, or add your own API key."
        : "Sign in to use this feature.",
      code: "auth_required",
      signInUrl: "/login",
    },
    { status: 401, headers: { "cache-control": "no-store" } },
  );
}

function supabaseAuthConfigured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
}

export interface GuardOptions {
  /** Request headers that carry the caller's own credential for this route. */
  userKeyHeaders?: readonly string[];
  /** Override for tests. Defaults to `ATLAS_REQUIRE_AUTH`. */
  mode?: ApiAuthMode;
  /** Override for tests. Defaults to the Supabase session on the request cookies. */
  getUser?: () => Promise<ApiCaller | null>;
  /** Override for tests. Defaults to whether Supabase auth env is present. */
  authConfigured?: boolean;
}

async function sessionUser(): Promise<ApiCaller | null> {
  // Imported lazily: `session.ts` is `server-only` and pulls in next/headers,
  // neither of which loads under the plain-node test runner.
  const { getSessionUser } = await import("./session");
  try {
    return await getSessionUser();
  } catch {
    return null;
  }
}

/**
 * Decide whether this request may proceed.
 *
 * Always resolves the user when accounts exist, even with the gate off, so a
 * route can attribute usage to whoever is signed in.
 */
export async function guardApi(req: Request, opts: GuardOptions = {}): Promise<ApiAccess> {
  const byok = carriesUserKey(req, opts.userKeyHeaders ?? []);
  const configured = opts.authConfigured ?? supabaseAuthConfigured();
  if (!configured) return { ok: true, user: null, byok };

  const user = await (opts.getUser ?? sessionUser)();
  const mode = opts.mode ?? apiAuthMode();
  if (needsSignIn(mode, user !== null, byok)) {
    const byokAllowed = mode === "operator" && (opts.userKeyHeaders?.length ?? 0) > 0;
    return { ok: false, response: authRequiredResponse(byokAllowed) };
  }
  return { ok: true, user, byok };
}
