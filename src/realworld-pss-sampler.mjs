// Samples the proportional set size (PSS) of a process tree for bench:real,
// from outside it: node realworld-pss-sampler.mjs <root pid> <out file> <interval ms>.
//
// Every interval it sums Pss from /proc/<pid>/smaps_rollup over the root's
// descendants, leaving out the root (the harness) and this process. /proc lists
// processes only, not threads (/proc/<pid>/task holds those), and smaps_rollup
// covers a whole address space, so a process's threads are counted once. After
// each sample that raises a peak, and on SIGTERM, it writes
// the totals and the sample count to the out file through a
// rename, so a reader never sees a partial write. It exits when the root does.

import { readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";

const [rootArg, outFile, intervalArg] = process.argv.slice(2);
const root = Number(rootArg);
const intervalMs = Number(intervalArg) || 500;
let peakTreePssKB = 0;
let peakProcessPssKB = 0;
let anonHugePagesAtPeakPssKB;
let samples = 0;

function parentOf(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    // The command name can hold spaces and parentheses; fields resume after the last ")".
    return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
  } catch {
    return undefined;
  }
}

function memoryKB(pid) {
  try {
    const text = readFileSync(`/proc/${pid}/smaps_rollup`, "utf8");
    const pss = /^Pss:\s+(\d+) kB/m.exec(text);
    if (!pss) return undefined;
    const huge = /^AnonHugePages:\s+(\d+) kB/m.exec(text);
    return { pss: Number(pss[1]), huge: huge ? Number(huge[1]) : undefined };
  } catch {
    // The process exited between listing and reading.
    return undefined;
  }
}

function descendants() {
  const children = new Map();
  for (const entry of readdirSync("/proc")) {
    const pid = Number(entry);
    if (!Number.isInteger(pid) || pid === process.pid) {
      continue;
    }
    const parent = parentOf(pid);
    if (parent !== undefined) {
      if (!children.has(parent)) {
        children.set(parent, []);
      }
      children.get(parent).push(pid);
    }
  }
  const found = [];
  const pending = [...(children.get(root) ?? [])];
  while (pending.length > 0) {
    const pid = pending.pop();
    found.push(pid);
    pending.push(...(children.get(pid) ?? []));
  }
  return found;
}

function write(final) {
  const temporary = `${outFile}.tmp`;
  writeFileSync(
    temporary,
    JSON.stringify({
      peakTreePssKB,
      peakProcessPssKB,
      anonHugePagesAtPeakPssKB,
      samples,
      intervalMs,
      final
    })
  );
  renameSync(temporary, outFile);
}

function sample() {
  let tree = 0;
  let largest = 0;
  let huge = 0;
  for (const pid of descendants()) {
    const value = memoryKB(pid);
    if (!value) continue;
    tree += value.pss;
    largest = Math.max(largest, value.pss);
    // Report unknown if any process contributing to the peak lacks this field.
    if (value.huge === undefined) huge = undefined;
    else if (huge !== undefined) huge += value.huge;
  }
  samples++;
  const raised = tree > peakTreePssKB || largest > peakProcessPssKB;
  if (tree > peakTreePssKB) {
    peakTreePssKB = tree;
    anonHugePagesAtPeakPssKB = huge;
  }
  peakProcessPssKB = Math.max(peakProcessPssKB, largest);
  if (raised || samples === 1) {
    write(false);
  }
}

process.on("SIGTERM", () => {
  write(true);
  process.exit(0);
});

const timer = setInterval(() => {
  try {
    process.kill(root, 0);
  } catch {
    write(true);
    process.exit(0);
  }
  sample();
}, intervalMs);
sample();
void timer;
