import assert from "node:assert/strict";
import test from "node:test";
import { AssetStore } from "../src/core/assets";
import { inspectLayers } from "../src/core/inspect";
import { canonicalizeAssetPath, isRelevantAssetPath } from "../src/core/paths";
import type { SourceLayer, TextMetrics } from "../src/core/types";

const encoder = new TextEncoder();

function bytesOf(value: unknown): Uint8Array {
  return encoder.encode(typeof value === "string" ? value : JSON.stringify(value));
}

function memoryLayer(name: string, priority: number, files: Record<string, unknown>): SourceLayer {
  const map = new Map();
  for (const [path, value] of Object.entries(files)) {
    map.set(path, { path, bytes: bytesOf(value), layer: name, priority });
  }
  return { name, kind: "memory", priority, files: map };
}

const BOOK_PREFIX = "assets/demo/patchouli_books/guide";

const baseLayer = memoryLayer("base", 0, {
  [`${BOOK_PREFIX}/book.json`]: {
    name: "demo.book",
    i18n: true,
    text_overflow_mode: "RESIZE",
    macros: { "$(x)": "$(#123456)" },
  },
  "assets/demo/lang/en_us.json": {
    "demo.book": "Demo Guide",
    "demo.entry.one": "First Entry",
    "demo.entry.one.text": "Hello from $(x)jar$().",
    "demo.entry.three": "Third Entry",
    "demo.entry.two": "Second Entry",
    "demo.entry.widget.text": "Inside widget",
  },
  [`${BOOK_PREFIX}/en_us/entries/one.json`]: {
    name: "demo.entry.one",
    pages: ["demo.entry.one.text"],
  },
  [`${BOOK_PREFIX}/en_us/templates/widget.json`]: {
    components: [{ type: "text", x: 0, y: 40, max_width: 116, text: "#text#" }],
  },
});

const projectLayer = memoryLayer("project", 1, {
  "assets/demo/lang/en_us.json": {
    "demo.book": "Demo Guide",
    "demo.entry.one": "First Entry",
    "demo.entry.one.text": "Hello from $(x)overlay$().",
    "demo.entry.three": "Third Entry",
    "demo.entry.two": "Second Entry",
    "demo.entry.widget.text": "Inside widget",
  },
  "assets/demo/lang/zh_cn.json": {
    "demo.book": "演示手册",
    "demo.entry.one": "第一条",
    "demo.entry.one.text": "来自覆盖层的文本。",
    "demo.entry.three": "第三条",
    "demo.entry.two": "第二条",
    "demo.entry.widget.text": "在模板里",
  },
  [`${BOOK_PREFIX}/en_us/entries/three.json`]: {
    name: "demo.entry.three",
    pages: ["demo.entry.three.missing"],
  },
  [`${BOOK_PREFIX}/en_us/entries/two.json`]: {
    name: "demo.entry.two",
    pages: [{ type: "demo:widget", text: "demo.entry.widget.text" }],
  },
});

test("canonicalizeAssetPath extracts resource roots and relevance filters non-book files", () => {
  assert.equal(
    canonicalizeAssetPath("common/src/main/resources/assets/demo/lang/en_us.json"),
    "assets/demo/lang/en_us.json",
  );
  assert.equal(
    canonicalizeAssetPath("META-INF/versions/17/assets/demo/patchouli_books/guide/book.json"),
    "assets/demo/patchouli_books/guide/book.json",
  );
  assert.equal(canonicalizeAssetPath("README.md"), undefined);
  assert.equal(isRelevantAssetPath("assets/demo/lang/en_us.json"), true);
  assert.equal(isRelevantAssetPath("assets/demo/textures/block/stone.png"), false);
  assert.equal(isRelevantAssetPath("assets/demo/textures/gui/book.png"), true);
  assert.equal(isRelevantAssetPath("data/demo/recipes/widget.json"), true);
});

test("AssetStore applies layers from low to high priority", () => {
  const low = memoryLayer("low", 0, { "assets/demo/lang/en_us.json": { a: "low", onlyLow: "yes" } });
  const high = memoryLayer("high", 1, { "assets/demo/lang/en_us.json": { a: "high" } });
  const store = new AssetStore([high, low]);
  assert.deepEqual(store.json("assets/demo/lang/en_us.json"), { a: "high" });
  assert.equal(store.get("assets/demo/lang/en_us.json")?.layer, "high");
  assert.equal(store.has("assets/demo/missing.json"), false);
});

test("inspectLayers loads the jar book config and lets the project overlay win", () => {
  const report = inspectLayers([baseLayer, projectLayer], { locales: ["en_us"], embedTextures: false });
  assert.equal(report.books.length, 1);
  const book = report.books[0]!;
  assert.equal(book.id, "demo:guide");
  assert.equal(book.name, "Demo Guide");
  assert.equal(book.locale, "en_us");
  assert.equal(book.entries.length, 3);
  assert.deepEqual(book.entries.map((entry) => entry.id), ["demo:one", "demo:three", "demo:two"]);
  const one = book.entries[0]!;
  assert.equal(one.name, "First Entry");
  const text = one.pages[0]!.elements.find((element) => element.kind === "text")!;
  assert.equal(text.content, "Hello from $(#123456)overlay$().");
  assert.equal(text.words!.map((word) => word.text).join(""), "Hello from overlay.");
  assert.ok(text.words!.some((word) => word.style.color === "#123456"));

  const two = book.entries[2]!;
  assert.equal(two.pages[0]!.type, "demo:widget");
  const widgetText = two.pages[0]!.elements.find((element) => element.kind === "text")!;
  assert.equal(widgetText.content, "Inside widget");
  assert.equal(widgetText.words![0]!.y, 40);

  assert.deepEqual(report.layers.map((layer) => [layer.name, layer.priority]), [["base", 0], ["project", 1]]);
  assert.equal(report.summary.bookCount, 1);
  assert.equal(report.summary.entryCount, 3);
  assert.equal(report.summary.pageCount, 3);
  assert.equal(report.summary.bySeverity.error, 0);
  assert.ok(report.summary.bySeverity.warning >= 1, "the missing third-page translation should warn");
});

test("zh_cn reuses en_us entry JSON but resolves text and templates through the zh_cn language overlay", () => {
  const report = inspectLayers([baseLayer, projectLayer], {
    locales: ["zh_cn"],
    embedTextures: false,
    strictTranslations: true,
  });
  const book = report.books[0]!;
  assert.equal(book.locale, "zh_cn");
  assert.equal(book.name, "演示手册");
  assert.deepEqual(book.entries.map((entry) => entry.name), ["第一条", "第三条", "第二条"]);
  const oneText = book.entries[0]!.pages[0]!.elements.find((element) => element.kind === "text")!;
  assert.equal(oneText.words!.map((word) => word.text).join(""), "来自覆盖层的文本。");
  const widgetText = book.entries[2]!.pages[0]!.elements.find((element) => element.kind === "text")!;
  assert.equal(widgetText.content, "在模板里");

  const missing = book.issues.filter((issue) => issue.code === "missing-translation");
  assert.ok(missing.length >= 1);
  assert.ok(missing.every((issue) => issue.severity === "error"));
  assert.ok(missing.some((issue) => issue.excerpt === "demo.entry.three.missing"));
});

test("strictTranslations=false keeps missing translation findings at warning severity", () => {
  const report = inspectLayers([baseLayer, projectLayer], {
    locales: ["en_us"],
    embedTextures: false,
    strictTranslations: false,
  });
  const missing = report.books[0]!.issues.filter((issue) => issue.code === "missing-translation");
  assert.ok(missing.length > 0);
  assert.ok(missing.every((issue) => issue.severity === "warning"));
});

test("invalid entry JSON becomes an error issue without aborting the rest of the book", () => {
  const broken = memoryLayer("broken", 2, {
    [`${BOOK_PREFIX}/en_us/entries/broken.json`]: "{ definitely not json",
  });
  const report = inspectLayers([baseLayer, projectLayer, broken], {
    locales: ["en_us"],
    embedTextures: false,
  });
  const book = report.books[0]!;
  assert.equal(book.entries.length, 3);
  const issue = book.issues.find((candidate) => candidate.code === "invalid-json");
  assert.ok(issue);
  assert.equal(issue.severity, "error");
  assert.equal(issue.category, "structure");
  assert.match(issue.source, /broken\.json$/);
  assert.ok(book.issues.some((candidate) => candidate.excerpt === "demo.entry.three.missing"));
});

test("minScale and overflow-mode overrides are reflected in the report settings and findings", () => {
  const dense = memoryLayer("dense", 2, {
    [`${BOOK_PREFIX}/en_us/entries/dense.json`]: {
      name: "demo.entry.one",
      pages: ["The quick brown fox jumps over the lazy dog. ".repeat(18)],
    },
  });
  const report = inspectLayers([baseLayer, projectLayer, dense], {
    locales: ["en_us"],
    embedTextures: false,
    minScale: 0.9,
    defaultOverflowMode: "TRUNCATE",
  });
  assert.equal(report.settings.minScale, 0.9);
  const entry = report.books[0]!.entries.find((candidate) => candidate.id === "demo:dense")!;
  const page = entry.pages[0]!;
  const issue = page.issues.find((candidate) => candidate.code === "text-truncated");
  assert.ok(issue);
  const text = page.elements.find((element) => element.kind === "text")!;
  const metrics = text.metrics as TextMetrics;
  assert.equal(metrics.mode, "TRUNCATE");
  assert.equal(metrics.scale, 1);
  assert.ok(metrics.truncatedLines > 0);
});

test("finding an implicit book tree without book.json still inspects entries", () => {
  const lone = memoryLayer("lone", 0, {
    "assets/solo/patchouli_books/notebook/en_us/entries/hello.json": {
      name: "Hello",
      pages: ["Just text."],
    },
    "assets/solo/patchouli_books/notebook/en_us/categories/intro.json": { name: "Intro" },
  });
  const report = inspectLayers([lone], { embedTextures: false });
  assert.equal(report.books.length, 1);
  assert.equal(report.books[0]!.id, "solo:notebook");
  assert.equal(report.books[0]!.entries.length, 1);
  const text = report.books[0]!.entries[0]!.pages[0]!.elements.find((element) => element.kind === "text")!;
  assert.equal(text.words!.map((word) => word.text).join(""), "Just text.");
});

test("auto locale discovery includes languages shipped by the project layer", () => {
  const report = inspectLayers([baseLayer, projectLayer], { embedTextures: false });
  assert.deepEqual(report.books.map((book) => book.locale), ["en_us", "zh_cn"]);
  const zh = report.books.find((book) => book.locale === "zh_cn")!;
  assert.equal(zh.name, "演示手册");
  const one = zh.entries.find((entry) => entry.id === "demo:one")!;
  assert.equal(one.name, "第一条");
  const oneText = one.pages[0]!.elements.find((element) => element.kind === "text")!;
  assert.equal(oneText.words!.map((word) => word.text).join(""), "来自覆盖层的文本。");
  const widgetText = zh.entries.find((entry) => entry.id === "demo:two")!.pages[0]!.elements.find((element) => element.kind === "text")!;
  assert.equal(widgetText.plain, "在模板里");
});

test("an implicit book without book.json resolves language keys from lang files", () => {
  const lone = memoryLayer("lone", 0, {
    "assets/solo/lang/en_us.json": {
      "solo.entry.hello": "Hello there",
      "solo.page.hello": "Translated body.",
    },
    "assets/solo/lang/zh_cn.json": {
      "solo.entry.hello": "你好",
      "solo.page.hello": "翻译后的正文。",
    },
    "assets/solo/patchouli_books/notebook/en_us/entries/hello.json": {
      name: "solo.entry.hello",
      pages: ["solo.page.hello"],
    },
  });
  const report = inspectLayers([lone], { embedTextures: false });
  assert.deepEqual(report.books.map((book) => book.locale), ["en_us", "zh_cn"]);
  const en = report.books.find((book) => book.locale === "en_us")!;
  assert.equal(en.entries[0]!.name, "Hello there");
  const zh = report.books.find((book) => book.locale === "zh_cn")!;
  assert.equal(zh.entries[0]!.name, "你好");
  const text = zh.entries[0]!.pages[0]!.elements.find((element) => element.kind === "text")!;
  assert.equal(text.plain, "翻译后的正文。");
  assert.equal(zh.issues.some((issue) => issue.code === "missing-translation"), false);
});

test("an explicit book.json without i18n keeps Patchouli's literal-text default", () => {
  const literal = memoryLayer("literal", 0, {
    "assets/demo/patchouli_books/guide/book.json": { name: "demo.book" },
    "assets/demo/lang/en_us.json": { "demo.entry.one": "Translated name" },
    "assets/demo/patchouli_books/guide/en_us/entries/one.json": {
      name: "demo.entry.one",
      pages: ["demo.entry.one"],
    },
  });
  const report = inspectLayers([literal], { embedTextures: false });
  assert.equal(report.books[0]!.entries[0]!.name, "demo.entry.one");
  const text = report.books[0]!.entries[0]!.pages[0]!.elements.find((element) => element.kind === "text")!;
  assert.equal(text.plain, "demo.entry.one");
});

test("language files merge keys from lower to higher priority layers", () => {
  const low = memoryLayer("low", 0, {
    [`${BOOK_PREFIX}/book.json`]: { name: "demo.book", i18n: true },
    "assets/demo/lang/en_us.json": {
      "demo.book": "Base Guide",
      "demo.entry.one": "Base Title",
      "demo.entry.one.text": "Base Body",
    },
    [`${BOOK_PREFIX}/en_us/entries/one.json`]: {
      name: "demo.entry.one",
      pages: ["demo.entry.one.text"],
    },
  });
  const high = memoryLayer("high", 1, {
    "assets/demo/lang/en_us.json": {
      "demo.entry.one.text": "Overridden Body",
    },
  });
  const report = inspectLayers([low, high], { locales: ["en_us"], embedTextures: false });
  const book = report.books[0]!;
  assert.equal(book.name, "Base Guide");
  assert.equal(book.entries[0]!.name, "Base Title");
  const text = book.entries[0]!.pages[0]!.elements.find((element) => element.kind === "text")!;
  assert.equal(text.plain, "Overridden Body");
  assert.equal(book.issues.some((issue) => issue.code === "missing-translation"), false);
});

test("malformed book.json reports an invalid-json error without crashing inspection", () => {
  const broken = memoryLayer("broken", 0, {
    [`${BOOK_PREFIX}/book.json`]: "{ not valid json",
    [`${BOOK_PREFIX}/en_us/entries/one.json`]: { name: "One", pages: ["Hello."] },
  });
  const report = inspectLayers([broken], { locales: ["en_us"], embedTextures: false });
  assert.equal(report.books.length, 1);
  assert.equal(report.books[0]!.entries.length, 1);
  const issue = report.books[0]!.issues.find((candidate) => candidate.code === "invalid-json");
  assert.ok(issue);
  assert.equal(issue.severity, "error");
  assert.match(issue.source, /book\.json$/);
});

test("image page textures are embedded without double-prefixing canonical asset paths", () => {
  const layer = memoryLayer("tex", 0, {
    [`${BOOK_PREFIX}/book.json`]: { name: "Demo", i18n: false },
    "assets/demo/textures/gui/diagram.png": "fake-png-bytes",
    [`${BOOK_PREFIX}/en_us/entries/img.json`]: {
      name: "Diagram",
      pages: [{ type: "patchouli:image", images: ["demo:textures/gui/diagram.png"], text: "Caption." }],
    },
  });
  const report = inspectLayers([layer], { locales: ["en_us"], embedTextures: true });
  assert.ok(report.textures["assets/demo/textures/gui/diagram.png"]?.startsWith("data:image/png;base64,"));
});

test("nested implicit book paths are discovered cleanly", () => {
  const nested = memoryLayer("nested", 0, {
    "assets/solo/patchouli_books/sub/notebook/en_us/entries/hello.json": {
      name: "Hello",
      pages: ["Nested text."],
    },
  });
  const report = inspectLayers([nested], { embedTextures: false });
  assert.equal(report.books.length, 1);
  assert.equal(report.books[0]!.id, "solo:sub/notebook");
  assert.equal(report.books[0]!.entries.length, 1);
});

test("positional format specifiers and escaped percent signs resolve accurately", () => {
  const layer = memoryLayer("fmt", 0, {
    [`${BOOK_PREFIX}/book.json`]: { name: "Demo", i18n: true },
    "assets/demo/lang/en_us.json": {
      "demo.fmt": "%2$s before %1$s (100%%)",
    },
    [`${BOOK_PREFIX}/en_us/entries/fmt.json`]: {
      name: "Fmt",
      pages: [{ type: "patchouli:text", text: { translate: "demo.fmt", with: ["First", "Second"] } }],
    },
  });
  const report = inspectLayers([layer], { locales: ["en_us"], embedTextures: false });
  const text = report.books[0]!.entries[0]!.pages[0]!.elements.find((element) => element.kind === "text")!;
  assert.equal(text.plain, "Second before First (100%)");
});
