import type { ReactNode } from 'react';

export interface PanelProps {
  readonly title?: string;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
  readonly flush?: boolean;
  readonly labelledBy?: string;
  readonly className?: string;
}

export function Panel({ title, actions, children, flush = false, labelledBy, className }: PanelProps) {
  return (
    <section className={['mf-panel', className].filter(Boolean).join(' ')} aria-labelledby={labelledBy}>
      {(title || actions) && (
        <header className="mf-panel-header">
          {title ? <h2 className="mf-panel-title" id={labelledBy}>{title}</h2> : <span />}
          {actions}
        </header>
      )}
      <div className="mf-panel-body" data-flush={flush}>
        {children}
      </div>
    </section>
  );
}
