// The overrides belong to test runners. Keep the harness and its setup steps untouched.
export function parseEnv(value: string): [string, string] {
  const separator = value.indexOf("=");
  if (separator <= 0) throw new Error("--env expects KEY=VALUE");
  return [value.slice(0, separator), value.slice(separator + 1)];
}

// Record the thread settings inherited by Vitest, including shell overrides.
// Other --env values may contain secrets.
export function threadEnv(
  overrides: Record<string, string>,
  inherited: NodeJS.ProcessEnv = process.env
) {
  const rayon = overrides.RAYON_NUM_THREADS ?? inherited.RAYON_NUM_THREADS;
  const tokio = overrides.TOKIO_WORKER_THREADS ?? inherited.TOKIO_WORKER_THREADS;
  if (rayon === undefined && tokio === undefined) return undefined;
  return { RAYON_NUM_THREADS: rayon, TOKIO_WORKER_THREADS: tokio };
}
