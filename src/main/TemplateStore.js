'use strict';

/**
 * Template / snippet persistence (v5 M5.7).
 *
 * Pure main-process module (no Electron imports). It combines the 14
 * read-only built-in document templates under `src/templates/*.md` with a
 * user-managed list of custom templates.
 *
 * Persistence strategy (coherent, injected for tests):
 *   - `filePath` (preferred): a JSON file `{ version: 1, templates: [...] }`
 *     written atomically-ish (mkdir + write temp + rename) via `fsImpl` /
 *     `pathImpl`. Reads are size-capped and corrupt files recover to an empty
 *     custom list with a warning (never a crash).
 *   - `store`: when no `filePath` is given, the custom list is read/written
 *     through the settings store's `'customTemplates'` key (`store.get` /
 *     `store.set`), mirroring `BatchRecipes`.
 *   - neither: an in-memory list scoped to the store instance.
 *
 * Custom template shape:
 *   {
 *     id: string,          // lowercase slug `[a-z0-9-]`, never a built-in id
 *     name: string,        // trimmed, 1..120 chars
 *     description: string, // trimmed, 0..500 chars
 *     category: string,    // trimmed, 0..60 chars, defaults to 'Custom'
 *     content: string,     // markdown, 0..500000 chars
 *     builtIn: false,
 *     createdAt: number,   // epoch ms
 *     updatedAt: number    // epoch ms; custom list is sorted desc by this
 *   }
 *
 * Built-in templates are read once per store instance from
 * `<module dir>/../templates/<file>` through the injected fs/path. When a
 * file is missing or unreadable a bundled fallback starter is used instead.
 *
 * @module TemplateStore
 */

const DEFAULT_FS = require('fs');
const DEFAULT_PATH = require('path');

const STORE_KEY = 'customTemplates';
const FILE_VERSION = 1;
const MAX_TEMPLATES = 200;
const MAX_NAME_LENGTH = 120;
const MAX_DESCRIPTION_LENGTH = 500;
const MAX_CATEGORY_LENGTH = 60;
const MAX_CONTENT_LENGTH = 500000;
const MAX_TOTAL_CONTENT_LENGTH = 2 * 1024 * 1024;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const DEFAULT_CATEGORY = 'Custom';
const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,59}$/;
const IST_OFFSET_MS = 330 * 60 * 1000;

const BUILT_IN_DEFINITIONS = [
  {
    id: 'blog-post',
    name: 'Blog Post',
    description: 'Article with frontmatter',
    category: 'Content',
    file: 'blog-post.md',
    fallback:
      '# Blog Post Title\n\n## Introduction\n\nWrite your introduction here.\n\n## Main Content\n\nYour main content goes here.\n\n## Conclusion\n\nWrap up your thoughts.\n',
  },
  {
    id: 'meeting-notes',
    name: 'Meeting Notes',
    description: 'Agenda, notes, action items',
    category: 'Notes',
    file: 'meeting-notes.md',
    fallback:
      '# Meeting Notes\n\n**Date:** {{DATE}}\n**Attendees:**\n\n- Name 1\n\n## Agenda\n\n- Item 1\n\n## Notes\n\n## Action Items\n\n- [ ] Task — Owner\n',
  },
  {
    id: 'technical-spec',
    name: 'Technical Spec',
    description: 'Requirements and architecture',
    category: 'Engineering',
    file: 'technical-spec.md',
    fallback:
      '# Technical Specification: [Feature Name]\n\n**Version:** 1.0\n**Date:** {{DATE}}\n**Status:** Draft\n\n## Overview\n\n## Requirements\n\n## Architecture\n\n## Open Questions\n',
  },
  {
    id: 'changelog',
    name: 'Changelog',
    description: 'Keep a Changelog format',
    category: 'Release',
    file: 'changelog.md',
    fallback:
      '# Changelog\n\n## [Unreleased]\n\n### Added\n\n- New feature\n\n### Changed\n\n### Fixed\n',
  },
  {
    id: 'readme',
    name: 'README',
    description: 'Project documentation',
    category: 'Documentation',
    file: 'readme.md',
    fallback:
      '# Project Name\n\nBrief description of the project.\n\n## Features\n\n- Feature 1\n\n## Installation\n\n## Usage\n\n## License\n',
  },
  {
    id: 'project-plan',
    name: 'Project Plan',
    description: 'Goals, milestones, timeline',
    category: 'Planning',
    file: 'project-plan.md',
    fallback:
      '# Project Plan: [Project Name]\n\n**Date:** {{DATE}}\n**Status:** Planning\n\n## Goals\n\n## Milestones\n\n## Timeline\n\n## Risks\n',
  },
  {
    id: 'api-docs',
    name: 'API Docs',
    description: 'API endpoint documentation',
    category: 'Documentation',
    file: 'api-docs.md',
    fallback:
      '# API Documentation\n\n**Base URL:** `https://api.example.com/v1`\n**Date:** {{DATE}}\n\n## Authentication\n\n## Endpoints\n\n### GET /resource\n\n## Errors\n',
  },
  {
    id: 'tutorial',
    name: 'Tutorial',
    description: 'Step-by-step guide',
    category: 'Documentation',
    file: 'tutorial.md',
    fallback:
      '# Tutorial: [Topic Name]\n\n**Date:** {{DATE}}\n**Difficulty:** Beginner\n\n## Prerequisites\n\n## Steps\n\n1. First step\n\n## Next Steps\n',
  },
  {
    id: 'release-notes',
    name: 'Release Notes',
    description: 'Version release summary',
    category: 'Release',
    file: 'release-notes.md',
    fallback:
      '# Release Notes - v1.0.0\n\n**Release Date:** {{DATE}}\n\n## Highlights\n\n## Changes\n\n## Fixes\n',
  },
  {
    id: 'comparison',
    name: 'Comparison',
    description: 'Feature comparison table',
    category: 'Documentation',
    file: 'comparison.md',
    fallback:
      '# Comparison: [Option A] vs [Option B]\n\n**Date:** {{DATE}}\n\n## Overview\n\n## Feature Comparison\n\n| Feature | Option A | Option B |\n| --- | --- | --- |\n| Example | Yes | No |\n\n## Recommendation\n',
  },
  {
    id: 'inspection-test-report',
    name: 'Inspection & Test Report',
    description: 'QA inspection results, non-conformities and sign-off',
    category: 'Engineering',
    file: 'inspection-test-report.md',
    fallback:
      '# Inspection & Test Report\n\n**Date:** {{DATE}}\n\n## Scope\n\n## Results\n\n| Check | Requirement | Result |\n| --- | --- | --- |\n\n## Non-conformities\n\n## Sign-off\n',
  },
  {
    id: 'calculation-note',
    name: 'Calculation Note',
    description: 'Design verification with references, steps and utilisation checks',
    category: 'Engineering',
    file: 'calculation-note.md',
    fallback:
      '# Design Calculation Note\n\n**Date:** {{DATE}}\n\n## Purpose\n\n## References and assumptions\n\n## Inputs\n\n## Calculation\n\n## Results\n',
  },
  {
    id: 'revision-approval-sheet',
    name: 'Revision & Approval Sheet',
    description: 'Revision history, comment register and approval sign-off',
    category: 'Engineering',
    file: 'revision-approval-sheet.md',
    fallback:
      '# Revision & Approval Sheet\n\n**Date:** {{DATE}}\n\n## Revision history\n\n## Approval\n\n## Comments\n',
  },
  {
    id: 'project-glossary',
    name: 'Project Glossary',
    description: 'Abbreviations, terms and document numbering conventions',
    category: 'Engineering',
    file: 'project-glossary.md',
    fallback:
      '# Project Glossary & Abbreviations\n\n**Date:** {{DATE}}\n\n## Abbreviations\n\n| Abbreviation | Expansion |\n| --- | --- |\n\n## Terms\n',
  },
];

const BUILT_IN_TEMPLATES = Object.freeze(
  BUILT_IN_DEFINITIONS.map((def) =>
    Object.freeze({
      id: def.id,
      name: def.name,
      description: def.description,
      category: def.category,
      file: def.file,
    })
  )
);

function readOwn(source, key) {
  if (!source || typeof source !== 'object') return undefined;
  return Object.prototype.hasOwnProperty.call(source, key) ? source[key] : undefined;
}

function cleanMessage(err) {
  const raw = err && typeof err === 'object' && typeof err.message === 'string' ? err.message : err;
  if (typeof raw !== 'string') return 'Unknown error';
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 200) : 'Unknown error';
}

function isNotFoundError(err) {
  const code = err && typeof err === 'object' ? err.code : null;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

function stripInlineControlChars(value) {
  return value.replace(/[\u0000-\u001F\u007F]/g, ' ');
}

function normalizeLine(value, maxLength) {
  if (typeof value !== 'string') return '';
  const cleaned = stripInlineControlChars(value).replace(/\s+/g, ' ').trim();
  return cleaned.slice(0, maxLength);
}

function stripContentControlChars(value) {
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}

function slugify(value) {
  return String(value === null || value === undefined ? '' : value)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
}

function isValidId(id) {
  return typeof id === 'string' && ID_PATTERN.test(id);
}

function createUniqueId(base, taken) {
  const stem = (base || '').replace(/^-+|-+$/g, '') || 'template';
  const first = stem.slice(0, 60).replace(/-+$/g, '') || 'template';
  if (!taken.has(first)) return first;
  for (let n = 2; n < 100000; n += 1) {
    const suffix = `-${n}`;
    const head = stem.slice(0, 60 - suffix.length).replace(/-+$/g, '') || 'template';
    const candidate = `${head}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${stem.slice(0, 40).replace(/-+$/g, '') || 'template'}-${Date.now().toString(36)}`;
}

function normalizeTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.floor(value);
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return null;
}

function resolveNow(now) {
  if (typeof now === 'function') {
    const value = now();
    if (typeof value === 'number' && Number.isFinite(value)) return Math.floor(value);
    if (value instanceof Date && Number.isFinite(value.getTime()))
      return Math.floor(value.getTime());
    return Date.now();
  }
  if (typeof now === 'number' && Number.isFinite(now)) return Math.floor(now);
  if (now instanceof Date && Number.isFinite(now.getTime())) return Math.floor(now.getTime());
  return Date.now();
}

/**
 * Format an epoch-ms timestamp as an ISO 8601 string in IST (+05:30).
 * @param {number} timestampMs
 * @returns {string}
 */
function formatIstIso(timestampMs) {
  const shifted = new Date(timestampMs + IST_OFFSET_MS);
  return `${shifted.toISOString().slice(0, -1)}+05:30`;
}

function cloneTemplate(template) {
  return {
    id: template.id,
    name: template.name,
    description: template.description,
    category: template.category,
    content: template.content,
    builtIn: template.builtIn === true,
    createdAt: template.createdAt === undefined ? null : template.createdAt,
    updatedAt: template.updatedAt === undefined ? null : template.updatedAt,
  };
}

function sortCustom(templates) {
  return templates.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

function loadBuiltInTemplates(fsImpl, pathImpl) {
  const templatesDir = pathImpl.join(__dirname, '..', 'templates');
  return BUILT_IN_DEFINITIONS.map((def) => {
    let content = '';
    try {
      if (fsImpl && typeof fsImpl.readFileSync === 'function') {
        const raw = fsImpl.readFileSync(pathImpl.join(templatesDir, def.file), 'utf8');
        if (typeof raw === 'string' && raw.trim()) content = raw;
      }
    } catch {
      content = '';
    }
    if (!content) content = def.fallback;
    return {
      id: def.id,
      name: def.name,
      description: def.description,
      category: def.category,
      content,
      builtIn: true,
      createdAt: null,
      updatedAt: null,
    };
  });
}

function validateTemplateFields(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'Template must be an object' };
  }
  const name = normalizeLine(readOwn(raw, 'name'), MAX_NAME_LENGTH);
  if (!name) return { error: 'Template name is required' };
  const rawContent = readOwn(raw, 'content');
  if (typeof rawContent !== 'string') return { error: 'Template content must be a string' };
  if (rawContent.length > MAX_CONTENT_LENGTH) {
    return { error: `Template content must be ${MAX_CONTENT_LENGTH} characters or fewer` };
  }
  const content = stripContentControlChars(rawContent);
  const description = normalizeLine(readOwn(raw, 'description'), MAX_DESCRIPTION_LENGTH);
  const rawCategory = normalizeLine(readOwn(raw, 'category'), MAX_CATEGORY_LENGTH);
  const category = rawCategory || DEFAULT_CATEGORY;
  return { name, description, category, content };
}

function buildCustomRecord(fields, { id, createdAt, updatedAt }) {
  return {
    id,
    name: fields.name,
    description: fields.description,
    category: fields.category,
    content: fields.content,
    builtIn: false,
    createdAt,
    updatedAt,
  };
}

/**
 * Create a template store bound to the supplied IO adapters.
 *
 * @param {object} [options]
 * @param {object} [options.fsImpl] fs-like adapter (`readFileSync`, `writeFileSync`, optional `mkdirSync`/`renameSync`)
 * @param {object} [options.pathImpl] path adapter (`join`, `dirname`)
 * @param {string} [options.filePath] preferred JSON persistence file
 * @param {{get: Function, set: Function}} [options.store] settings store fallback (`customTemplates` key)
 * @param {number|Date|Function} [options.now] clock override for deterministic timestamps
 * @returns {object} store API
 */
function createTemplateStore(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const fsImpl = opts.fsImpl || DEFAULT_FS;
  const pathImpl = opts.pathImpl || DEFAULT_PATH;
  const filePath =
    typeof opts.filePath === 'string' && opts.filePath.trim() ? opts.filePath.trim() : null;
  const injectedStore =
    opts.store && typeof opts.store.get === 'function' && typeof opts.store.set === 'function'
      ? opts.store
      : null;
  const nowOption = opts.now;

  const builtIns = loadBuiltInTemplates(fsImpl, pathImpl);
  const builtInIds = new Set(builtIns.map((template) => template.id));
  let memoryTemplates = [];
  let warnings = [];

  function currentNow() {
    return resolveNow(nowOption);
  }

  function extractStoredTemplates(raw, readWarnings) {
    let entries;
    if (Array.isArray(raw)) {
      // Bare arrays are accepted from settings storage without a warning.
      entries = raw;
    } else if (raw && typeof raw === 'object') {
      const version = readOwn(raw, 'version');
      if (version !== undefined && version !== FILE_VERSION) {
        readWarnings.push(`Unsupported templates file version (${String(version)}); ignored.`);
        return [];
      }
      const templates = readOwn(raw, 'templates');
      if (!Array.isArray(templates)) {
        readWarnings.push('Templates file has an invalid structure; ignored.');
        return [];
      }
      entries = templates;
    } else {
      readWarnings.push('Templates file has an invalid structure; ignored.');
      return [];
    }

    const seen = new Set();
    const result = [];
    let dropped = 0;
    let totalContent = 0;
    for (const entry of entries) {
      if (result.length >= MAX_TEMPLATES) {
        dropped += 1;
        continue;
      }
      const fields = validateTemplateFields(entry);
      if (fields.error) {
        dropped += 1;
        continue;
      }
      const rawId = readOwn(entry, 'id');
      const id = typeof rawId === 'string' ? rawId.trim().toLowerCase() : '';
      if (!isValidId(id) || builtInIds.has(id) || seen.has(id)) {
        dropped += 1;
        continue;
      }
      if (totalContent + fields.content.length > MAX_TOTAL_CONTENT_LENGTH) {
        dropped += 1;
        continue;
      }
      seen.add(id);
      totalContent += fields.content.length;
      const createdAt = normalizeTimestamp(readOwn(entry, 'createdAt'));
      const updatedAt = normalizeTimestamp(readOwn(entry, 'updatedAt'));
      result.push(
        buildCustomRecord(fields, {
          id,
          createdAt: createdAt === null ? 0 : createdAt,
          updatedAt: updatedAt === null ? (createdAt === null ? 0 : createdAt) : updatedAt,
        })
      );
    }
    if (dropped > 0) {
      readWarnings.push(`Skipped ${dropped} invalid stored template${dropped === 1 ? '' : 's'}.`);
    }
    return sortCustom(result);
  }

  function readCustom() {
    warnings = [];
    if (filePath) {
      let raw;
      try {
        raw = fsImpl.readFileSync(filePath, 'utf8');
      } catch (err) {
        if (isNotFoundError(err)) return [];
        warnings.push(`Could not read templates file: ${cleanMessage(err)}`);
        return [];
      }
      if (typeof raw !== 'string') {
        warnings.push('Templates file has an invalid structure; ignored.');
        return [];
      }
      if (raw.length > MAX_FILE_BYTES) {
        warnings.push('Templates file is too large; ignored.');
        return [];
      }
      if (!raw.trim()) return [];
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        warnings.push('Templates file is corrupt and was reset.');
        return [];
      }
      return extractStoredTemplates(parsed, warnings);
    }
    if (injectedStore) {
      let stored;
      try {
        stored = injectedStore.get(STORE_KEY, []);
      } catch (err) {
        warnings.push(`Could not read templates: ${cleanMessage(err)}`);
        return [];
      }
      if (stored === undefined || stored === null) return [];
      return extractStoredTemplates(stored, warnings);
    }
    return sortCustom(memoryTemplates.map(cloneTemplate));
  }

  function writeCustom(templates) {
    const clean = sortCustom(templates).map(cloneTemplate);
    if (filePath) {
      const payload = JSON.stringify({ version: FILE_VERSION, templates: clean }, null, 2);
      if (typeof fsImpl.writeFileSync !== 'function') {
        throw new Error('Could not save templates: writeFileSync is unavailable');
      }
      try {
        if (typeof fsImpl.mkdirSync === 'function') {
          fsImpl.mkdirSync(pathImpl.dirname(filePath), { recursive: true });
        }
      } catch (err) {
        throw new Error(`Could not save templates: ${cleanMessage(err)}`);
      }
      const tempPath = `${filePath}.tmp`;
      try {
        fsImpl.writeFileSync(tempPath, payload, 'utf8');
        if (typeof fsImpl.renameSync === 'function') {
          try {
            fsImpl.renameSync(tempPath, filePath);
            return;
          } catch {
            // Fall through to a direct write when rename is unavailable.
          }
        }
        fsImpl.writeFileSync(filePath, payload, 'utf8');
        return;
      } catch (err) {
        throw new Error(`Could not save templates: ${cleanMessage(err)}`);
      }
    }
    if (injectedStore) {
      try {
        injectedStore.set(STORE_KEY, clean);
      } catch (err) {
        throw new Error(`Could not save templates: ${cleanMessage(err)}`);
      }
      return;
    }
    memoryTemplates = clean;
  }

  function buildFullList(customList) {
    return [...builtIns.map(cloneTemplate), ...customList.map(cloneTemplate)];
  }

  /**
   * List built-in and custom templates (built-ins first in fixed order, custom
   * templates sorted by `updatedAt` descending).
   * @returns {Array<object>}
   */
  function listTemplates() {
    return buildFullList(readCustom());
  }

  /**
   * Look up one template by id (built-in or custom).
   * @param {string} id
   * @returns {object|null}
   */
  function getTemplate(id) {
    if (typeof id !== 'string' || !id.trim()) return null;
    const normalizedId = id.trim().toLowerCase();
    if (builtInIds.has(normalizedId)) {
      const builtIn = builtIns.find((template) => template.id === normalizedId);
      return builtIn ? cloneTemplate(builtIn) : null;
    }
    const custom = readCustom();
    const match = custom.find((template) => template.id === normalizedId);
    return match ? cloneTemplate(match) : null;
  }

  /**
   * Create or update a custom template. Built-in ids are rejected.
   * @param {object} template
   * @returns {object} the saved custom template
   */
  function saveTemplate(template) {
    if (!template || typeof template !== 'object' || Array.isArray(template)) {
      throw new Error('Template must be an object');
    }
    const fields = validateTemplateFields(template);
    if (fields.error) throw new Error(fields.error);

    const rawIdValue = readOwn(template, 'id');
    const rawId = typeof rawIdValue === 'string' ? rawIdValue.trim().toLowerCase() : '';
    if (rawId && builtInIds.has(rawId)) {
      throw new Error(`Cannot overwrite built-in template "${rawId}"`);
    }

    const custom = readCustom();
    const existingById = new Map(custom.map((entry) => [entry.id, entry]));

    let id;
    let existing = null;
    if (rawId && isValidId(rawId)) {
      existing = existingById.get(rawId) || null;
      id = rawId;
    } else {
      const taken = new Set([...builtInIds, ...existingById.keys()]);
      id = createUniqueId(slugify(fields.name), taken);
    }

    const nowMs = currentNow();
    const latest = custom.reduce((max, entry) => Math.max(max, entry.updatedAt || 0), 0);
    const updatedAt = Math.max(nowMs, latest + 1);
    const createdAt = existing ? existing.createdAt || updatedAt : updatedAt;

    const entry = buildCustomRecord(fields, { id, createdAt, updatedAt });
    const others = custom.filter((candidate) => candidate.id !== id);
    if (!existing && others.length >= MAX_TEMPLATES) {
      throw new Error(`Cannot store more than ${MAX_TEMPLATES} templates`);
    }
    const totalContent =
      others.reduce((sum, candidate) => sum + candidate.content.length, 0) + entry.content.length;
    if (totalContent > MAX_TOTAL_CONTENT_LENGTH) {
      throw new Error(
        `Total template content must be ${MAX_TOTAL_CONTENT_LENGTH} characters or fewer`
      );
    }

    writeCustom([...others, entry]);
    return cloneTemplate(entry);
  }

  /**
   * Delete a custom template by id. Built-ins and unknown ids return false.
   * @param {string} id
   * @returns {boolean} true when a custom template was removed
   */
  function deleteTemplate(id) {
    if (typeof id !== 'string' || !id.trim()) return false;
    const normalizedId = id.trim().toLowerCase();
    if (builtInIds.has(normalizedId)) return false;
    const custom = readCustom();
    const next = custom.filter((template) => template.id !== normalizedId);
    if (next.length === custom.length) return false;
    writeCustom(next);
    return true;
  }

  /**
   * Import templates from a parsed object/array or raw JSON string.
   *
   * Rules: built-in ids are never overwritten; invalid entries are skipped;
   * existing custom ids are skipped unless `overwrite: true` (then updated in
   * place, preserving createdAt); missing/invalid/duplicate-within-batch ids
   * get fresh unique slugs; template count and total content caps are enforced.
   *
   * @param {string|Array<object>|{version?: number, templates: Array<object>}} raw
   * @param {{overwrite?: boolean}} [importOptions]
   * @returns {{imported: number, skipped: number, errors: string[], templates: Array<object>}}
   */
  function importTemplates(raw, importOptions = {}) {
    const overwrite = Boolean(importOptions && importOptions.overwrite === true);
    const errors = [];

    let parsed = raw;
    if (typeof raw === 'string') {
      if (raw.length > MAX_FILE_BYTES) {
        return {
          imported: 0,
          skipped: 0,
          errors: ['Import file is too large.'],
          templates: buildFullList(readCustom()),
        };
      }
      try {
        parsed = JSON.parse(raw);
      } catch (err) {
        return {
          imported: 0,
          skipped: 0,
          errors: [`Invalid JSON: ${cleanMessage(err)}`],
          templates: buildFullList(readCustom()),
        };
      }
    }

    let entries;
    if (Array.isArray(parsed)) {
      entries = parsed;
    } else if (parsed && typeof parsed === 'object') {
      const version = readOwn(parsed, 'version');
      if (version !== undefined && version !== FILE_VERSION) {
        return {
          imported: 0,
          skipped: 0,
          errors: [`Unsupported templates version (${String(version)}).`],
          templates: buildFullList(readCustom()),
        };
      }
      const list = readOwn(parsed, 'templates');
      if (!Array.isArray(list)) {
        return {
          imported: 0,
          skipped: 0,
          errors: ['Import must be an array or an object with a templates array.'],
          templates: buildFullList(readCustom()),
        };
      }
      entries = list;
    } else {
      return {
        imported: 0,
        skipped: 0,
        errors: ['Import must be an array or an object with a templates array.'],
        templates: buildFullList(readCustom()),
      };
    }

    const custom = readCustom();
    const byId = new Map(custom.map((entry) => [entry.id, entry]));
    const batchIds = new Set();
    const nowMs = currentNow();
    let latestUpdated = custom.reduce((max, entry) => Math.max(max, entry.updatedAt || 0), 0);
    let totalContent = custom.reduce((sum, entry) => sum + entry.content.length, 0);
    let imported = 0;
    let skipped = 0;

    const nextTimestamp = () => {
      const next = Math.max(nowMs, latestUpdated + 1);
      latestUpdated = next;
      return next;
    };

    for (let index = 0; index < entries.length; index += 1) {
      const rawEntry = entries[index];
      const label = `Item ${index + 1}`;
      const fields = validateTemplateFields(rawEntry);
      if (fields.error) {
        skipped += 1;
        errors.push(`${label}: ${fields.error}`);
        continue;
      }

      const rawIdValue = readOwn(rawEntry, 'id');
      const explicitId = typeof rawIdValue === 'string' ? rawIdValue.trim().toLowerCase() : '';
      if (explicitId && builtInIds.has(explicitId)) {
        skipped += 1;
        errors.push(`${label}: Cannot overwrite built-in template "${explicitId}"`);
        continue;
      }

      let desiredId = explicitId && isValidId(explicitId) ? explicitId : null;
      let targetExisting = null;
      if (desiredId && byId.has(desiredId)) {
        if (batchIds.has(desiredId)) {
          desiredId = null;
        } else if (!overwrite) {
          skipped += 1;
          errors.push(`${label}: Template "${desiredId}" already exists`);
          continue;
        } else {
          targetExisting = byId.get(desiredId);
        }
      }
      if (!desiredId) {
        const taken = new Set([...builtInIds, ...byId.keys(), ...batchIds]);
        desiredId = createUniqueId(slugify(fields.name), taken);
        targetExisting = null;
      }

      if (!targetExisting && byId.size >= MAX_TEMPLATES) {
        skipped += 1;
        errors.push(`${label}: Template limit reached (${MAX_TEMPLATES})`);
        continue;
      }

      const previousContentLength = targetExisting ? targetExisting.content.length : 0;
      const projectedTotal = totalContent - previousContentLength + fields.content.length;
      if (projectedTotal > MAX_TOTAL_CONTENT_LENGTH) {
        skipped += 1;
        errors.push(`${label}: Total template content limit exceeded`);
        continue;
      }

      let createdAt;
      let updatedAt;
      if (targetExisting) {
        createdAt = targetExisting.createdAt || nextTimestamp();
        updatedAt = nextTimestamp();
      } else {
        const providedCreated = normalizeTimestamp(readOwn(rawEntry, 'createdAt'));
        const providedUpdated = normalizeTimestamp(readOwn(rawEntry, 'updatedAt'));
        if (providedCreated !== null || providedUpdated !== null) {
          createdAt = providedCreated !== null ? providedCreated : providedUpdated;
          updatedAt = providedUpdated !== null ? providedUpdated : providedCreated;
        } else {
          const ts = nextTimestamp();
          createdAt = ts;
          updatedAt = ts;
        }
        if (updatedAt > latestUpdated) latestUpdated = updatedAt;
      }

      const record = buildCustomRecord(fields, { id: desiredId, createdAt, updatedAt });
      byId.set(desiredId, record);
      batchIds.add(desiredId);
      totalContent = projectedTotal;
      imported += 1;
    }

    const nextCustom = sortCustom(Array.from(byId.values()));
    if (imported > 0) writeCustom(nextCustom);
    return {
      imported,
      skipped,
      errors,
      templates: buildFullList(nextCustom),
    };
  }

  /**
   * Export custom templates (optionally including built-ins) as a portable
   * object with an IST timestamp.
   *
   * @param {string[]|string|null} [ids] optional id filter (null = all)
   * @param {{includeBuiltIn?: boolean}} [exportOptions]
   * @returns {{version: number, exportedAt: string, templates: Array<object>}}
   */
  function exportTemplates(ids = null, exportOptions = {}) {
    let idFilter = ids;
    let resolvedOptions = exportOptions;
    if (idFilter && typeof idFilter === 'object' && !Array.isArray(idFilter)) {
      resolvedOptions = idFilter;
      idFilter = null;
    }
    const includeBuiltIn = Boolean(resolvedOptions && resolvedOptions.includeBuiltIn === true);
    let wanted = null;
    if (Array.isArray(idFilter)) {
      wanted = new Set(
        idFilter
          .filter((id) => typeof id === 'string' && id.trim())
          .map((id) => id.trim().toLowerCase())
      );
    } else if (typeof idFilter === 'string' && idFilter.trim()) {
      wanted = new Set([idFilter.trim().toLowerCase()]);
    }

    const custom = readCustom();
    const selectedCustom = wanted ? custom.filter((entry) => wanted.has(entry.id)) : custom;
    let selectedBuiltIns = [];
    if (includeBuiltIn) {
      selectedBuiltIns = wanted
        ? builtIns.filter((template) => wanted.has(template.id))
        : builtIns.slice();
    }

    return {
      version: FILE_VERSION,
      exportedAt: formatIstIso(currentNow()),
      templates: [...selectedBuiltIns, ...selectedCustom].map(cloneTemplate),
    };
  }

  /**
   * Warnings collected during the most recent storage read (e.g. corrupt file).
   * @returns {string[]}
   */
  function getWarnings() {
    return warnings.slice();
  }

  return {
    listTemplates,
    getTemplate,
    saveTemplate,
    deleteTemplate,
    importTemplates,
    exportTemplates,
    getWarnings,
  };
}

module.exports = {
  createTemplateStore,
  BUILT_IN_TEMPLATES,
  STORE_KEY,
  FILE_VERSION,
  MAX_TEMPLATES,
  MAX_NAME_LENGTH,
  MAX_DESCRIPTION_LENGTH,
  MAX_CATEGORY_LENGTH,
  MAX_CONTENT_LENGTH,
  MAX_TOTAL_CONTENT_LENGTH,
  MAX_FILE_BYTES,
  DEFAULT_CATEGORY,
  ID_PATTERN,
  slugify,
  formatIstIso,
};
