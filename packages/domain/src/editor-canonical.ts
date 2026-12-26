import { createHash } from 'node:crypto';

/** JSON data only: reject undefined/non-finite values instead of silently dropping identity. */
export function canonicalEditorJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalEditorJson).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalEditorJson(v)}`)
      .join(',')}}`;
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  )
    return JSON.stringify(value);
  throw new Error('Canonical JSON requires finite JSON data');
}
export const editorSha256 = (value: unknown) =>
  createHash('sha256').update(canonicalEditorJson(value)).digest('hex');

/** Request-local memo for producer-owned immutable objects, never mutable heads/eligibility.
 * The canonical bytes and digest are computed together, once per object. */
const immutableTokens = new WeakMap<object, object>();
const frozenJson = new WeakSet();
function freezeJson(value: object) {
  if (frozenJson.has(value)) return;
  frozenJson.add(value);
  for (const child of Object.values(value) as unknown[])
    if (child !== null && typeof child === 'object') freezeJson(child);
  Object.freeze(value);
}
export function trustedImmutableEditorIdentity(
  token: object | undefined,
  canonical: string,
  digest: string,
  value?: object,
) {
  return (
    !!token &&
    immutableTokens.has(token) &&
    (value === undefined || immutableTokens.get(token) === value) &&
    'canonical' in token &&
    token.canonical === canonical &&
    'digest' in token &&
    token.digest === digest
  );
}
export class ImmutableEditorIdentity {
  private readonly entries = new WeakMap<
    object,
    { canonical: string; bytes: Uint8Array; digest: string }
  >();
  public readonly stats = { canonicalizations: 0, hashes: 0, hits: 0 };
  public identity(value: object) {
    const old = this.entries.get(value);
    if (old) {
      this.stats.hits++;
      return old;
    }
    const canonical = canonicalEditorJson(value),
      bytes = new TextEncoder().encode(canonical),
      digest = createHash('sha256').update(bytes).digest('hex');
    this.stats.canonicalizations++;
    this.stats.hashes++;
    freezeJson(value);
    const entry = Object.freeze({ canonical, bytes, digest });
    immutableTokens.set(entry, value);
    this.entries.set(value, entry);
    return entry;
  }
}
export function normalizedRational(v: { num: number; den: number }) {
  let a = BigInt(v.num),
    b = BigInt(v.den);
  while (b) [a, b] = [b, a % b];
  return { num: Number(BigInt(v.num) / a), den: Number(BigInt(v.den) / a) };
}
