"use client";

import * as React from "react";
import {
  abortPlan,
  approvePlan,
  createPlan,
  declinedToPlan,
  editStep,
  isFinalStep,
  parsePlan,
  planPrompt,
  rejectPlan,
  removeStep,
  shouldPlan,
  stepPrompt,
  type ChatPlan,
} from "@/lib/agent/plan";
import { runPlanSteps } from "@/lib/agent/run";
import { uuid } from "@/lib/chat/types";
import type { WireEvent } from "@/lib/chat/tool-loop";
import { postSSE } from "@/lib/sse-client";

/**
 * Plan mode for Atlas Chat (§4, agentic execution): draft, approve, run, stop.
 *
 * The state machine and the step runner are pure and tested in `lib/agent`;
 * this hook only owns the plan's React state and the stop flag. How a step is
 * actually executed stays with the chat client, which passes `runStep` in.
 *
 * Every dependency is read at call time from the latest render, so the
 * handlers here are plain functions rather than memoised callbacks — the same
 * contract the code had when it lived inline in `ChatClient`.
 */
export interface ChatPlanDeps {
  /** The turn's abort controller slot, shared with the chat client's Stop. */
  abortRef: React.MutableRefObject<AbortController | null>;
  setStreaming: (on: boolean) => void;
  keyHeaders: Record<string, string>;
  /**
   * Execute one step as an assistant turn and report whether it errored.
   * `verify` is true only on the plan's final step.
   */
  runStep: (prompt: string, opts: { verify: boolean }) => Promise<{ error: boolean }>;
}

export function useChatPlan(deps: ChatPlanDeps) {
  const [plan, setPlan] = React.useState<ChatPlan | null>(null);
  const stopRef = React.useRef(false);

  /**
   * Ask the model for a numbered plan.
   *
   * One plain completion with no tools offered: a plan is the model deciding
   * what to do, and handing it tools at that point invites it to start doing it.
   *
   * Returns null whenever there is nothing worth approving — the model declined,
   * the request needs only one step, the call failed, or the user stopped it.
   * The caller then answers normally, so turning plan mode on never turns a
   * simple question into a dead end.
   */
  async function draftPlan(goal: string, modelId: string): Promise<ChatPlan | null> {
    const ctrl = new AbortController();
    deps.abortRef.current = ctrl;
    let raw = "";
    let failed = false;
    deps.setStreaming(true);
    try {
      for await (const ev of postSSE<WireEvent>(
        "/api/v1/router/chat",
        { modelId, messages: [{ role: "user", content: planPrompt(goal) }] },
        ctrl.signal,
        deps.keyHeaders,
      )) {
        if (ev.type === "delta") raw += ev.text;
        else if (ev.type === "error") failed = true;
      }
    } catch {
      failed = true;
    } finally {
      deps.setStreaming(false);
      deps.abortRef.current = null;
    }
    if (failed || declinedToPlan(raw)) return null;
    const steps = parsePlan(raw);
    if (!shouldPlan(steps)) return null;
    return createPlan(uuid(), goal, steps);
  }

  /**
   * Run an approved plan, one step per assistant turn.
   *
   * Each step gets its own message so the user can read what happened at each
   * one, and so branching or regenerating still means what it usually means.
   * Ordering, stopping and the failure rule all live in `runPlanSteps`, where
   * they are testable; this supplies only "how a step is executed here".
   */
  function approve() {
    if (!plan || plan.status !== "draft") return;
    const approved = approvePlan(plan);
    setPlan(approved);
    stopRef.current = false;
    void runPlanSteps(approved, {
      onPlan: setPlan,
      shouldStop: () => stopRef.current,
      runStep: (current, step) =>
        // Verify once per plan run, at the last step. Checking after every step
        // would halt working builds: a step that writes `styles.css` leaves the
        // previous step's page unrendered, and that is not a failure.
        deps.runStep(stepPrompt(current, step), { verify: isFinalStep(current, step.id) }),
    });
  }

  /** Stop the plan and abort the step that is running. */
  function stop() {
    stopRef.current = true;
    deps.abortRef.current?.abort();
    setPlan((p) => (p ? abortPlan(p) : p));
  }

  return {
    plan,
    setPlan,
    /** Set by the chat client's own Stop, so a halted step does not start the next. */
    stopRef,
    draftPlan,
    approve,
    stop,
    reject: () => setPlan((p) => (p ? rejectPlan(p) : p)),
    editStep: (id: string, text: string) => setPlan((p) => (p ? editStep(p, id, text) : p)),
    removeStep: (id: string) => setPlan((p) => (p ? removeStep(p, id) : p)),
    dismiss: () => setPlan(null),
  };
}
