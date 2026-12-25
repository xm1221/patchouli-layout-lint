import { AssetStore, normalizeAssetPath, resourceLocationToAssetPath } from "./assets";
import { DEFAULT_MACROS } from "./text";
import type {
  BookConfig,
  BookTemplateJson,
  EntryJson,
  OverflowMode,
  PageJson,
  ScanOptions,
} from "./types";

const textDecoder = new TextDecoder("utf-8");

export interface LoadedEntry {
  id: string;
  path: string;
  source: string;
  json: EntryJson;
  pages: PageJson[];
}

export interface LoadedBook {
  config: BookConfig;
  locale: string;
  lang: Record<string, string>;
  entries: LoadedEntry[];
  templates: Map<string, BookTemplateJson>;
  templateSources: Map<string, string>;
  problems: LoadProblem[];
}

export interface LoadProblem {
  code: "invalid-json" | "unknown-template";
  entryId: string;
  source: string;
  pageIndex?: number;
  message: string;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function parseColor(value: unknown, fallback: string): string {
  let raw = asString(value, fallback).replace(/^#/, "");
  if (!/^[0-9a-f]{1,6}$/i.test(raw)) raw = fallback;
  raw = raw.padStart(6, "0").slice(-6);
  return `#${raw.toLowerCase()}`;
}

function parseOverflowMode(value: unknown, fallback: OverflowMode): OverflowMode {
  const normalized = asString(value).toUpperCase();
  return normalized === "RESIZE" || normalized === "TRUNCATE" || normalized === "OVERFLOW"
    ? normalized
    : fallback;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseBookConfig(
  store: AssetStore,
  id: string,
  namespace: string,
  path: string,
  rawJson: Record<string, unknown>,
  options: ScanOptions,
  hasExplicitBookJson: boolean,
): BookConfig {
  const macros: Record<string, string> = {
    ...DEFAULT_MACROS,
    ...Object.fromEntries(
      Object.entries(asRecord(rawJson.macros)).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
    ),
  };
  return {
    id,
    namespace,
    path,
    nameKey: asString(rawJson.name, id),
    name: asString(rawJson.name, id),
    // Patchouli defaults i18n to false when book.json omits it. An implicit book
    // (no book.json in any imported layer) is our own fallback for addons whose
    // resources were imported without the base mod jar: default it to true so
    // translation keys resolve instead of showing raw keys everywhere.
    i18n: rawJson.i18n === true || !hasExplicitBookJson,
    bookTexture: asString(rawJson.book_texture, "patchouli:textures/gui/book_brown.png"),
    fillerTexture: asString(rawJson.filler_texture, "patchouli:textures/gui/page_filler.png"),
    craftingTexture: asString(rawJson.crafting_texture, "patchouli:textures/gui/crafting.png"),
    textColor: parseColor(rawJson.text_color, "000000"),
    headerColor: parseColor(rawJson.header_color, "333333"),
    linkColor: parseColor(rawJson.link_color, "0000EE"),
    useBlockyFont: rawJson.use_blocky_font === true,
    // An explicit CLI/UI override wins over the per-book setting; otherwise
    // Patchouli falls back to the default RESIZE mode.
    overflowMode: options.defaultOverflowMode ?? parseOverflowMode(rawJson.text_overflow_mode, "RESIZE"),
    macros,
    showProgress: rawJson.show_progress !== false,
    raw: rawJson,
  };
}

function collectBookDescriptors(store: AssetStore): Array<{
  id: string;
  namespace: string;
  path: string;
  bookJson: Record<string, unknown>;
  hasExplicitBookJson: boolean;
  bookJsonPath?: string;
  bookJsonProblem?: LoadProblem;
}> {
  const descriptors = new Map<
    string,
    {
      id: string;
      namespace: string;
      path: string;
      bookJson: Record<string, unknown>;
      hasExplicitBookJson: boolean;
      bookJsonPath?: string;
      bookJsonProblem?: LoadProblem;
    }
  >();
  for (const path of store.paths()) {
    const match = /^(?:data|assets)\/([^/]+)\/patchouli_books\/(.+)\/book\.json$/.exec(path);
    if (!match) continue;
    const namespace = match[1]!;
    const bookPath = match[2]!;
    const id = `${namespace}:${bookPath}`;
    if (!descriptors.has(id) || path.startsWith("data/")) {
      let bookJson: Record<string, unknown> = {};
      let bookJsonProblem: LoadProblem | undefined;
      try {
        bookJson = asRecord(store.json<unknown>(path));
      } catch (error) {
        bookJsonProblem = {
          code: "invalid-json",
          entryId: `${namespace}:book.json`,
          source: path,
          message: `book.json 解析失败：${(error as Error).message}`,
        };
      }
      descriptors.set(id, {
        id,
        namespace,
        path: bookPath,
        bookJson,
        hasExplicitBookJson: true,
        bookJsonPath: path,
        bookJsonProblem,
      });
    }
  }

  const implicitPattern =
    /^assets\/([^/]+)\/patchouli_books\/(.+)\/[a-z0-9_]+\/(?:entries|templates|categories)\//i;
  for (const path of store.paths()) {
    const match = implicitPattern.exec(path);
    if (!match) continue;
    const namespace = match[1]!;
    const bookPath = match[2]!;
    const id = `${namespace}:${bookPath}`;
    if (!descriptors.has(id)) {
      descriptors.set(id, {
        id,
        namespace,
        path: bookPath,
        bookJson: {},
        hasExplicitBookJson: false,
      });
    }
  }
  return [...descriptors.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function discoverLocales(store: AssetStore, namespace: string, bookPath: string): string[] {
  const prefix = `assets/${namespace}/patchouli_books/${bookPath}/`;
  const locales = new Set<string>();
  for (const path of store.paths()) {
    if (!path.startsWith(prefix)) continue;
    const rest = path.slice(prefix.length).split("/");
    if (rest.length < 3) continue;
    if (!["entries", "templates", "categories"].includes(rest[1] ?? "")) continue;
    if (/^[a-z0-9_]+$/i.test(rest[0] ?? "")) locales.add(rest[0]!);
  }
  return [...locales].sort((a, b) => {
    if (a === "en_us") return -1;
    if (b === "en_us") return 1;
    return a.localeCompare(b);
  });
}

function sortLocales(locales: Iterable<string>): string[] {
  return [...new Set(locales)].sort((a, b) => {
    if (a === "en_us") return -1;
    if (b === "en_us") return 1;
    return a.localeCompare(b);
  });
}

// Locales that ship language files in layers above the layer owning book.json.
// Those are the languages the project layer is actually maintaining (for
// MieHexRevolution: en_us, lzh and zh_cn from assets/miehex_revolution/lang).
// Base-layer translations are only used when no higher layer ships any, which
// keeps a standalone guidebook jar checking all of its own bundled languages.
function discoverLangLocales(store: AssetStore, basePriority: number | undefined): string[] {
  const above = new Set<string>();
  const atBase = new Set<string>();
  for (const path of store.paths()) {
    const match = /^assets\/[^/]+\/lang\/([^/]+)\.json$/.exec(path);
    if (!match) continue;
    const priority = store.get(path)?.priority ?? Number.NEGATIVE_INFINITY;
    if (basePriority === undefined || priority > basePriority) above.add(match[1]!);
    else if (priority === basePriority) atBase.add(match[1]!);
  }
  return [...(above.size > 0 ? above : atBase)];
}

function loadLanguage(store: AssetStore, locale: string): Record<string, string> {
  const lang: Record<string, string> = {};
  const loadLocale = (localeName: string): void => {
    for (const layer of store.layers) {
      const layerEntries = [...layer.files.entries()].sort(([a], [b]) => a.localeCompare(b));
      for (const [rawPath, file] of layerEntries) {
        const path = normalizeAssetPath(rawPath);
        const match = /^assets\/[^/]+\/lang\/([^/]+)\.json$/.exec(path);
        if (!match || match[1] !== localeName) continue;
        try {
          const parsed = JSON.parse(textDecoder.decode(file.bytes)) as unknown;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            for (const [key, value] of Object.entries(parsed)) {
              if (typeof value === "string") lang[key] = value;
            }
          }
        } catch {
          // A malformed language file should not abort the whole inspection.
        }
      }
    }
  };
  loadLocale("en_us");
  if (locale !== "en_us") loadLocale(locale);
  return lang;
}

export function resolveMessageValue(
  raw: unknown,
  lang: Record<string, string>,
  i18n: boolean,
  missing: (key: string) => void,
): string {
  if (raw === null || raw === undefined) return "";
  if (typeof raw === "string") {
    if (i18n && Object.hasOwn(lang, raw)) return lang[raw]!;
    const cleaned = raw.trim();
    if (i18n && (/^[a-z0-9_.-]+$/i.test(cleaned) && cleaned.includes(".")) && cleaned.length < 180) {
      missing(raw);
    }
    return raw;
  }
  if (typeof raw === "number" || typeof raw === "boolean") return String(raw);
  if (Array.isArray(raw)) return raw.map((value) => resolveMessageValue(value, lang, i18n, missing)).join("");
  const object = asRecord(raw);
  if (typeof object.translate === "string") {
    const key = object.translate;
    let result = lang[key];
    if (result === undefined) {
      missing(key);
      result = key;
    }
    const args = Array.isArray(object.with)
      ? object.with.map((value) => resolveMessageValue(value, lang, i18n, missing))
      : [];
    let argumentIndex = 0;
    result = result.replace(/%%|%(?:(\d+)\$)?s/g, (match, pos: string | undefined) => {
      if (match === "%%") return "%";
      if (pos !== undefined) {
        const idx = Number(pos) - 1;
        return args[idx] ?? match;
      }
      return args[argumentIndex++] ?? "%s";
    });
    return result;
  }
  if (typeof object.text === "string") {
    let result = object.text;
    if (Array.isArray(object.extra)) {
      result += object.extra.map((value) => resolveMessageValue(value, lang, i18n, missing)).join("");
    }
    return result;
  }
  if (typeof object.fallback === "string") {
    return resolveMessageValue(object.fallback, lang, i18n, missing);
  }
  return "";
}

function entryIdsForLocale(store: AssetStore, prefix: string, localeNames: string[]): string[] {
  const ids = new Set<string>();
  for (const locale of localeNames) {
    const localePrefix = `${prefix}${locale}/entries/`;
    for (const path of store.paths()) {
      if (!path.startsWith(localePrefix) || !path.endsWith(".json")) continue;
      ids.add(path.slice(localePrefix.length, -".json".length));
    }
  }
  return [...ids].sort();
}

function chooseLocalizedFile(
  store: AssetStore,
  prefix: string,
  folder: "entries" | "templates" | "categories",
  id: string,
  locale: string,
): { path: string; source: string } | undefined {
  const selected = store.get(`${prefix}${locale}/${folder}/${id}.json`);
  if (selected) return { path: selected.path, source: selected.layer };
  if (locale !== "en_us") {
    const fallback = store.get(`${prefix}en_us/${folder}/${id}.json`);
    if (fallback) return { path: fallback.path, source: fallback.layer };
  }
  return undefined;
}

function normalizePages(rawPages: unknown): PageJson[] {
  if (!Array.isArray(rawPages)) return [];
  const pages: PageJson[] = [];
  for (const page of rawPages) {
    if (typeof page === "string") {
      pages.push({ type: "patchouli:text", text: page });
    } else if (page && typeof page === "object" && !Array.isArray(page)) {
      const record = page as Record<string, unknown>;
      pages.push({ ...record, type: asString(record.type, "patchouli:text") });
    }
  }
  return pages;
}

export function loadBooks(store: AssetStore, options: ScanOptions): LoadedBook[] {
  const result: LoadedBook[] = [];

  for (const descriptor of collectBookDescriptors(store)) {
    const config = parseBookConfig(
      store,
      descriptor.id,
      descriptor.namespace,
      descriptor.path,
      descriptor.bookJson,
      options,
      descriptor.hasExplicitBookJson,
    );
    const prefix = `assets/${descriptor.namespace}/patchouli_books/${descriptor.path}/`;
    const discovered = discoverLocales(store, descriptor.namespace, descriptor.path);
    const basePriority = descriptor.bookJsonPath ? store.get(descriptor.bookJsonPath)?.priority : undefined;
    const locales = options.locales?.length
      ? options.locales
      : sortLocales([...discovered, ...discoverLangLocales(store, basePriority)]);
    if (locales.length === 0) continue;

    for (const locale of locales) {
      const lang = loadLanguage(store, locale);
      config.name = resolveMessageValue(config.nameKey, lang, config.i18n, () => undefined);

      const enIds = entryIdsForLocale(store, prefix, ["en_us"]);
      const localeIds = entryIdsForLocale(store, prefix, [locale]);
      const entryIds = enIds.length > 0 ? enIds : localeIds;
      const entries: LoadedEntry[] = [];
      const problems: LoadProblem[] = [];
      if (descriptor.bookJsonProblem) problems.push(descriptor.bookJsonProblem);

      for (const id of entryIds) {
        const chosen = chooseLocalizedFile(store, prefix, "entries", id, locale);
        if (!chosen) continue;
        try {
          const raw = store.json<unknown>(chosen.path);
          const record = asRecord(raw);
          entries.push({
            id: `${descriptor.namespace}:${id}`,
            path: chosen.path,
            source: chosen.source,
            json: record,
            pages: normalizePages(record.pages),
          });
        } catch (error) {
          problems.push({
            code: "invalid-json",
            entryId: `${descriptor.namespace}:${id}`,
            source: chosen.path,
            message: `JSON 解析失败：${(error as Error).message}`,
          });
        }
      }

      const templateIds = new Set<string>();
      const templatePrefixPattern = new RegExp(
        `^${escapeRegExp(prefix)}(?:en_us|${escapeRegExp(locale)})/templates/(.+)\\.json$`,
      );
      for (const path of store.paths()) {
        const match = templatePrefixPattern.exec(path);
        if (match) templateIds.add(match[1]!);
      }
      const templates = new Map<string, BookTemplateJson>();
      const templateSources = new Map<string, string>();
      for (const id of templateIds) {
        const chosen = chooseLocalizedFile(store, prefix, "templates", id, locale);
        if (!chosen) continue;
        try {
          const parsed = store.json<unknown>(chosen.path);
          templates.set(`${descriptor.namespace}:${id}`, asRecord(parsed) as BookTemplateJson);
          templates.set(id, asRecord(parsed) as BookTemplateJson);
          templateSources.set(`${descriptor.namespace}:${id}`, chosen.source);
          templateSources.set(id, chosen.source);
        } catch (error) {
          problems.push({
            code: "invalid-json",
            entryId: `template:${id}`,
            source: chosen.path,
            message: `模板 JSON 解析失败：${(error as Error).message}`,
          });
        }
      }

      entries.sort((a, b) => a.id.localeCompare(b.id));
      result.push({
        config: { ...config },
        locale,
        lang,
        entries,
        templates,
        templateSources,
        problems,
      });
    }
  }

  return result;
}

export function getTextureAssetPath(resource: string): string {
  const normalized = resourceLocationToAssetPath(resource);
  return normalizeAssetPath(normalized);
}
