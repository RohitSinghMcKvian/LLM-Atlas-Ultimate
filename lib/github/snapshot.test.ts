import { describe, expect, it } from "vitest";
import { describeSnapshot, rawFileUrl, selectSnapshotFiles, SNAPSHOT_MAX_FILES } from "./snapshot";
import { selectUploadedFiles } from "@/lib/code/import";

describe("selectSnapshotFiles", () => {
  it("keeps source, skips binaries, ignored folders, lockfiles and large files", () => {
    const r = selectSnapshotFiles([
      { path: "src/main.go", type: "blob", size: 100 },
      { path: "README.md", type: "blob", size: 50 },
      { path: "Dockerfile", type: "blob", size: 20 },
      { path: "logo.png", type: "blob", size: 500 },
      { path: "node_modules/x/index.js", type: "blob", size: 10 },
      { path: "package-lock.json", type: "blob", size: 10 },
      { path: "data/huge.json", type: "blob", size: 900_000 },
      { path: "src", type: "tree" },
    ]);
    expect(r.files.map((f) => f.path)).toEqual(["Dockerfile", "README.md", "src/main.go"]);
    expect(r.skipped).toEqual({ binary: 1, large: 1, ignored: 2, overLimit: 0 });
  });

  it("caps the file count, preferring shallow paths", () => {
    const tree = Array.from({ length: SNAPSHOT_MAX_FILES + 5 }, (_, i) => ({ path: `deep/a/b/f${i}.ts`, type: "blob", size: 1 }));
    tree.push({ path: "index.ts", type: "blob", size: 1 });
    const r = selectSnapshotFiles(tree);
    expect(r.files).toHaveLength(SNAPSHOT_MAX_FILES);
    expect(r.files[0].path).toBe("index.ts");
    expect(r.skipped.overLimit).toBe(6);
  });
});

describe("rawFileUrl", () => {
  it("encodes each path segment", () => {
    expect(rawFileUrl("o", "r", "a".repeat(40), "docs/my file#1.md")).toBe(
      `https://raw.githubusercontent.com/o/r/${"a".repeat(40)}/docs/my%20file%231.md`,
    );
  });
});

describe("describeSnapshot", () => {
  it("names what was skipped", () => {
    expect(
      describeSnapshot({
        owner: "o", repo: "r", ref: "main", files: [{ path: "a", content: "" }], treeTruncated: false,
        skipped: { binary: 2, large: 0, ignored: 1, overLimit: 0, failed: 0 },
      }),
    ).toBe("Imported 1 files from o/r@main. Skipped 2 binary, 1 in ignored folders or lockfiles.");
  });
});

describe("selectUploadedFiles", () => {
  it("strips the picked folder name and filters", () => {
    const r = selectUploadedFiles([
      { path: "my-app/src/a.ts", size: 10 },
      { path: "my-app/node_modules/x.js", size: 10 },
      { path: "my-app/img.png", size: 10 },
      { path: "my-app/package.json", size: 10 },
    ]);
    expect(r.keep.map((k) => k.rel)).toEqual(["package.json", "src/a.ts"]);
    expect(r.skipped).toBe(2);
  });
});
