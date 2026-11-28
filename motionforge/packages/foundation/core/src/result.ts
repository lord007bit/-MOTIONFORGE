/**
 * Result — explicit success/failure without exceptions crossing module
 * boundaries. Domain code returns Result; only the UI layer decides how to
 * present a failure. (architecture-and-design › patterns)
 */
export type Ok<T> = { readonly ok: true; readonly value: T };
export type Err<E> = { readonly ok: false; readonly error: E };
export type Result<T, E> = Ok<T> | Err<E>;

export const ok = <T>(value: T): Ok<T> => ({ ok: true, value });
export const err = <E>(error: E): Err<E> => ({ ok: false, error });

export const isOk = <T, E>(r: Result<T, E>): r is Ok<T> => r.ok;
export const isErr = <T, E>(r: Result<T, E>): r is Err<E> => !r.ok;

/** Map the success channel; failure passes through untouched. */
export function mapResult<T, U, E>(r: Result<T, E>, f: (v: T) => U): Result<U, E> {
  return r.ok ? ok(f(r.value)) : r;
}

/** Unwrap or throw — only for tests and invariant violations at a boundary. */
export function expectOk<T, E>(r: Result<T, E>, context = 'expected Ok'): T {
  if (!r.ok) throw new Error(`${context}: ${JSON.stringify(r.error)}`);
  return r.value;
}

export const assertNever = (x: never, context = 'unreachable'): never => {
  throw new Error(`${context}: ${JSON.stringify(x)}`);
};
