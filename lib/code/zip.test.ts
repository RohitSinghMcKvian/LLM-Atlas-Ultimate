import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildZip, crc32 } from "./zip";

describe("crc32", () => {
  it("matches the standard check value", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });
});

describe("buildZip", () => {
  const files = [
    { path: "package.json", content: '{"name":"x"}' },
    { path: "src/index.ts", content: "export const é = 1;\n" },
  ];
  const zip = buildZip(files, new Date(2026, 11, 7, 12, 0, 0));

  it("starts with a local header and ends with the end-of-directory record", () => {
    const v = new DataView(zip.buffer);
    expect(v.getUint32(0, true)).toBe(0x04034b50);
    expect(v.getUint32(zip.length - 22, true)).toBe(0x06054b50);
    expect(v.getUint16(zip.length - 22 + 10, true)).toBe(2);
  });

  it("round-trips through a real unzip when one is installed", () => {
    let hasUnzip = true;
    try {
      execFileSync("unzip", ["-v"], { stdio: "ignore" });
    } catch {
      hasUnzip = false;
    }
    if (!hasUnzip) return;
    const dir = mkdtempSync(join(tmpdir(), "atlas-zip-"));
    writeFileSync(join(dir, "w.zip"), zip);
    execFileSync("unzip", ["-q", "w.zip", "-d", "out"], { cwd: dir });
    expect(readFileSync(join(dir, "out/src/index.ts"), "utf8")).toBe(files[1].content);
    expect(readFileSync(join(dir, "out/package.json"), "utf8")).toBe(files[0].content);
  });
});

describe("withTimeout (workspace boot)", () => {
  it("rejects a promise that never settles and passes through one that does", async () => {
    const { withTimeout } = await import("./workspace");
    await expect(withTimeout(new Promise(() => {}), 10, "timed out")).rejects.toThrow("timed out");
    await expect(withTimeout(Promise.resolve(7), 1000, "x")).resolves.toBe(7);
  });
});
