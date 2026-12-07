"use client";

import * as React from "react";
import {
  autoOpen,
  autoTab,
  railShown as computeRailShown,
  type OpenReason,
  type RailTab,
} from "@/lib/chat/rail-state";
import { useLayoutStore } from "@/lib/store/layout-store";

/**
 * The chat's right-hand rail: which tab it shows, whether it is open, and the
 * choreography that opens and focuses it as a run produces work.
 *
 * The rules live in `lib/chat/rail-state.ts`, where they are tested. This hook
 * owns the per-turn user overrides (a picked tab, a closed rail) and feeds the
 * rules the signals they need.
 */
export interface ChatRailInputs {
  activeId: string | null;
  artifactCount: number;
  workspaceFileCount: number;
  producedFileCount: number;
  /** Tool calls on the newest message. */
  toolCallCount: number;
  streaming: boolean;
  artifactOpen: boolean;
  setArtifactOpen: (open: boolean) => void;
}

export function useChatRail({
  activeId,
  artifactCount,
  workspaceFileCount,
  producedFileCount,
  toolCallCount,
  streaming,
  artifactOpen,
  setArtifactOpen,
}: ChatRailInputs) {
  const railTab = useLayoutStore((s) => s.chatRailTab);
  const setRailTab = useLayoutStore((s) => s.setChatRailTab);
  /**
   * The user picked a tab during this turn, so stop moving it for them.
   *
   * Choreography, not surprise: the rail follows the work — a run opens Run, a
   * finished artifact opens Preview — right up until someone disagrees, at which
   * point their choice holds for the rest of the turn. Cleared on the next send.
   */
  const [pinnedTab, setPinnedTab] = React.useState(false);
  /**
   * The user closed the rail during this turn.
   *
   * Same lifecycle as `pinnedTab` and for the same reason: every auto-open below
   * is choreography, and choreography stops the moment someone disagrees with
   * it. Cleared at the top of `send`.
   */
  const [closedThisTurn, setClosedThisTurn] = React.useState(false);
  const pickRailTab = React.useCallback(
    (tab: RailTab) => {
      setPinnedTab(true);
      setRailTab(tab);
    },
    [setRailTab],
  );

  // Everything `lib/chat/rail-state.ts` needs to decide what the rail does. The
  // rules themselves live there, where they can be tested — the previous ones
  // were inline here, and the one that mattered was wrong.
  const railSignals = React.useMemo(
    () => ({
      hasConversation: !!activeId,
      artifactCount,
      workspaceFileCount,
      producedFileCount,
      toolCallCount,
      streaming,
    }),
    [activeId, artifactCount, workspaceFileCount, producedFileCount, toolCallCount, streaming],
  );
  const railUser = React.useMemo(
    () => ({ open: artifactOpen, closedThisTurn, pinnedTab }),
    [artifactOpen, closedThisTurn, pinnedTab],
  );
  const artifactShown = computeRailShown(railSignals, railUser);

  /**
   * Open the rail, unless the user has closed it this turn.
   *
   * One function rather than three scattered `setArtifactOpen(true)` calls — the
   * three were all artifact-gated, which is exactly why a build could run for
   * twenty rounds with the Run panel unreachable.
   */
  const openRail = React.useCallback(
    (reason: OpenReason) => {
      void reason; // named for the reader and for future telemetry
      setArtifactOpen(true);
    },
    [setArtifactOpen],
  );

  // Auto-open and auto-focus, both from the same rules. `buildStarting` is
  // signalled by `streamInto` before the first stream round; the rest are
  // observed transitions.
  const priorArtifactCount = React.useRef(artifactCount);
  const priorFileCount = React.useRef(workspaceFileCount + producedFileCount);
  React.useEffect(() => {
    const fileCount = workspaceFileCount + producedFileCount;
    const event = {
      artifactAppeared: artifactCount > priorArtifactCount.current,
      filesAppeared: fileCount > priorFileCount.current,
    };
    priorArtifactCount.current = artifactCount;
    priorFileCount.current = fileCount;

    if (autoOpen(railSignals, railUser, event)) setArtifactOpen(true);
    const next = autoTab(railSignals, railUser, event);
    if (next) setRailTab(next);
  }, [railSignals, railUser, artifactCount, workspaceFileCount, producedFileCount, setRailTab, setArtifactOpen]);

  /** Closing is a decision, and it has to outlast the next tool call. */
  const markClosed = React.useCallback(() => setClosedThisTurn(true), []);
  /** A new send: the rail may follow the work again. */
  const resetTurn = React.useCallback(() => {
    setPinnedTab(false);
    setClosedThisTurn(false);
  }, []);
  /** A different conversation: forget the counts the auto-open compares against. */
  const resetConversation = React.useCallback(() => {
    priorArtifactCount.current = 0;
    priorFileCount.current = 0;
    resetTurn();
  }, [resetTurn]);

  return {
    railTab,
    pickRailTab,
    artifactShown,
    closedThisTurn,
    openRail,
    markClosed,
    resetTurn,
    resetConversation,
  };
}
