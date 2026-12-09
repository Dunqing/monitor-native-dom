// --shard=i/n for the real-world and browser-mode runners, kept free of side effects
// so both can import it.

export interface Shard {
  index: number;
  count: number;
}

/** "i/n", 1 <= i <= n, as Vitest's and Jest's --shard take it. */
export function parseShard(value: string): Shard {
  const match = /^(\d+)\/(\d+)$/.exec(value);
  const index = Number(match?.[1]);
  const count = Number(match?.[2]);
  if (!match || index < 1 || count < 1 || index > count) {
    throw new Error("--shard expects i/n with 1 <= i <= n, as in --shard=2/4");
  }
  return { index, count };
}

/**
 * The runner's --shard argument for this run. A Jest run split into `sub` consecutive
 * --jest-shards parts inside shard i of n runs parts (i - 1) * k + j of n * k, so the
 * parts of all n shards still cover every file once.
 */
export function shardArgument(shard: Shard | undefined, sub?: Shard): string | undefined {
  if (!shard) {
    return sub && sub.count > 1 ? `--shard=${sub.index}/${sub.count}` : undefined;
  }
  if (!sub || sub.count <= 1) {
    return `--shard=${shard.index}/${shard.count}`;
  }
  return `--shard=${(shard.index - 1) * sub.count + sub.index}/${shard.count * sub.count}`;
}
