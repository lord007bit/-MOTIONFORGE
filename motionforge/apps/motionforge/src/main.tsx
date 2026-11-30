import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/global.css';
import '@mf/ui/styles.css';
import { App } from './App.js';
import { CoordinationProvider } from './app/coordination/store.js';
import { bootstrap, type BootContext } from './app/bootstrap.js';
import { APP_CONFIG } from './app/config.js';
import { applyTheme, createThemePort, resolveInitialTheme, type ThemeName } from './platform/theme.js';
import { ErrorBoundary } from './app/ErrorBoundary.js';
import { initProfiling } from './platform/profiling.js';

// Opt-in instrumentation (R1.7). A no-op unless `?mfprofile=1` or localStorage `mf.profile=1`.
initProfiling();

type BootState =
  | { readonly phase: 'booting' }
  | { readonly phase: 'ready'; readonly boot: BootContext }
  | { readonly phase: 'failed'; readonly message: string };

function BootScreen({ message }: { readonly message: string }) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        height: '100%',
        flexDirection: 'column',
        gap: 'var(--mf-space-3)',
        color: 'var(--mf-text-tertiary)',
        fontSize: 'var(--mf-font-size-sm)',
        letterSpacing: '0.04em',
      }}
    >
      <span style={{ fontSize: 'var(--mf-font-size-lg)', fontWeight: 700, letterSpacing: '0.2em', color: 'var(--mf-text-secondary)' }}>
        MOTIONFORGE
      </span>
      <span role="status">{message}</span>
    </div>
  );
}

function Root() {
  const [state, setState] = useState<BootState>({ phase: 'booting' });
  const [theme, setThemeState] = useState<ThemeName>(() => resolveInitialTheme(createThemePort(APP_CONFIG.themeStorageKey).read(), APP_CONFIG.defaultTheme));

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useEffect(() => {
    let cancelled = false;
    bootstrap()
      .then((boot) => { if (!cancelled) setState({ phase: 'ready', boot }); })
      .catch((error: unknown) => {
        if (!cancelled) setState({ phase: 'failed', message: error instanceof Error ? error.message : 'Unknown error' });
      });
    return () => { cancelled = true; };
  }, []);

  const setTheme = (next: ThemeName): void => {
    setThemeState(next);
    createThemePort(APP_CONFIG.themeStorageKey).write(next);
  };

  if (state.phase === 'booting') return <BootScreen message="Starting…" />;
  if (state.phase === 'failed') {
    return (
      <div role="alert" style={{ padding: 'var(--mf-space-6)', color: 'var(--mf-text-secondary)' }}>
        <h1 style={{ fontSize: 'var(--mf-font-size-xl)', color: 'var(--mf-text-primary)', marginBottom: 'var(--mf-space-2)' }}>
          MOTIONFORGE could not start
        </h1>
        <p style={{ fontSize: 'var(--mf-font-size-md)' }}>{state.message}</p>
        <p style={{ fontSize: 'var(--mf-font-size-sm)', color: 'var(--mf-text-tertiary)', marginTop: 'var(--mf-space-3)' }}>
          Reload the page to try again. If the problem persists, check that local storage is enabled.
        </p>
      </div>
    );
  }

  return (
    <ErrorBoundary fallbackTitle="MOTIONFORGE encountered an unexpected error">
      {/* The coordination layer wraps the whole editor: selection, playhead and
          navigation are shared by the timeline, the graph editor and the
          viewport, so the provider must sit above all of them. */}
      <CoordinationProvider>
        <App boot={state.boot} theme={theme} onThemeChange={setTheme} />
      </CoordinationProvider>
    </ErrorBoundary>
  );
}

const container = document.getElementById('root');
if (!container) throw new Error('Root container #root is missing from index.html');
createRoot(container).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
