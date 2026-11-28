// Preloaded into every process of an --own-cost run. Vitest's forks pool stops
// its workers with SIGTERM, whose default action exits without writing the
// --cpu-prof profile; exiting normally writes it.
process.on("SIGTERM", () => process.exit(0));
