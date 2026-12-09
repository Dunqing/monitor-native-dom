// Preloaded, after realworld-cpu-prof-exit.cjs, into every process of a Jest suite's
// --own-cost run, in place of --cpu-prof. A Jest worker evaluates the app's modules
// again for each test file, in a new context, so its profile's call tree grows by 1-2 MB
// per file; Node's --cpu-prof, and a single inspector Profiler.stop at exit, lose a
// worker's profile once it passes about 100 MB (Mattermost's workers wrote none). This
// profiles Jest's processes through the inspector instead and writes a chunk every
// NATIVE_DOM_CPU_PROF_ROTATE_MS (20 s by default): stop, write, start again. The last
// chunk is written from the 'exit' event, which realworld-cpu-prof-exit.cjs's SIGTERM
// handler also reaches; an in-thread inspector session answers synchronously there.
//
// Chunks go to NATIVE_DOM_CPU_PROF_DIR as CPU.<process start>.<chunk>.<pid>.0.001.cpuprofile,
// --cpu-prof's naming with the pid fourth, which realworld-own-cost.ts reads.
const directory = process.env.NATIVE_DOM_CPU_PROF_DIR;
const argv = process.argv.join(" ");
// jest-worker's children, and Jest's main process, which runs the files itself in band.
const isWorker = /jest-worker[\\/].*processChild/.test(argv);
const isJest = isWorker || /[\\/]jest(-cli)?[\\/]bin[\\/]jest(\.js)?\b/.test(argv);
if (directory && isJest) {
  const inspector = require("node:inspector");
  const fs = require("node:fs");
  const path = require("node:path");
  const started = Date.now();
  // Marks the worker, so every chunk of it counts and a worker that wrote none fails
  // the run (realworld-own-cost.ts).
  if (isWorker) {
    fs.writeFileSync(path.join(directory, `${process.pid}.jest-worker`), "");
  }
  const session = new inspector.Session();
  session.connect();
  session.post("Profiler.enable");
  session.post("Profiler.setSamplingInterval", {
    interval: Number(process.env.NATIVE_DOM_CPU_PROF_INTERVAL_US || 1000)
  });
  session.post("Profiler.start");
  let chunk = 0;
  let stopped = false;
  const flush = (restart) => {
    if (stopped) {
      return;
    }
    stopped = !restart;
    session.post("Profiler.stop", (error, result) => {
      const name = path.join(
        directory,
        `CPU.${started}.${String(chunk++).padStart(4, "0")}.${process.pid}.0.001.cpuprofile`
      );
      try {
        if (error || !result) {
          throw error ?? new Error("Profiler.stop returned no profile");
        }
        // Written under another name and renamed, so a reader never sees half a chunk.
        fs.writeFileSync(`${name}.tmp`, JSON.stringify(result.profile));
        fs.renameSync(`${name}.tmp`, name);
      } catch (failure) {
        // A .cpuprofile that can't be parsed fails the run, as a lost chunk should.
        fs.writeFileSync(name, String(failure?.stack ?? failure));
      }
    });
    if (restart) {
      session.post("Profiler.start");
    }
  };
  setInterval(
    () => flush(true),
    Number(process.env.NATIVE_DOM_CPU_PROF_ROTATE_MS || 20_000)
  ).unref();
  process.on("exit", () => flush(false));
}
