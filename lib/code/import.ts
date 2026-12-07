// Bringing files into the Atlas Code workspace: a GitHub repository (through
// /api/v1/github/snapshot) or a folder the user picks. Pure helpers here; the
// store applies the result to the workspace behind a checkpoint.

import { describeSnapshot, isSnapshotText, SNAPSHOT_MAX_FILES, SNAPSHOT_MAX_FILE_BYTES, SNAPSHOT_MAX_TOTAL_BYTES, type SnapshotResponse } from "@/lib/github/snapshot";

export interface ImportedFiles {
  files: { path: string; content: string }[];
  summary: string;
  /** Set for a GitHub import: where to publish changes back to. */
  origin?: { owner: string; repo: string; ref: string; sha: string };
}

const IGNORED_DIR = /(^|\/)(node_modules|\.git|dist|build|\.next|coverage|__pycache__|\.venv|venv)\//;

/**
 * Strip the picked folder's own name from webkitRelativePath ("my-app/src/a.ts"
 * becomes "src/a.ts") and filter what the workspace can't or shouldn't hold.
 */
export function selectUploadedFiles<T extends { path: string; size: number }>(
  entries: T[],
): { keep: (T & { rel: string })[]; skipped: number } {
  const keep: (T & { rel: string })[] = [];
  let skipped = 0;
  let total = 0;
  for (const e of [...entries].sort((a, b) => a.path.localeCompare(b.path))) {
    const parts = e.path.replace(/\\/g, "/").split("/").filter(Boolean);
    const rel = parts.length > 1 ? parts.slice(1).join("/") : parts.join("/");
    if (
      !rel ||
      rel.includes("..") ||
      IGNORED_DIR.test(`${rel}`) ||
      !isSnapshotText(rel) ||
      e.size > SNAPSHOT_MAX_FILE_BYTES ||
      keep.length >= SNAPSHOT_MAX_FILES ||
      total + e.size > SNAPSHOT_MAX_TOTAL_BYTES
    ) {
      skipped += 1;
      continue;
    }
    keep.push({ ...e, rel });
    total += e.size;
  }
  return { keep, skipped };
}

/** Read a picked folder (an <input webkitdirectory> FileList). */
export async function readUploadedFolder(list: FileList | File[]): Promise<ImportedFiles> {
  const entries = Array.from(list).map((file) => ({
    file,
    path: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
    size: file.size,
  }));
  const { keep, skipped } = selectUploadedFiles(entries);
  const files: { path: string; content: string }[] = [];
  for (const k of keep) {
    const text = await k.file.text();
    if (!text.includes("\u0000")) files.push({ path: k.rel, content: text });
  }
  const root = entries[0]?.path.split("/")[0] ?? "folder";
  return {
    files,
    summary: `Imported ${files.length} files from ${root}.${skipped ? ` Skipped ${skipped} (binary, large, ignored folders or over the limit).` : ""}`,
  };
}

/** Call the snapshot route. */
export async function importGithubRepo(repo: string, ref: string | undefined, token?: string): Promise<ImportedFiles> {
  const res = await fetch("/api/v1/github/snapshot", {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { "x-github-token": token } : {}) },
    body: JSON.stringify({ repo, ref: ref || undefined }),
  });
  const data = (await res.json().catch(() => ({}))) as Partial<SnapshotResponse> & { error?: string };
  if (!res.ok || data.error || !data.files) throw new Error(data.error ?? `Import failed (HTTP ${res.status}).`);
  const snap = data as SnapshotResponse;
  return {
    files: snap.files,
    summary: describeSnapshot(snap),
    origin: { owner: snap.owner, repo: snap.repo, ref: snap.ref, sha: snap.sha },
  };
}
