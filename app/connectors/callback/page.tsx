"use client";

import * as React from "react";

const CHANNEL = "atlas-connector-oauth";

/**
 * Where a connector's sign-in lands. Hands the full callback URL (code, state,
 * iss) back to the Atlas tab that started the flow and closes itself. It does
 * nothing with the code: the opener checks `state` and `iss` and redeems it.
 */
export default function ConnectorCallbackPage() {
  const [note, setNote] = React.useState("Finishing sign-in…");
  React.useEffect(() => {
    const msg = { type: "atlas-oauth-callback", url: window.location.href };
    try {
      const ch = new BroadcastChannel(CHANNEL);
      ch.postMessage(msg);
      ch.close();
    } catch {
      /* fall through to postMessage */
    }
    try {
      window.opener?.postMessage(msg, window.location.origin);
    } catch {
      /* opener gone or cross-origin */
    }
    // Strip the code from history before anything else can read it.
    window.history.replaceState(null, "", window.location.pathname);
    const t = setTimeout(() => {
      window.close();
      setNote("Signed in. You can close this window.");
    }, 300);
    return () => clearTimeout(t);
  }, []);
  return (
    <main className="grid min-h-dvh place-items-center p-6 text-sm text-muted-foreground">
      <p role="status">{note}</p>
    </main>
  );
}
