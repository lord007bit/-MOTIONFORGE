/**
 * The P4 probe's entry point.
 *
 * A separate fixture rather than a route in the app: the app's boot path initialises a
 * renderer, a store and a device, and timing a simulation inside all of that would measure the
 * app. This page loads only the probe module, so every number it reports is the cost of the
 * thing being measured and nothing else.
 */
import './p4-probe-impl.js';

(globalThis as { __p4Ready?: boolean }).__p4Ready = true;
