/** Typed, serialisable error shapes for the domain. Node code only. */
export type ErrorCode =
  | 'INVALID_PROJECT'
  | 'UNSUPPORTED_SCHEMA_VERSION'
  | 'MIGRATION_FAILED'
  | 'NOT_FOUND'
  | 'STORAGE_UNAVAILABLE'
  | 'STORAGE_QUOTA_EXCEEDED'
  | 'STORAGE_FAILURE'
  | 'CONFLICT'
  /* --- Stage 5: recovery and transport --------------------------------- */
  /** Stored data is structurally intact enough to read but fails its own hash. */
  | 'CORRUPT_DATA'
  /** A `.mfproj` package is malformed, or omits/reorders a file the manifest lists. */
  | 'PACKAGE_INVALID'
  /** The package's `formatVersion` is newer than this build reads. */
  | 'UNSUPPORTED_PACKAGE_VERSION'
  /** A file in the package does not match its recorded SHA-256. */
  | 'CHECKSUM_MISMATCH'
  /** A document references an asset that is not in its package or library. */
  | 'MISSING_ASSET'
  /** The asset's real format is unsupported by this browser. */
  | 'UNSUPPORTED_ASSET'
  /** A video codec is not decodable here (OQ-4 b scope). */
  | 'UNSUPPORTED_CODEC'
  /** An import was cancelled by the user; the library is unchanged. */
  | 'IMPORT_CANCELLED';

export interface DomainIssue {
  readonly path: string;
  readonly message: string;
}

export interface DomainError {
  readonly code: ErrorCode;
  readonly message: string;
  readonly issues?: readonly DomainIssue[];
  readonly cause?: unknown;
}

export const domainError = (
  code: ErrorCode,
  message: string,
  extra?: { issues?: readonly DomainIssue[]; cause?: unknown },
): DomainError => ({ code, message, ...extra });

/** Human-readable single line for an error, used by the UI status layer. */
export function describeError(error: DomainError): string {
  if (error.issues && error.issues.length > 0) {
    const first = error.issues[0]!;
    const suffix = error.issues.length > 1 ? ` (+${String(error.issues.length - 1)} more)` : '';
    return `${error.message} — ${first.path}: ${first.message}${suffix}`;
  }
  return error.message;
}
