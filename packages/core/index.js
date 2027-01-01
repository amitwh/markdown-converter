/**
 * @markdown-converter/core — shared pure modules for the desktop and web builds.
 *
 * This package is a thin CommonJS barrel around the existing pure modules in
 * `src/`. It never duplicates implementations; every function and constant is
 * re-exported directly so both the Electron app and a future browser bundle
 * consume the same code.
 *
 * Exports come in two shapes:
 * 1. Namespaced objects — one per source module, e.g. `core.aiSlop`,
 *    `core.lint`, `core.csv`, `core.themeRegistry`.
 * 2. Flat named exports for unambiguous functions/constants, e.g.
 *    `core.lintMarkdown`, `core.parseFrontmatter`, `core.analyzeAiSlop`.
 *
 * Browser safety: all re-exported modules are pure string/array/data helpers.
 * The single exception is `src/utils/link-checker.js`, which requires Node's
 * `path.posix` for its default workspace resolver (`checkLinks` fallback and
 * `checkWorkspaceLinks` path joining). A browser build must provide a small
 * `path.posix` shim (or pass an injected resolver where available); every
 * other module in this package is free of Node built-ins and Electron APIs.
 *
 * @example
 * const core = require('@markdown-converter/core');
 * const { issues, summary } = core.lintMarkdown('# Title\n\nBody\n');
 * const analysis = core.aiSlop.analyzeText('A seamless, robust solution.');
 *
 * @module @markdown-converter/core
 */

'use strict';

// ---------------------------------------------------------------------------
// Primary modules (explicitly part of the shared core contract)
// ---------------------------------------------------------------------------

const aiSlop = require('../../src/ai-slop/AiSlop');
const lint = require('../../src/markdown/lint');
const frontmatter = require('../../src/markdown/frontmatter');
const shortcutMap = require('../../src/utils/shortcut-map');
const linkGraph = require('../../src/utils/link-graph');
const tags = require('../../src/utils/tags');
const writingStats = require('../../src/utils/writing-stats');
const gitConflict = require('../../src/utils/git-conflict');
const gitGraph = require('../../src/utils/git-graph');
const linkChecker = require('../../src/utils/link-checker');

const csvToMarkdownTableModule = require('../../src/utils/csv-to-markdown-table');
const csvToTableModule = require('../../src/utils/csv-to-table');
const csv = {
  ...csvToMarkdownTableModule,
  ...csvToTableModule,
};

// ---------------------------------------------------------------------------
// Additional browser-safe pure modules
// ---------------------------------------------------------------------------

const backlinks = require('../../src/utils/backlinks');
const gitDiffParser = require('../../src/utils/git-diff-parser');
const lineDiff = require('../../src/utils/line-diff');
const wikiLinks = require('../../src/utils/wiki-links');
const richBlocks = require('../../src/markdown/rich-blocks');
const richExtensions = require('../../src/markdown/rich-extensions');
const pandocArgs = require('../../src/main/PandocArgs');
const dataExport = require('../../src/main/DataExport');
const markdownBrand = require('../../src/main/MarkdownBrand');
const exportPresets = require('../../src/main/ExportPresets');
const batchRecipes = require('../../src/main/BatchRecipes');
const themeRegistry = require('../../src/main/ThemeRegistry');
const workspaceSearch = require('../../src/main/WorkspaceSearch');

module.exports = {
  // -------------------------------------------------------------------------
  // Namespaced exports
  // -------------------------------------------------------------------------
  aiSlop,
  lint,
  frontmatter,
  shortcutMap,
  linkGraph,
  tags,
  writingStats,
  gitConflict,
  gitGraph,
  linkChecker,
  csv,
  backlinks,
  gitDiffParser,
  lineDiff,
  wikiLinks,
  richBlocks,
  richExtensions,
  pandocArgs,
  dataExport,
  markdownBrand,
  exportPresets,
  batchRecipes,
  themeRegistry,
  workspaceSearch,

  // -------------------------------------------------------------------------
  // Flat named exports — AI slop
  // -------------------------------------------------------------------------
  analyzeText: aiSlop.analyzeText,
  analyzeAiSlop: aiSlop.analyzeText,
  offlineRewrite: aiSlop.offlineRewrite,
  formatReport: aiSlop.formatReport,
  stripWrappingCodeFence: aiSlop.stripWrappingCodeFence,
  buildRewriteSystemPrompt: aiSlop.buildRewriteSystemPrompt,
  buildRewriteUserPrompt: aiSlop.buildRewriteUserPrompt,
  getSlopRegex: aiSlop.getSlopRegex,
  SLOP_VOCABULARY: aiSlop.SLOP_VOCABULARY,
  SLOP_PHRASES: aiSlop.SLOP_PHRASES,
  SLOP_PATTERN_SOURCE: aiSlop.SLOP_PATTERN_SOURCE,

  // -------------------------------------------------------------------------
  // Flat named exports — Markdown lint
  // -------------------------------------------------------------------------
  lintMarkdown: lint.lintMarkdown,
  applyLintFix: lint.applyLintFix,
  lintSummary: lint.lintSummary,
  LINT_RULES: lint.LINT_RULES,

  // -------------------------------------------------------------------------
  // Flat named exports — frontmatter
  // -------------------------------------------------------------------------
  parseFrontmatter: frontmatter.parseFrontmatter,
  serializeFrontmatter: frontmatter.serializeFrontmatter,
  updateFrontmatter: frontmatter.updateFrontmatter,
  validateFrontmatter: frontmatter.validateFrontmatter,
  hasFrontmatter: frontmatter.hasFrontmatter,
  formatFrontmatterValue: frontmatter.formatFrontmatterValue,

  // -------------------------------------------------------------------------
  // Flat named exports — shortcuts
  // -------------------------------------------------------------------------
  DEFAULT_SHORTCUTS: shortcutMap.DEFAULT_SHORTCUTS,
  parseShortcut: shortcutMap.parseShortcut,
  formatShortcut: shortcutMap.formatShortcut,
  normalizeShortcut: shortcutMap.normalizeShortcut,
  shortcutsEqual: shortcutMap.shortcutsEqual,
  resolveShortcuts: shortcutMap.resolveShortcuts,
  findConflicts: shortcutMap.findConflicts,
  setShortcut: shortcutMap.setShortcut,
  resetShortcut: shortcutMap.resetShortcut,
  matchesShortcut: shortcutMap.matchesShortcut,

  // -------------------------------------------------------------------------
  // Flat named exports — link graph
  // -------------------------------------------------------------------------
  buildLinkGraph: linkGraph.buildLinkGraph,
  resolveWikiTarget: linkGraph.resolveWikiTarget,
  extractWikiLinks: linkGraph.extractWikiLinks,

  // -------------------------------------------------------------------------
  // Flat named exports — tags
  // -------------------------------------------------------------------------
  normalizeTag: tags.normalizeTag,
  isValidTag: tags.isValidTag,
  extractInlineTags: tags.extractInlineTags,
  extractFrontmatterTags: tags.extractFrontmatterTags,
  extractTags: tags.extractTags,
  buildTagIndex: tags.buildTagIndex,

  // -------------------------------------------------------------------------
  // Flat named exports — writing stats
  // -------------------------------------------------------------------------
  stripMarkdown: writingStats.stripMarkdown,
  splitSentences: writingStats.splitSentences,
  countSyllablesInWord: writingStats.countSyllablesInWord,
  countSyllables: writingStats.countSyllables,
  countWords: writingStats.countWords,
  computeStats: writingStats.computeStats,

  // -------------------------------------------------------------------------
  // Flat named exports — git conflict markers
  // -------------------------------------------------------------------------
  CONFLICT_MARKERS: gitConflict.CONFLICT_MARKERS,
  hasConflictMarkers: gitConflict.hasConflictMarkers,
  parseConflictMarkers: gitConflict.parseConflictMarkers,
  resolveConflictMarkers: gitConflict.resolveConflictMarkers,
  summarizeConflicts: gitConflict.summarizeConflicts,

  // -------------------------------------------------------------------------
  // Flat named exports — git graph log
  // -------------------------------------------------------------------------
  parseGitGraphLog: gitGraph.parseGitGraphLog,
  parseDecorations: gitGraph.parseDecorations,
  branchNameFromDecoration: gitGraph.branchNameFromDecoration,
  buildGraphSummary: gitGraph.buildGraphSummary,

  // -------------------------------------------------------------------------
  // Flat named exports — link checker
  // -------------------------------------------------------------------------
  checkLinks: linkChecker.checkLinks,
  checkWorkspaceLinks: linkChecker.checkWorkspaceLinks,
  summarizeDocument: linkChecker.summarizeDocument,
  extractLinks: linkChecker.extractLinks,
  classifyLink: linkChecker.classifyLink,

  // -------------------------------------------------------------------------
  // Flat named exports — CSV conversion
  // -------------------------------------------------------------------------
  csvToMarkdownTable: csvToMarkdownTableModule.csvToMarkdownTable,
  parseCsvLine: csvToMarkdownTableModule.parseCsvLine,
  detectDelimiter: csvToTableModule.detectDelimiter,
  parseRows: csvToTableModule.parseRows,
  escapeCell: csvToTableModule.escapeCell,
  csvToTable: csvToTableModule.csvToTable,
  looksLikeCsv: csvToTableModule.looksLikeCsv,

  // -------------------------------------------------------------------------
  // Flat named exports — additional pure modules
  // -------------------------------------------------------------------------
  collectMarkdownFiles: backlinks.collectMarkdownFiles,
  extractOutgoingLinks: backlinks.extractOutgoingLinks,
  findBacklinks: backlinks.findBacklinks,
  MAX_DEPTH: backlinks.MAX_DEPTH,
  MAX_FILES: backlinks.MAX_FILES,
  MAX_FILE_BYTES: backlinks.MAX_FILE_BYTES,

  parseUnifiedDiff: gitDiffParser.parseUnifiedDiff,
  parseHunkHeader: gitDiffParser.parseHunkHeader,
  buildHunkPatch: gitDiffParser.buildHunkPatch,
  hunkStats: gitDiffParser.hunkStats,
  computeLineDiff: lineDiff.computeLineDiff,

  renderWikiLinksInHtml: wikiLinks.renderWikiLinksInHtml,
  resolveTargetPath: wikiLinks.resolveTargetPath,
  docNameFor: wikiLinks.docNameFor,

  findTaskListLines: richBlocks.findTaskListLines,
  getTaskToggleEdit: richBlocks.getTaskToggleEdit,
  toggleTaskListItem: richBlocks.toggleTaskListItem,
  buildMarkdownTable: richBlocks.buildMarkdownTable,
  buildCallout: richBlocks.buildCallout,
  CALLOUT_TYPES: richBlocks.CALLOUT_TYPES,
  TABLE_ALIGNMENTS: richBlocks.TABLE_ALIGNMENTS,

  COLOR_PALETTE: richExtensions.COLOR_PALETTE,
  isValidColorName: richExtensions.isValidColorName,
  isValidHexColor: richExtensions.isValidHexColor,
  normalizeColorSpec: richExtensions.normalizeColorSpec,
  isValidImageWidth: richExtensions.isValidImageWidth,
  normalizeSafeImageSrc: richExtensions.normalizeSafeImageSrc,
  renderImageToken: richExtensions.renderImageToken,
  DOMPURIFY_CONFIG: richExtensions.DOMPURIFY_CONFIG,

  SIMPLE_TARGET_FORMATS: pandocArgs.SIMPLE_TARGET_FORMATS,
  appendCommonOptions: pandocArgs.appendCommonOptions,
  appendPdfEngineOptions: pandocArgs.appendPdfEngineOptions,
  appendFooterVariable: pandocArgs.appendFooterVariable,
  buildPandocArgs: pandocArgs.buildPandocArgs,
  buildSimpleTargetArgs: pandocArgs.buildSimpleTargetArgs,

  toYamlDocument: dataExport.toYamlDocument,
  toTomlDocument: dataExport.toTomlDocument,
  yamlString: dataExport.yamlString,
  tomlString: dataExport.tomlString,

  formatIstDate: markdownBrand.formatIstDate,
  hasCiFrontBlock: markdownBrand.hasCiFrontBlock,
  buildFrontBlock: markdownBrand.buildFrontBlock,
  normalizeCodeFences: markdownBrand.normalizeCodeFences,
  applyMarkdownBrand: markdownBrand.applyMarkdownBrand,

  loadPresets: exportPresets.loadPresets,
  savePreset: exportPresets.savePreset,
  deletePreset: exportPresets.deletePreset,
  PRESET_KEY: exportPresets.PRESET_KEY,
  MAX_PRESETS: exportPresets.MAX_PRESETS,

  loadRecipes: batchRecipes.loadRecipes,
  saveRecipe: batchRecipes.saveRecipe,
  deleteRecipe: batchRecipes.deleteRecipe,
  RECIPES_KEY: batchRecipes.RECIPES_KEY,
  MAX_RECIPES: batchRecipes.MAX_RECIPES,

  parseQuery: workspaceSearch.parseQuery,
  snippetAround: workspaceSearch.snippetAround,
  countOccurrences: workspaceSearch.countOccurrences,
  hasTag: workspaceSearch.hasTag,
  hasWikilink: workspaceSearch.hasWikilink,
  scoreDocument: workspaceSearch.scoreDocument,
  searchWorkspace: workspaceSearch.search,
};
