// Vitest reporter for the real-world harness. Vitest 5 prints its Duration
// phases as percentages, so this prints the absolute per-phase sums behind
// them, using the same file fields and the same split of transform waits.
// On Vitest 4, which has no fetch-duration fields, `transformMs` is omitted.

interface PhaseFile {
  setupDuration?: number;
  collectDuration?: number;
  setupFetchDuration?: number;
  collectFetchDuration?: number;
  environmentLoad?: number;
  result?: { duration?: number };
}

interface PhaseTestModule {
  task: PhaseFile;
}

export default class RealworldPhaseReporter {
  onTestRunEnd(testModules: readonly PhaseTestModule[]): void {
    let transformMs = 0;
    let setupMs = 0;
    let importMs = 0;
    let testsMs = 0;
    let environmentMs = 0;
    let completeEnvironment = true;
    let hasFetchDurations = false;

    for (const { task: file } of testModules) {
      if (file.setupFetchDuration !== undefined || file.collectFetchDuration !== undefined) {
        hasFetchDurations = true;
      }
      const setupFetch = file.setupFetchDuration ?? 0;
      const collectFetch = file.collectFetchDuration ?? 0;
      transformMs += setupFetch + collectFetch;
      setupMs += Math.max((file.setupDuration ?? 0) - setupFetch, 0);
      importMs += Math.max((file.collectDuration ?? 0) - collectFetch, 0);
      testsMs += file.result?.duration ?? 0;
      if (file.environmentLoad == null || !Number.isFinite(file.environmentLoad))
        completeEnvironment = false;
      else environmentMs += file.environmentLoad;
    }

    const phases = {
      files: testModules.length,
      ...(hasFetchDurations ? { transformMs } : {}),
      setupMs,
      importMs,
      testsMs,
      ...(completeEnvironment ? { environmentMs } : {})
    };
    process.stdout.write(`\n[native-dom:vitest-phases] ${JSON.stringify(phases)}\n`);
  }
}
