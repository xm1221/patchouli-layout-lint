export const PAGE_WIDTH = 116;
export const PAGE_HEIGHT = 156;
export const FULL_WIDTH = 272;
export const FULL_HEIGHT = 180;
export const LEFT_PAGE_X = 15;
export const RIGHT_PAGE_X = 141;
export const TOP_PADDING = 18;
export const TEXT_LINE_HEIGHT = 9;
export const BASE_FONT_HEIGHT = 8;

export type OverflowMode = "RESIZE" | "TRUNCATE" | "OVERFLOW";
export type Severity = "error" | "warning" | "info";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TextStyle {
  color: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  obfuscated: boolean;
}

export interface LayoutWord {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
  style: TextStyle;
}

export interface TextMetrics {
  mode: OverflowMode;
  scale: number;
  iterations: number;
  pageWidth: number;
  baseWidth: number;
  lineHeight: number;
  lineCount: number;
  availableHeight: number;
  usedHeight: number;
  overflow: number;
  truncatedLines: number;
  forcedBreaks: number;
}

export type PageElementKind =
  | "text"
  | "header"
  | "separator"
  | "image"
  | "pattern"
  | "item"
  | "recipe"
  | "frame"
  | "entity"
  | "button"
  | "placeholder";

export type PageElementRole =
  | "text"
  | "visual"
  | "background"
  | "decoration"
  | "nonvisual";

export interface PatternInfo {
  signatures: string[];
  startDirections: string[];
  strokeOrder: boolean;
}

export interface PageElement {
  id: string;
  kind: PageElementKind;
  role: PageElementRole;
  bounds: Rect;
  label: string;
  content?: string;
  plain?: string;
  color?: string;
  resource?: string;
  words?: LayoutWord[];
  metrics?: TextMetrics;
  pattern?: PatternInfo;
  sourceComponent?: string;
}

export type IssueCode =
  | "text-overflow"
  | "box-overflow"
  | "text-overlap"
  | "text-asset-overlap"
  | "font-too-small"
  | "text-truncated"
  | "missing-translation"
  | "unknown-template"
  | "unknown-page"
  | "empty-page"
  | "invalid-json"
  | "missing-asset";

export type IssueCategory =
  | "overflow"
  | "overlap"
  | "small-text"
  | "content"
  | "structure";

export interface Issue {
  id: string;
  code: IssueCode;
  category: IssueCategory;
  severity: Severity;
  message: string;
  suggestion?: string;
  bookId: string;
  locale: string;
  entryId: string;
  entryName: string;
  pageIndex: number;
  pageNumber: number;
  pageType: string;
  source: string;
  bounds?: Rect;
  relatedElementIds?: string[];
  excerpt?: string;
  metrics?: Partial<TextMetrics>;
}

export interface TemplateComponentJson {
  type?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  scale?: number;
  text?: unknown;
  title?: unknown;
  color?: unknown;
  guard?: unknown;
  group?: unknown;
  class?: string;
  image?: string;
  item?: string;
  patterns?: unknown;
  stroke_order?: unknown;
  max_width?: number;
  line_height?: number;
  [key: string]: unknown;
}

export interface BookTemplateJson {
  processor?: string;
  components?: TemplateComponentJson[];
  include?: TemplateComponentJson[];
  [key: string]: unknown;
}

export interface BookConfig {
  id: string;
  namespace: string;
  path: string;
  nameKey: string;
  name: string;
  i18n: boolean;
  bookTexture: string;
  fillerTexture: string;
  craftingTexture: string;
  textColor: string;
  headerColor: string;
  linkColor: string;
  useBlockyFont: boolean;
  overflowMode: OverflowMode;
  macros: Record<string, string>;
  showProgress: boolean;
  raw: Record<string, unknown>;
}

export interface PageJson {
  type: string;
  text?: unknown;
  title?: unknown;
  name?: unknown;
  header?: unknown;
  input?: unknown;
  output?: unknown;
  op_id?: unknown;
  recipe?: unknown;
  recipe2?: unknown;
  recipes?: unknown;
  shapeless?: unknown;
  patterns?: unknown;
  stroke_order?: unknown;
  items?: unknown;
  entries?: unknown;
  item?: unknown;
  entity?: unknown;
  url?: unknown;
  link_text?: unknown;
  multiblock_id?: unknown;
  template?: string;
  [key: string]: unknown;
}

export interface EntryJson {
  name?: unknown;
  category?: string;
  icon?: unknown;
  pages?: unknown[];
  [key: string]: unknown;
}

export interface SourceLayer {
  name: string;
  kind: "directory" | "jar" | "zip" | "browser" | "memory";
  priority: number;
  files: Map<string, SourceFile>;
  metadata?: Record<string, unknown>;
}

export interface SourceFile {
  path: string;
  bytes: Uint8Array;
  layer: string;
  priority: number;
}

export interface BookSummary {
  id: string;
  name: string;
  locale: string;
  entryCount: number;
  pageCount: number;
  issueCounts: Record<Severity, number>;
}

export interface EntryReport {
  id: string;
  name: string;
  category?: string;
  source: string;
  pages: PageReport[];
}

export interface PageReport {
  index: number;
  number: number;
  type: string;
  source: string;
  elements: PageElement[];
  issues: Issue[];
}

export interface BookReport {
  id: string;
  name: string;
  locale: string;
  config: BookConfig;
  entries: EntryReport[];
  issues: Issue[];
}

export interface LintSettings {
  minScale: number;
  overlapTolerance: number;
  overflowTolerance: number;
  includeInfo: boolean;
  strictTranslations: boolean;
}

export interface LintReport {
  schemaVersion: 1;
  generatedAt: string;
  toolVersion: string;
  layers: Array<{ name: string; kind: string; fileCount: number; priority: number }>;
  settings: LintSettings;
  books: BookReport[];
  textures: Record<string, string>;
  summary: {
    bookCount: number;
    entryCount: number;
    pageCount: number;
    issueCount: number;
    bySeverity: Record<Severity, number>;
    byCategory: Record<IssueCategory, number>;
  };
}

export interface ScanOptions {
  locales?: string[];
  minScale: number;
  overlapTolerance: number;
  overflowTolerance: number;
  defaultOverflowMode?: OverflowMode;
  strictTranslations: boolean;
  includeInfo: boolean;
  embedTextures: boolean;
  toolVersion: string;
}
