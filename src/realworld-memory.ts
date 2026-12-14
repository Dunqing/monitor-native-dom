// Peak memory of a bench:real run: a sampler process (realworld-pss-sampler.mjs)
// watches the harness's descendants while the run's spawnSync blocks this one.

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Next to this module, so the path holds wherever the harness lives (here or monitor-native-dom).
const sampler = fileURLToPath(new URL("realworld-pss-sampler.mjs", import.meta.url));
export const pssIntervalMs = 500;

export interface PeakMemory {
  /** The largest sum of PSS over the run's process tree, in MB. */
  peakPssMB: number;
  /** The largest PSS of a single process of the run, in MB. */
  peakProcessPssMB: number;
  /** Sum of AnonHugePages at the tree PSS peak. Shared pages can be counted more than once. */
  anonHugePagesAtPeakPssMB?: number;
  pssSamples: number;
}

interface SamplerOutput {
  peakTreePssKB: number;
  peakProcessPssKB: number;
  anonHugePagesAtPeakPssKB?: number;
  samples: number;
  final: boolean;
}

/**
 * Starts sampling the PSS of this process's descendants, other than the
 * sampler. The returned function stops it and returns the peaks, or undefined
 * where /proc has no smaps_rollup (not Linux) or the sampler wrote nothing.
 */
export function startPeakMemorySampler(): () => PeakMemory | undefined {
  if (!existsSync("/proc/self/smaps_rollup")) {
    return () => undefined;
  }
  const directory = mkdtempSync(join(tmpdir(), "native-dom-pss-"));
  const outFile = join(directory, "peak.json");
  const child = spawn(
    process.execPath,
    [sampler, String(process.pid), outFile, String(pssIntervalMs)],
    { stdio: "ignore", env: {} }
  );
  child.unref();
  return () => {
    child.kill("SIGTERM");
    // The run's spawnSync kept this event loop blocked; wait the same way for
    // the sampler's last write.
    const sleeper = new Int32Array(new SharedArrayBuffer(4));
    let output: SamplerOutput | undefined;
    for (let waited = 0; waited < 2000; waited += 10) {
      output = readOutput(outFile);
      if (output?.final) {
        break;
      }
      Atomics.wait(sleeper, 0, 0, 10);
    }
    rmSync(directory, { recursive: true, force: true });
    if (!output || output.samples === 0) {
      return undefined;
    }
    return {
      peakPssMB: toMB(output.peakTreePssKB),
      peakProcessPssMB: toMB(output.peakProcessPssKB),
      anonHugePagesAtPeakPssMB:
        output.anonHugePagesAtPeakPssKB === undefined
          ? undefined
          : toMB(output.anonHugePagesAtPeakPssKB),
      pssSamples: output.samples
    };
  };
}

function readOutput(file: string): SamplerOutput | undefined {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as SamplerOutput;
  } catch {
    return undefined;
  }
}

function toMB(kB: number): number {
  return Math.round(kB / 102.4) / 10;
}

/** The larger peaks of two runs, such as the shards of one profiled run. */
export function maxPeakMemory(
  left: Partial<PeakMemory>,
  right: Partial<PeakMemory>
): Partial<PeakMemory> {
  if (left.peakPssMB === undefined) {
    return right;
  }
  if (right.peakPssMB === undefined) {
    return left;
  }
  return {
    peakPssMB: Math.max(left.peakPssMB, right.peakPssMB),
    anonHugePagesAtPeakPssMB: (left.peakPssMB >= right.peakPssMB ? left : right)
      .anonHugePagesAtPeakPssMB,
    peakProcessPssMB: Math.max(left.peakProcessPssMB ?? 0, right.peakProcessPssMB ?? 0),
    pssSamples: (left.pssSamples ?? 0) + (right.pssSamples ?? 0)
  };
}
