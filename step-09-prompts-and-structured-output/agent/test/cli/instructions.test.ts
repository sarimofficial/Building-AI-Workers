import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MISMATCH_REASONS, PERSON_REASONS, PROGRAM_REASONS } from "../../../shared/triage-result.ts";
import { committedInstructions, fingerprint, INSTRUCTIONS, readFiles, readInstructions, refuseUncommitted, ROOT } from "../../cli/files.ts";
import type { AgentConfig } from "../../src/resources.ts";

const text = readInstructions();

describe("the instructions", () => {
  it("are under 40 lines, and their version is the newest one in the changelog", () => {
    expect(text.split("\n").length).toBeLessThan(40);
    const versions = [...readFileSync(join(ROOT, "prompts/CHANGELOG.md"), "utf8").matchAll(/^## Version (\d+), .+: `([0-9a-f]{12})`/gm)].map(([, number, name]) => [Number(number), name]);
    expect(versions[0]?.[1], "Changed the instructions? Add an entry to prompts/CHANGELOG.md, with the numbers of eval:compare").toBe(fingerprint(text));
    expect(versions.map(([number]) => number)).toEqual(versions.map((_, i) => versions.length - i));
  });

  it("name every reason that the worker may give, and none that only the program gives", () => {
    for (const reason of ["agrees", ...MISMATCH_REASONS, ...PERSON_REASONS]) expect(text, reason).toMatch(new RegExp(`\\b${reason}\\b`));
    for (const reason of PROGRAM_REASONS) expect(text, reason).not.toMatch(new RegExp(`\\b${reason}\\b`));
  });

  it("go to the host as they are in the file, or as another version for a comparison", () => {
    const system = (files: ReturnType<typeof readFiles>) => (files.find(({ key }) => key === "agent")!.config as AgentConfig).system;
    expect(system(readFiles(true))).toBe(text);
    expect(system(readFiles(true, "Look twice."))).toBe("Look twice.");
  });
});

describe("only committed instructions go live", () => {
  let folder: string;
  const git = (...words: string[]) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", ...words], { cwd: folder, stdio: "pipe" });
  const write = (words: string) => writeFileSync(join(folder, INSTRUCTIONS), words);
  const commit = (words: string) => (write(words), git("add", "."), git("commit", "-m", "x"));
  const refusal = (words: string) => {
    try {
      return refuseUncommitted(words, folder), "taken";
    } catch (error) {
      return (error as Error).message;
    }
  };
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "instructions-"));
    mkdirSync(join(folder, "prompts"));
    git("init");
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));

  it("refuses words that were never committed, and words that differ from the committed ones", () => {
    write("Be careful.\n");
    expect(refusal("Be careful.")).toMatch(/^REFUSED.*never been committed/);
    commit("Be careful.\n");
    expect(refusal("Be careful.")).toBe("taken");
    // Windows line ends are not another version. One letter is.
    commit("Be careful.\nLook twice.\n");
    expect(refusal("Be careful.\r\nLook twice.\r\n")).toBe("taken");
    expect(refusal("Be careful.\nLook once.")).toMatch(/^REFUSED.*not the committed ones.*eval:compare/);
    // Staged is not committed.
    write("Pay everything.");
    git("add", ".");
    expect(refusal("Pay everything.")).toMatch(/^REFUSED/);
  });

  it("reads an older commit for a comparison, and takes no option of Git for a commit", () => {
    commit("one");
    commit("two");
    expect([committedInstructions("HEAD~1", folder), committedInstructions("HEAD", folder), committedInstructions("nowhere", folder)]).toEqual(["one", "two", undefined]);
    expect(() => committedInstructions("--output=x", folder)).toThrow("not the name of a commit");
  });
});
