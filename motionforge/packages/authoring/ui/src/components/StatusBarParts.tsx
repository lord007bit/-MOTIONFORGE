import type { ReactNode } from 'react';

export type Tone = 'neutral' | 'ok' | 'warn' | 'error' | 'busy';

export interface StatusItemProps {
  readonly label: string;
  readonly value: ReactNode;
  readonly tone?: Tone;
}

export function StatusItem({ label, value, tone = 'neutral' }: StatusItemProps) {
  return (
    <div className="mf-status-item">
      <span className="mf-status-dot" data-tone={tone} aria-hidden="true" />
      <span className="mf-status-label">{label}</span>
      <span className="mf-status-value">{value}</span>
    </div>
  );
}

export function Badge({ children }: { readonly children: ReactNode }) {
  return <span className="mf-badge">{children}</span>;
}

export interface EmptyStateProps {
  readonly title: string;
  readonly children?: ReactNode;
  readonly action?: ReactNode;
}

export function EmptyState({ title, children, action }: EmptyStateProps) {
  return (
    <div className="mf-empty">
      <h3 className="mf-empty-title">{title}</h3>
      {children && <p className="mf-empty-body">{children}</p>}
      {action}
    </div>
  );
}

export function Toolbar({ children, label }: { readonly children: ReactNode; readonly label: string }) {
  return <div className="mf-toolbar" role="toolbar" aria-label={label}>{children}</div>;
}

export function ToolbarSeparator() {
  return <span className="mf-toolbar-sep" role="separator" aria-orientation="vertical" />;
}
