// Preloaded into every process of an --own-cost run. Vitest's forks pool stops
// its workers with SIGTERM, whose default action exits without writing the
// --cpu-prof profile; exiting normally writes it.
process.on("SIGTERM", () => process.exit(0));

// jest-worker recycles a worker (workerIdleMemoryLimit) with SIGTERM and sends
// SIGKILL 500 ms later, before a worker that ran for a minute has written its
// profile, so most of those profiles were lost. In the pool's process, a
// SIGKILL that follows a SIGTERM waits 30 s instead; the worker exits on the
// SIGTERM above once its profile is written.
const { ChildProcess } = require("node:child_process");
const kill = ChildProcess.prototype.kill;
const terminated = new WeakSet();
ChildProcess.prototype.kill = function (signal) {
  // kill() with no signal sends SIGTERM, as Vitest 5.0 stops its forks.
  if (signal === undefined || signal === "SIGTERM") {
    terminated.add(this);
  } else if (signal === "SIGKILL" && terminated.has(this)) {
    setTimeout(() => {
      if (this.exitCode === null && this.signalCode === null) {
        kill.call(this, "SIGKILL");
      }
    }, 30_000).unref();
    return true;
  }
  return kill.apply(this, arguments);
};

// Vitest's watchdog process SIGKILLs every worker still running once the main
// process exits, with process.kill, so a worker that got the pool's SIGTERM
// and is still writing a large profile was killed mid-write (profiles cut at
// 10-18 MiB). There, a SIGKILL waits up to 30 s for the worker to exit first.
// process.title is checked per call: the watchdog sets it after this preload.
const processKill = process.kill;
process.kill = function (pid, signal) {
  if (signal === "SIGKILL" && process.title === "vitest-watchdog") {
    const sleeper = new Int32Array(new SharedArrayBuffer(4));
    for (let waited = 0; waited < 30_000; waited += 100) {
      try {
        processKill.call(process, pid, 0);
      } catch {
        return true;
      }
      Atomics.wait(sleeper, 0, 0, 100);
    }
  }
  return processKill.apply(process, arguments);
};

// Marks Vitest's worker processes by pid next to their profiles, once the
// pool sends one its first message: a profile's frames do not reliably show
// which process wrote it, because a short worker's samples can miss every
// runner frame. A spare worker the pool stops before it gets any work can die
// without a profile, which costs nothing, so it is not marked.
if (/vitest[\\/]dist[\\/]workers[\\/]/.test(process.argv[1] ?? "")) {
  const flags = `${process.env.NODE_OPTIONS ?? ""} ${process.execArgv.join(" ")}`;
  const directory = /--cpu-prof-dir=(\S+)/.exec(flags)?.[1];
  // After its last file, Vitest's worker removes its message listeners, which
  // unreferences the IPC channel, so it starts exiting on its own just as the
  // pool sends it SIGTERM. A SIGTERM that arrives while Node writes the profile
  // at exit, after the signal handlers are gone, kills the worker mid-write:
  // its profile was missing or cut off. A disconnect listener keeps the
  // channel referenced, so the worker waits for the SIGTERM and exits through
  // the handler above.
  process.on("disconnect", () => {});
  if (directory) {
    process.once("message", () => {
      require("node:fs").writeFileSync(
        require("node:path").join(directory, `${process.pid}.vitest-worker`),
        ""
      );
    });
  }
}
