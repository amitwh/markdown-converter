/**
 * Built-in flowchart templates for the maxGraph editor.
 *
 * Each template is a plain flow-model fragment (nodes + edges in the version 3
 * `.flowjson` shape) so it can be loaded with `loadFlowModel()` and saved or
 * reopened without translation. Coordinates sit on a 20 px grid and layouts are
 * laid out to avoid overlapping shapes.
 */
import { SHAPES } from './shapes.js';

const VALID_SHAPE_IDS = new Set(SHAPES.map((shape) => shape.id));
const EDGE_KINDS = new Set(['solid', 'dotted', 'thick']);

const START_FILL = '#fdece7';
const DECISION_FILL = '#fff7ed';
const STORE_FILL = '#f1f5f9';

export const FLOWCHART_TEMPLATES = [
  {
    id: 'process-flow',
    name: 'Process Flow',
    description: 'Start, review steps, an approval branch and a rework loop.',
    category: 'Process',
    nodes: [
      {
        id: 'pf-start',
        shapeId: 'startEnd',
        kind: 'terminator',
        label: 'Start',
        x: 340,
        y: 40,
        width: 120,
        height: 56,
        fillColor: START_FILL,
      },
      {
        id: 'pf-step-1',
        shapeId: 'process',
        kind: 'process',
        label: 'Receive request',
        x: 320,
        y: 140,
        width: 160,
        height: 64,
      },
      {
        id: 'pf-step-2',
        shapeId: 'process',
        kind: 'process',
        label: 'Review details',
        x: 320,
        y: 260,
        width: 160,
        height: 64,
      },
      {
        id: 'pf-decision',
        shapeId: 'decision',
        kind: 'decision',
        label: 'Approved?',
        x: 320,
        y: 380,
        width: 160,
        height: 90,
        fillColor: DECISION_FILL,
      },
      {
        id: 'pf-end',
        shapeId: 'startEnd',
        kind: 'terminator',
        label: 'End',
        x: 580,
        y: 400,
        width: 120,
        height: 56,
        fillColor: START_FILL,
      },
      {
        id: 'pf-revise',
        shapeId: 'process',
        kind: 'process',
        label: 'Request changes',
        x: 100,
        y: 400,
        width: 160,
        height: 64,
      },
    ],
    edges: [
      {
        id: 'pf-e1',
        fromNodeId: 'pf-start',
        toNodeId: 'pf-step-1',
        kind: 'solid',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
      },
      {
        id: 'pf-e2',
        fromNodeId: 'pf-step-1',
        toNodeId: 'pf-step-2',
        kind: 'solid',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
      },
      {
        id: 'pf-e3',
        fromNodeId: 'pf-step-2',
        toNodeId: 'pf-decision',
        kind: 'solid',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
      },
      {
        id: 'pf-e4',
        fromNodeId: 'pf-decision',
        toNodeId: 'pf-end',
        kind: 'solid',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
        label: 'yes',
      },
      {
        id: 'pf-e5',
        fromNodeId: 'pf-decision',
        toNodeId: 'pf-revise',
        kind: 'solid',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
        label: 'no',
      },
      {
        id: 'pf-e6',
        fromNodeId: 'pf-revise',
        toNodeId: 'pf-step-2',
        kind: 'dotted',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
        label: 'resubmit',
      },
    ],
  },
  {
    id: 'decision-tree',
    name: 'Decision Tree',
    description: 'Question-and-branch tree ending in clear outcomes.',
    category: 'Decisions',
    nodes: [
      {
        id: 'dt-root',
        shapeId: 'decision',
        kind: 'decision',
        label: 'Request valid?',
        x: 520,
        y: 40,
        width: 160,
        height: 90,
        fillColor: DECISION_FILL,
      },
      {
        id: 'dt-budget',
        shapeId: 'decision',
        kind: 'decision',
        label: 'Within budget?',
        x: 280,
        y: 200,
        width: 160,
        height: 90,
        fillColor: DECISION_FILL,
      },
      {
        id: 'dt-urgent',
        shapeId: 'decision',
        kind: 'decision',
        label: 'Urgent issue?',
        x: 760,
        y: 200,
        width: 160,
        height: 90,
        fillColor: DECISION_FILL,
      },
      {
        id: 'dt-approve',
        shapeId: 'startEnd',
        kind: 'terminator',
        label: 'Approve',
        x: 160,
        y: 400,
        width: 120,
        height: 56,
        fillColor: START_FILL,
      },
      {
        id: 'dt-escalate',
        shapeId: 'startEnd',
        kind: 'terminator',
        label: 'Escalate',
        x: 440,
        y: 400,
        width: 120,
        height: 56,
        fillColor: START_FILL,
      },
      {
        id: 'dt-fast-track',
        shapeId: 'startEnd',
        kind: 'terminator',
        label: 'Fast-track',
        x: 640,
        y: 400,
        width: 120,
        height: 56,
        fillColor: START_FILL,
      },
      {
        id: 'dt-reject',
        shapeId: 'startEnd',
        kind: 'terminator',
        label: 'Reject',
        x: 920,
        y: 400,
        width: 120,
        height: 56,
        fillColor: START_FILL,
      },
    ],
    edges: [
      {
        id: 'dt-e1',
        fromNodeId: 'dt-root',
        toNodeId: 'dt-budget',
        kind: 'solid',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
        label: 'yes',
      },
      {
        id: 'dt-e2',
        fromNodeId: 'dt-root',
        toNodeId: 'dt-urgent',
        kind: 'solid',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
        label: 'no',
      },
      {
        id: 'dt-e3',
        fromNodeId: 'dt-budget',
        toNodeId: 'dt-approve',
        kind: 'solid',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
        label: 'yes',
      },
      {
        id: 'dt-e4',
        fromNodeId: 'dt-budget',
        toNodeId: 'dt-escalate',
        kind: 'solid',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
        label: 'no',
      },
      {
        id: 'dt-e5',
        fromNodeId: 'dt-urgent',
        toNodeId: 'dt-fast-track',
        kind: 'solid',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
        label: 'yes',
      },
      {
        id: 'dt-e6',
        fromNodeId: 'dt-urgent',
        toNodeId: 'dt-reject',
        kind: 'solid',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
        label: 'no',
      },
    ],
  },
  {
    id: 'org-chart',
    name: 'Org Chart',
    description: 'Three-level reporting structure for a leadership team.',
    category: 'Organization',
    nodes: [
      {
        id: 'org-ceo',
        shapeId: 'process',
        kind: 'process',
        label: 'CEO',
        x: 480,
        y: 40,
        width: 160,
        height: 64,
      },
      {
        id: 'org-cto',
        shapeId: 'process',
        kind: 'process',
        label: 'CTO',
        x: 120,
        y: 180,
        width: 160,
        height: 64,
      },
      {
        id: 'org-cfo',
        shapeId: 'process',
        kind: 'process',
        label: 'CFO',
        x: 480,
        y: 180,
        width: 160,
        height: 64,
      },
      {
        id: 'org-coo',
        shapeId: 'process',
        kind: 'process',
        label: 'COO',
        x: 840,
        y: 180,
        width: 160,
        height: 64,
      },
      {
        id: 'org-engineering',
        shapeId: 'process',
        kind: 'process',
        label: 'Engineering',
        x: 40,
        y: 320,
        width: 140,
        height: 64,
      },
      {
        id: 'org-product',
        shapeId: 'process',
        kind: 'process',
        label: 'Product',
        x: 220,
        y: 320,
        width: 140,
        height: 64,
      },
      {
        id: 'org-finance',
        shapeId: 'process',
        kind: 'process',
        label: 'Finance',
        x: 400,
        y: 320,
        width: 140,
        height: 64,
      },
      {
        id: 'org-accounting',
        shapeId: 'process',
        kind: 'process',
        label: 'Accounting',
        x: 580,
        y: 320,
        width: 140,
        height: 64,
      },
      {
        id: 'org-operations',
        shapeId: 'process',
        kind: 'process',
        label: 'Operations',
        x: 760,
        y: 320,
        width: 140,
        height: 64,
      },
      {
        id: 'org-sales',
        shapeId: 'process',
        kind: 'process',
        label: 'Sales',
        x: 940,
        y: 320,
        width: 140,
        height: 64,
      },
    ],
    edges: [
      { id: 'org-e1', fromNodeId: 'org-ceo', toNodeId: 'org-cto' },
      { id: 'org-e2', fromNodeId: 'org-ceo', toNodeId: 'org-cfo' },
      { id: 'org-e3', fromNodeId: 'org-ceo', toNodeId: 'org-coo' },
      { id: 'org-e4', fromNodeId: 'org-cto', toNodeId: 'org-engineering' },
      { id: 'org-e5', fromNodeId: 'org-cto', toNodeId: 'org-product' },
      { id: 'org-e6', fromNodeId: 'org-cfo', toNodeId: 'org-finance' },
      { id: 'org-e7', fromNodeId: 'org-cfo', toNodeId: 'org-accounting' },
      { id: 'org-e8', fromNodeId: 'org-coo', toNodeId: 'org-operations' },
      { id: 'org-e9', fromNodeId: 'org-coo', toNodeId: 'org-sales' },
    ].map((edge) => ({
      ...edge,
      kind: 'solid',
      edgeStyle: 'orthogonalEdgeStyle',
      endArrow: 'none',
    })),
  },
  {
    id: 'system-architecture',
    name: 'System Architecture',
    description: 'Client through gateway and services to database and cache.',
    category: 'Architecture',
    nodes: [
      {
        id: 'sa-client',
        shapeId: 'process',
        kind: 'process',
        label: 'Web Client',
        x: 340,
        y: 40,
        width: 160,
        height: 64,
        fillColor: START_FILL,
      },
      {
        id: 'sa-gateway',
        shapeId: 'process',
        kind: 'process',
        label: 'API Gateway',
        x: 340,
        y: 160,
        width: 160,
        height: 64,
      },
      {
        id: 'sa-auth',
        shapeId: 'process',
        kind: 'process',
        label: 'Auth Service',
        x: 100,
        y: 280,
        width: 160,
        height: 64,
      },
      {
        id: 'sa-server',
        shapeId: 'process',
        kind: 'process',
        label: 'Application Server',
        x: 340,
        y: 280,
        width: 160,
        height: 64,
      },
      {
        id: 'sa-worker',
        shapeId: 'process',
        kind: 'process',
        label: 'Background Worker',
        x: 580,
        y: 280,
        width: 160,
        height: 64,
      },
      {
        id: 'sa-db',
        shapeId: 'database',
        kind: 'process',
        label: 'PostgreSQL',
        x: 360,
        y: 440,
        width: 120,
        height: 72,
        fillColor: STORE_FILL,
      },
      {
        id: 'sa-cache',
        shapeId: 'database',
        kind: 'process',
        label: 'Redis Cache',
        x: 600,
        y: 440,
        width: 120,
        height: 72,
        fillColor: STORE_FILL,
      },
    ],
    edges: [
      {
        id: 'sa-e1',
        fromNodeId: 'sa-client',
        toNodeId: 'sa-gateway',
        kind: 'solid',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
        label: 'HTTPS',
      },
      {
        id: 'sa-e2',
        fromNodeId: 'sa-gateway',
        toNodeId: 'sa-auth',
        kind: 'solid',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
        label: 'verify',
      },
      {
        id: 'sa-e3',
        fromNodeId: 'sa-gateway',
        toNodeId: 'sa-server',
        kind: 'solid',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
        label: 'proxy',
      },
      {
        id: 'sa-e4',
        fromNodeId: 'sa-server',
        toNodeId: 'sa-db',
        kind: 'solid',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
        label: 'read / write',
      },
      {
        id: 'sa-e5',
        fromNodeId: 'sa-server',
        toNodeId: 'sa-cache',
        kind: 'dotted',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
        label: 'cache',
      },
      {
        id: 'sa-e6',
        fromNodeId: 'sa-server',
        toNodeId: 'sa-worker',
        kind: 'solid',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
        label: 'enqueue',
      },
      {
        id: 'sa-e7',
        fromNodeId: 'sa-worker',
        toNodeId: 'sa-cache',
        kind: 'solid',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
        label: 'refresh',
      },
    ],
  },
  {
    id: 'approval-workflow',
    name: 'Approval Workflow',
    description: 'Submit, review, branch, notify and archive with a rework loop.',
    category: 'Workflow',
    nodes: [
      {
        id: 'aw-submit',
        shapeId: 'startEnd',
        kind: 'terminator',
        label: 'Request submitted',
        x: 340,
        y: 40,
        width: 120,
        height: 56,
        fillColor: START_FILL,
      },
      {
        id: 'aw-review',
        shapeId: 'process',
        kind: 'process',
        label: 'Manager review',
        x: 320,
        y: 140,
        width: 160,
        height: 64,
      },
      {
        id: 'aw-decision',
        shapeId: 'decision',
        kind: 'decision',
        label: 'Approved?',
        x: 320,
        y: 260,
        width: 160,
        height: 90,
        fillColor: DECISION_FILL,
      },
      {
        id: 'aw-changes',
        shapeId: 'process',
        kind: 'process',
        label: 'Apply changes',
        x: 100,
        y: 280,
        width: 160,
        height: 64,
      },
      {
        id: 'aw-notify',
        shapeId: 'process',
        kind: 'process',
        label: 'Notify requester',
        x: 600,
        y: 280,
        width: 160,
        height: 64,
      },
      {
        id: 'aw-archive',
        shapeId: 'process',
        kind: 'process',
        label: 'Archive record',
        x: 320,
        y: 420,
        width: 160,
        height: 64,
      },
      {
        id: 'aw-end',
        shapeId: 'startEnd',
        kind: 'terminator',
        label: 'Closed',
        x: 340,
        y: 540,
        width: 120,
        height: 56,
        fillColor: START_FILL,
      },
    ],
    edges: [
      {
        id: 'aw-e1',
        fromNodeId: 'aw-submit',
        toNodeId: 'aw-review',
        kind: 'solid',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
      },
      {
        id: 'aw-e2',
        fromNodeId: 'aw-review',
        toNodeId: 'aw-decision',
        kind: 'solid',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
      },
      {
        id: 'aw-e3',
        fromNodeId: 'aw-decision',
        toNodeId: 'aw-changes',
        kind: 'solid',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
        label: 'no',
      },
      {
        id: 'aw-e4',
        fromNodeId: 'aw-changes',
        toNodeId: 'aw-review',
        kind: 'dotted',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
        label: 'resubmit',
      },
      {
        id: 'aw-e5',
        fromNodeId: 'aw-decision',
        toNodeId: 'aw-notify',
        kind: 'solid',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
        label: 'yes',
      },
      {
        id: 'aw-e6',
        fromNodeId: 'aw-notify',
        toNodeId: 'aw-archive',
        kind: 'solid',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
      },
      {
        id: 'aw-e7',
        fromNodeId: 'aw-archive',
        toNodeId: 'aw-end',
        kind: 'solid',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
      },
    ],
  },
  {
    id: 'data-pipeline',
    name: 'Data Pipeline',
    description: 'Ingest, transform, validate and load data with a retry branch.',
    category: 'Data',
    nodes: [
      {
        id: 'dp-input',
        shapeId: 'manualInput',
        kind: 'process',
        label: 'Raw data input',
        x: 100,
        y: 80,
        width: 160,
        height: 64,
      },
      {
        id: 'dp-ingest',
        shapeId: 'process',
        kind: 'process',
        label: 'Ingest',
        x: 320,
        y: 80,
        width: 160,
        height: 64,
      },
      {
        id: 'dp-transform',
        shapeId: 'subprocess',
        kind: 'subroutine',
        label: 'Transform & enrich',
        x: 320,
        y: 200,
        width: 160,
        height: 64,
      },
      {
        id: 'dp-validate',
        shapeId: 'decision',
        kind: 'decision',
        label: 'Schema valid?',
        x: 320,
        y: 320,
        width: 160,
        height: 90,
        fillColor: DECISION_FILL,
      },
      {
        id: 'dp-quarantine',
        shapeId: 'document',
        kind: 'document',
        label: 'Quarantine report',
        x: 100,
        y: 340,
        width: 160,
        height: 72,
      },
      {
        id: 'dp-load',
        shapeId: 'database',
        kind: 'process',
        label: 'Data warehouse',
        x: 340,
        y: 480,
        width: 120,
        height: 72,
        fillColor: STORE_FILL,
      },
      {
        id: 'dp-done',
        shapeId: 'startEnd',
        kind: 'terminator',
        label: 'Complete',
        x: 340,
        y: 620,
        width: 120,
        height: 56,
        fillColor: START_FILL,
      },
    ],
    edges: [
      {
        id: 'dp-e1',
        fromNodeId: 'dp-input',
        toNodeId: 'dp-ingest',
        kind: 'solid',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
      },
      {
        id: 'dp-e2',
        fromNodeId: 'dp-ingest',
        toNodeId: 'dp-transform',
        kind: 'solid',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
      },
      {
        id: 'dp-e3',
        fromNodeId: 'dp-transform',
        toNodeId: 'dp-validate',
        kind: 'solid',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
      },
      {
        id: 'dp-e4',
        fromNodeId: 'dp-validate',
        toNodeId: 'dp-load',
        kind: 'solid',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
        label: 'yes',
      },
      {
        id: 'dp-e5',
        fromNodeId: 'dp-validate',
        toNodeId: 'dp-quarantine',
        kind: 'solid',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
        label: 'no',
      },
      {
        id: 'dp-e6',
        fromNodeId: 'dp-quarantine',
        toNodeId: 'dp-transform',
        kind: 'dotted',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
        label: 'retry',
      },
      {
        id: 'dp-e7',
        fromNodeId: 'dp-load',
        toNodeId: 'dp-done',
        kind: 'solid',
        edgeStyle: 'orthogonalEdgeStyle',
        endArrow: 'block',
      },
    ],
  },
  {
    id: 'blank',
    name: 'Blank Diagram',
    description: 'Empty canvas for a new diagram.',
    category: 'Blank',
    nodes: [],
    edges: [],
  },
];

const BY_ID = new Map(FLOWCHART_TEMPLATES.map((template) => [template.id, template]));

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function templateMetadata(template) {
  return {
    id: template.id,
    name: template.name,
    description: template.description,
    category: template.category,
    nodeCount: template.nodes.length,
    edgeCount: template.edges.length,
  };
}

/**
 * Deep-cloned template for `id`, or `null` when no such template exists.
 */
export function getTemplate(id) {
  const template = BY_ID.get(id);
  return template ? clone(template) : null;
}

/**
 * Template metadata (no nodes/edges) in display order. Safe to mutate.
 */
export function listTemplates() {
  return FLOWCHART_TEMPLATES.map(templateMetadata);
}

/**
 * Fresh version 3 flow model for `id`, ready for `loadFlowModel()`, or `null`.
 */
export function instantiateTemplate(id) {
  const template = BY_ID.get(id);
  if (!template) return null;
  const copy = clone(template);
  return {
    version: 3,
    id: copy.id,
    name: copy.name,
    description: copy.description,
    category: copy.category,
    nodes: copy.nodes,
    edges: copy.edges,
  };
}

/**
 * Structural check for a template against the flow model loader's rules.
 * Returns `{ valid, errors }` instead of throwing so callers can report all
 * problems at once.
 */
export function validateTemplate(template) {
  if (!template || typeof template !== 'object' || Array.isArray(template)) {
    return { valid: false, errors: ['Template must be an object'] };
  }

  const errors = [];

  for (const field of ['id', 'name', 'description', 'category']) {
    if (typeof template[field] !== 'string' || !template[field].trim()) {
      errors.push(`Missing or invalid ${field}`);
    }
  }

  const nodes = Array.isArray(template.nodes) ? template.nodes : null;
  const edges = Array.isArray(template.edges) ? template.edges : null;
  if (!nodes) errors.push('nodes must be an array');
  if (!edges) errors.push('edges must be an array');

  const nodeIds = new Set();
  if (nodes) {
    nodes.forEach((node, index) => {
      const label = node && node.id ? `node ${node.id}` : `node #${index}`;
      if (!node || typeof node !== 'object') {
        errors.push(`${label} must be an object`);
        return;
      }
      if (typeof node.id !== 'string' || !node.id.trim()) {
        errors.push(`node #${index} is missing an id`);
      } else if (nodeIds.has(node.id)) {
        errors.push(`duplicate node id: ${node.id}`);
      } else {
        nodeIds.add(node.id);
      }
      if (!VALID_SHAPE_IDS.has(node.shapeId)) {
        errors.push(`${label} has unknown shapeId: ${node.shapeId}`);
      }
      if (typeof node.label !== 'string') {
        errors.push(`${label} is missing a label`);
      }
      for (const key of ['x', 'y']) {
        if (!Number.isFinite(node[key])) {
          errors.push(`${label} has non-finite ${key}`);
        }
      }
      for (const key of ['width', 'height']) {
        if (!Number.isFinite(node[key]) || node[key] <= 0) {
          errors.push(`${label} must have a positive ${key}`);
        }
      }
    });
  }

  const edgeIds = new Set();
  if (edges) {
    edges.forEach((edge, index) => {
      const label = edge && edge.id ? `edge ${edge.id}` : `edge #${index}`;
      if (!edge || typeof edge !== 'object') {
        errors.push(`${label} must be an object`);
        return;
      }
      if (typeof edge.id !== 'string' || !edge.id.trim()) {
        errors.push(`edge #${index} is missing an id`);
      } else if (edgeIds.has(edge.id)) {
        errors.push(`duplicate edge id: ${edge.id}`);
      } else {
        edgeIds.add(edge.id);
      }
      if (!nodeIds.has(edge.fromNodeId)) {
        errors.push(`${label} references unknown source: ${edge.fromNodeId}`);
      }
      if (!nodeIds.has(edge.toNodeId)) {
        errors.push(`${label} references unknown target: ${edge.toNodeId}`);
      }
      if (edge.fromNodeId === edge.toNodeId) {
        errors.push(`${label} must connect two different nodes`);
      }
      if (!EDGE_KINDS.has(edge.kind || 'solid')) {
        errors.push(`${label} has unknown kind: ${edge.kind}`);
      }
      if (edge.label !== undefined && typeof edge.label !== 'string') {
        errors.push(`${label} label must be a string`);
      }
    });
  }

  return { valid: errors.length === 0, errors };
}
