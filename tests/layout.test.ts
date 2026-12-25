import assert from "node:assert/strict";
import test from "node:test";
import type { BookTemplateJson, PageElement } from "../src/core/types";
import { layoutOn, makeBook, makeEntry, type MakeBookOptions } from "./helpers";

const LONG_TEXT = "The quick brown fox jumps over the lazy dog. ".repeat(18);

function templateBook(template: BookTemplateJson, options: MakeBookOptions = {}) {
  return makeBook({ ...options, templates: { ...(options.templates ?? {}), "demo:widgets": template } });
}

function textElements(elements: PageElement[]): PageElement[] {
  return elements.filter((element) => element.role === "text");
}

test("two text elements are flagged when their word rectangles actually collide", () => {
  const book = templateBook({
    components: [
      { type: "text", x: 0, y: 30, max_width: 116, text: "Overlapping words right here" },
      { type: "header", x: 58, y: 30, text: "Heading" },
    ],
  });
  const entry = makeEntry(book, "overlap", { pages: [{ type: "demo:widgets" }] });
  const result = layoutOn(book, entry, 0, { minScale: 0.1 });
  const overlap = result.issues.find((issue) => issue.code === "text-overlap");
  assert.ok(overlap, "expected a text-overlap issue");
  assert.equal(overlap.category, "overlap");
  assert.equal(overlap.severity, "error");
  assert.equal(overlap.relatedElementIds?.length, 2);
  assert.ok(overlap.bounds && overlap.bounds.width > 0 && overlap.bounds.height > 0);
});

test("ragged line endings do not trigger paragraph-bounding-box false positives", () => {
  const book = templateBook({
    components: [
      // Line 1 is 108px wide, line 2 is only the word "tiny". The paragraph bbox
      // therefore covers x 0..108 and y 10..27.
      { type: "text", x: 0, y: 10, max_width: 116, text: "MMMM MMMM MMMM MMMM$(br)tiny" },
      // This box sits in the empty area under the long first line only.
      { type: "text", x: 80, y: 19, max_width: 30, text: "BOX" },
    ],
  });
  const entry = makeEntry(book, "ragged", { pages: [{ type: "demo:widgets" }] });
  const result = layoutOn(book, entry, 0, { minScale: 0.1 });
  const texts = textElements(result.elements);
  assert.equal(texts.length, 2);
  const first = texts[0]!;
  const second = texts[1]!;
  assert.ok(first.bounds.x + first.bounds.width > 80);
  assert.ok(first.bounds.y + first.bounds.height > 19);
  assert.ok(second.bounds.x < first.bounds.x + first.bounds.width);
  assert.equal(result.issues.filter((issue) => issue.category === "overlap").length, 0);
});

test("a text block colliding with a visual component is reported as text-asset-overlap", () => {
  const book = templateBook({
    components: [
      { type: "text", x: 10, y: 30, max_width: 100, text: "Covered by an item icon" },
      { type: "item", x: 10, y: 30, item: "minecraft:stone" },
    ],
  });
  const entry = makeEntry(book, "collision", { pages: [{ type: "demo:widgets" }] });
  const result = layoutOn(book, entry, 0);
  const overlap = result.issues.find((issue) => issue.code === "text-asset-overlap");
  assert.ok(overlap);
  const item = result.elements.find((element) => element.kind === "item");
  const text = result.elements.find((element) => element.role === "text");
  assert.deepEqual(new Set(overlap.relatedElementIds), new Set([item!.id, text!.id]));
  assert.ok(overlap.message.includes("物品") || overlap.message.includes("Stone"));
});

test("visual components outside the page are reported as box-overflow", () => {
  const book = templateBook({ components: [{ type: "item", x: 108, y: 20, item: "minecraft:stone" }] });
  const entry = makeEntry(book, "box", { pages: [{ type: "demo:widgets" }] });
  const result = layoutOn(book, entry, 0);
  const issue = result.issues.find((candidate) => candidate.code === "box-overflow");
  assert.ok(issue);
  assert.equal(issue.category, "overflow");
  assert.equal(issue.bounds?.x, 108);
  assert.equal(issue.bounds?.width, 16);
});

test("headers wider than the page report text-overflow", () => {
  const book = templateBook({
    components: [
      { type: "header", x: 0, y: 0, centered: false, text: "A heading that is far too wide for the page" },
    ],
  });
  const entry = makeEntry(book, "header", { pages: [{ type: "demo:widgets" }] });
  const result = layoutOn(book, entry, 0);
  const issue = result.issues.find((candidate) => candidate.code === "text-overflow");
  assert.ok(issue);
  assert.ok(issue.bounds && issue.bounds.x + issue.bounds.width > 116);
});

test("dense text becomes a font-too-small error only below the configured scale", () => {
  const book = templateBook({
    components: [{ type: "text", x: 0, y: -4, max_width: 116, text: LONG_TEXT }],
  });
  const entry = makeEntry(book, "small", { pages: [{ type: "demo:widgets" }] });
  const strict = layoutOn(book, entry, 0, { minScale: 0.85 });
  const issue = strict.issues.find((candidate) => candidate.code === "font-too-small");
  assert.ok(issue);
  assert.equal(issue.severity, "error");
  assert.ok(issue.metrics?.scale !== undefined && issue.metrics.scale < 0.85);
  assert.equal(issue.metrics?.mode, "RESIZE");
  assert.ok((issue.metrics?.iterations ?? 0) > 1);

  const lenient = layoutOn(book, entry, 0, { minScale: 0.2 });
  assert.equal(lenient.issues.some((candidate) => candidate.code === "font-too-small"), false);
});

test("TRUNCATE pages report removed lines and keep scale at 1", () => {
  const book = templateBook(
    { components: [{ type: "text", x: 0, y: -4, max_width: 116, text: LONG_TEXT }] },
    { config: { overflowMode: "TRUNCATE" } },
  );
  const entry = makeEntry(book, "truncate", { pages: [{ type: "demo:widgets" }] });
  const result = layoutOn(book, entry, 0);
  const text = result.elements.find((element) => element.role === "text")!;
  assert.equal(text.metrics?.scale, 1);
  assert.ok((text.metrics?.truncatedLines ?? 0) > 0);
  const issue = result.issues.find((candidate) => candidate.code === "text-truncated");
  assert.ok(issue);
  assert.match(issue.message, /截掉了 \d+ 行/);
  assert.equal(result.issues.some((candidate) => candidate.code === "text-overflow"), false);
});

test("OVERFLOW pages render past the bottom and report text-overflow", () => {
  const book = templateBook(
    { components: [{ type: "text", x: 0, y: -4, max_width: 116, text: LONG_TEXT }] },
    { config: { overflowMode: "OVERFLOW" } },
  );
  const entry = makeEntry(book, "overflow", { pages: [{ type: "demo:widgets" }] });
  const result = layoutOn(book, entry, 0);
  const text = result.elements.find((element) => element.role === "text")!;
  assert.equal(text.metrics?.scale, 1);
  assert.ok(text.bounds.y + text.bounds.height > 156);
  const issue = result.issues.find((candidate) => candidate.code === "text-overflow");
  assert.ok(issue);
  assert.equal(issue.severity, "error");
  assert.equal(issue.metrics?.mode, "OVERFLOW");
});

test("missing translations become errors only in strict mode and never when i18n is off", () => {
  const page = [{ type: "patchouli:text" as const, text: "missing.page.text" }];
  const book = makeBook({ lang: {} });
  const entry = makeEntry(book, "missing", { name: "missing.entry.name", pages: page });

  const normal = layoutOn(book, entry, 0);
  const warning = normal.issues.find((issue) => issue.code === "missing-translation");
  assert.ok(warning);
  assert.equal(warning.severity, "warning");
  assert.ok(normal.issues.some((issue) => issue.code === "missing-translation" && issue.excerpt === "missing.page.text"));

  const strict = layoutOn(book, entry, 0, { strictTranslations: true });
  const errors = strict.issues.filter((issue) => issue.code === "missing-translation");
  assert.ok(errors.length >= 2);
  assert.ok(errors.every((issue) => issue.severity === "error"));

  const plain = makeBook({ lang: {}, config: { i18n: false } });
  const plainEntry = makeEntry(plain, "plain", { name: "Plain Entry", pages: page });
  const plainResult = layoutOn(plain, plainEntry, 0);
  assert.equal(plainResult.issues.some((issue) => issue.code === "missing-translation"), false);
});

test("first page title is the entry name and reports overflow when it is too wide", () => {
  const book = makeBook({ lang: {} });
  const entry = makeEntry(book, "long-title", {
    name: "An Extremely Long Entry Title That Cannot Possibly Fit On One Book Page",
    pages: ["Body text."],
  });
  const result = layoutOn(book, entry, 0);
  const issue = result.issues.find((candidate) => candidate.code === "text-overflow");
  assert.ok(issue);
  assert.match(issue.message, /文本超出页面边界/);
  const body = result.elements.find((element) => element.role === "text" && element.kind === "text");
  assert.equal(body?.words?.[0]?.y, 22);
});

// ---------------------------------------------------------------------------
// Patchouli recipe pages
// ---------------------------------------------------------------------------

function recipeLookup(outputs: Record<string, string>): (path: string) => unknown {
  return (path) => {
    for (const [id, item] of Object.entries(outputs)) {
      const [namespace, recipePath] = id.split(":", 2);
      if (path === `data/${namespace}/recipes/${recipePath}.json` || path === `data/${namespace}/recipe/${recipePath}.json`) {
        return { result: { item } };
      }
    }
    return undefined;
  };
}

test("single crafting page places text below the 62px recipe texture at y=69", () => {
  const book = makeBook({ lang: { "item.minecraft.oak_planks": "Oak Planks" } });
  const entry = makeEntry(book, "craft-one", {
    pages: [{ type: "patchouli:crafting", recipe: "minecraft:oak_planks", text: "Crafting notes." }],
  });
  const result = layoutOn(book, entry, 0, {}, recipeLookup({ "minecraft:oak_planks": "minecraft:oak_planks" }));
  const recipe = result.elements.find((element) => element.kind === "recipe")!;
  const text = result.elements.find((element) => element.role === "text" && element.kind === "text")!;
  const header = result.elements.find((element) => element.kind === "header")!;
  assert.deepEqual(recipe.bounds, { x: 7, y: 2, width: 100, height: 62 });
  assert.equal(header.label, "Oak Planks");
  assert.equal(header.bounds.y, -6);
  assert.equal(text.words![0]!.y, 69);
  assert.equal(result.issues.some((issue) => issue.code === "text-asset-overlap"), false);
});

test("double crafting page with two distinct outputs hides page.text completely", () => {
  const book = makeBook({
    lang: { "item.minecraft.stone": "Stone", "item.minecraft.dirt": "Dirt" },
  });
  const entry = makeEntry(book, "craft-two", {
    pages: [
      {
        type: "patchouli:crafting",
        recipe: "minecraft:stone",
        recipe2: "minecraft:dirt",
        text: "This paragraph is never rendered by Patchouli.",
      },
    ],
  });
  const result = layoutOn(
    book,
    entry,
    0,
    {},
    recipeLookup({ "minecraft:stone": "minecraft:stone", "minecraft:dirt": "minecraft:dirt" }),
  );
  const recipes = result.elements.filter((element) => element.kind === "recipe");
  assert.equal(recipes.length, 2);
  assert.deepEqual(recipes[0]!.bounds, { x: 7, y: 2, width: 100, height: 62 });
  // 4 + 78 = 82 for the second recipe origin, texture starts at -2.
  assert.deepEqual(recipes[1]!.bounds, { x: 7, y: 80, width: 100, height: 62 });
  const headers = result.elements.filter((element) => element.kind === "header");
  assert.deepEqual(headers.map((header) => [header.label, header.bounds.y]), [["Stone", -6], ["Dirt", 72]]);
  assert.equal(result.elements.some((element) => element.kind === "text"), false);
});

test("double crafting page with identical outputs shows page.text at y=137", () => {
  const book = makeBook({ lang: { "item.minecraft.oak_planks": "Oak Planks" } });
  const entry = makeEntry(book, "craft-same", {
    pages: [
      {
        type: "patchouli:crafting",
        recipe: "minecraft:oak_planks",
        recipe2: "minecraft:oak_planks_alt",
        text: "Shown because the second title is empty.",
      },
    ],
  });
  const result = layoutOn(
    book,
    entry,
    0,
    {},
    recipeLookup({
      "minecraft:oak_planks": "minecraft:oak_planks",
      "minecraft:oak_planks_alt": "minecraft:oak_planks",
    }),
  );
  const recipes = result.elements.filter((element) => element.kind === "recipe");
  assert.equal(recipes[1]!.bounds.y, 70);
  const headers = result.elements.filter((element) => element.kind === "header");
  assert.deepEqual(headers.map((header) => header.label), ["Oak Planks"]);
  const text = result.elements.find((element) => element.role === "text" && element.kind === "text")!;
  assert.equal(text.words![0]!.y, 137);
  assert.equal(result.issues.some((issue) => issue.code === "text-asset-overlap"), false);
});

test("double crafting page with a custom title shows the text at y=137", () => {
  const book = makeBook({ lang: {} });
  const entry = makeEntry(book, "craft-custom", {
    pages: [
      {
        type: "patchouli:crafting",
        title: "Custom Heading",
        recipe: "demo:unknown_a",
        recipe2: "demo:unknown_b",
        text: "Custom title pages always show their text.",
      },
    ],
  });
  const result = layoutOn(book, entry, 0);
  const recipes = result.elements.filter((element) => element.kind === "recipe");
  assert.equal(recipes[1]!.bounds.y, 70);
  const headers = result.elements.filter((element) => element.kind === "header");
  assert.deepEqual(headers.map((header) => [header.label, header.bounds.y]), [["Custom Heading", -6]]);
  const text = result.elements.find((element) => element.role === "text" && element.kind === "text")!;
  assert.equal(text.words![0]!.y, 137);
});

test("single processing and smithing pages use their own recipe heights for text placement", () => {
  const book = makeBook({ lang: {} });
  const smelting = makeEntry(book, "smelt", {
    pages: [{ type: "patchouli:smelting", recipe: "demo:iron", text: "Smelting notes." }],
  });
  const smeltResult = layoutOn(book, smelting, 0);
  const smeltRecipe = smeltResult.elements.find((element) => element.kind === "recipe")!;
  assert.deepEqual(smeltRecipe.bounds, { x: 9, y: 4, width: 96, height: 24 });
  const smeltText = smeltResult.elements.find((element) => element.kind === "text")!;
  assert.equal(smeltText.words![0]!.y, 36);
  assert.equal(smeltResult.issues.some((issue) => issue.code === "text-asset-overlap"), false);

  const smithing = makeEntry(book, "smith", {
    pages: [{ type: "patchouli:smithing", recipe: "demo:upgrade", text: "Smithing notes." }],
  });
  const smithResult = layoutOn(book, smithing, 0);
  const smithRecipe = smithResult.elements.find((element) => element.kind === "recipe")!;
  assert.deepEqual(smithRecipe.bounds, { x: 9, y: 4, width: 96, height: 43 });
  const smithText = smithResult.elements.find((element) => element.kind === "text")!;
  assert.equal(smithText.words![0]!.y, 51);
});

// ---------------------------------------------------------------------------
// Hex Casting template runtime
// ---------------------------------------------------------------------------

test("PatternProcessor resolves header translations and guards components by signature presence", () => {
  const book = makeBook({
    lang: {
      "hexcasting.action.book.demo/op": "Demo Op (Book)",
      "hexcasting.action.demo/op": "Demo Op",
    },
    templates: {
      "hexcasting:pattern": {
        processor: "hexcasting:PatternProcessor",
        components: [
          { type: "header", x: -1, y: -1, text: "#translation_key#" },
          { type: "separator", x: -1, y: -1 },
          { type: "text", x: 0, y: 90, max_width: 116, text: "#text#", guard: "#has_signature#" },
        ],
      },
    },
  });
  const unsigned = makeEntry(book, "pattern", {
    pages: [
      { type: "hexcasting:pattern", op_id: "demo/op", text: "Only with a signature.", input: "", output: "" },
    ],
  });
  const first = layoutOn(book, unsigned, 0);
  const header = first.elements.find((element) => element.kind === "header");
  assert.ok(header);
  assert.equal(header.label, "Demo Op (Book)");
  assert.equal(header.words?.[0]?.y, 0);
  assert.equal(first.elements.some((element) => element.kind === "text"), false);

  const signed = makeEntry(book, "pattern-signed", {
    pages: [
      { type: "hexcasting:pattern", op_id: "demo/op", text: "Only with a signature.", input: "num", output: "num" },
    ],
  });
  const second = layoutOn(book, signed, 0);
  const body = second.elements.find((element) => element.kind === "text");
  assert.ok(body);
  assert.equal(body.content, "Only with a signature.");
  assert.equal(body.words?.[0]?.y, 90);
});

test("unknown page types fall back to text with a warning", () => {
  const book = makeBook({ lang: {} });
  const entry = makeEntry(book, "unknown", {
    pages: [{ type: "someaddon:mystery", title: "Mystery", text: "Fallback body." }],
  });
  const result = layoutOn(book, entry, 0);
  const issue = result.issues.find((candidate) => candidate.code === "unknown-page");
  assert.ok(issue);
  assert.equal(issue.severity, "warning");
  assert.ok(result.elements.some((element) => element.kind === "text" && element.content === "Fallback body."));
});

test("overlap messages and labels use rendered text without Patchouli commands", () => {
  const book = templateBook({
    components: [
      { type: "text", x: 0, y: 30, max_width: 116, text: "$(n)entity$ → $(n)vector$ Reads the colors of a pigment" },
      { type: "header", x: 58, y: 30, text: "Heading" },
    ],
  });
  const entry = makeEntry(book, "overlap-plain", { pages: [{ type: "demo:widgets" }] });
  const result = layoutOn(book, entry, 0, { minScale: 0.1 });
  const overlap = result.issues.find((issue) => issue.code === "text-overlap");
  assert.ok(overlap);
  assert.equal(overlap.message.includes("$("), false);
  assert.ok(overlap.message.includes("entity$ → vector$"));
  assert.ok(overlap.message.includes("…"));
  assert.equal(overlap.excerpt?.includes("$("), false);
  const text = result.elements.find((element) => element.kind === "text");
  assert.equal(text?.plain, "entity$ → vector$ Reads the colors of a pigment");
  assert.equal(text?.content, "$(n)entity$ → $(n)vector$ Reads the colors of a pigment");
});

test("template capital and fcapital transforms match Patchouli semantics", () => {
  const book = templateBook({
    components: [
      { type: "header", x: 58, y: 0, text: "#word->capital#" },
      { type: "text", x: 0, y: 20, max_width: 116, text: "#word->fcapital#" },
    ],
  });
  const entry = makeEntry(book, "caps", { pages: [{ type: "demo:widgets", word: "hello world" }] });
  const result = layoutOn(book, entry, 0);
  const header = result.elements.find((element) => element.kind === "header")!;
  const body = result.elements.find((element) => element.kind === "text")!;
  assert.equal(header.label, "Hello World");
  assert.equal(body.plain, "Hello world");
});

test("template include renders sub-template components with offsets and as-prefixed variables", () => {
  const book = makeBook({
    templates: {
      "demo:child": {
        components: [{ type: "text", x: 4, y: 10, max_width: 100, text: "#label#" }],
      },
      "demo:parent": {
        components: [{ type: "include", template: "demo:child", as: "sub", x: 6, y: 20 }],
      },
    },
  });
  const entry = makeEntry(book, "inc", {
    pages: [{ type: "demo:parent", "sub.label": "Included text" }],
  });
  const result = layoutOn(book, entry, 0);
  const text = result.elements.find((element) => element.kind === "text")!;
  assert.equal(text.plain, "Included text");
  assert.equal(text.words![0]!.x, 10);
  assert.equal(text.words![0]!.y, 30);
});
