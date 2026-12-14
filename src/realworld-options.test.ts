import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { threadEnv } from "./realworld-env.js";
import { parseArguments } from "./realworld-options.js";

describe("parseArguments", () => {
  it("keeps repeated runner overrides local and preserves equals signs in values", () => {
    const { env } = parseArguments([
      "--env=RAYON_NUM_THREADS=1",
      "--env=TOKIO_WORKER_THREADS=1",
      "--env=NODE_OPTIONS=--require=./probe.cjs"
    ]);
    expect(env).toEqual({
      RAYON_NUM_THREADS: "1",
      TOKIO_WORKER_THREADS: "1",
      NODE_OPTIONS: "--require=./probe.cjs"
    });
    expect(parseArguments([]).env).toEqual({});
    expect(() => parseArguments(["--env=RAYON_NUM_THREADS"])).toThrow(/KEY=VALUE/);
    expect(() => parseArguments(["--env==1"])).toThrow(/KEY=VALUE/);
  });

  it("reports only thread settings, preferring runner overrides to inherited values", () => {
    const inherited = { RAYON_NUM_THREADS: "4", TOKIO_WORKER_THREADS: "2", TOKEN: "private" };
    expect(threadEnv({ RAYON_NUM_THREADS: "1", OTHER: "private" }, inherited)).toEqual({
      RAYON_NUM_THREADS: "1",
      TOKIO_WORKER_THREADS: "2"
    });
    expect(inherited.RAYON_NUM_THREADS).toBe("4");
    expect(threadEnv({}, {})).toBeUndefined();
  });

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

  it("scopes known failures to --known-failures-for, apart from the run's environments", () => {
    const parsed = parseArguments([
      "--dom=native-dom",
      "--known-failures-for=native-dom,happy-dom,jsdom"
    ]);
    expect(parsed.domEnvironments).toEqual(["native-dom"]);
    expect(parsed.knownFailureDoms).toEqual(["native-dom", "happy-dom", "jsdom"]);
    expect(parseArguments([]).knownFailureDoms).toBeUndefined();
  });
});
