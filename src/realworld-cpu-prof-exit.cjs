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
  if (signal === "SIGTERM") {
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
