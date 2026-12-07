// Module-level helpers for ChatClient: pure functions and constants with no
// React state, moved out of chat-client.tsx so the component file holds only
// the component.

import type { Artifact } from "@/components/chat/artifact-panel";
import { getModelById } from "@/lib/catalog";
import type { ArtifactRecord } from "@/lib/chat/artifact-repo";
import { toRouterMessages, type RouterMsg } from "@/lib/chat/request";
import { ACTIONS_BUDGET } from "@/lib/chat/turn-actions";
import type { Attachment, ChatMessage, WebSource } from "@/lib/chat/types";
import { isEnabled } from "@/lib/store/flags-store";

/** A run that has not started. Shared by the initial state and every reset. */
export const EMPTY_RUN_METERS = {
  rounds: 0,
  maxRounds: 0,
  spentUsd: 0,
  maxUsd: 0,
  /** Characters on the wire this round, after trimming. 0 between turns. */
  contextChars: 0,
  summary: undefined as string | undefined,
};

/** One file's persisted history, plus the record that owns its storage namespace. */
export interface StoredFile {
  path: string;
  record: ArtifactRecord;
  versions: Artifact[];
}

/**
 * Images a model returned, as attachments on its own message.
 *
 * Deterministic ids, derived from the position rather than a UUID: this runs on
 * every streamed image event, and a fresh id each time would remount the `<img>`
 * and make the picture flicker as later ones arrive.
 */
export function toGeneratedAttachments(images: { url: string; mime?: string }[]): Attachment[] {
  return images.map((img, i) => ({
    id: `gen-${i}`,
    name: `image-${i + 1}.${(img.mime?.split("/")[1] ?? "png").replace("+xml", "")}`,
    kind: "image" as const,
    mime: img.mime || "image/png",
    // A data URL is ~4/3 of the bytes it carries; a remote URL has no size we
    // can know without fetching it, and fetching it is what §1.4 rules out.
    size: img.url.startsWith("data:") ? Math.floor((img.url.length * 3) / 4) : 0,
    dataUrl: img.url,
    generated: true,
  }));
}

/**
 * What "Edit this artifact" sends.
 *
 * It asks for a patch rather than a rewrite. A landing page is hundreds of
 * lines; re-emitting all of them to move a heading is slow, runs into the same
 * output limit that truncates pages in the first place, and gives the model that
 * many chances to change something it was not asked to.
 */
export const editArtifactPrompt = (instruction: string) =>
  `Update the artifact: ${instruction}. Use the \`artifact\` tool with \`update\` to patch ` +
  `just the part that changes; only fall back to \`rewrite\` if the change is too broad to patch. ` +
  `If the build has several files, \`list\` them first and give \`path\` so you patch the right one.`;

// The round cap, and every other per-turn limit, now lives in
// `lib/chat/build-budget.ts` — build mode needs 20 rounds where ordinary chat
// needs 4, and a single constant here could not express both. `CHAT_LIMITS`
// holds exactly the numbers this constant used to.
//
// `toRouterMessages`, `searchContextBlock` and `RouterMsg` moved to
// `lib/chat/request.ts`. They are the request, and the context meter has to
// measure the request rather than re-derive an estimate of it — which is how the
// meter came to count neither the search block nor the tool transcript.

/** Build this turn's wire messages. One helper, so the meter can call it too. */
export function buildRequest(
  msgs: ChatMessage[],
  modelId: string,
  system: string,
  searchSources?: WebSource[],
): RouterMsg[] {
  return toRouterMessages(msgs, {
    system,
    vision: !!getModelById(modelId)?.modalities.includes("vision"),
    searchSources,
    actions: isEnabled("turnActions") ? ACTIONS_BUDGET : false,
  });
}
