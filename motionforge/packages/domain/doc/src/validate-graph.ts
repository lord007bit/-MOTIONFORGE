/**
 * Structural validation for node graphs, at the document boundary.
 *
 * ## Why this is here *and* in `@mf/graph`
 *
 * Two different questions, deliberately answered in two places:
 *
 * - **This file** answers "is this graph stored data shaped correctly?" — ids are
 *   strings, positions are finite, sizes are in range, connections point at nodes
 *   that exist. It must be answerable by the document layer alone, because a
 *   document is validated on load, before any engine package is involved, and a
 *   saved project must not be able to smuggle a `NaN` into storage.
 *
 * - **`@mf/graph`** answers "does this graph mean anything?" — port types, required
 *   inputs, cycles, unknown node types, parameter schemas. That needs the node
 *   registry, which is engine knowledge the document must not hold.
 *
 * A document may therefore be structurally valid and semantically broken. That is
 * the correct split: it loads, and the editor shows what is wrong.
 */
import type { DomainIssue } from '@mf/core';
import { GRAPH_LIMITS, GRAPH_MODEL_VERSION } from './graph-schema.js';

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

/** A parameter value must be JSON-native so it can round-trip through storage. */
const isParamValue = (v: unknown): boolean => {
  if (typeof v === 'number') return Number.isFinite(v);
  if (typeof v === 'boolean' || typeof v === 'string') return true;
  if (Array.isArray(v)) return v.every((item) => typeof item === 'number' && Number.isFinite(item));
  return false;
};

export function validateGraph(raw: unknown, path: string, issues: DomainIssue[]): void {
  if (!isRecord(raw)) {
    issues.push({ path, message: 'graph must be an object' });
    return;
  }
  if (!isNonEmptyString(raw['id'])) issues.push({ path: `${path}.id`, message: 'required id' });
  if (!isNonEmptyString(raw['name'])) issues.push({ path: `${path}.name`, message: 'required name' });

  const version = raw['version'];
  if (!isFiniteNumber(version) || !Number.isInteger(version) || version < 1) {
    issues.push({ path: `${path}.version`, message: 'version must be a positive integer' });
  } else if (version > GRAPH_MODEL_VERSION) {
    /**
     * A newer graph model is a refusal, not a best-effort load: quietly reading a
     * v2 graph as v1 would drop fields whose absence changes the rendered result.
     */
    issues.push({
      path: `${path}.version`,
      message: `graph model v${String(version)} is newer than this build supports (v${String(GRAPH_MODEL_VERSION)})`,
    });
  }

  const settings = raw['settings'];
  if (!isRecord(settings)) {
    issues.push({ path: `${path}.settings`, message: 'settings object required' });
  } else {
    for (const key of ['width', 'height'] as const) {
      const value = settings[key];
      if (!isFiniteNumber(value) || value < GRAPH_LIMITS.minGraphDimension || value > GRAPH_LIMITS.maxGraphDimension) {
        issues.push({
          path: `${path}.settings.${key}`,
          message: `${key} must be ${String(GRAPH_LIMITS.minGraphDimension)}..${String(GRAPH_LIMITS.maxGraphDimension)}`,
        });
      }
    }
    const liveBudget = settings['maxLiveTargets'];
    if (!isFiniteNumber(liveBudget) || liveBudget < 1 || liveBudget > GRAPH_LIMITS.maxLiveTargets) {
      issues.push({
        path: `${path}.settings.maxLiveTargets`,
        message: `maxLiveTargets must be 1..${String(GRAPH_LIMITS.maxLiveTargets)}`,
      });
    }
    for (const key of ['previewWidth', 'previewHeight'] as const) {
      const value = settings[key];
      if (!isFiniteNumber(value) || value < 1 || value > 1024) {
        issues.push({ path: `${path}.settings.${key}`, message: `${key} must be 1..1024` });
      }
    }
  }

  const nodes = raw['nodes'];
  const nodeIds = new Set<string>();
  if (!Array.isArray(nodes)) {
    issues.push({ path: `${path}.nodes`, message: 'nodes array required' });
    return;
  }
  if (nodes.length > GRAPH_LIMITS.maxNodes) {
    issues.push({ path: `${path}.nodes`, message: `at most ${String(GRAPH_LIMITS.maxNodes)} nodes` });
  }
  nodes.forEach((node, i) => {
    const nodePath = `${path}.nodes[${String(i)}]`;
    if (!isRecord(node)) {
      issues.push({ path: nodePath, message: 'node must be an object' });
      return;
    }
    if (!isNonEmptyString(node['id'])) {
      issues.push({ path: `${nodePath}.id`, message: 'required id' });
    } else if (nodeIds.has(node['id'])) {
      issues.push({ path: `${nodePath}.id`, message: 'duplicate node id' });
    } else {
      nodeIds.add(node['id']);
    }
    if (!isNonEmptyString(node['type'])) issues.push({ path: `${nodePath}.type`, message: 'required type' });
    // Position is editor data but document-stored, so it is range-checked: a `NaN`
    // here would make the node unselectable and therefore undeletable.
    if (!isFiniteNumber(node['x']) || !isFiniteNumber(node['y'])) {
      issues.push({ path: `${nodePath}.x`, message: 'x and y must be finite numbers' });
    }
    const params = node['params'];
    if (params !== undefined) {
      if (!isRecord(params)) {
        issues.push({ path: `${nodePath}.params`, message: 'params must be an object when present' });
      } else {
        for (const [key, value] of Object.entries(params)) {
          if (!isParamValue(value)) {
            issues.push({ path: `${nodePath}.params.${key}`, message: 'parameter must be a number, boolean, string or number array' });
          }
        }
      }
    }
  });

  const connections = raw['connections'];
  const connectionIds = new Set<string>();
  if (!Array.isArray(connections)) {
    issues.push({ path: `${path}.connections`, message: 'connections array required' });
  } else {
    if (connections.length > GRAPH_LIMITS.maxConnections) {
      issues.push({ path: `${path}.connections`, message: `at most ${String(GRAPH_LIMITS.maxConnections)} connections` });
    }
    connections.forEach((connection, i) => {
      const connectionPath = `${path}.connections[${String(i)}]`;
      if (!isRecord(connection)) {
        issues.push({ path: connectionPath, message: 'connection must be an object' });
        return;
      }
      if (!isNonEmptyString(connection['id'])) {
        issues.push({ path: `${connectionPath}.id`, message: 'required id' });
      } else if (connectionIds.has(connection['id'])) {
        issues.push({ path: `${connectionPath}.id`, message: 'duplicate connection id' });
      } else {
        connectionIds.add(connection['id']);
      }
      for (const end of ['from', 'to'] as const) {
        const value = connection[end];
        if (!isRecord(value)) {
          issues.push({ path: `${connectionPath}.${end}`, message: 'endpoint object required' });
          continue;
        }
        if (!isNonEmptyString(value['node'])) {
          issues.push({ path: `${connectionPath}.${end}.node`, message: 'required node id' });
        } else if (!nodeIds.has(value['node'])) {
          /**
           * A connection to a node that does not exist is a **hard** structural
           * error, not a dangling reference to tolerate. Removing a node must
           * remove its connections in the same command; if it did not, the stored
           * graph would accumulate edges to nothing and every later edit would have
           * to defend against them.
           */
          issues.push({ path: `${connectionPath}.${end}.node`, message: `unknown node "${String(value['node'])}"` });
        }
        if (!isNonEmptyString(value['port'])) {
          issues.push({ path: `${connectionPath}.${end}.port`, message: 'required port name' });
        }
      }
      if (isRecord(connection['from']) && isRecord(connection['to'])
        && connection['from']['node'] === connection['to']['node']) {
        /**
         * A self-loop is structurally representable but can never evaluate.
         * Reported here as well as in the cycle check because the message a user
         * needs is "a node cannot feed itself", not "your graph has a cycle".
         */
        issues.push({ path: connectionPath, message: 'a node cannot connect to itself' });
      }
    });
  }

  const output = raw['outputNodeId'];
  if (output !== null && output !== undefined) {
    if (!isNonEmptyString(output)) {
      issues.push({ path: `${path}.outputNodeId`, message: 'outputNodeId must be a node id or null' });
    } else if (!nodeIds.has(output)) {
      issues.push({ path: `${path}.outputNodeId`, message: `unknown node "${output}"` });
    }
  }
}

/** Validate the project-level graph collection and every layer's reference to it. */
export function validateGraphCollection(raw: unknown, path: string, issues: DomainIssue[]): Set<string> {
  const graphIds = new Set<string>();
  if (raw === undefined) return graphIds;
  if (!Array.isArray(raw)) {
    issues.push({ path, message: 'graphs must be an array when present' });
    return graphIds;
  }
  if (raw.length > GRAPH_LIMITS.maxGraphsPerProject) {
    issues.push({ path, message: `at most ${String(GRAPH_LIMITS.maxGraphsPerProject)} graphs` });
  }
  raw.forEach((graph, i) => {
    validateGraph(graph, `${path}[${String(i)}]`, issues);
    if (isRecord(graph) && typeof graph['id'] === 'string') {
      if (graphIds.has(graph['id'])) {
        issues.push({ path: `${path}[${String(i)}].id`, message: 'duplicate graph id' });
      }
      graphIds.add(graph['id']);
    }
  });
  return graphIds;
}
