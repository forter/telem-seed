// Canonical, strict conversion of recorded IO into plain JSON for mutation snapshots (see fake-registry.ts).
// Canonical: the same meaning gives the same output, so snapshots of unchanged code compare equal.
// Strict: a type with no defined form throws instead of being guessed (JSON.stringify turns every Error,
// Map and Set into {}, so any two of them would compare equal).
// Accepted collisions: a bigint and a non-finite number share their string's form (10n and '10', NaN and 'NaN').
// Recorded IO in this app never mixes them in one field.

export function jsonable(value: unknown, path = '$'): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (typeof value === 'bigint') return value.toString();
  if (value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Uint8Array) return { base64: Buffer.from(value).toString('base64') };
  if (value instanceof Error) {
    // Type and message only: the stack is process-specific text.
    const code = (value as Error & { code?: unknown }).code;
    return code === undefined ? { error: value.name, message: value.message } : { error: value.name, message: value.message, code: jsonable(code, `${path}.code`) };
  }
  if (Array.isArray(value)) return value.map((v, i) => jsonable(v, `${path}[${i}]`)); // order is meaningful
  if (value instanceof Set) return sortByJson([...value].map((v, i) => jsonable(v, `${path}{${i}}`)));
  if (value instanceof Map) {
    return sortByJson([...value].map(([k, v], i) => [jsonable(k, `${path}<key ${i}>`), jsonable(v, `${path}<${String(k)}>`)]));
  }
  const proto = Object.getPrototypeOf(value);
  if (typeof value === 'object' && (proto === Object.prototype || proto === null)) {
    const o = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(o)
        .filter((k) => o[k] !== undefined) // as JSON drops it
        .sort()
        .map((k) => [k, jsonable(o[k], `${path}.${k}`)]),
    );
  }
  throw new Error(
    `[jsonable] No canonical form for ${typeof value === 'object' ? (proto?.constructor?.name ?? 'object') : typeof value} at ${path}. ` +
      'Fix: have the fake convert it to plain data in its mutationSnapshot, or add a form for the type here.',
  );
}

function sortByJson(items: unknown[]): unknown[] {
  return items
    .map((v) => [JSON.stringify(v), v] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, v]) => v);
}
