import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  HISTORICAL_LOCK_SHA256,
  lockDigest,
  validateLock,
} from "../../scripts/x1-release/x31-lock.mjs";

const lockPath = "scripts/x1-release/bun-0030-3.lock";
const raw = readFileSync(lockPath);
const crlf = (b: Buffer) => Buffer.from(b.toString("latin1").replace(/\n/g, "\r\n"), "latin1");

/** Copy of the two lock files in a temp root, as a Windows checkout would have them. */
function root(transform: (b: Buffer) => Buffer) {
  const dir = mkdtempSync(path.join(tmpdir(), "x31-"));
  cpSync("scripts/x1-release", path.join(dir, "scripts/x1-release"), { recursive: true });
  writeFileSync(path.join(dir, lockPath), transform(raw));
  writeFileSync(path.join(dir, "bun.lock"), transform(readFileSync("bun.lock")));
  return dir;
}

describe("historical lock check (postinstall)", () => {
  it("expected digest is unchanged and matches the LF file", () => {
    expect(HISTORICAL_LOCK_SHA256).toBe(
      "d4f0f57fc44f3fca839adaacabd2bf4e630512d0b8a6d6ac87492d4c34799a31",
    );
    expect(lockDigest(raw)).toBe(HISTORICAL_LOCK_SHA256);
  });
  it("passes on an LF checkout and on a CRLF checkout (Windows autocrlf)", () => {
    expect(() => validateLock(root((b) => b))).not.toThrow();
    expect(() => validateLock(root(crlf))).not.toThrow();
  });
  it("still rejects any real change to the historical lock", () => {
    const edited = (b: Buffer) => Buffer.from(b.toString("utf8").replace('"esbuild"', '"esbuilt"'));
    expect(() => validateLock(root(edited))).toThrow(/historical lock altered/);
    expect(() => validateLock(root((b) => Buffer.concat([b, Buffer.from("\n")])))).toThrow(
      /historical lock altered/,
    );
  });
});
