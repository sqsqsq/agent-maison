let held: Map<string, unknown> | undefined;

/** Run one synchronous, read-only derivation whose several consumers share each expensive read. Nothing outlives it. */
export function withSharedReads<T>(derive: () => T): T {
  if (held) return derive();
  held = new Map();
  try { return derive(); } finally { held = undefined; }
}

export function sharedRead<T>(kind: string, key: readonly unknown[], read: () => T): T {
  if (!held) return read();
  const name = JSON.stringify([kind, ...key]);
  if (!held.has(name)) held.set(name, read());
  return held.get(name) as T;
}
