import assert from "node:assert/strict";
import test from "node:test";
import { measureText } from "../src/core/font";
import { layoutBookText, parseBookText, type BookTextLayoutOptions } from "../src/core/text";

const baseOptions: BookTextLayoutOptions = {
  x: 0,
  y: -4,
  width: 116,
  lineHeight: 9,
  baseColor: "#000000",
  macros: {},
  mode: "RESIZE",
};

const LONG_TEXT = "The quick brown fox jumps over the lazy dog. ".repeat(18);

test("bitmap font widths follow Minecraft advances and bold adds one pixel", () => {
  assert.equal(measureText("W"), 6);
  assert.equal(measureText("i"), 2);
  assert.equal(measureText(" "), 4);
  assert.equal(measureText("W", true), 7);
  assert.equal(measureText("i", true), 3);
  assert.equal(measureText("中文"), 18);
  assert.equal(measureText(""), 0);
});

test("formatting commands change style without changing visible text width", () => {
  const spans = parseBookText("$(#ff0000)red$() plain $(l)bold$()", "#000000", {
    "$(x)": "$(#123456)",
  });
  assert.equal(spans.map((span) => span.text).join(""), "red plain bold");
  assert.equal(spans[0]!.style.color, "#ff0000");
  assert.equal(spans[1]!.style.color, "#000000");
  assert.equal(spans[2]!.style.bold, true);

  const layout = layoutBookText("hello $(#ff0000)red$() end", {
    ...baseOptions,
    y: 22,
    mode: "OVERFLOW",
  });
  assert.equal(layout.words.map((word) => word.text).join(""), "hello red end");
  assert.ok(layout.words.some((word) => word.style.color === "#ff0000"));
});

test("CJK text wraps at character boundaries and never exceeds the field of view", () => {
  const layout = layoutBookText("该操作需要一种特定类型的参数，而实际参数无效。如果有多个参数无效，错误信息只会提示最靠近栈底的错误。".repeat(4), {
    ...baseOptions,
    y: 22,
    mode: "RESIZE",
  });
  assert.ok(layout.metrics.lineCount >= 14);
  assert.ok(layout.metrics.scale < 1);
  assert.ok(layout.words.every((word) => word.width <= 116 + 1e-6));
  assert.ok(layout.bounds!.y + layout.bounds!.height <= 156 + 1e-6);
});

test("RESIZE widens layout width and scales text down to fit available height", () => {
  const layout = layoutBookText(LONG_TEXT, baseOptions);
  const { metrics } = layout;
  assert.equal(metrics.mode, "RESIZE");
  assert.ok(metrics.iterations > 1);
  assert.ok(metrics.pageWidth > 116);
  assert.ok(metrics.scale < 0.85);
  assert.ok(metrics.scale > 0.3);
  assert.ok(metrics.scale * metrics.overflow <= 1.0001 + 1e-6);
  assert.ok(metrics.usedHeight <= metrics.availableHeight + 0.01);
  assert.ok(layout.bounds!.y + layout.bounds!.height <= 156.01);
});

test("TRUNCATE keeps line scale at 1 and drops lines below the page bottom", () => {
  const layout = layoutBookText(LONG_TEXT, { ...baseOptions, mode: "TRUNCATE" });
  assert.equal(layout.metrics.scale, 1);
  assert.equal(layout.metrics.iterations, 1);
  assert.ok(layout.metrics.truncatedLines > 0);
  assert.ok(layout.metrics.lineCount > 0);
  assert.equal(layout.metrics.lineCount + layout.metrics.truncatedLines, 37);
  assert.ok(layout.words.every((word) => word.y + layout.metrics.lineHeight <= 156 + 1e-6));
  assert.ok(layout.metrics.overflow > 1);
});

test("OVERFLOW leaves text at scale 1 and reports bounds past the page", () => {
  const layout = layoutBookText(LONG_TEXT, { ...baseOptions, mode: "OVERFLOW" });
  assert.equal(layout.metrics.scale, 1);
  assert.equal(layout.metrics.truncatedLines, 0);
  assert.ok(layout.metrics.overflow > 1);
  assert.ok(layout.bounds!.y + layout.bounds!.height > 156);
  assert.ok(layout.metrics.usedHeight > layout.metrics.availableHeight);
});

test("trailing whitespace kept by Patchouli's breaker is not counted as visible overflow", () => {
  // At an internal width of 125 the raw span "The scroll I found rings " is 127px
  // including its trailing space (123px of ink); Patchouli breaks after that space.
  const layout = layoutBookText("The scroll I found rings with authenticity. I can feel it", {
    ...baseOptions,
    y: 22,
    width: 125,
    mode: "OVERFLOW",
  });
  const first = layout.words[0]!;
  assert.equal(first.text, "The scroll I found rings ");
  assert.equal(first.width, 123);
  assert.ok(first.width <= 125);
  assert.ok(layout.bounds!.x + layout.bounds!.width <= 125);
  assert.equal(layout.metrics.lineCount, 3);
});

test("an unbreakable token is force-split instead of looping forever", () => {
  const layout = layoutBookText("W".repeat(80), { ...baseOptions, y: 22, mode: "OVERFLOW" });
  assert.equal(layout.metrics.forcedBreaks, 4);
  assert.equal(layout.metrics.lineCount, 5);
  assert.equal(layout.words.map((word) => word.text).join(""), "W".repeat(80));
  assert.ok(layout.words.every((word) => word.width <= 116));
});

test("explicit paragraph breaks advance the layout by the requested line count", () => {
  const layout = layoutBookText("first$(p)second", { ...baseOptions, y: 10, mode: "OVERFLOW" });
  const first = layout.words.find((word) => word.text === "first")!;
  const second = layout.words.find((word) => word.text === "second")!;
  assert.equal(first.y, 10);
  assert.equal(second.y, 10 + 18);
});

test("link and command tags apply linkColor and restore the previous style on close", () => {
  const spans = parseBookText(
    "$(#ff0000)red $(l:demo:entry)link$(/l) still red $(c:/help)cmd$(/c) end$()",
    "#000000",
    {},
    "#1122aa",
  );
  assert.equal(spans.map((span) => span.text).join(""), "red link still red cmd end");
  assert.equal(spans[0]!.style.color, "#ff0000");
  assert.equal(spans[1]!.style.color, "#1122aa");
  assert.equal(spans[2]!.style.color, "#ff0000");
  assert.equal(spans[3]!.style.color, "#1122aa");
  assert.equal(spans[4]!.style.color, "#ff0000");
});

test("list item spacing does not double-count indent in bullet width or overlap item text", () => {
  const layout = layoutBookText("$(li)First item", {
    ...baseOptions,
    x: 0,
    y: 10,
    mode: "OVERFLOW",
  });
  const bullet = layout.words.find((word) => word.text === "•")!;
  const body = layout.words.find((word) => word.text === "First item")!;
  assert.equal(bullet.x, 4);
  assert.equal(bullet.width, measureText("•"));
  assert.ok(body.x >= bullet.x + bullet.width + 4 - 1e-6);
});

test("empty macro keys are ignored safely", () => {
  const layout = layoutBookText("Hello world", {
    ...baseOptions,
    macros: { "": "BROKEN" },
    mode: "OVERFLOW",
  });
  assert.equal(layout.plain, "Hello world");
});
