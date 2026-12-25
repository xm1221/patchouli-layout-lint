import type { LoadedBook, LoadedEntry } from "../src/core/books";
import { layoutPage, type LayoutResult } from "../src/core/layout";
import { DEFAULT_MACROS } from "../src/core/text";
import type {
  BookConfig,
  BookTemplateJson,
  EntryJson,
  LintSettings,
  PageJson,
} from "../src/core/types";

export const TEST_SETTINGS: LintSettings = {
  minScale: 0.85,
  overlapTolerance: 0.75,
  overflowTolerance: 0.75,
  includeInfo: true,
  strictTranslations: false,
};

export interface MakeBookOptions {
  config?: Partial<BookConfig>;
  lang?: Record<string, string>;
  templates?: Record<string, BookTemplateJson>;
  locale?: string;
}

export function makeBook(options: MakeBookOptions = {}): LoadedBook {
  const config: BookConfig = {
    id: "demo:guide",
    namespace: "demo",
    path: "guide",
    nameKey: "demo.book",
    name: "Demo Guide",
    i18n: true,
    bookTexture: "demo:textures/gui/book.png",
    fillerTexture: "demo:textures/gui/filler.png",
    craftingTexture: "minecraft:textures/gui/crafting.png",
    textColor: "#000000",
    headerColor: "#333333",
    linkColor: "#0000ee",
    useBlockyFont: false,
    overflowMode: "RESIZE",
    macros: { ...DEFAULT_MACROS },
    showProgress: true,
    raw: {},
    ...options.config,
  };
  const templates = new Map<string, BookTemplateJson>();
  for (const [id, template] of Object.entries(options.templates ?? {})) {
    templates.set(id, template);
    if (!id.includes(":")) templates.set(`${config.namespace}:${id}`, template);
  }
  return {
    config,
    locale: options.locale ?? "en_us",
    lang: options.lang ?? {},
    entries: [],
    templates,
    templateSources: new Map(),
    problems: [],
  };
}

export interface MakeEntryOptions {
  name?: string;
  category?: string;
  pages?: Array<PageJson | string>;
  id?: string;
}

export function makeEntry(book: LoadedBook, id: string, options: MakeEntryOptions = {}): LoadedEntry {
  const entryId = id.includes(":") ? id : `${book.config.namespace}:${id}`;
  const pages: PageJson[] = (options.pages ?? []).map((page) =>
    typeof page === "string" ? { type: "patchouli:text", text: page } : { ...page },
  );
  const json: EntryJson = {
    name: options.name ?? options.id ?? id,
    ...(options.category ? { category: options.category } : {}),
    pages,
  };
  return {
    id: entryId,
    path: `assets/${book.config.namespace}/patchouli_books/${book.config.path}/${book.locale}/entries/${id}.json`,
    source: "test",
    json,
    pages,
  };
}

export function layoutOn(
  book: LoadedBook,
  entry: LoadedEntry,
  pageIndex = 0,
  settings: Partial<LintSettings> = {},
  lookup?: (path: string) => unknown,
): LayoutResult {
  return layoutPage(
    book,
    entry,
    entry.pages[pageIndex]!,
    pageIndex,
    entry.source,
    { ...TEST_SETTINGS, ...settings },
    lookup,
  );
}
