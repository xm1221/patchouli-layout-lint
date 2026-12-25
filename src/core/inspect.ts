import { AssetStore, normalizeAssetPath, resourceLocationToAssetPath } from "./assets";
import { loadBooks, resolveMessageValue, type LoadedBook } from "./books";
import { layoutPage } from "./layout";
import type {
  BookReport,
  EntryReport,
  Issue,
  IssueCategory,
  LintReport,
  LintSettings,
  PageReport,
  ScanOptions,
  Severity,
  SourceLayer,
} from "./types";
import { TOOL_VERSION } from "./version";

export const DEFAULT_SETTINGS: LintSettings = {
  minScale: 0.85,
  overlapTolerance: 0.75,
  overflowTolerance: 0.75,
  includeInfo: true,
  strictTranslations: false,
};

export const DEFAULT_SCAN_OPTIONS: ScanOptions = {
  minScale: DEFAULT_SETTINGS.minScale,
  overlapTolerance: DEFAULT_SETTINGS.overlapTolerance,
  overflowTolerance: DEFAULT_SETTINGS.overflowTolerance,
  strictTranslations: false,
  includeInfo: true,
  embedTextures: true,
  toolVersion: TOOL_VERSION,
};

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

function issueForProblem(
  book: LoadedBook,
  problem: LoadedBook["problems"][number],
  index: number,
): Issue {
  return {
    id: `${book.config.id}:${book.locale}:${problem.entryId}:${problem.code}:${index}`,
    code: problem.code,
    category: "structure",
    severity: problem.code === "invalid-json" ? "error" : "warning",
    message: problem.message,
    suggestion: "修复对应 JSON 文件后重新扫描。",
    bookId: book.config.id,
    locale: book.locale,
    entryId: problem.entryId,
    entryName: problem.entryId,
    pageIndex: problem.pageIndex ?? 0,
    pageNumber: (problem.pageIndex ?? 0) + 1,
    pageType: "unknown",
    source: problem.source,
  };
}

function emptySeverityCounts(): Record<Severity, number> {
  return { error: 0, warning: 0, info: 0 };
}

function emptyCategoryCounts(): Record<IssueCategory, number> {
  return { overflow: 0, overlap: 0, "small-text": 0, content: 0, structure: 0 };
}

function inspectBook(
  store: AssetStore,
  book: LoadedBook,
  settings: LintSettings,
): { report: BookReport; textures: string[] } {
  const issues: Issue[] = book.problems.map((problem, index) => issueForProblem(book, problem, index));
  const entries: EntryReport[] = [];
  const resources = new Set<string>([
    book.config.bookTexture,
    book.config.fillerTexture,
    book.config.craftingTexture,
  ]);

  for (const entry of book.entries) {
    const pages: PageReport[] = [];
    entry.pages.forEach((page, pageIndex) => {
      const result = layoutPage(
        book,
        entry,
        page,
        pageIndex,
        entry.source,
        settings,
        (path) => store.json(path),
      );
      for (const element of result.elements) {
        if (element.resource) resources.add(element.resource);
      }
      const pageIssues = result.issues.filter((issue) => settings.includeInfo || issue.severity !== "info");
      issues.push(...pageIssues);
      pages.push({
        index: pageIndex,
        number: pageIndex + 1,
        type: page.type,
        source: entry.source,
        elements: result.elements,
        issues: pageIssues,
      });
    });
    entries.push({
      id: entry.id,
      name: resolveEntryName(book, entry),
      category: typeof entry.json.category === "string" ? entry.json.category : undefined,
      source: entry.source,
      pages,
    });
  }

  const filteredIssues = issues.filter((issue) => settings.includeInfo || issue.severity !== "info");
  filteredIssues.sort(
    (a, b) =>
      a.entryId.localeCompare(b.entryId) ||
      a.pageIndex - b.pageIndex ||
      severityRank(a.severity) - severityRank(b.severity) ||
      a.code.localeCompare(b.code),
  );

  return {
    report: {
      id: book.config.id,
      name: book.config.name,
      locale: book.locale,
      config: book.config,
      entries,
      issues: filteredIssues,
    },
    textures: [...resources],
  };
}

function severityRank(severity: Severity): number {
  return severity === "error" ? 0 : severity === "warning" ? 1 : 2;
}

function resolveEntryName(book: LoadedBook, entry: LoadedBook["entries"][number]): string {
  return resolveMessageValue(entry.json.name ?? entry.id, book.lang, book.config.i18n, () => undefined);
}

function collectTextureData(
  store: AssetStore,
  resources: Iterable<string>,
): Record<string, string> {
  const textures: Record<string, string> = {};
  for (const resource of resources) {
    if (!resource) continue;
    const path = normalizeAssetPath(resourceLocationToAssetPath(resource));
    if (textures[path]) continue;
    const file = store.get(path);
    if (!file) continue;
    const lower = path.toLowerCase();
    const mime = lower.endsWith(".jpg") || lower.endsWith(".jpeg") ? "image/jpeg" : "image/png";
    textures[path] = `data:${mime};base64,${bytesToBase64(file.bytes)}`;
  }
  return textures;
}

export function inspectStore(store: AssetStore, options: Partial<ScanOptions> = {}): LintReport {
  const scanOptions: ScanOptions = { ...DEFAULT_SCAN_OPTIONS, ...options };
  const settings: LintSettings = {
    minScale: scanOptions.minScale,
    overlapTolerance: scanOptions.overlapTolerance,
    overflowTolerance: scanOptions.overflowTolerance,
    includeInfo: scanOptions.includeInfo,
    strictTranslations: scanOptions.strictTranslations,
  };

  const loadedBooks = loadBooks(store, scanOptions);
  const books: BookReport[] = [];
  const resourceNames = new Set<string>();
  for (const loaded of loadedBooks) {
    const { report, textures } = inspectBook(store, loaded, settings);
    books.push(report);
    for (const resource of textures) resourceNames.add(resource);
  }

  const bySeverity = emptySeverityCounts();
  const byCategory = emptyCategoryCounts();
  let entryCount = 0;
  let pageCount = 0;
  for (const book of books) {
    entryCount += book.entries.length;
    for (const entry of book.entries) pageCount += entry.pages.length;
    for (const issue of book.issues) {
      bySeverity[issue.severity] += 1;
      byCategory[issue.category] += 1;
    }
  }

  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    toolVersion: scanOptions.toolVersion,
    layers: store.layers.map((layer) => ({
      name: layer.name,
      kind: layer.kind,
      fileCount: layer.files.size,
      priority: layer.priority,
    })),
    settings,
    books,
    textures: scanOptions.embedTextures ? collectTextureData(store, resourceNames) : {},
    summary: {
      bookCount: books.length,
      entryCount,
      pageCount,
      issueCount: bySeverity.error + bySeverity.warning + bySeverity.info,
      bySeverity,
      byCategory,
    },
  };
}

export function inspectLayers(layers: SourceLayer[], options: Partial<ScanOptions> = {}): LintReport {
  return inspectStore(new AssetStore(layers), options);
}
