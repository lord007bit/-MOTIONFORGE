import { Component, type ErrorInfo, type ReactNode } from 'react';

export interface ErrorBoundaryProps {
  readonly children: ReactNode;
  readonly fallbackTitle?: string;
  readonly onError?: (error: Error, info: ErrorInfo) => void;
}

interface State {
  readonly error: Error | null;
}

/**
 * Region-level error boundary. The brief requires that a failure in one region
 * does not blank the application, so this is mounted around the shell and
 * around each dock rather than only at the root.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    this.props.onError?.(error, info);
    // One structured logger call, not scattered console.log statements.
    console.error('[motionforge] region error', { message: error.message, stack: info.componentStack });
  }

  private readonly reset = (): void => { this.setState({ error: null }); };

  override render(): ReactNode {
    if (this.state.error) {
      return (
        <div role="alert" style={{ padding: 'var(--mf-space-4)', color: 'var(--mf-text-secondary)' }}>
          <h3 style={{ margin: '0 0 var(--mf-space-2)', fontSize: 'var(--mf-font-size-lg)', color: 'var(--mf-text-primary)' }}>
            {this.props.fallbackTitle ?? 'This panel stopped responding'}
          </h3>
          <p style={{ margin: '0 0 var(--mf-space-3)', fontSize: 'var(--mf-font-size-sm)' }}>
            {this.state.error.message}
          </p>
          <button type="button" className="mf-button" data-variant="default" onClick={this.reset}>
            Retry panel
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
