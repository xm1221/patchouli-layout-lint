import { normalizeAssetPath, resourceLocationToAssetPath } from "./assets";
import { resolveMessageValue, type LoadedBook, type LoadedEntry } from "./books";
import { measureText, stripFormattingCodes } from "./font";
import { layoutBookText, type BookTextLayout } from "./text";
import {
  BASE_FONT_HEIGHT,
  PAGE_HEIGHT,
  PAGE_WIDTH,
  TEXT_LINE_HEIGHT,
  type Issue,
  type IssueCategory,
  type IssueCode,
  type LintSettings,
  type OverflowMode,
  type PageElement,
  type PageElementKind,
  type PageElementRole,
  type PageJson,
  type PatternInfo,
  type Rect,
  type Severity,
  type TemplateComponentJson,
} from "./types";

const HEX_TEMPLATE_TYPES: Record<string, string> = {
  "hexcasting:pattern": "pattern",
  "hexcasting:manual_pattern": "manual_pattern",
  "hexcasting:manual_pattern_nosig": "manual_pattern_nosig",
  "hexcasting:crafting_multi": "crafting_multi",
  "hexcasting:brainsweep": "brainsweep",
};

const BUILTIN_PAGE_TYPES = new Set([
  "patchouli:text",
  "patchouli:link",
  "patchouli:quest",
  "patchouli:relations",
  "patchouli:spotlight",
  "patchouli:image",
  "patchouli:entity",
  "patchouli:multiblock",
  "patchouli:crafting",
  "patchouli:smelting",
  "patchouli:blasting",
  "patchouli:smoking",
  "patchouli:campfire_cooking",
  "patchouli:stonecutting",
  "patchouli:smithing",
  "patchouli:empty",
]);

type PendingMissing = { key: string; elementId?: string; bounds?: Rect };

interface PageContext {
  book: LoadedBook;
  entry: LoadedEntry;
  page: PageJson;
  pageIndex: number;
  source: string;
  elements: PageElement[];
  issues: Issue[];
  missing: PendingMissing[];
  eventCounter: number;
  idCounter: number;
  storeLookup?: (path: string) => unknown;
  nextId: (prefix: string) => string;
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function isTruthy(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") return value !== "" && value !== "false";
  if (Array.isArray(value)) return true;
  return true;
}

function stringifyValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map((item) => stringifyValue(item)).join(", ");
  const object = asObject(value);
  if (typeof object.text === "string") return object.text;
  if (typeof object.translate === "string") return object.translate;
  return JSON.stringify(value);
}

function normalizeColor(value: unknown, fallback: string): string {
  let hex = asString(value, "").replace(/^#/, "").trim();
  if (/^[0-9a-f]{3}$/i.test(hex)) {
    hex = `${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`;
  }
  if (!/^[0-9a-f]{6}$/i.test(hex)) return fallback;
  return `#${hex.toLowerCase()}`;
}

function normalizeRect(rect: Rect): Rect {
  return {
    x: Math.round(rect.x * 1000) / 1000,
    y: Math.round(rect.y * 1000) / 1000,
    width: Math.max(0, Math.round(rect.width * 1000) / 1000),
    height: Math.max(0, Math.round(rect.height * 1000) / 1000),
  };
}

function intersection(a: Rect, b: Rect): Rect | undefined {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  if (right <= x || bottom <= y) return undefined;
  return { x, y, width: right - x, height: bottom - y };
}

function addElement(
  ctx: PageContext,
  partial: Omit<PageElement, "id" | "bounds"> & { id?: string; bounds: Rect },
): PageElement {
  const element: PageElement = {
    ...partial,
    id: partial.id ?? ctx.nextId(partial.kind),
    bounds: normalizeRect(partial.bounds),
  };
  ctx.elements.push(element);
  return element;
}

function addDecoration(
  ctx: PageContext,
  kind: PageElementKind,
  role: PageElementRole,
  x: number,
  y: number,
  width: number,
  height: number,
  label: string,
  extra: Partial<PageElement> = {},
): PageElement {
  return addElement(ctx, {
    kind,
    role,
    bounds: { x, y, width, height },
    label,
    ...extra,
  });
}

function resolvePageMessage(
  ctx: PageContext,
  raw: unknown,
  elementId?: string,
): { text: string; missing: string[] } {
  const missing: string[] = [];
  const text = resolveMessageValue(raw, ctx.book.lang, ctx.book.config.i18n, (key) => {
    missing.push(key);
  });
  for (const key of missing) {
    ctx.missing.push({ key, elementId });
  }
  return { text, missing };
}

function addHeaderElement(
  ctx: PageContext,
  raw: unknown,
  options: {
    id?: string;
    centerX?: number;
    y: number;
    color?: string;
    scale?: number;
    width?: number;
    leftX?: number;
  },
): PageElement | undefined {
  const { text } = resolvePageMessage(ctx, raw, options.id);
  return addPlainHeaderElement(ctx, text, options);
}

function addPlainHeaderElement(
  ctx: PageContext,
  text: string,
  options: {
    id?: string;
    centerX?: number;
    y: number;
    color?: string;
    scale?: number;
    width?: number;
    leftX?: number;
  },
): PageElement | undefined {
  const clean = stripFormattingCodes(text);
  if (!clean) return undefined;
  const scale = options.scale ?? 1;
  const width = (options.width ?? measureText(clean)) * scale;
  const x = options.leftX !== undefined ? options.leftX : (options.centerX ?? PAGE_WIDTH / 2) - width / 2;
  const color = options.color ?? ctx.book.config.headerColor;
  const id = options.id ?? ctx.nextId("header");
  return addElement(ctx, {
    id,
    kind: "header",
    role: "text",
    bounds: { x, y: options.y, width, height: BASE_FONT_HEIGHT * scale },
    label: clean,
    content: clean,
    color,
    words: [
      {
        text: clean,
        x,
        y: options.y,
        width,
        height: BASE_FONT_HEIGHT * scale,
        scale,
        style: {
          color,
          bold: false,
          italic: false,
          underline: false,
          strike: false,
          obfuscated: false,
        },
      },
    ],
  });
}

function addBookTextElement(
  ctx: PageContext,
  raw: unknown,
  options: {
    id?: string;
    x?: number;
    y: number;
    width?: number;
    lineHeight?: number;
    color?: string;
    mode?: OverflowMode;
    label?: string;
  },
): PageElement | undefined {
  const id = options.id ?? ctx.nextId("text");
  const { text } = resolvePageMessage(ctx, raw, id);
  if (!text) return undefined;
  const layout: BookTextLayout = layoutBookText(text, {
    x: options.x ?? 0,
    y: options.y,
    width: options.width ?? PAGE_WIDTH,
    lineHeight: options.lineHeight ?? TEXT_LINE_HEIGHT,
    baseColor: options.color ?? ctx.book.config.textColor,
    linkColor: ctx.book.config.linkColor,
    macros: ctx.book.config.macros,
    mode: options.mode ?? ctx.book.config.overflowMode,
  });
  if (!layout.bounds || layout.words.length === 0) return undefined;
  return addElement(ctx, {
    id,
    kind: "text",
    role: "text",
    bounds: layout.bounds,
    label: options.label ?? (layout.plain || layout.content).slice(0, 80),
    content: layout.content,
    plain: layout.plain,
    color: options.color ?? ctx.book.config.textColor,
    words: layout.words,
    metrics: layout.metrics,
  });
}

function addSeparator(ctx: PageContext, x = 0, y = 12): void {
  addDecoration(ctx, "separator", "decoration", x + 3, y, 110, 3, "分隔线");
}

function assetPathFromResource(resource: unknown, fallbackNamespace = "minecraft"): string | undefined {
  if (typeof resource !== "string" || !resource) return undefined;
  return normalizeAssetPath(resourceLocationToAssetPath(resource, fallbackNamespace));
}

function firstString(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === "string") return item;
      const nested = firstString(asObject(item).item);
      if (nested) return nested;
    }
  }
  const object = asObject(value);
  if (typeof object.item === "string") return object.item;
  if (typeof object.id === "string") return object.id;
  return "";
}

function prettyId(id: string): string {
  const path = id.includes(":") ? id.split(":", 2)[1]! : id;
  return path
    .split("/")
    .pop()!
    .split("_")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function itemDisplayName(ctx: PageContext, itemId: string): string {
  if (!itemId) return "";
  if (itemId.startsWith("#")) return itemId;
  const cleaned = itemId.split(/[#\s[]/, 1)[0] ?? itemId;
  const [namespace, path] = cleaned.includes(":") ? cleaned.split(":", 2) : ["minecraft", cleaned];
  if (!path) return cleaned;
  const candidates = [`block.${namespace}.${path}`, `item.${namespace}.${path}`];
  for (const key of candidates) {
    if (Object.hasOwn(ctx.book.lang, key)) return ctx.book.lang[key]!;
  }
  return prettyId(cleaned);
}

function recipeOutputName(ctx: PageContext, recipeId: unknown, storeLookup?: (path: string) => unknown): string {
  if (typeof recipeId !== "string" || !recipeId) return "";
  const [namespace, path] = recipeId.includes(":") ? recipeId.split(":", 2) : ["minecraft", recipeId];
  const possible = [`data/${namespace}/recipes/${path}.json`, `data/${namespace}/recipe/${path}.json`];
  for (const file of possible) {
    try {
      const parsed = storeLookup?.(file);
      const result = asObject(parsed).result;
      if (typeof result === "string") return itemDisplayName(ctx, result);
      if (Array.isArray(result)) {
        const item = firstString(result);
        if (item) return itemDisplayName(ctx, item);
      }
      const object = asObject(result);
      if (typeof object.item === "string") return itemDisplayName(ctx, object.item);
      if (typeof object.id === "string") return itemDisplayName(ctx, object.id);
    } catch {
      // Missing or malformed recipe data only removes a fallback title.
    }
  }
  return "";
}

function drawRecipePlaceholder(
  ctx: PageContext,
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
  label: string,
): void {
  addDecoration(ctx, "recipe", "visual", x, y, width, height, label, { id });
}

function renderTextPage(ctx: PageContext, page: PageJson): void {
  const titleRaw = page.title;
  const hasTitle = titleRaw !== undefined && titleRaw !== null && stringifyValue(titleRaw).length > 0;
  if (ctx.pageIndex === 0) {
    addPlainHeaderElement(ctx, entryDisplayName(ctx), { id: ctx.nextId("title"), centerX: PAGE_WIDTH / 2, y: 0 });
    addSeparator(ctx, 0, 12);
    addBookTextElement(ctx, page.text, { id: ctx.nextId("text"), y: 22 });
  } else if (hasTitle) {
    addHeaderElement(ctx, titleRaw, { id: ctx.nextId("title"), centerX: PAGE_WIDTH / 2, y: 0 });
    addBookTextElement(ctx, page.text, { id: ctx.nextId("text"), y: 12 });
  } else {
    addBookTextElement(ctx, page.text, { id: ctx.nextId("text"), y: -4 });
  }
  if (ctx.page.type === "patchouli:link") {
    const linkId = ctx.nextId("button");
    const label = resolvePageMessage(ctx, page.link_text ?? "链接", linkId).text;
    addDecoration(ctx, "button", "visual", PAGE_WIDTH / 2 - 50, PAGE_HEIGHT - 35, 100, 20, label, { id: linkId });
  }
}

interface RecipePageLayout {
  /** Patchouli PageDoubleRecipe#getX() */
  recipeX: number;
  /** Patchouli PageDoubleRecipe#getY() */
  recipeY: number;
  /** Patchouli PageDoubleRecipe#getRecipeHeight() */
  recipeHeight: number;
  /** Texture offsets relative to (recipeX, recipeY). */
  textureOffsetX: number;
  textureOffsetY: number;
  textureWidth: number;
  textureHeight: number;
  label: string;
}

// Mirrors PageDoubleRecipe / PageSimpleProcessingRecipe / PageCrafting / PageSmithing.
// Text is only rendered when getTextHeight() + 10 < 156; double recipe pages with two
// distinct visible titles therefore hide page.text entirely.
function renderDoubleRecipePage(ctx: PageContext, page: PageJson, layout: RecipePageLayout): void {
  const recipe1 = typeof page.recipe === "string" && page.recipe ? page.recipe : undefined;
  const recipe2 = typeof page.recipe2 === "string" && page.recipe2 ? page.recipe2 : undefined;
  // PageDoubleRecipe swaps recipe2 into the first slot when recipe1 fails to load.
  // Without a running game we treat any specified recipe id as loadable.
  const firstId = recipe1 ?? recipe2;
  const secondId = recipe1 && recipe2 ? recipe2 : undefined;
  const titleRaw = page.title;
  const customTitle = titleRaw !== undefined && titleRaw !== null && stringifyValue(titleRaw).length > 0;
  const firstOutput = firstId ? recipeOutputName(ctx, firstId, (file) => ctx.storeLookup?.(file)) : "";

  let secondTitle = "";
  // With a single recipe title2 is "-" (non empty). With two recipes title2 is empty
  // when a custom title is set, or when both recipes yield the same output name.
  let secondTitleEmpty = false;
  if (secondId) {
    if (customTitle) {
      secondTitleEmpty = true;
    } else {
      const secondOutput = recipeOutputName(ctx, secondId, (file) => ctx.storeLookup?.(file));
      if (firstOutput && secondOutput) {
        secondTitleEmpty = firstOutput === secondOutput;
        secondTitle = secondTitleEmpty ? "" : secondOutput;
      } else {
        // Unresolved recipe outputs: assume the common case (two distinct titles).
        secondTitleEmpty = false;
        secondTitle = secondOutput;
      }
    }
  }

  const firstTitleY = layout.recipeY - 10;
  if (customTitle) {
    addHeaderElement(ctx, titleRaw, { y: firstTitleY });
  } else if (firstOutput) {
    addPlainHeaderElement(ctx, firstOutput, { y: firstTitleY });
  }
  drawRecipePlaceholder(
    ctx,
    ctx.nextId("recipe"),
    layout.recipeX + layout.textureOffsetX,
    layout.recipeY + layout.textureOffsetY,
    layout.textureWidth,
    layout.textureHeight,
    layout.label,
  );

  if (secondId) {
    const secondY = layout.recipeY + layout.recipeHeight - (secondTitleEmpty ? 10 : 0);
    drawRecipePlaceholder(
      ctx,
      ctx.nextId("recipe"),
      layout.recipeX + layout.textureOffsetX,
      secondY + layout.textureOffsetY,
      layout.textureWidth,
      layout.textureHeight,
      layout.label,
    );
    if (!secondTitleEmpty && secondTitle) {
      addPlainHeaderElement(ctx, secondTitle, { y: secondY - 10 });
    }
  }

  const textY =
    layout.recipeY +
    layout.recipeHeight * (secondId ? 2 : 1) -
    (secondTitleEmpty ? 23 : 13);
  // PageDoubleRecipe#shouldRenderText()
  if (textY + 10 < PAGE_HEIGHT) {
    addBookTextElement(ctx, page.text, { id: ctx.nextId("text"), y: textY });
  }
}

const CRAFTING_LAYOUT: RecipePageLayout = {
  recipeX: 9,
  recipeY: 4,
  recipeHeight: 78,
  textureOffsetX: -2,
  textureOffsetY: -2,
  textureWidth: 100,
  textureHeight: 62,
  label: "合成配方",
};

const PROCESSING_LAYOUT: RecipePageLayout = {
  recipeX: 9,
  recipeY: 4,
  recipeHeight: 45,
  textureOffsetX: 0,
  textureOffsetY: 0,
  textureWidth: 96,
  textureHeight: 24,
  label: "加工配方",
};

const SMITHING_LAYOUT: RecipePageLayout = {
  recipeX: 9,
  recipeY: 4,
  recipeHeight: 60,
  textureOffsetX: 0,
  textureOffsetY: 0,
  textureWidth: 96,
  textureHeight: 43,
  label: "锻造配方",
};

function renderSpotlightPage(ctx: PageContext, page: PageJson): void {
  if (page.title !== undefined && stringifyValue(page.title).length > 0) {
    addHeaderElement(ctx, page.title, { y: 0 });
  } else {
    const title = itemDisplayName(ctx, firstString(page.item));
    if (title) addPlainHeaderElement(ctx, title, { y: 0 });
  }
  addDecoration(ctx, "image", "visual", 25, 10, 66, 26, "展示物", {
    resource: ctx.book.config.craftingTexture,
  });
  addBookTextElement(ctx, page.text, { id: ctx.nextId("text"), y: 40 });
}

function renderImagePage(ctx: PageContext, page: PageJson): void {
  if (page.title !== undefined && stringifyValue(page.title).length > 0) {
    addHeaderElement(ctx, page.title, { y: -3 });
  }
  const images = Array.isArray(page.images) ? page.images : page.image ? [page.image] : [];
  addDecoration(ctx, "image", "visual", 5, 7, 106, 106, "书页图片", {
    resource: assetPathFromResource(images[0]),
  });
  addBookTextElement(ctx, page.text, { id: ctx.nextId("text"), y: 120 });
}

function renderEntityOrMultiblockPage(ctx: PageContext, page: PageJson): void {
  if (page.name !== undefined && stringifyValue(page.name).length > 0) {
    addHeaderElement(ctx, page.name, { y: 0 });
  } else if (page.title !== undefined && stringifyValue(page.title).length > 0) {
    addHeaderElement(ctx, page.title, { y: 0 });
  }
  addDecoration(ctx, "frame", "background", 5, 7, 106, 106, "展示框");
  addBookTextElement(ctx, page.text, { id: ctx.nextId("text"), y: 115 });
}

function renderRelationsPage(ctx: PageContext, page: PageJson): void {
  if (page.title !== undefined && stringifyValue(page.title).length > 0) {
    addHeaderElement(ctx, page.title, { y: 0 });
  } else {
    const label = ctx.book.lang["patchouli.gui.lexicon.relations"] ?? "Relations";
    addPlainHeaderElement(ctx, label, { y: 0 });
  }
  addSeparator(ctx, 0, 12);
  const entries = Array.isArray(page.entries) ? page.entries.filter((value): value is string => typeof value === "string") : [];
  entries.forEach((entryId, index) => {
    addDecoration(ctx, "button", "visual", 0, 20 + index * 11, PAGE_WIDTH, 10, entryId, {
      label: prettyId(entryId),
    });
  });
  addBookTextElement(ctx, page.text, { id: ctx.nextId("text"), y: 22 + entries.length * 11 });
}

function renderQuestPage(ctx: PageContext, page: PageJson): void {
  if (page.title !== undefined && stringifyValue(page.title).length > 0) {
    addHeaderElement(ctx, page.title, { y: 0 });
  } else {
    const label = ctx.book.lang["patchouli.gui.lexicon.objective"] ?? "Objective";
    addPlainHeaderElement(ctx, label, { y: 0 });
  }
  addSeparator(ctx, 0, 12);
  addBookTextElement(ctx, page.text, { id: ctx.nextId("text"), y: 22 });
  if (typeof page.trigger === "string" && page.trigger) {
    addSeparator(ctx, 0, PAGE_HEIGHT - 25);
    const label = ctx.book.lang["patchouli.gui.lexicon.incomplete"] ?? "Incomplete";
    addPlainHeaderElement(ctx, label, { y: PAGE_HEIGHT - 17 });
  } else {
    const label = ctx.book.lang["patchouli.gui.lexicon.mark_complete"] ?? "Mark complete";
    addDecoration(ctx, "button", "visual", PAGE_WIDTH / 2 - 50, PAGE_HEIGHT - 35, 100, 20, label);
  }
}

interface TemplateRuntime {
  ctx: PageContext;
  processor?: string;
  variables: Record<string, unknown>;
  storeLookup?: (path: string) => unknown;
  recipeName: (recipeId: unknown) => string;
}

function processorVariable(runtime: TemplateRuntime, key: string): unknown {
  const { ctx, processor, variables } = runtime;
  if (processor?.endsWith("PatternProcessor")) {
    if (key === "translation_key") {
      if (variables.header !== undefined && String(variables.header) !== "") return variables.header;
      const opId = asString(variables.op_id);
      const override = `hexcasting.action.book.${opId}`;
      return Object.hasOwn(ctx.book.lang, override) ? override : `hexcasting.action.${opId}`;
    }
    if (key === "has_signature") {
      return asString(variables.input) !== "" || asString(variables.output) !== "";
    }
  }
  if (processor?.endsWith("MultiCraftingProcessor")) {
    if (key === "heading") {
      if (variables.heading !== undefined && String(variables.heading) !== "") return variables.heading;
      const recipes = Array.isArray(variables.recipes) ? variables.recipes : [];
      return runtime.recipeName(recipes[0]);
    }
    if (key === "shapeless") {
      if (variables.shapeless !== undefined) return variables.shapeless;
      return false;
    }
  }
  if (processor?.endsWith("BrainsweepProcessor")) {
    if (key === "header") {
      if (variables.header !== undefined && String(variables.header) !== "") return variables.header;
      return runtime.recipeName(variables.recipe);
    }
  }
  return Object.hasOwn(variables, key) ? variables[key] : undefined;
}

function applyTransform(value: unknown, transform: string, ctx: PageContext): unknown {
  switch (transform) {
    case "inv":
      return !isTruthy(value);
    case "exists":
      return value !== undefined && value !== null;
    case "i18n": {
      const key = stringifyValue(value);
      return Object.hasOwn(ctx.book.lang, key) ? ctx.book.lang[key] : key;
    }
    case "lower":
      return stringifyValue(value).toLowerCase();
    case "upper":
      return stringifyValue(value).toUpperCase();
    case "trim":
      return stringifyValue(value).trim();
    case "capital":
    case "fcapital": {
      const words = stringifyValue(value).toLowerCase().split(/\s+/);
      return words
        .map((word, index) =>
          (transform === "capital" || index === 0) && word ? word[0]!.toUpperCase() + word.slice(1) : word,
        )
        .join(" ");
    }
    default:
      return value;
  }
}

function resolveStringFunctions(runtime: TemplateRuntime, expression: string): unknown {
  const segments = expression.split("->");
  let value: unknown = undefined;
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!.trim();
    if (index === 0) {
      if (segment.startsWith("#")) {
        value = processorVariable(runtime, segment.slice(1));
      } else if (segment.startsWith("$")) {
        value = segment;
      } else {
        value = segment;
      }
    } else {
      value = applyTransform(value, segment, runtime.ctx);
    }
  }
  return value;
}

function resolveTemplateValue(runtime: TemplateRuntime, raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  let text = raw;
  for (let iteration = 0; iteration < 20; iteration += 1) {
    const match = /#([^#]+)#/.exec(text);
    if (!match || match.index === undefined) break;
    // Patchouli's inline pattern is (#[^#]+)#: the captured expression keeps
    // its leading '#' so it is looked up as a variable rather than a literal.
    const value = resolveStringFunctions(runtime, `#${match[1]!}`);
    text = `${text.slice(0, match.index)}${stringifyValue(value)}${text.slice(match.index + match[0].length)}`;
  }
  if (text.startsWith("#") && text.indexOf("#", 1) === -1) {
    return resolveStringFunctions(runtime, text);
  }
  return text;
}

function guardPasses(runtime: TemplateRuntime, guard: unknown): boolean {
  if (guard === undefined || guard === null || guard === "") return true;
  return isTruthy(resolveTemplateValue(runtime, guard));
}

function templateComponentValue(runtime: TemplateRuntime, raw: unknown): unknown {
  return resolveTemplateValue(runtime, raw);
}

function asComponentNumber(runtime: TemplateRuntime, raw: unknown, fallback: number): number {
  const value = templateComponentValue(runtime, raw);
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const parsed = Number(stringifyValue(value));
  return Number.isFinite(parsed) ? parsed : fallback;
}

function normalizePatterns(raw: unknown): PatternInfo {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? [raw] : [];
  const signatures: string[] = [];
  const startDirections: string[] = [];
  for (const item of list) {
    const object = asObject(item);
    if (typeof object.signature === "string") signatures.push(object.signature);
    if (typeof object.startdir === "string") startDirections.push(object.startdir);
  }
  return {
    signatures,
    startDirections,
    strokeOrder: true,
  };
}

function buildIncludedVariables(
  outer: Record<string, unknown>,
  asPrefix: string,
): Record<string, unknown> {
  if (!asPrefix) return { ...outer };
  const merged: Record<string, unknown> = { ...outer };
  const prefix = `${asPrefix}.`;
  for (const [key, value] of Object.entries(outer)) {
    if (key.startsWith(prefix)) {
      merged[key.slice(prefix.length)] = value;
    }
  }
  const nested = outer[asPrefix];
  if (nested && typeof nested === "object" && !Array.isArray(nested)) {
    Object.assign(merged, nested);
  }
  return merged;
}

function renderTemplate(
  ctx: PageContext,
  template: Record<string, unknown>,
  offsetX = 0,
  offsetY = 0,
  baseVariables?: Record<string, unknown>,
  depth = 0,
): void {
  if (depth >= 8) return;
  const variables: Record<string, unknown> = baseVariables ? { ...baseVariables } : { ...ctx.page };
  const runtime: TemplateRuntime = {
    ctx,
    processor: asString(template.processor),
    variables,
    recipeName: (recipeId) => recipeOutputName(ctx, recipeId, (file) => ctx.storeLookup?.(file)),
  };

  const renderInclude = (includeObj: TemplateComponentJson): void => {
    if (!guardPasses(runtime, includeObj.guard)) return;
    const targetName = stringifyValue(templateComponentValue(runtime, includeObj.template));
    if (!targetName) return;
    const included = resolveTemplateByName(ctx, targetName);
    if (!included) return;
    const incX = asComponentNumber(runtime, includeObj.x, 0);
    const incY = asComponentNumber(runtime, includeObj.y, 0);
    const asPrefix = stringifyValue(templateComponentValue(runtime, includeObj.as));
    renderTemplate(
      ctx,
      included.json,
      offsetX + incX,
      offsetY + incY,
      buildIncludedVariables(variables, asPrefix),
      depth + 1,
    );
  };

  if (Array.isArray(template.include)) {
    for (const rawInclude of template.include) {
      if (!rawInclude || typeof rawInclude !== "object" || Array.isArray(rawInclude)) continue;
      renderInclude(rawInclude as TemplateComponentJson);
    }
  }

  const rawComponents = template.components;
  if (!Array.isArray(rawComponents)) return;
  for (const rawComponent of rawComponents) {
    if (!rawComponent || typeof rawComponent !== "object" || Array.isArray(rawComponent)) continue;
    const component = rawComponent as TemplateComponentJson;
    if (!guardPasses(runtime, component.guard)) continue;
    const type = asString(component.type).replace(/^patchouli:/, "");
    if (type === "include") {
      renderInclude(component);
      continue;
    }
    const rawX = asComponentNumber(runtime, component.x, 0);
    const rawY = asComponentNumber(runtime, component.y, 0);
    let x = rawX + offsetX;
    let y = rawY + offsetY;
    const componentId = ctx.nextId(`component-${type || "unknown"}`);

    if (type === "header") {
      if (rawX === -1) x = PAGE_WIDTH / 2 + offsetX;
      if (rawY === -1) y = offsetY;
      const rawText = templateComponentValue(runtime, component.text);
      const { text } = resolvePageMessage(ctx, rawText, componentId);
      const centered = component.centered !== false;
      addPlainHeaderElement(ctx, text, {
        id: componentId,
        centerX: x,
        leftX: centered ? undefined : x,
        y,
        scale: asComponentNumber(runtime, component.scale, 1),
        color: normalizeColor(templateComponentValue(runtime, component.color), ctx.book.config.headerColor),
      });
      continue;
    }

    if (type === "separator") {
      if (rawX === -1) x = offsetX;
      if (rawY === -1) y = 12 + offsetY;
      addSeparator(ctx, x, y);
      continue;
    }

    if (type === "text") {
      const rawText = templateComponentValue(runtime, component.text);
      addBookTextElement(ctx, rawText, {
        id: componentId,
        x,
        y,
        width: asComponentNumber(runtime, component.max_width, PAGE_WIDTH),
        lineHeight: asComponentNumber(runtime, component.line_height, TEXT_LINE_HEIGHT),
        color: normalizeColor(templateComponentValue(runtime, component.color), ctx.book.config.textColor),
      });
      continue;
    }

    if (type === "image") {
      const scale = asComponentNumber(runtime, component.scale, 1);
      const width = asComponentNumber(runtime, component.width, 0) * scale;
      const height = asComponentNumber(runtime, component.height, 0) * scale;
      if (width <= 0 || height <= 0) continue;
      const imageId = templateComponentValue(runtime, component.image);
      const background = width >= 116 && height >= 110;
      addDecoration(ctx, "image", background ? "background" : "visual", x, y, width, height, "模板图片", {
        resource: assetPathFromResource(imageId),
        id: componentId,
      });
      continue;
    }

    if (type === "frame") {
      if (rawX === -1) x = PAGE_WIDTH / 2 - 53 + offsetX;
      if (rawY === -1) y = 7 + offsetY;
      addDecoration(ctx, "frame", "background", x, y, 106, 106, "展示框", { id: componentId });
      continue;
    }

    if (type === "item") {
      const item = firstString(templateComponentValue(runtime, component.item));
      addDecoration(ctx, "item", "visual", x, y, 16, 16, itemDisplayName(ctx, item), {
        id: componentId,
        label: item ? itemDisplayName(ctx, item) : "物品",
      });
      continue;
    }

    if (type === "entity") {
      const size = asComponentNumber(runtime, component.render_size, 100) * 0.5;
      addDecoration(ctx, "entity", "visual", x - size / 2, y - size / 2, size, size, "实体", { id: componentId });
      continue;
    }

    if (type === "tooltip") {
      const width = asComponentNumber(runtime, component.width, 0);
      const height = asComponentNumber(runtime, component.height, 0);
      addDecoration(ctx, "placeholder", "nonvisual", x, y, width, height, "提示区域", { id: componentId });
      continue;
    }

    if (type === "custom") {
      const className = asString(component.class);
      if (
        className.endsWith("AbstractPatternComponent") ||
        className.endsWith("ManualPatternComponent") ||
        className.endsWith("LookupPatternComponent")
      ) {
        const patternsRaw = templateComponentValue(runtime, component.patterns);
        const info = normalizePatterns(patternsRaw);
        info.strokeOrder = isTruthy(templateComponentValue(runtime, component.stroke_order ?? true));
        addDecoration(ctx, "pattern", "visual", 0, 16, PAGE_WIDTH, 64, "Hex 图案", {
          id: componentId,
          pattern: info,
        });
      } else {
        const width = asComponentNumber(runtime, component.width, 16);
        const height = asComponentNumber(runtime, component.height, 16);
        addDecoration(ctx, "placeholder", "nonvisual", x, y, width, height, "自定义组件", { id: componentId });
      }
      continue;
    }

    const width = asComponentNumber(runtime, component.width, 0);
    const height = asComponentNumber(runtime, component.height, 0);
    addDecoration(ctx, "placeholder", width > 0 && height > 0 ? "visual" : "nonvisual", x, y, width, height, `组件 ${type}`, {
      id: componentId,
    });
  }
}

function resolveTemplateByName(
  ctx: PageContext,
  templateName: string,
): { id: string; json: Record<string, unknown> } | undefined {
  const candidates = [templateName];
  if (!templateName.includes(":")) candidates.push(`${ctx.book.config.namespace}:${templateName}`);
  for (const candidate of candidates) {
    const raw = ctx.book.templates.get(candidate) ?? ctx.book.templates.get(candidate.replace(/^[^:]+:/, ""));
    if (raw) return { id: candidate, json: raw as Record<string, unknown> };
  }
  return undefined;
}

function resolveTemplate(ctx: PageContext, pageType: string): { id: string; json: Record<string, unknown> } | undefined {
  const namespace = pageType.includes(":") ? pageType.split(":", 1)[0]! : "patchouli";
  const path = pageType.includes(":") ? pageType.slice(pageType.indexOf(":") + 1) : pageType;
  const explicit = typeof ctx.page.template === "string" ? ctx.page.template : undefined;
  const candidates: string[] = [];
  if (explicit) {
    candidates.push(explicit);
    if (!explicit.includes(":")) candidates.push(`${ctx.book.config.namespace}:${explicit}`);
  } else if (HEX_TEMPLATE_TYPES[pageType]) {
    candidates.push(`${ctx.book.config.namespace}:${HEX_TEMPLATE_TYPES[pageType]}`);
    candidates.push(`${namespace}:${HEX_TEMPLATE_TYPES[pageType]}`);
  } else {
    candidates.push(`${ctx.book.config.namespace}:${path}`, `${namespace}:${path}`, path);
  }
  for (const candidate of candidates) {
    const raw = ctx.book.templates.get(candidate) ?? ctx.book.templates.get(candidate.replace(/^[^:]+:/, ""));
    if (raw) return { id: candidate, json: raw as Record<string, unknown> };
  }
  return undefined;
}

function renderPageElements(ctx: PageContext): void {
  const page = ctx.page;
  const type = page.type.includes(":") ? page.type : `patchouli:${page.type}`;

  if (type === "patchouli:text" || type === "patchouli:link") {
    renderTextPage(ctx, page);
    return;
  }
  if (type === "patchouli:crafting") {
    renderDoubleRecipePage(ctx, page, CRAFTING_LAYOUT);
    return;
  }
  if (["patchouli:smelting", "patchouli:blasting", "patchouli:smoking", "patchouli:campfire_cooking", "patchouli:stonecutting"].includes(type)) {
    renderDoubleRecipePage(ctx, page, PROCESSING_LAYOUT);
    return;
  }
  if (type === "patchouli:smithing") {
    renderDoubleRecipePage(ctx, page, SMITHING_LAYOUT);
    return;
  }
  if (type === "patchouli:spotlight") {
    renderSpotlightPage(ctx, page);
    return;
  }
  if (type === "patchouli:image") {
    renderImagePage(ctx, page);
    return;
  }
  if (type === "patchouli:entity" || type === "patchouli:multiblock") {
    renderEntityOrMultiblockPage(ctx, page);
    return;
  }
  if (type === "patchouli:relations") {
    renderRelationsPage(ctx, page);
    return;
  }
  if (type === "patchouli:quest") {
    renderQuestPage(ctx, page);
    return;
  }
  if (type === "patchouli:empty") {
    return;
  }

  if (!BUILTIN_PAGE_TYPES.has(type)) {
    const template = resolveTemplate(ctx, type);
    if (template) {
      renderTemplate(ctx, template.json);
      return;
    }
    addIssue(ctx, {
      code: "unknown-page",
      category: "structure",
      severity: "warning",
      message: `未识别的页面类型 ${type}，已按普通文本回落检查`,
      suggestion: "为该页面注册模板，或把模板文件放到对应命名空间的 templates 目录。",
      source: ctx.source,
    });
    if (page.text !== undefined) {
      addHeaderElement(ctx, page.title, { y: 0 });
      addBookTextElement(ctx, page.text, { y: page.title !== undefined ? 14 : 22 });
    } else {
      addDecoration(ctx, "placeholder", "nonvisual", 0, 0, PAGE_WIDTH, 20, `未渲染页面：${type}`);
    }
  }
}

function addIssue(
  ctx: PageContext,
  issue: {
    code: IssueCode;
    category: IssueCategory;
    severity: Severity;
    message: string;
    suggestion?: string;
    source: string;
    bounds?: Rect;
    relatedElementIds?: string[];
    excerpt?: string;
    metrics?: PageElement["metrics"];
    idSuffix?: string;
  },
): Issue {
  ctx.eventCounter += 1;
  const computedId = `${ctx.book.config.id}:${ctx.entry.id}:${ctx.book.locale}:${ctx.pageIndex}:${issue.code}:${ctx.eventCounter}`;
  const created: Issue = {
    id: computedId,
    code: issue.code,
    category: issue.category,
    severity: issue.severity,
    message: issue.message,
    suggestion: issue.suggestion,
    bookId: ctx.book.config.id,
    locale: ctx.book.locale,
    entryId: ctx.entry.id,
    entryName: resolveEntryDisplayName(ctx.book, ctx.entry),
    pageIndex: ctx.pageIndex,
    pageNumber: ctx.pageIndex + 1,
    pageType: ctx.page.type,
    source: ctx.source,
    bounds: issue.bounds ? normalizeRect(issue.bounds) : undefined,
    relatedElementIds: issue.relatedElementIds,
    excerpt: issue.excerpt,
    metrics: issue.metrics,
  };
  ctx.issues.push(created);
  return created;
}

function resolveEntryDisplayName(book: LoadedBook, entry: LoadedEntry): string {
  return resolveMessageValue(entry.json.name ?? entry.id, book.lang, book.config.i18n, () => undefined);
}

function entryDisplayName(ctx: PageContext): string {
  return resolveEntryDisplayName(ctx.book, ctx.entry);
}

function lintElements(ctx: PageContext, settings: LintSettings): void {
  const tolerance = settings.overflowTolerance;
  const preview = (label: string, max: number): string => {
    const clean = label.replace(/\s+/g, " ").trim();
    return clean.length > max ? `${clean.slice(0, max).trimEnd()}…` : clean;
  };

  for (const element of ctx.elements) {
    if (element.role === "nonvisual" || element.role === "background" || element.role === "decoration") continue;
    const { x, y, width, height } = element.bounds;
    if (width <= 0 || height <= 0) continue;
    const topLimit = -8 - tolerance;
    const horizontalOut = x < -tolerance || x + width > PAGE_WIDTH + tolerance;
    const verticalOut = y < topLimit || y + height > PAGE_HEIGHT + tolerance;
    if (horizontalOut || verticalOut) {
      addIssue(ctx, {
        code: element.role === "text" ? "text-overflow" : "box-overflow",
        category: "overflow",
        severity: "error",
        message:
          element.role === "text"
            ? `文本超出页面边界（${preview(element.label, 30)}）`
            : `${element.label} 超出页面边界`,
        suggestion: "缩短内容、拆到下一页，或调整模板组件的坐标和尺寸。",
        source: ctx.source,
        bounds: element.bounds,
        relatedElementIds: [element.id],
        excerpt: (element.plain ?? element.content)?.slice(0, 120),
        metrics: element.metrics,
      });
    }

    if (element.metrics) {
      if (element.metrics.lineCount > 0 && element.metrics.scale < settings.minScale - 1e-6) {
        const percent = Math.round(element.metrics.scale * 100);
        addIssue(ctx, {
          code: "font-too-small",
          category: "small-text",
          severity: "error",
          message: `文字被自动缩至 ${percent}%（8px 字高约 ${(BASE_FONT_HEIGHT * element.metrics.scale).toFixed(1)}px）`,
          suggestion: `把正文拆到下一页或删减内容，尽量保持缩放比例不低于 ${Math.round(settings.minScale * 100)}%。`,
          source: ctx.source,
          bounds: element.bounds,
          relatedElementIds: [element.id],
          excerpt: (element.plain ?? element.content)?.slice(0, 120),
          metrics: element.metrics,
        });
      }
      if (element.metrics.truncatedLines > 0 || (element.metrics.mode === "TRUNCATE" && element.metrics.overflow > 1.001)) {
        addIssue(ctx, {
          code: "text-truncated",
          category: "overflow",
          severity: "error",
          message: `TRUNCATE 模式截掉了 ${Math.max(1, element.metrics.truncatedLines)} 行文字`,
          suggestion: "减少本页文字，或改用 RESIZE 并接受缩字检查，或直接拆页。",
          source: ctx.source,
          bounds: element.bounds,
          relatedElementIds: [element.id],
          excerpt: (element.plain ?? element.content)?.slice(0, 120),
          metrics: element.metrics,
        });
      }
    }
  }

  const visible = ctx.elements.filter(
    (element) =>
      (element.role === "text" || element.role === "visual") &&
      element.bounds.width > 0 &&
      element.bounds.height > 0,
  );
  // Text elements are compared word-by-word: the element bounds cover the whole
  // paragraph, so bbox intersection produces false positives for ragged lines.
  const collisionRects = (element: PageElement): Rect[] => {
    if (element.role !== "text") return [element.bounds];
    const words = element.words ?? [];
    const rects = words
      .filter((word) => word.width > 0 && word.height > 0)
      .map((word) => ({ x: word.x, y: word.y, width: word.width, height: word.height }));
    return rects.length > 0 ? rects : [element.bounds];
  };
  const reported = new Set<string>();
  for (let firstIndex = 0; firstIndex < visible.length; firstIndex += 1) {
    for (let secondIndex = firstIndex + 1; secondIndex < visible.length; secondIndex += 1) {
      const first = visible[firstIndex]!;
      const second = visible[secondIndex]!;
      if (first.role === "visual" && second.role === "visual") continue;
      let overlap: Rect | undefined;
      let bestArea = 0;
      for (const firstRect of collisionRects(first)) {
        for (const secondRect of collisionRects(second)) {
          const candidate = intersection(firstRect, secondRect);
          if (!candidate) continue;
          if (candidate.width <= settings.overlapTolerance || candidate.height <= settings.overlapTolerance) continue;
          const area = candidate.width * candidate.height;
          if (area > bestArea) {
            bestArea = area;
            overlap = candidate;
          }
        }
      }
      if (!overlap) continue;
      const pairKey = [first.id, second.id].sort().join("|");
      if (reported.has(pairKey)) continue;
      reported.add(pairKey);
      const bothText = first.role === "text" && second.role === "text";
      addIssue(ctx, {
        code: bothText ? "text-overlap" : "text-asset-overlap",
        category: "overlap",
        severity: "error",
        message: bothText
          ? `两段文字发生重叠：${preview(first.label, 20)} ∩ ${preview(second.label, 20)}`
          : `文字与 ${first.role === "visual" ? first.label : second.label} 发生重叠`,
        suggestion: "调整组件 y 坐标或文本起点；模板页可先缩短前一段文本，再确认末尾行没有压到下一组件。",
        source: ctx.source,
        bounds: overlap,
        relatedElementIds: [first.id, second.id],
        excerpt: (first.plain ?? second.plain ?? first.content ?? second.content ?? first.label).slice(0, 120),
        metrics: first.metrics ?? second.metrics,
      });
    }
  }
}

function emitMissingIssues(ctx: PageContext, settings: LintSettings): void {
  const seen = new Set<string>();
  for (const missing of ctx.missing) {
    if (seen.has(missing.key)) continue;
    seen.add(missing.key);
    const element = missing.elementId ? ctx.elements.find((candidate) => candidate.id === missing.elementId) : undefined;
    addIssue(ctx, {
      code: "missing-translation",
      category: "content",
      severity: settings.strictTranslations ? "error" : "warning",
      message: `缺少翻译键 ${missing.key}，游戏内会直接显示键名`,
      suggestion: `在 assets/<namespace>/lang/${ctx.book.locale}.json 和 en_us.json 中补齐该键。`,
      source: ctx.source,
      bounds: element?.bounds,
      relatedElementIds: element ? [element.id] : undefined,
      excerpt: missing.key,
    });
  }
}

export interface LayoutResult {
  elements: PageElement[];
  issues: Issue[];
}

export function layoutPage(
  book: LoadedBook,
  entry: LoadedEntry,
  page: PageJson,
  pageIndex: number,
  source: string,
  settings: LintSettings,
  storeLookup?: (path: string) => unknown,
): LayoutResult {
  const ctx: PageContext = {
    book,
    entry,
    page: { ...page, type: page.type.includes(":") ? page.type : `patchouli:${page.type}` },
    pageIndex,
    source,
    elements: [],
    issues: [],
    missing: [],
    eventCounter: 0,
    idCounter: 0,
    storeLookup,
    nextId: (prefix) => {
      ctx.idCounter += 1;
      return `${prefix}-${ctx.idCounter}`;
    },
  };

  // Keep missing entry-name translations visible without attaching them to every page.
  if (pageIndex === 0) {
    const missingName: string[] = [];
    resolveMessageValue(entry.json.name ?? entry.id, book.lang, book.config.i18n, (key) => missingName.push(key));
    for (const key of missingName) ctx.missing.push({ key });
  }

  renderPageElements(ctx);
  lintElements(ctx, settings);
  emitMissingIssues(ctx, settings);
  return { elements: ctx.elements, issues: ctx.issues };
}

// Patchouli presentation constants re-exported for tests and documentation tooling.
export const PATCHOULI_METRICS = {
  pageWidth: PAGE_WIDTH,
  pageHeight: PAGE_HEIGHT,
  lineHeight: TEXT_LINE_HEIGHT,
  baseFontHeight: BASE_FONT_HEIGHT,
} as const;
