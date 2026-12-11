import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseArguments } from "./realworld-options.js";

describe("parseArguments", () => {
  it("collects repeated --runner-arg values, = signs included", () => {
    expect(
      parseArguments(["--runner-arg=--maxWorkers=2", "--runner-arg=--logHeapUsage"]).runnerArgs
    ).toEqual(["--maxWorkers=2", "--logHeapUsage"]);
    expect(parseArguments([]).runnerArgs).toEqual([]);
    expect(() => parseArguments(["--runner-arg="])).toThrow(/--runner-arg expects/);
  });

  it("keeps bare --json on stdout and writes --json=<path> to a file", () => {
    expect(parseArguments(["--json"])).toMatchObject({ json: true, jsonFile: undefined });
    const parsed = parseArguments(["--json=/tmp/report.json"]);
    expect(parsed).toMatchObject({ json: true, jsonFile: resolve("/tmp/report.json") });
    expect(() => parseArguments(["--json="])).toThrow(/--json= expects/);
  });

  it("turns --pool into a Vitest runner argument and rejects unknown pools", () => {
    expect(parseArguments(["--pool=vmThreads"]).runnerArgs).toEqual(["--pool=vmThreads"]);
    expect(() => parseArguments(["--pool=vm"])).toThrow(/--pool expects/);
  });
});
