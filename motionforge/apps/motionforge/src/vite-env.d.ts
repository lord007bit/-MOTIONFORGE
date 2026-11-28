/// <reference types="vite/client" />

/**
 * CSS Modules are typed as a read-only map of class names. A class that does
 * not exist returns `undefined` at runtime, so the map is `string | undefined`
 * rather than `string` — noUncheckedIndexedAccess then forces the caller to
 * acknowledge it, which is how typos surface at build time.
 */
declare module '*.module.css' {
  const classes: Readonly<Record<string, string>>;
  export default classes;
}

declare module '*.css';
