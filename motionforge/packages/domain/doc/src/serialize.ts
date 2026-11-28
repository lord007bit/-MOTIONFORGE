/**
 * Serialization boundary.
 *
 * `serialize` produces the exact bytes we persist; `deserialize` accepts
 * untrusted bytes and never throws. Everything that touches a string lives
 * here so the rest of the domain keeps working with real values only.
 */
import { domainError, type DomainError, type DomainIssue } from '@mf/core';
import { CURRENT_SCHEMA_VERSION } from './schema.js';
import { migrateToCurrent } from './migrate.js';
import { validateProjectDocument, type ValidationResult } from './validate.js';
import type { ProjectDocument } from './schema.js';

/** Stable key order keeps saved files diffable and hashes reproducible. */
const KEY_ORDER: readonly string[] = [
  'kind', 'schemaVersion', 'id', 'createdAt', 'updatedAt', 'name', 'compositions',
];

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const ordered: Record<string, unknown> = {};
    for (const key of KEY_ORDER) {
      if (key in source) ordered[key] = sortKeysDeep(source[key]);
    }
    for (const key of Object.keys(source).sort()) {
      if (!(key in ordered)) ordered[key] = sortKeysDeep(source[key]);
    }
    return ordered;
  }
  return value;
}

export function serializeProject(doc: ProjectDocument): string {
  return JSON.stringify(sortKeysDeep(doc), null, 2);
}

export type DeserializeOutcome =
  | { readonly ok: true; readonly document: ProjectDocument; readonly migrated: readonly string[] }
  | { readonly ok: false; readonly error: DomainError };

export function deserializeProject(text: string): DeserializeOutcome {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (cause) {
    return {
      ok: false,
      error: domainError('INVALID_PROJECT', 'This file is not valid JSON and cannot be opened.', { cause }),
    };
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      error: domainError('INVALID_PROJECT', 'This file does not contain a MotionForge project.'),
    };
  }

  const record = parsed as Record<string, unknown>;

  // A newer document is a clear, explainable refusal — not a migration attempt.
  if (typeof record['schemaVersion'] === 'number' && record['schemaVersion'] > CURRENT_SCHEMA_VERSION) {
    return {
      ok: false,
      error: domainError(
        'UNSUPPORTED_SCHEMA_VERSION',
        `This project uses schema v${String(record['schemaVersion'])}; this build supports up to v${String(CURRENT_SCHEMA_VERSION)}.`,
      ),
    };
  }

  let candidate: Record<string, unknown> = record;
  let migrated: readonly string[] = [];

  if (typeof record['schemaVersion'] === 'number' && record['schemaVersion'] < CURRENT_SCHEMA_VERSION) {
    const outcome = migrateToCurrent(record);
    if (!outcome.ok) return { ok: false, error: outcome.error };
    candidate = outcome.document;
    migrated = outcome.applied;
  }

  const result: ValidationResult = validateProjectDocument(candidate);
  if (!result.ok) {
    return { ok: false, error: toError(result) };
  }
  return { ok: true, document: result.document, migrated };
}

function toError(result: Extract<ValidationResult, { ok: false }>): DomainError {
  const firstThree: readonly DomainIssue[] = result.issues.slice(0, 3);
  const message =
    result.reason === 'unsupported_version'
      ? `Unsupported schema version: ${firstThree.map((i) => i.message).join('; ')}`
      : result.reason === 'wrong_kind'
        ? 'This JSON file is not a MotionForge project.'
        : 'The project data is damaged or incomplete.';
  return domainError('INVALID_PROJECT', message, { issues: result.issues });
}
