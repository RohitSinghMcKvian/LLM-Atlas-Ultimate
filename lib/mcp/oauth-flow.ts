"use client";

// The browser half of connector sign-in: discovery and token calls go through
// /api/v1/mcp/oauth; the user signs in in a popup that lands on
// /connectors/callback, which hands the URL back over a BroadcastChannel (and
// postMessage, for browsers where the channel is unavailable). Tokens are
// sealed by saveConnector before they touch storage.

import { createPkce, authorizeUrl, parseCallback, refreshRequestBody, tokenRequestBody } from "./pkce";
import {
  checkIssuer,
  chooseRegistration,
  clientMetadataUrl,
  redirectUri,
  type OAuthDiscovery,
  type Tokens,
} from "./oauth";
import { connectorRefreshToken, getConnector, isTokenExpired, saveConnector, updateConnector, type Connector } from "./registry";

export const CALLBACK_CHANNEL = "atlas-connector-oauth";
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;

async function oauthApi<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch("/api/v1/mcp/oauth", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new Error(String(data.error ?? `Sign-in failed (HTTP ${res.status}).`));
  return data as T;
}

/**
 * Open the sign-in window synchronously inside the click handler, before any
 * await, or popup blockers refuse it. The flow navigates it once it knows where.
 */
export function openSignInWindow(): Window | null {
  return window.open("about:blank", "atlas-connector-signin", "popup,width=520,height=720");
}

function waitForCallback(state: string, popup: Window | null, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    let channel: BroadcastChannel | null = null;
    const done = (fn: () => void) => {
      clearTimeout(timer);
      clearInterval(closedPoll);
      channel?.close();
      window.removeEventListener("message", onMessage);
      signal?.removeEventListener("abort", onAbort);
      fn();
    };
    const accept = (data: unknown) => {
      const d = data as { type?: string; url?: string } | null;
      if (d?.type !== "atlas-oauth-callback" || typeof d.url !== "string") return;
      // Only a callback for this attempt; a stale window from an earlier try is ignored.
      if (new URL(d.url).searchParams.get("state") !== state) return;
      done(() => resolve(d.url!));
    };
    const onMessage = (e: MessageEvent) => {
      if (e.origin === window.location.origin) accept(e.data);
    };
    const onAbort = () => done(() => reject(new DOMException("aborted", "AbortError")));
    try {
      channel = new BroadcastChannel(CALLBACK_CHANNEL);
      channel.onmessage = (e) => accept(e.data);
    } catch {
      channel = null;
    }
    window.addEventListener("message", onMessage);
    signal?.addEventListener("abort", onAbort);
    const timer = setTimeout(() => done(() => reject(new Error("Sign-in timed out."))), SIGN_IN_TIMEOUT_MS);
    // A closed popup with no callback means the user gave up. Checked slowly:
    // `closed` can read true briefly while the window navigates under COOP.
    let closedTicks = 0;
    const closedPoll = setInterval(() => {
      closedTicks = popup?.closed ? closedTicks + 1 : 0;
      if (closedTicks >= 3) done(() => reject(new Error("The sign-in window was closed before finishing.")));
    }, 1000);
  });
}

export interface SignInOptions {
  /** Pre-registered client id, for servers with neither CIMD nor registration. */
  clientId?: string;
  popup: Window | null;
  signal?: AbortSignal;
}

/** Run the whole authorization-code flow for one connector and store the tokens. */
export async function signInConnector(connector: Connector, opts: SignInOptions): Promise<void> {
  const { popup } = opts;
  try {
    const d = await oauthApi<OAuthDiscovery>({ action: "discover", serverUrl: connector.url });
    const origin = window.location.origin;

    let clientId = opts.clientId?.trim() || (connector.oauth?.issuer === d.issuer ? connector.clientId : undefined);
    if (!clientId) {
      const kind = chooseRegistration(d, origin);
      if (kind === "cimd") clientId = clientMetadataUrl(origin);
      else if (kind === "dcr") {
        clientId = (await oauthApi<{ clientId: string }>({ action: "register", registrationEndpoint: d.registrationEndpoint, origin })).clientId;
      } else {
        throw new Error("This connector's sign-in server does not support automatic registration. Enter a client ID registered for Atlas, then sign in again.");
      }
    }

    const pkce = await createPkce();
    const url = authorizeUrl({
      authorizationEndpoint: d.authorizationEndpoint,
      clientId,
      redirectUri: redirectUri(origin),
      scope: d.scope,
      resource: d.resource,
      challenge: pkce.challenge,
      state: pkce.state,
    });
    if (!popup || popup.closed) throw new Error("The sign-in window was blocked. Allow pop-ups for Atlas and try again.");
    popup.location.href = url;

    const callbackUrl = await waitForCallback(pkce.state, popup, opts.signal);
    const cb = parseCallback(callbackUrl, pkce.state);
    if (cb.error || !cb.code) throw new Error(cb.error ?? "Sign-in failed.");
    const issProblem = checkIssuer(callbackUrl, d.issuer, d.issParameterSupported);
    if (issProblem) throw new Error(issProblem);

    const tokens = await oauthApi<Tokens>({
      action: "token",
      tokenEndpoint: d.tokenEndpoint,
      form: tokenRequestBody({ code: cb.code, clientId, redirectUri: redirectUri(origin), verifier: pkce.verifier, resource: d.resource }),
    });
    const saved = await saveConnector({
      id: connector.id,
      name: connector.name,
      url: connector.url,
      token: tokens.accessToken,
      refreshToken: tokens.refreshToken ?? "",
      expiresAt: tokens.expiresAt,
      clientId,
    });
    if ("error" in saved) throw new Error(saved.error);
    await updateConnector(connector.id, {
      oauth: { issuer: d.issuer, tokenEndpoint: d.tokenEndpoint, resource: d.resource },
      // Explicit, so a token without expiry doesn't inherit the old token's.
      expiresAt: tokens.expiresAt,
      sessionId: undefined,
      lastError: undefined,
    });
  } finally {
    if (popup && !popup.closed) popup.close();
  }
}

/**
 * An access token for a call, refreshed first when it has expired and a
 * refresh token is on file. Falls back to the stored token (the server then
 * answers 401 and the UI offers sign-in) rather than throwing mid-turn.
 */
export async function freshConnectorToken(connector: Connector, current: string | undefined): Promise<string | undefined> {
  if (!current || !isTokenExpired(connector) || !connector.oauth || !connector.clientId) return current;
  const refreshToken = await connectorRefreshToken(connector.id);
  if (!refreshToken) return current;
  try {
    const tokens = await oauthApi<Tokens>({
      action: "token",
      tokenEndpoint: connector.oauth.tokenEndpoint,
      form: refreshRequestBody({ refreshToken, clientId: connector.clientId, resource: connector.oauth.resource }),
    });
    const fresh = (await getConnector(connector.id)) ?? connector;
    await saveConnector({
      id: fresh.id,
      name: fresh.name,
      url: fresh.url,
      token: tokens.accessToken,
      // Servers that rotate refresh tokens send a new one; others keep the old.
      refreshToken: tokens.refreshToken,
      expiresAt: tokens.expiresAt,
    });
    await updateConnector(fresh.id, { expiresAt: tokens.expiresAt });
    return tokens.accessToken;
  } catch {
    return current;
  }
}
