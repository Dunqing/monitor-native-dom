import { describe, expect, it } from "vitest";
import { runners, suiteRunner } from "./realworld-runners.js";
import { type Suite } from "./realworld-suites.js";

const suite = (runner?: Suite["runner"]): Suite => ({
  name: "s",
  cwd: "/s",
  commands: {},
  description: "",
  ecosystem: "react",
  tier: "default",
  ...(runner ? { runner } : {})
});

const parts = {
  knownFailures: ["--testNamePattern", "^(?!(?:a)$)"],
  excludedFiles: [{ glob: "x.test.ts", reason: "r" }],
  runnerArgs: ["--bail"],
  shard: ["--shard=1/2"],
  extra: []
};

describe("suiteRunner", () => {
  it("defaults to Vitest", () => {
    expect(suiteRunner(suite())).toBe(runners.vitest);
    expect(suiteRunner(suite("jest"))).toBe(runners.jest);
  });
});

describe("runner args", () => {
  it("adds Vitest's exclusions and the phase reporter", () => {
    const args = runners.vitest.args(suite(), "native-dom", {
      ...parts,
      configured: ["exec", "vitest", "run"]
    });
    expect(args.slice(0, 7)).toEqual([
      "exec",
      "vitest",
      "run",
      "--testNamePattern",
      "^(?!(?:a)$)",
      "--exclude",
      "x.test.ts"
    ]);
    expect(args.slice(7, 9)).toEqual(["--bail", "--shard=1/2"]);
    expect(args.at(-1)).toMatch(/^--reporter=.*realworld-phase-reporter\.ts$/);
  });

  it("puts Jest's ignore patterns last, with node_modules", () => {
    const args = runners.jest.args(suite("jest"), "native-dom", {
      ...parts,
      configured: ["jest"]
    });
    expect(args).toEqual([
      "jest",
      "--testNamePattern",
      "^(?!(?:a)$)",
      "--bail",
      "--shard=1/2",
      "--testPathIgnorePatterns",
      "/node_modules/",
      "--testPathIgnorePatterns",
      "x.test.ts"
    ]);
    expect(
      runners.jest.args(suite("jest"), "jsdom", { ...parts, configured: [], excludedFiles: [] })
    ).not.toContain("--testPathIgnorePatterns");
  });

  it("refuses a Vitest suite whose command doesn't run vitest", () => {
    expect(() =>
      runners.vitest.args(suite(), "jsdom", { ...parts, configured: ["node", "test.js"] })
    ).toThrow(/s's jsdom command doesn't run vitest/);
  });
});
