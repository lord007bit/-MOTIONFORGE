import { useSyncExternalStore } from 'react';
import type { ProjectWriteGuard } from '../../platform/project-write-guard.js';
export function ProjectConflictNotice({ guard, projectId }: { guard: ProjectWriteGuard; projectId: string | null }) {
  const message = useSyncExternalStore(guard.subscribe, () => projectId ? guard.conflictFor(projectId) : null);
  if (!message) return null;
  return <div role="alert" data-testid="project-conflict-warning" style={{ position: 'fixed', zIndex: 100, top: 52, left: '50%', transform: 'translateX(-50%)', maxWidth: 560, padding: 12, background: 'var(--mf-surface-2)', color: 'var(--mf-text-primary)', border: '2px solid var(--mf-border-strong)', borderRadius: 4 }}>{message}</div>;
}
