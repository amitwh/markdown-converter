/**
 * TypeScript declarations for `@markdown-converter/core`.
 *
 * Mirrors `index.js`: every source module is exported both as a namespace
 * object (`aiSlop`, `lint`, `frontmatter`, …) and as flat named exports for
 * unambiguous symbols (`analyzeText`, `lintMarkdown`, `parseFrontmatter`, …).
 */

// ---------------------------------------------------------------------------
// AI slop detection
// ---------------------------------------------------------------------------

export type SlopSeverity = 'warning' | 'info';
export type SlopCategory = 'vocabulary' | 'phrase' | 'structure' | 'precision';

export interface SlopFinding {
  rule: string;
  category: SlopCategory;
  severity: SlopSeverity;
  message: string;
  suggestion: string;
  match: string;
  index: number;
  line: number;
  column: number;
}

export interface SlopStats {
  words: number;
  sentences: number;
  paragraphs: number;
  emDashes: number;
  emDashPer300Words: number;
  boldSpans: number;
  bulletItems: number;
  proseBlocks: number;
  triads: number;
}

export interface SlopSummary {
  total: number;
  warning: number;
  info: number;
}

export interface SlopAnalysis {
  findings: SlopFinding[];
  stats: SlopStats;
  summary: SlopSummary;
  score: number;
}

export interface AnalyzeOptions {
  maxWordsForUniformity?: number;
  uniformTolerance?: number;
  warningPenalty?: number;
  infoPenalty?: number;
}

export interface VocabularyEntry {
  rule: string;
  term: string;
  category: SlopCategory;
  severity: SlopSeverity;
  pattern: RegExp;
  message: string;
  suggestion: string;
}

export interface PhraseEntry {
  rule: string;
  category: SlopCategory;
  severity: SlopSeverity;
  pattern: RegExp;
  message: string;
  suggestion: string;
}

export interface OfflineRewriteChange {
  rule: string;
  index: number;
  before: string;
  after: string;
}

export interface OfflineRewriteResult {
  text: string;
  changed: boolean;
  changes: OfflineRewriteChange[];
}

export declare namespace aiSlop {
  export const SLOP_VOCABULARY: readonly VocabularyEntry[];
  export const SLOP_PHRASES: readonly PhraseEntry[];
  export const SLOP_PATTERN_SOURCE: string;
  export function getSlopRegex(): RegExp;
  export function analyzeText(markdown: string, options?: AnalyzeOptions): SlopAnalysis;
  export function formatReport(analysis: SlopAnalysis): string;
  export function buildRewriteSystemPrompt(): string;
  export function buildRewriteUserPrompt(text: string): string;
  export function offlineRewrite(markdown: string): OfflineRewriteResult;
  export function stripWrappingCodeFence(text: string): string;
}

// ---------------------------------------------------------------------------
// Markdown lint
// ---------------------------------------------------------------------------

export type LintSeverity = 'error' | 'warning' | 'info';

export interface LintFix {
  start: number;
  end: number;
  replacement: string;
}

export interface LintIssue {
  rule: string;
  severity: LintSeverity;
  message: string;
  line: number;
  column: number;
  endLine: number;
  fix?: LintFix;
}

export interface LintSummary {
  errors: number;
  warnings: number;
  infos: number;
  total: number;
}

export interface LintResult {
  issues: LintIssue[];
  summary: LintSummary;
}

export interface LintOptions {
  maxLineLength?: number;
  rules?: Record<string, boolean>;
}

export interface LintRuleMeta {
  severity: LintSeverity;
  title: string;
  description: string;
}

export declare namespace lint {
  export const LINT_RULES: Readonly<Record<string, Readonly<LintRuleMeta>>>;
  export function lintMarkdown(input: string, options?: LintOptions): LintResult;
  export function applyLintFix(text: string, issue: Pick<LintIssue, 'fix'>): string;
  export function lintSummary(issues: readonly Partial<LintIssue>[]): LintSummary;
}

// ---------------------------------------------------------------------------
// Frontmatter
// ---------------------------------------------------------------------------

export type FrontmatterValue = string | number | boolean | null | FrontmatterValue[];

export interface FrontmatterError {
  line: number;
  message: string;
}

export interface FrontmatterParseResult {
  hasFrontmatter: boolean;
  frontmatter: Record<string, FrontmatterValue> | null;
  raw: string;
  body: string;
  bodyOffset: number;
  delimiter: '---' | '...' | null;
  lineEnding: '\n' | '\r\n';
  errors: FrontmatterError[];
}

export interface FrontmatterSerializeOptions {
  lineEnding?: '\n' | '\r\n';
  delimiter?: '---' | '...';
}

export interface FrontmatterValidationError {
  key?: string;
  message: string;
}

export interface FrontmatterValidationResult {
  valid: boolean;
  errors: FrontmatterValidationError[];
}

export declare namespace frontmatter {
  export function parseFrontmatter(text: string): FrontmatterParseResult;
  export function serializeFrontmatter(
    object: Record<string, unknown>,
    options?: FrontmatterSerializeOptions
  ): string;
  export function updateFrontmatter(text: string, patch: Record<string, unknown>): string;
  export function validateFrontmatter(object: unknown): FrontmatterValidationResult;
  export function hasFrontmatter(text: string): boolean;
  export function formatFrontmatterValue(value: unknown): string;
}

// ---------------------------------------------------------------------------
// Shortcut map
// ---------------------------------------------------------------------------

export interface ParsedShortcut {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
  key: string;
}

export interface ShortcutDefinition {
  readonly label: string;
  readonly shortcut: string;
}

export interface ResolvedShortcut {
  id: string;
  label: string;
  shortcut: string;
  defaultShortcut: string;
  customised: boolean;
}

export interface ShortcutConflict {
  shortcut: string;
  ids: string[];
}

export interface SetShortcutResult {
  overrides: Record<string, string>;
  error: string | null;
}

export interface ShortcutLikeEvent {
  key?: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
}

export declare namespace shortcutMap {
  export const DEFAULT_SHORTCUTS: Readonly<Record<string, ShortcutDefinition>>;
  export function parseShortcut(input: unknown): ParsedShortcut | null;
  export function formatShortcut(input: unknown): string | null;
  export function normalizeShortcut(input: unknown): string | null;
  export function shortcutsEqual(a: unknown, b: unknown): boolean;
  export function resolveShortcuts(
    overrides?: Record<string, string>
  ): Record<string, ResolvedShortcut>;
  export function findConflicts(entries?: Record<string, ResolvedShortcut>): ShortcutConflict[];
  export function setShortcut(
    overrides: Record<string, string> | undefined,
    commandId: string,
    shortcut: string,
    options?: { allowConflict?: boolean }
  ): SetShortcutResult;
  export function resetShortcut(
    overrides: Record<string, string> | undefined,
    commandId?: string
  ): Record<string, string>;
  export function matchesShortcut(event: ShortcutLikeEvent | null, shortcut: unknown): boolean;
}

// ---------------------------------------------------------------------------
// Link graph
// ---------------------------------------------------------------------------

export interface WikiLinkRef {
  target: string;
  alias?: string;
  heading?: string;
}

export interface LinkGraphFile {
  path: string;
  text: string;
  title?: string;
}

export interface LinkGraphNode {
  id: string;
  label: string;
  path: string;
}

export interface LinkGraphEdge {
  source: string;
  target: string;
  count: number;
}

export interface UnresolvedLink {
  source: string;
  target: string;
}

export interface LinkGraph {
  nodes: LinkGraphNode[];
  edges: LinkGraphEdge[];
  unresolved: UnresolvedLink[];
  backlinks: Record<string, string[]>;
}

export interface LinkGraphOptions {
  getLabel?: (file: LinkGraphFile) => string;
  includeUnresolved?: boolean;
}

export declare namespace linkGraph {
  export function extractWikiLinks(text: string): WikiLinkRef[];
  export function resolveWikiTarget(
    target: string,
    files: Array<string | { path: string }>,
    fromPath?: string
  ): string | null;
  export function buildLinkGraph(files: LinkGraphFile[], options?: LinkGraphOptions): LinkGraph;
}

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

export interface TagIndex {
  tags: Record<string, string[]>;
  files: Record<string, string[]>;
  counts: Record<string, number>;
}

export declare namespace tags {
  export function normalizeTag(tag: string): string;
  export function isValidTag(tag: string): boolean;
  export function extractInlineTags(text: string): string[];
  export function extractFrontmatterTags(text: string): string[];
  export function extractTags(text: string): string[];
  export function buildTagIndex(files: Array<{ path: string; text: string }>): TagIndex;
}

// ---------------------------------------------------------------------------
// Writing stats
// ---------------------------------------------------------------------------

export interface WritingStatsOptions {
  wordsPerMinute?: number;
}

export interface WritingStats {
  wordCount: number;
  sentenceCount: number;
  syllableCount: number;
  readingTimeMinutes: number;
  fleschKincaidGrade: number | null;
  charCount: number;
}

export declare namespace writingStats {
  export function stripMarkdown(content: string): string;
  export function splitSentences(prose: string): string[];
  export function countSyllablesInWord(word: string): number;
  export function countSyllables(prose: string): number;
  export function countWords(prose: string): number;
  export function computeStats(content: string, opts?: WritingStatsOptions): WritingStats;
}

// ---------------------------------------------------------------------------
// Git conflict markers
// ---------------------------------------------------------------------------

export interface ConflictBlock {
  startLine: number;
  oursStartLine: number;
  baseLine: number | null;
  separatorLine: number;
  theirsStartLine: number;
  endLine: number;
  oursLabel: string;
  baseLabel: string;
  theirsLabel: string;
  oursLines: string[];
  theirsLines: string[];
  baseLines: string[];
  ours: string;
  theirs: string;
  base: string;
  raw: string;
}

export interface MalformedConflict {
  line: number;
  reason: string;
}

export interface ParsedConflictMarkers {
  eol: string;
  conflicts: ConflictBlock[];
  malformed: MalformedConflict[];
}

export interface ConflictSummary {
  count: number;
  oursLines: number;
  theirsLines: number;
  baseLines: number;
  malformedCount: number;
}

export type ConflictStrategy = 'ours' | 'theirs' | 'both';

export interface ResolveConflictOptions {
  bothSeparator?: string;
  bothOursFirst?: boolean;
}

export declare namespace gitConflict {
  export const CONFLICT_MARKERS: Readonly<{
    START: string;
    BASE: string;
    SEPARATOR: string;
    END: string;
  }>;
  export function hasConflictMarkers(content: string): boolean;
  export function parseConflictMarkers(content: string): ParsedConflictMarkers;
  export function resolveConflictMarkers(
    content: string,
    strategy: ConflictStrategy,
    options?: ResolveConflictOptions
  ): string;
  export function summarizeConflicts(content: string): ConflictSummary;
}

// ---------------------------------------------------------------------------
// Git graph log
// ---------------------------------------------------------------------------

export interface GitGraphEntry {
  graph: string;
  hash: string;
  date: string;
  author: string;
  decorations: string[];
  subject: string;
}

export interface DecorationInfo {
  type: 'head' | 'local' | 'remote' | 'tag' | 'other';
  name: string;
}

export interface GitGraphSummary {
  count: number;
  head: { hash: string; branch: string } | null;
  authors: string[];
}

export declare namespace gitGraph {
  export function parseDecorations(raw: string): string[];
  export function parseGitGraphLog(text: string): GitGraphEntry[];
  export function branchNameFromDecoration(decoration: string, remotes?: string[]): DecorationInfo;
  export function buildGraphSummary(entries: GitGraphEntry[]): GitGraphSummary;
}

// ---------------------------------------------------------------------------
// Link checker / document summary
// ---------------------------------------------------------------------------

export interface MarkdownLink {
  kind: 'link' | 'image';
  text: string;
  url: string;
  line: number;
  column: number;
  index: number;
}

export interface ClassifiedLink {
  type: 'external' | 'anchor' | 'mailto' | 'data' | 'relative' | 'absolute' | 'unknown';
  target: string;
}

export interface CheckedLink extends MarkdownLink {
  type: ClassifiedLink['type'];
  target: string;
  status: string;
  broken: boolean;
  reason?: string;
}

export interface LinkCheckCounts {
  total: number;
  external: number;
  relative: number;
  anchors: number;
  mailto: number;
  data: number;
  broken: number;
}

export interface LinkCheckResult {
  links: CheckedLink[];
  broken: CheckedLink[];
  counts: LinkCheckCounts;
}

export interface CheckLinksOptions {
  fileExists?: (path: string) => boolean;
  resolvePath?: (url: string, docPath: string | undefined) => string;
  docPath?: string;
}

export interface WorkspaceLinkFileResult {
  path: string;
  links: CheckedLink[];
  broken: CheckedLink[];
}

export interface WorkspaceLinkCheckResult {
  files: Record<string, WorkspaceLinkFileResult>;
  broken: Array<{ file: string; link: CheckedLink }>;
  totalLinks: number;
  totalBroken: number;
}

export interface DocumentSummary {
  words: number;
  chars: number;
  lines: number;
  headings: number;
  paragraphs: number;
  codeBlocks: number;
  links: number;
  images: number;
  tables: number;
  tasks: number;
  readingTimeMinutes: number;
  frontmatterKeys: string[];
}

export interface SummarizeDocumentOptions {
  wordsPerMinute?: number;
}

export declare namespace linkChecker {
  export function checkLinks(text: string, options?: CheckLinksOptions): LinkCheckResult;
  export function checkWorkspaceLinks(
    files: Array<{ path: string; text: string }>
  ): WorkspaceLinkCheckResult;
  export function summarizeDocument(
    text: string,
    options?: SummarizeDocumentOptions
  ): DocumentSummary;
  export function extractLinks(text: string): MarkdownLink[];
  export function classifyLink(url: string): ClassifiedLink;
}

// ---------------------------------------------------------------------------
// CSV conversion
// ---------------------------------------------------------------------------

export interface CsvToTableOptions {
  delimiter?: string;
  firstRowIsHeader?: boolean;
}

export declare namespace csv {
  export function parseCsvLine(line: string): string[];
  export function csvToMarkdownTable(csvText: string): string;
  export function detectDelimiter(text: string): string;
  export function parseRows(text: string, delimiter?: string): string[][];
  export function escapeCell(value: unknown): string;
  export function csvToTable(text: string, opts?: CsvToTableOptions): string;
  export function looksLikeCsv(text: string): boolean;
}

// ---------------------------------------------------------------------------
// Backlinks
// ---------------------------------------------------------------------------

export interface DirEntry {
  name: string;
  isDirectory: boolean;
  path: string;
}

export interface DirListing {
  entries: DirEntry[];
}

export interface BacklinkMatch {
  path: string;
  line: number;
  context: string;
}

export interface BacklinkScanLimits {
  maxDepth?: number;
  maxFiles?: number;
}

export declare namespace backlinks {
  export const MAX_DEPTH: number;
  export const MAX_FILES: number;
  export const MAX_FILE_BYTES: number;
  export function collectMarkdownFiles(
    rootDir: string,
    listDir: (dir: string) => Promise<DirListing | null> | DirListing | null,
    limits?: BacklinkScanLimits
  ): Promise<string[]>;
  export function extractOutgoingLinks(markdown: string): string[];
  export function findBacklinks(args: {
    docName: string;
    docPath?: string;
    files: string[];
    readFile: (path: string) => Promise<string | null> | string | null;
  }): Promise<BacklinkMatch[]>;
}

// ---------------------------------------------------------------------------
// Git unified diff parser
// ---------------------------------------------------------------------------

export interface DiffHunk {
  index: number;
  header: string;
  lines: string[];
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  section: string;
}

export interface DiffFile {
  oldPath: string;
  newPath: string;
  path: string;
  headerLines: string[];
  binary: boolean;
  hunks: DiffHunk[];
}

export interface HunkHeader {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  section: string;
}

export interface HunkStats {
  additions: number;
  deletions: number;
}

export declare namespace gitDiffParser {
  export function parseUnifiedDiff(diffText: string): DiffFile[];
  export function parseHunkHeader(line: string): HunkHeader | null;
  export function buildHunkPatch(file: DiffFile, hunk: DiffHunk): string;
  export function hunkStats(hunk: Pick<DiffHunk, 'lines'>): HunkStats;
}

// ---------------------------------------------------------------------------
// Line diff
// ---------------------------------------------------------------------------

export interface LineDiffEntry {
  type: 'added' | 'removed' | 'unchanged';
  text: string;
}

export declare namespace lineDiff {
  export function computeLineDiff(oldText: string, newText: string): LineDiffEntry[];
}

// ---------------------------------------------------------------------------
// Wiki links
// ---------------------------------------------------------------------------

export interface InjectedPathUtil {
  join(...parts: string[]): string;
  basename(path: string): string;
}

export declare namespace wikiLinks {
  export const WIKI_LINK_REGEX: RegExp;
  export function renderWikiLinksInHtml(html: string): string;
  export function resolveTargetPath(
    target: string,
    currentDir: string,
    pathUtil: InjectedPathUtil
  ): string | null;
  export function docNameFor(docPath: string, pathUtil: InjectedPathUtil): string | null;
}

// ---------------------------------------------------------------------------
// Rich blocks (task lists, tables, callouts)
// ---------------------------------------------------------------------------

export interface TaskListLine {
  line: number;
  checked: boolean;
  checkboxOffset: number;
}

export interface TaskToggleEdit {
  from: number;
  to: number;
  insert: string;
}

export interface MarkdownTableOptions {
  hasHeader?: boolean;
  alignment?: 'left' | 'center' | 'right';
}

export declare namespace richBlocks {
  export const TASK_ITEM_RE: RegExp;
  export const CALLOUT_TYPES: readonly string[];
  export const TABLE_ALIGNMENTS: readonly string[];
  export function findTaskListLines(markdown: string): TaskListLine[];
  export function getTaskToggleEdit(markdown: string, taskOrdinal: number): TaskToggleEdit | null;
  export function toggleTaskListItem(markdown: string, taskOrdinal: number): string;
  export function buildMarkdownTable(grid: unknown[][], options?: MarkdownTableOptions): string;
  export function buildCallout(type: string, content: string): string;
}

// ---------------------------------------------------------------------------
// Rich text extensions
// ---------------------------------------------------------------------------

export interface ImageToken {
  src?: string;
  alt?: string;
  title?: string;
  caption?: string;
  width?: string | number;
}

export declare namespace richExtensions {
  export const COLOR_PALETTE: Readonly<Record<string, string>>;
  export const DOMPURIFY_CONFIG: Readonly<Record<string, unknown>>;
  export function isValidColorName(name: string): boolean;
  export function isValidHexColor(hex: string): boolean;
  export function normalizeColorSpec(spec: string): { name: string } | { hex: string } | null;
  export function isValidImageWidth(value: string | number): boolean;
  export function normalizeSafeImageSrc(value: string): string | null;
  export function renderImageToken(token?: ImageToken): string;
  export function installRichSanitizerHooks(dompurifyInstance: {
    addHook(name: string, hook: (node: Element) => void): void;
  }): void;
}

// ---------------------------------------------------------------------------
// Pandoc arguments
// ---------------------------------------------------------------------------

export interface PandocCommonOptions {
  template?: string;
  metadata?: Record<string, string>;
  variables?: Record<string, string>;
  toc?: boolean;
  tocDepth?: number;
  numberSections?: boolean;
  citeproc?: boolean;
  bibliography?: string;
  csl?: string;
}

export interface PandocArgsParams {
  inputFile: string;
  outputFile: string;
  format?: string;
  options?: PandocCommonOptions;
}

export declare namespace pandocArgs {
  export const SIMPLE_TARGET_FORMATS: Readonly<Record<string, string>>;
  export function appendCommonOptions(args: string[], options?: PandocCommonOptions): void;
  export function appendPdfEngineOptions(
    args: string[],
    params?: { pdfEngine?: string; geometry?: string }
  ): void;
  export function appendFooterVariable(args: string[], footerText: string): void;
  export function buildPandocArgs(params: PandocArgsParams): string[];
  export function buildSimpleTargetArgs(
    inputFile: string,
    outputFile: string,
    format: string
  ): string[] | null;
}

// ---------------------------------------------------------------------------
// YAML / TOML data export
// ---------------------------------------------------------------------------

export interface DataExportDocument {
  title?: string;
  content?: string;
}

export declare namespace dataExport {
  export function toYamlDocument(doc?: DataExportDocument): string;
  export function toTomlDocument(doc?: DataExportDocument): string;
  export function yamlString(value: unknown): string;
  export function tomlString(value: unknown): string;
}

// ---------------------------------------------------------------------------
// Markdown branding
// ---------------------------------------------------------------------------

export interface MarkdownBrandOptions {
  docType?: string;
  status?: string;
  version?: string;
  date?: Date | string | number;
  owner?: string;
  appliesTo?: string;
  sourceName?: string;
  purpose?: string;
  title?: string;
}

export declare namespace markdownBrand {
  export function formatIstDate(date?: Date | string | number): string;
  export function hasCiFrontBlock(markdown: string): boolean;
  export function buildFrontBlock(options?: MarkdownBrandOptions): string;
  export function normalizeCodeFences(markdown: string): string;
  export function applyMarkdownBrand(markdown: string, options?: MarkdownBrandOptions): string;
}

// ---------------------------------------------------------------------------
// Export presets
// ---------------------------------------------------------------------------

export interface SettingsStore<T = unknown> {
  get(key: string, fallback: T): T;
  set(key: string, value: unknown): void;
}

export interface ExportPreset {
  id: string;
  name: string;
  format: string | null;
  options: Record<string, unknown>;
}

export declare namespace exportPresets {
  export const PRESET_KEY: string;
  export const MAX_PRESETS: number;
  export function loadPresets(store: SettingsStore): ExportPreset[];
  export function savePreset(
    store: SettingsStore,
    preset: Partial<ExportPreset> & { name: string }
  ): ExportPreset[];
  export function deletePreset(store: SettingsStore, presetId: string): ExportPreset[];
}

// ---------------------------------------------------------------------------
// Batch recipes
// ---------------------------------------------------------------------------

export interface BatchRecipe {
  id: string;
  name: string;
  format: string;
  inputFolder?: string;
  outputFolder?: string;
  includeSubfolders: boolean;
  options: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

export declare namespace batchRecipes {
  export const RECIPES_KEY: string;
  export const MAX_RECIPES: number;
  export const MAX_NAME_LENGTH: number;
  export function loadRecipes(store: SettingsStore): BatchRecipe[];
  export function saveRecipe(
    store: SettingsStore,
    recipe: Partial<BatchRecipe> & { name: string }
  ): BatchRecipe[];
  export function deleteRecipe(store: SettingsStore, recipeId: string): BatchRecipe[];
}

// ---------------------------------------------------------------------------
// Theme registry
// ---------------------------------------------------------------------------

export type ThemeCategory = 'light' | 'dark' | 'high-contrast' | 'seasonal';

export interface ThemeEntry {
  id: string;
  label: string;
  category: ThemeCategory;
  isDark: boolean;
}

export declare namespace themeRegistry {
  export function register(theme: ThemeEntry): ThemeEntry;
  export function unregister(id: string): boolean;
  export function list(): ThemeEntry[];
  export function get(id: string): ThemeEntry | null;
  export function categories(): ThemeCategory[];
  export function lightThemes(): ThemeEntry[];
  export function darkThemes(): ThemeEntry[];
  export function clear(): void;
}

// ---------------------------------------------------------------------------
// Workspace search
// ---------------------------------------------------------------------------

export interface ParsedQuery {
  terms: string[];
  phrases: string[];
  tags: string[];
  links: string[];
}

export interface WorkspaceFile {
  path: string;
  content: string;
  mtimeMs?: number;
}

export interface SearchDocumentResult {
  score: number;
  matchedTerms: string[];
  matchedTags: string[];
  matchedLinks: string[];
  snippet: string;
}

export interface WorkspaceSearchResult extends SearchDocumentResult {
  filePath: string;
}

export declare namespace workspaceSearch {
  export function parseQuery(raw: string): ParsedQuery;
  export function snippetAround(content: string, term: string, radius?: number): string;
  export function countOccurrences(haystack: string, needle: string): number;
  export function hasTag(content: string, tag: string): boolean;
  export function hasWikilink(content: string, link: string): boolean;
  export function scoreDocument(args: {
    content: string;
    parsed: ParsedQuery;
    mtimeMs?: number;
    nowMs?: number;
  }): SearchDocumentResult | null;
  export function search(args: {
    query: string;
    files: WorkspaceFile[];
    limit?: number;
    nowMs?: number;
  }): WorkspaceSearchResult[];
}

// ---------------------------------------------------------------------------
// Flat named exports
// ---------------------------------------------------------------------------

export declare const SLOP_VOCABULARY: readonly VocabularyEntry[];
export declare const SLOP_PHRASES: readonly PhraseEntry[];
export declare const SLOP_PATTERN_SOURCE: string;
export declare function getSlopRegex(): RegExp;
export declare function analyzeText(markdown: string, options?: AnalyzeOptions): SlopAnalysis;
export declare const analyzeAiSlop: typeof analyzeText;
export declare function formatReport(analysis: SlopAnalysis): string;
export declare function stripWrappingCodeFence(text: string): string;
export declare function buildRewriteSystemPrompt(): string;
export declare function buildRewriteUserPrompt(text: string): string;
export declare function offlineRewrite(markdown: string): OfflineRewriteResult;

export declare const LINT_RULES: Readonly<Record<string, Readonly<LintRuleMeta>>>;
export declare function lintMarkdown(input: string, options?: LintOptions): LintResult;
export declare function applyLintFix(text: string, issue: Pick<LintIssue, 'fix'>): string;
export declare function lintSummary(issues: readonly Partial<LintIssue>[]): LintSummary;

export declare function parseFrontmatter(text: string): FrontmatterParseResult;
export declare function serializeFrontmatter(
  object: Record<string, unknown>,
  options?: FrontmatterSerializeOptions
): string;
export declare function updateFrontmatter(text: string, patch: Record<string, unknown>): string;
export declare function validateFrontmatter(object: unknown): FrontmatterValidationResult;
export declare function hasFrontmatter(text: string): boolean;
export declare function formatFrontmatterValue(value: unknown): string;

export declare const DEFAULT_SHORTCUTS: Readonly<Record<string, ShortcutDefinition>>;
export declare function parseShortcut(input: unknown): ParsedShortcut | null;
export declare function formatShortcut(input: unknown): string | null;
export declare function normalizeShortcut(input: unknown): string | null;
export declare function shortcutsEqual(a: unknown, b: unknown): boolean;
export declare function resolveShortcuts(
  overrides?: Record<string, string>
): Record<string, ResolvedShortcut>;
export declare function findConflicts(
  entries?: Record<string, ResolvedShortcut>
): ShortcutConflict[];
export declare function setShortcut(
  overrides: Record<string, string> | undefined,
  commandId: string,
  shortcut: string,
  options?: { allowConflict?: boolean }
): SetShortcutResult;
export declare function resetShortcut(
  overrides: Record<string, string> | undefined,
  commandId?: string
): Record<string, string>;
export declare function matchesShortcut(
  event: ShortcutLikeEvent | null,
  shortcut: unknown
): boolean;

export declare function extractWikiLinks(text: string): WikiLinkRef[];
export declare function resolveWikiTarget(
  target: string,
  files: Array<string | { path: string }>,
  fromPath?: string
): string | null;
export declare function buildLinkGraph(
  files: LinkGraphFile[],
  options?: LinkGraphOptions
): LinkGraph;

export declare function normalizeTag(tag: string): string;
export declare function isValidTag(tag: string): boolean;
export declare function extractInlineTags(text: string): string[];
export declare function extractFrontmatterTags(text: string): string[];
export declare function extractTags(text: string): string[];
export declare function buildTagIndex(files: Array<{ path: string; text: string }>): TagIndex;

export declare function stripMarkdown(content: string): string;
export declare function splitSentences(prose: string): string[];
export declare function countSyllablesInWord(word: string): number;
export declare function countSyllables(prose: string): number;
export declare function countWords(prose: string): number;
export declare function computeStats(content: string, opts?: WritingStatsOptions): WritingStats;

export declare const CONFLICT_MARKERS: Readonly<{
  START: string;
  BASE: string;
  SEPARATOR: string;
  END: string;
}>;
export declare function hasConflictMarkers(content: string): boolean;
export declare function parseConflictMarkers(content: string): ParsedConflictMarkers;
export declare function resolveConflictMarkers(
  content: string,
  strategy: ConflictStrategy,
  options?: ResolveConflictOptions
): string;
export declare function summarizeConflicts(content: string): ConflictSummary;

export declare function parseDecorations(raw: string): string[];
export declare function parseGitGraphLog(text: string): GitGraphEntry[];
export declare function branchNameFromDecoration(
  decoration: string,
  remotes?: string[]
): DecorationInfo;
export declare function buildGraphSummary(entries: GitGraphEntry[]): GitGraphSummary;

export declare function checkLinks(text: string, options?: CheckLinksOptions): LinkCheckResult;
export declare function checkWorkspaceLinks(
  files: Array<{ path: string; text: string }>
): WorkspaceLinkCheckResult;
export declare function summarizeDocument(
  text: string,
  options?: SummarizeDocumentOptions
): DocumentSummary;
export declare function extractLinks(text: string): MarkdownLink[];
export declare function classifyLink(url: string): ClassifiedLink;

export declare function parseCsvLine(line: string): string[];
export declare function csvToMarkdownTable(csvText: string): string;
export declare function detectDelimiter(text: string): string;
export declare function parseRows(text: string, delimiter?: string): string[][];
export declare function escapeCell(value: unknown): string;
export declare function csvToTable(text: string, opts?: CsvToTableOptions): string;
export declare function looksLikeCsv(text: string): boolean;

export declare const MAX_DEPTH: number;
export declare const MAX_FILES: number;
export declare const MAX_FILE_BYTES: number;
export declare function collectMarkdownFiles(
  rootDir: string,
  listDir: (dir: string) => Promise<DirListing | null> | DirListing | null,
  limits?: BacklinkScanLimits
): Promise<string[]>;
export declare function extractOutgoingLinks(markdown: string): string[];
export declare function findBacklinks(args: {
  docName: string;
  docPath?: string;
  files: string[];
  readFile: (path: string) => Promise<string | null> | string | null;
}): Promise<BacklinkMatch[]>;

export declare function parseUnifiedDiff(diffText: string): DiffFile[];
export declare function parseHunkHeader(line: string): HunkHeader | null;
export declare function buildHunkPatch(file: DiffFile, hunk: DiffHunk): string;
export declare function hunkStats(hunk: Pick<DiffHunk, 'lines'>): HunkStats;
export declare function computeLineDiff(oldText: string, newText: string): LineDiffEntry[];

export declare function renderWikiLinksInHtml(html: string): string;
export declare function resolveTargetPath(
  target: string,
  currentDir: string,
  pathUtil: InjectedPathUtil
): string | null;
export declare function docNameFor(docPath: string, pathUtil: InjectedPathUtil): string | null;

export declare const CALLOUT_TYPES: readonly string[];
export declare const TABLE_ALIGNMENTS: readonly string[];
export declare function findTaskListLines(markdown: string): TaskListLine[];
export declare function getTaskToggleEdit(
  markdown: string,
  taskOrdinal: number
): TaskToggleEdit | null;
export declare function toggleTaskListItem(markdown: string, taskOrdinal: number): string;
export declare function buildMarkdownTable(
  grid: unknown[][],
  options?: MarkdownTableOptions
): string;
export declare function buildCallout(type: string, content: string): string;

export declare const COLOR_PALETTE: Readonly<Record<string, string>>;
export declare const DOMPURIFY_CONFIG: Readonly<Record<string, unknown>>;
export declare function isValidColorName(name: string): boolean;
export declare function isValidHexColor(hex: string): boolean;
export declare function normalizeColorSpec(spec: string): { name: string } | { hex: string } | null;
export declare function isValidImageWidth(value: string | number): boolean;
export declare function normalizeSafeImageSrc(value: string): string | null;
export declare function renderImageToken(token?: ImageToken): string;

export declare const SIMPLE_TARGET_FORMATS: Readonly<Record<string, string>>;
export declare function appendCommonOptions(args: string[], options?: PandocCommonOptions): void;
export declare function appendPdfEngineOptions(
  args: string[],
  params?: { pdfEngine?: string; geometry?: string }
): void;
export declare function appendFooterVariable(args: string[], footerText: string): void;
export declare function buildPandocArgs(params: PandocArgsParams): string[];
export declare function buildSimpleTargetArgs(
  inputFile: string,
  outputFile: string,
  format: string
): string[] | null;

export declare function toYamlDocument(doc?: DataExportDocument): string;
export declare function toTomlDocument(doc?: DataExportDocument): string;
export declare function yamlString(value: unknown): string;
export declare function tomlString(value: unknown): string;

export declare function formatIstDate(date?: Date | string | number): string;
export declare function hasCiFrontBlock(markdown: string): boolean;
export declare function buildFrontBlock(options?: MarkdownBrandOptions): string;
export declare function normalizeCodeFences(markdown: string): string;
export declare function applyMarkdownBrand(
  markdown: string,
  options?: MarkdownBrandOptions
): string;

export declare const PRESET_KEY: string;
export declare const MAX_PRESETS: number;
export declare function loadPresets(store: SettingsStore): ExportPreset[];
export declare function savePreset(
  store: SettingsStore,
  preset: Partial<ExportPreset> & { name: string }
): ExportPreset[];
export declare function deletePreset(store: SettingsStore, presetId: string): ExportPreset[];

export declare const RECIPES_KEY: string;
export declare const MAX_RECIPES: number;
export declare function loadRecipes(store: SettingsStore): BatchRecipe[];
export declare function saveRecipe(
  store: SettingsStore,
  recipe: Partial<BatchRecipe> & { name: string }
): BatchRecipe[];
export declare function deleteRecipe(store: SettingsStore, recipeId: string): BatchRecipe[];

export declare function parseQuery(raw: string): ParsedQuery;
export declare function snippetAround(content: string, term: string, radius?: number): string;
export declare function countOccurrences(haystack: string, needle: string): number;
export declare function hasTag(content: string, tag: string): boolean;
export declare function hasWikilink(content: string, link: string): boolean;
export declare function scoreDocument(args: {
  content: string;
  parsed: ParsedQuery;
  mtimeMs?: number;
  nowMs?: number;
}): SearchDocumentResult | null;
export declare function searchWorkspace(args: {
  query: string;
  files: WorkspaceFile[];
  limit?: number;
  nowMs?: number;
}): WorkspaceSearchResult[];
