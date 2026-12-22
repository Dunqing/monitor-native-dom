// Combines the result folders of a split suite's parts (benchmark.ts --shard=i/n, one job each)
// into one result folder, as if one job had measured the whole suite:
//
//   tsx src/benchmark-merge.ts <out> <part folder> <part folder> ...
//
// Each side's report of each round is merged across the parts (realworld-merge.ts): test counts
// and wall times summed, peak memory the largest part's. Every side of a part ran on that part's
// machine, so the summed times still compare the sides like for like. The plan must be the same
// in every part, except for its environment: GitHub runners differ in CPU model, so parts can
// land on different machines. Such a merge records each part's environment, and its own
// environment combines them, so its raw times compare only with runs on the same machines. A report some part lacks is left out, so the summary marks that side missing.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { BenchmarkPlan } from "./benchmark.js";
import { mergeReports } from "./realworld-merge.js";

const planFile = /^suite-(.+)-plan\.json$/;

export function mergeParts(out: string, parts: string[]) {
  if (parts.length === 0) throw new Error("benchmark-merge: no part folders");
  const files = parts.map(
    (dir) => new Set(readdirSync(dir).filter((file) => file.endsWith(".json")))
  );
  const plans = files.map((set) => [...set].filter((file) => planFile.test(file)));
  if (plans.some((names) => names.length !== 1) || new Set(plans.flat()).size !== 1) {
    throw new Error("benchmark-merge: each part needs the plan of the same one suite");
  }
  const [plan] = plans[0]!;
  const prefix = plan!.replace(/plan\.json$/, "");
  const read = <T>(dir: string, file: string) =>
    JSON.parse(readFileSync(join(dir, file), "utf8")) as T;
  const partPlans = parts.map((dir) => read<BenchmarkPlan>(dir, plan!));
  const count = partPlans[0]!.shard?.count;
  const indexes = partPlans.map((part) => part.shard?.index).sort((a, b) => (a ?? 0) - (b ?? 0));
  if (
    !count ||
    partPlans.some((part) => part.shard?.count !== count) ||
    indexes.join() !== Array.from({ length: count }, (_, i) => i + 1).join()
  ) {
    throw new Error(
      `benchmark-merge: expected parts 1..${count ?? "?"} once each, got ${indexes.join(", ")}`
    );
  }
  const strip = ({
    shard: _shard,
    environment: _environment,
    machine: _machine,
    // Runner images differ in their Node patch release; the environment hash records it.
    nodeVersion: _nodeVersion,
    ...rest
  }: BenchmarkPlan) => JSON.stringify(rest);
  if (new Set(partPlans.map(strip)).size !== 1) {
    throw new Error("benchmark-merge: the parts ran different plans");
  }
  mkdirSync(out, { recursive: true });
  const { shard: _shard, ...merged } = partPlans[0]!;
  const byIndex = [...partPlans].sort((a, b) => a.shard!.index - b.shard!.index);
  const environments = byIndex.map((part) => part.environment ?? "");
  const mixed = new Set(environments).size > 1;
  writeFileSync(
    join(out, plan!),
    JSON.stringify({
      ...merged,
      shards: count,
      ...(mixed
        ? {
            environment: createHash("sha256")
              .update(JSON.stringify([...new Set(environments)].sort()))
              .digest("hex"),
            partEnvironments: environments,
            machine: undefined,
            ...(new Set(byIndex.map((part) => part.nodeVersion)).size > 1
              ? {
                  nodeVersion: undefined,
                  partNodeVersions: byIndex.map((part) => part.nodeVersion ?? "")
                }
              : {}),
            ...(byIndex.every((part) => part.machine)
              ? { partMachines: byIndex.map((part) => part.machine!) }
              : {})
          }
        : {})
    })
  );

  const reports = new Set(
    files.flatMap((set) => [...set]).filter((file) => file !== plan && file.startsWith(prefix))
  );
  const left: string[] = [];
  for (const file of [...reports].sort()) {
    if (!files.every((set) => set.has(file))) {
      left.push(file);
      continue;
    }
    const report = mergeReports(parts.map((dir) => read(dir, file)));
    writeFileSync(join(out, file), JSON.stringify(report));
  }
  return {
    suite: planFile.exec(plan!)![1]!,
    parts: count,
    mixedEnvironments: mixed,
    merged: reports.size - left.length,
    left
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [out, ...parts] = process.argv.slice(2).filter((arg) => arg !== "--");
  if (!out || parts.length === 0) {
    throw new Error("usage: benchmark-merge <out> <part folder> ...");
  }
  const missing = parts.filter((dir) => !existsSync(dir));
  if (missing.length) throw new Error(`benchmark-merge: no folder ${missing.join(", ")}`);
  const result = mergeParts(
    resolve(out),
    parts.map((dir) => resolve(dir))
  );
  console.log(
    `${result.suite}: merged ${result.merged} reports from ${result.parts} parts` +
      (result.mixedEnvironments ? "; the parts ran on different kinds of machine" : "") +
      (result.left.length ? `; left out (missing in some part): ${result.left.join(", ")}` : "")
  );
}
