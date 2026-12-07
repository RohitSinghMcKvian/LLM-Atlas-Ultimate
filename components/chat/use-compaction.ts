"use client";

import * as React from "react";
import { getModelById } from "@/lib/catalog";
import { keepRecentFor, planCompaction, type FoldSummary } from "@/lib/chat/compact";
import { messageCostUsd } from "@/lib/chat/cost";
import { lexicalEmbedder } from "@/lib/chat/embed";
import { loadFoldSummary, saveFoldSummary } from "@/lib/chat/fold-repo";
import { indexFoldedTurns } from "@/lib/chat/recall";
import { runFoldSummary } from "@/lib/chat/summarize-run";
import type { WireEvent } from "@/lib/chat/tool-loop";
import { postSSE } from "@/lib/sse-client";
import { useChatStore } from "@/lib/store/chat-store";
import { isEnabled } from "@/lib/store/flags-store";
import { useUIStore } from "@/lib/store/ui-store";

/**
 * Folding a long conversation in place, and the model-written summary that
 * stands in for the folded turns (`longContext`).
 *
 * Owns the fold notice, the summary (state and ref), the summariser's stop
 * flag, and the per-conversation reset and load. Every ceiling on the summary
 * call lives in `runFoldSummary`; the fold plan in `planCompaction`.
 */
export interface CompactionDeps {
  activeId: string | null;
  activeModelId: string;
  keyHeaders: Record<string, string>;
  foldMessages: (ids: string[], folded: boolean) => Promise<void>;
}

export function useCompaction({ activeId, activeModelId, keyHeaders, foldMessages }: CompactionDeps) {
  // The last fold, for the notice strip and its undo. Only the `folded` flags
  // are persisted; this is transient UI, so a reload simply stops offering the
  // undo rather than showing a stale one.
  const [foldNotice, setFoldNotice] = React.useState<{
    count: number;
    ids: string[];
    auto: boolean;
  } | null>(null);
  /**
   * The model-written stand-in for this conversation's folded turns.
   *
   * State *and* a ref: the health meter needs it to re-render, and the two async
   * paths that build a request (`streamInto`, the repair round) run inside
   * closures that were captured before it landed. Reading a stale one there
   * would send the mechanical excerpt while the badge showed the real summary —
   * the exact drift `request.ts` exists to prevent, reintroduced one level up.
   *
   * `applyFold` checks the fingerprint, so a summary left over from an older
   * fold is ignored rather than trusted.
   */
  const [foldSummary, setFoldSummary] = React.useState<FoldSummary | null>(null);
  const foldSummaryRef = React.useRef<FoldSummary | null>(null);
  React.useEffect(() => {
    foldSummaryRef.current = foldSummary;
  }, [foldSummary]);
  /**
   * Reset on every conversation switch, then read back the new conversation's
   * stored fold summary.
   *
   * Cleared, then loaded, in one effect. Without the clear, conversation B would
   * send A's summary for as long as the read took — and `applyFold`'s
   * fingerprint check would not catch it, because a fingerprint only proves
   * which *fold* a summary describes, not which conversation.
   */
  React.useEffect(() => {
    setFoldNotice(null);
    setFoldSummary(null);
    if (!activeId || !isEnabled("longContext")) return;
    let cancelled = false;
    void loadFoldSummary(activeId).then((s) => {
      if (!cancelled && useChatStore.getState().activeId === activeId) setFoldSummary(s);
    });
    return () => {
      cancelled = true;
    };
  }, [activeId]);

  /**
   * Compact this conversation in place.
   *
   * The old behaviour opened a NEW conversation and pasted a lossy summary into
   * the composer. Artifacts, versions and the workspace are all keyed by
   * conversation id, so the one action offered for a thread that had grown too
   * long was the one guaranteed to abandon everything it had built. Now the id
   * never changes: earlier turns are marked `folded`, stop being sent, and stay
   * in the transcript behind a disclosure.
   */
  const compactingRef = React.useRef(false);

  /**
   * After a fold: index the folded turns, then have the model write a summary.
   *
   * Deliberately **not awaited** by its caller. The fold happens on the send
   * path, and a summarisation is a whole model round trip — awaiting it would
   * hold the user's message at the composer for several seconds to improve a
   * request that has not been built yet. The fold's own persisted write is
   * awaited, because that one is a single batched put and everything after it
   * depends on it.
   *
   * Every ceiling lives in `runFoldSummary`, where it is unit-tested: one
   * attempt, $0.05 checked before the call, abandoned at every boundary if the
   * user has moved on. This supplies only the four effects.
   */
  const summaryAbortRef = React.useRef<AbortController | null>(null);
  const summaryStopRef = React.useRef(false);
  const runSummaryJob = React.useCallback(
    async (conversationId: string, modelId: string) => {
      summaryStopRef.current = false;
      const ctrl = new AbortController();
      summaryAbortRef.current = ctrl;
      const out = await runFoldSummary(
        { conversationId, model: modelId, messages: useChatStore.getState().messages },
        {
          // One plain completion: no tools, no reasoning effort, nothing written
          // into the transcript. Same shape as `draftPlan` in use-chat-plan.ts.
          complete: async (system, user) => {
            let raw = "";
            let failed = false;
            for await (const ev of postSSE<WireEvent>(
              "/api/v1/router/chat",
              {
                modelId,
                messages: [
                  { role: "system", content: system },
                  { role: "user", content: user },
                ],
              },
              ctrl.signal,
              keyHeaders,
            )) {
              if (ev.type === "delta") raw += ev.text;
              else if (ev.type === "error") failed = true;
            }
            if (failed) throw new Error("summary call failed");
            return raw;
          },
          // The conversation's own model, priced at its own rate. BYOK means
          // there is no other key we can assume works, and quietly routing
          // someone's conversation elsewhere to save a cent is a surprise.
          estimateUsd: (inputChars, outputChars) =>
            messageCostUsd(modelId, Math.ceil(inputChars / 4), Math.ceil(outputChars / 4)),
          save: saveFoldSummary,
          index: (msgs) => indexFoldedTurns(conversationId, msgs, lexicalEmbedder),
          shouldStop: () =>
            summaryStopRef.current ||
            ctrl.signal.aborted ||
            useChatStore.getState().activeId !== conversationId,
        },
      );
      if (out.summary && useChatStore.getState().activeId === conversationId) {
        setFoldSummary(out.summary);
      }
    },
    [keyHeaders],
  );

  const compactInPlace = React.useCallback(
    async (auto = false) => {
      if (compactingRef.current) return false;
      const current = useChatStore.getState().messages;
      // What the fold keeps is the model's business too. Unlike a trimmed tool
      // result, a folded turn cannot be re-fetched — only recalled through a
      // lossy index — so keeping eight of them on a model with room for forty is
      // the more expensive mistake of the two.
      const plan = planCompaction(current, keepRecentFor(getModelById(activeModelId)?.contextWindow));
      if (!plan) return false;
      compactingRef.current = true;
      try {
        // One batched, persisted write. This was a loop over the in-memory
        // `patchMessage`, which is why a compacted thread un-compacted itself
        // on reload and immediately re-triggered the same auto-fold.
        await foldMessages(plan.foldIds, true);
        setFoldNotice({ count: plan.foldedCount, ids: plan.foldIds, auto });
        // A summary written for the previous, smaller fold is stale the instant
        // this lands. `applyFold` would ignore it on the fingerprint anyway;
        // dropping it here means the meter agrees with the wire in the seconds
        // before the replacement arrives.
        setFoldSummary(null);
        const conversationId = useChatStore.getState().activeId;
        if (conversationId && isEnabled("longContext")) {
          void runSummaryJob(conversationId, useUIStore.getState().activeModelId);
        }
        return true;
      } finally {
        compactingRef.current = false;
      }
    },
    [foldMessages, runSummaryJob],
  );

  /** One-click undo, so an automatic fold is never a decision the user is stuck with. */
  const undoCompaction = React.useCallback(async () => {
    if (!foldNotice) return;
    // Order matters: stop the summariser before unfolding, or it finishes and
    // writes a summary of turns that are back in the conversation.
    summaryStopRef.current = true;
    summaryAbortRef.current?.abort();
    await foldMessages(foldNotice.ids, false);
    setFoldNotice(null);
    setFoldSummary(null);
  }, [foldNotice, foldMessages]);

  /**
   * Abandon a summariser still running. Called by Stop, and at the start of
   * each send — `runSummaryJob` clears the flag again before it starts, so a
   * fold that send triggers is unaffected.
   */
  const stopSummary = React.useCallback(() => {
    summaryStopRef.current = true;
    summaryAbortRef.current?.abort();
  }, []);

  return {
    foldNotice,
    setFoldNotice,
    foldSummary,
    /** Read inside the async request builders, which captured an older render. */
    foldSummaryRef,
    compactInPlace,
    undoCompaction,
    stopSummary,
  };
}
