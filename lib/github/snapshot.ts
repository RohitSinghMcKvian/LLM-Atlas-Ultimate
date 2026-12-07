// Repository snapshot for Atlas Code: which files of a GitHub tree to bring
// into the browser workspace. Pure, so the selection rules are tested rather
// than discovered on a real repo.
//
// One recursive tree call plus one raw download per file, rather than the
// contents API per directory: an unauthenticated user gets 60 API calls an
// hour, which the per-directory walk spends on a medium repo before reading a
// single file. raw.githubusercontent.com isn't counted against that limit.

export const SNAPSHOT_MAX_FILES = 400;
export const SNAPSHOT_MAX_FILE_BYTES = 200_000;
export const SNAPSHOT_MAX_TOTAL_BYTES = 8 * 1024 * 1024;

const SKIP_DIRS = new Set([
  "node_modules", ".git", "dist", "build", "out", ".next", ".nuxt", ".svelte-kit", "coverage",
  "vendor", "__pycache__", ".venv", "venv", ".turbo", ".cache", "target",
]);

/** Generated, huge, or useless to an agent — skipped even though they are text. */
const SKIP_FILES = new Set(["package-lock.json", "yarn.lock", "pnpm-lock.yaml", "bun.lockb", "Cargo.lock", "poetry.lock"]);

const TEXT_EXT = new Set([
  "js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx", "json", "jsonc", "md", "mdx", "txt", "css",
  "scss", "sass", "less", "html", "htm", "svg", "py", "yml", "yaml", "toml", "xml", "csv", "env",
  "sh", "bash", "zsh", "ini", "cfg", "conf", "sql", "graphql", "gql", "vue", "svelte", "astro",
  "go", "rs", "java", "kt", "rb", "php", "c", "h", "cpp", "hpp", "cs", "swift", "lua", "r",
  "prisma", "proto", "tf", "dockerfile", "gitignore", "npmrc", "nvmrc", "editorconfig", "prettierrc",
  "eslintrc", "babelrc", "lock",
]);

const BARE_NAMES = new Set(["Dockerfile", "Makefile", "LICENSE", "Procfile", "README", "CODEOWNERS"]);

export function isSnapshotText(path: string): boolean {
  const base = path.split("/").pop() ?? "";
  if (BARE_NAMES.has(base)) return true;
  const dot = base.lastIndexOf(".");
  if (dot === -1) return false;
  return TEXT_EXT.has(base.slice(dot + 1).toLowerCase());
}

export interface TreeItem {
  path: string;
  type: string;
  size?: number;
}

export interface SnapshotSelection {
  files: { path: string; size: number }[];
  skipped: { binary: number; large: number; ignored: number; overLimit: number };
}

/** Pick the files to download, in a stable order, within every cap. */
export function selectSnapshotFiles(tree: TreeItem[]): SnapshotSelection {
  const skipped = { binary: 0, large: 0, ignored: 0, overLimit: 0 };
  const files: { path: string; size: number }[] = [];
  let total = 0;
  const blobs = tree
    .filter((t) => t.type === "blob" && typeof t.path === "string")
    .sort((a, b) => depth(a.path) - depth(b.path) || a.path.localeCompare(b.path));
  for (const t of blobs) {
    const parts = t.path.split("/");
    if (parts.slice(0, -1).some((p) => SKIP_DIRS.has(p)) || SKIP_FILES.has(parts[parts.length - 1])) {
      skipped.ignored += 1;
      continue;
    }
    if (!isSnapshotText(t.path)) {
      skipped.binary += 1;
      continue;
    }
    const size = t.size ?? 0;
    if (size > SNAPSHOT_MAX_FILE_BYTES) {
      skipped.large += 1;
      continue;
    }
    if (files.length >= SNAPSHOT_MAX_FILES || total + size > SNAPSHOT_MAX_TOTAL_BYTES) {
      skipped.overLimit += 1;
      continue;
    }
    files.push({ path: t.path, size });
    total += size;
  }
  return { files, skipped };
}

function depth(p: string): number {
  return p.split("/").length;
}

/** raw.githubusercontent.com URL for one file at a commit, each segment encoded. */
export function rawFileUrl(owner: string, repo: string, sha: string, path: string): string {
  const enc = path.split("/").map(encodeURIComponent).join("/");
  return `https://raw.githubusercontent.com/${owner}/${repo}/${sha}/${enc}`;
}

export interface SnapshotResponse {
  owner: string;
  repo: string;
  ref: string;
  sha: string;
  files: { path: string; content: string }[];
  skipped: SnapshotSelection["skipped"] & { failed: number };
  /** The tree itself was truncated by GitHub (very large repositories). */
  treeTruncated: boolean;
}

/** One-line summary for the terminal and the toast. */
export function describeSnapshot(s: Pick<SnapshotResponse, "owner" | "repo" | "ref" | "files" | "skipped" | "treeTruncated">): string {
  const parts: string[] = [];
  const k = s.skipped;
  if (k.binary) parts.push(`${k.binary} binary`);
  if (k.large) parts.push(`${k.large} over 200 KB`);
  if (k.ignored) parts.push(`${k.ignored} in ignored folders or lockfiles`);
  if (k.overLimit) parts.push(`${k.overLimit} past the ${SNAPSHOT_MAX_FILES}-file / 8 MB limit`);
  if (k.failed) parts.push(`${k.failed} failed to download`);
  const skipped = parts.length ? ` Skipped ${parts.join(", ")}.` : "";
  const trunc = s.treeTruncated ? " GitHub truncated the file list for this large repository." : "";
  return `Imported ${s.files.length} files from ${s.owner}/${s.repo}@${s.ref}.${skipped}${trunc}`;
}
