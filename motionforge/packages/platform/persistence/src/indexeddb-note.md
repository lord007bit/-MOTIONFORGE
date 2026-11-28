`./indexeddb` is a separate entry point so that unit tests of the domain never
load browser-only code. Importing `@mf/persistence` gives primitives only.
