import { measureText, stripFormattingCodes } from "./font";
import { BASE_FONT_HEIGHT, PAGE_HEIGHT, type LayoutWord, type OverflowMode, type Rect, type TextMetrics, type TextStyle } from "./types";

const COMMAND_PATTERN = /\$\(([^)]*)\)/g;
const COLOR_CODES: Record<string, string> = {
  "0": "#000000",
  "1": "#0000aa",
  "2": "#00aa00",
  "3": "#00aaaa",
  "4": "#aa0000",
  "5": "#aa00aa",
  "6": "#ffaa00",
  "7": "#aaaaaa",
  "8": "#555555",
  "9": "#5555ff",
  a: "#55ff55",
  b: "#55ffff",
  c: "#ff5555",
  d: "#ff55ff",
  e: "#ffff55",
  f: "#ffffff",
};

export const DEFAULT_MACROS: Record<string, string> = {
  "$(list": "$(li",
  "/$": "$()",
  "<br>": "$(br)",
  "$(item)": "$(#b0b)",
  "$(thing)": "$(#490)",
};

interface Span {
  text: string;
  style: TextStyle;
  bold: boolean;
  lineBreaks: number;
  spacingLeft: number;
  spacingRight: number;
}

interface ParserState {
  style: TextStyle;
  stack: TextStyle[];
  lineBreaks: number;
  spacingLeft: number;
  spacingRight: number;
}

function cloneStyle(style: TextStyle): TextStyle {
  return { ...style };
}

function baseStyle(color: string): TextStyle {
  return {
    color,
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    obfuscated: false,
  };
}

export function expandMacros(input: string, macros: Record<string, string>): string {
  let text = input;
  for (let iteration = 0; iteration < 10; iteration += 1) {
    let next = text;
    for (const [from, to] of Object.entries(macros)) {
      if (!from) continue;
      next = next.split(from).join(to);
    }
    if (next === text) break;
    text = next;
  }
  return text;
}

function takeControlState(state: ParserState): Pick<Span, "lineBreaks" | "spacingLeft" | "spacingRight"> {
  const result = {
    lineBreaks: state.lineBreaks,
    spacingLeft: state.spacingLeft,
    spacingRight: state.spacingRight,
  };
  state.lineBreaks = 0;
  state.spacingLeft = 0;
  state.spacingRight = 0;
  return result;
}

function pushText(spans: Span[], state: ParserState, raw: string): void {
  if (!raw) {
    if (state.lineBreaks > 0 || state.spacingLeft > 0 || state.spacingRight > 0) {
      spans.push({
        text: "",
        style: cloneStyle(state.style),
        bold: state.style.bold,
        ...takeControlState(state),
      });
    }
    return;
  }

  const parts = stripFormattingCodes(raw).split(/(\n)/g);
  let pendingBreaks = state.lineBreaks;
  let pendingLeft = state.spacingLeft;
  let pendingRight = state.spacingRight;
  state.lineBreaks = 0;
  state.spacingLeft = 0;
  state.spacingRight = 0;

  for (const part of parts) {
    if (part === "\n") {
      pendingBreaks += 1;
      continue;
    }
    if (!part) continue;
    spans.push({
      text: part,
      style: cloneStyle(state.style),
      bold: state.style.bold,
      lineBreaks: pendingBreaks,
      spacingLeft: pendingLeft,
      spacingRight: pendingRight,
    });
    pendingBreaks = 0;
    pendingLeft = 0;
    pendingRight = 0;
  }

  if (pendingBreaks > 0 || pendingLeft > 0 || pendingRight > 0) {
    spans.push({
      text: "",
      style: cloneStyle(state.style),
      bold: state.style.bold,
      lineBreaks: pendingBreaks,
      spacingLeft: pendingLeft,
      spacingRight: pendingRight,
    });
  }
}

function applyHexColor(state: ParserState, value: string): boolean {
  if (!value.startsWith("#")) return false;
  let hex = value.slice(1);
  if (!(hex.length === 3 || hex.length === 6) || !/^[0-9a-f]+$/i.test(hex)) return false;
  if (hex.length === 3) {
    hex = `${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`;
  }
  state.style.color = `#${hex.toLowerCase()}`;
  return true;
}

function processCommand(state: ParserState, command: string, linkColor: string): string {
  if (command.length === 1 && /^[0-9a-f]$/i.test(command)) {
    state.style.color = COLOR_CODES[command.toLowerCase()] ?? state.style.color;
    return "";
  }
  if (applyHexColor(state, command)) return "";

  const listMatch = /^li(\d)?$/.exec(command);
  if (listMatch) {
    const distance = Number(listMatch[1] ?? "1");
    state.lineBreaks = 1;
    state.spacingLeft = distance * 4;
    state.spacingRight = measureText(" ", state.style.bold);
    return distance % 2 === 0 ? "◦" : "•";
  }
  if (command === "br") {
    state.lineBreaks = 1;
    return "";
  }
  if (command === "br2" || command === "2br" || command === "p") {
    state.lineBreaks = 2;
    return "";
  }
  if (command === "" || command === "reset" || command === "clear") {
    state.style = { ...state.stack[0]! };
    state.stack = [{ ...state.stack[0]! }];
    return "";
  }
  if (command === "nocolor") {
    state.style.color = state.stack[0]!.color;
    return "";
  }
  if (command === "k" || command === "obf") {
    state.style.obfuscated = !state.style.obfuscated;
    return "";
  }
  if (command === "l" || command === "bold") {
    state.style.bold = !state.style.bold;
    return "";
  }
  if (command === "m" || command === "strike") {
    state.style.strike = !state.style.strike;
    return "";
  }
  if (command === "n" || command === "underline") {
    state.style.underline = !state.style.underline;
    return "";
  }
  if (command === "o" || command === "italic" || command === "italics") {
    state.style.italic = !state.style.italic;
    return "";
  }
  if (command === "/l") {
    if (state.stack.length > 1) state.style = cloneStyle(state.stack.pop()!);
    return "";
  }
  if (command === "/t") return "";
  if (command.startsWith("l:")) {
    state.stack.push(cloneStyle(state.style));
    state.style = { ...state.style, color: linkColor };
    return "";
  }
  if (command.startsWith("tooltip:") || command.startsWith("t:")) return "";
  if (command.startsWith("c:") || command.startsWith("command:")) {
    state.stack.push(cloneStyle(state.style));
    state.style = { ...state.style, color: linkColor };
    return "";
  }
  if (command === "/c") {
    if (state.stack.length > 1) state.style = cloneStyle(state.stack.pop()!);
    return "";
  }
  return `$(${command})`;
}

export function parseBookText(
  text: string,
  baseColor: string,
  macros: Record<string, string>,
  linkColor = "#0000ee",
): Span[] {
  const expanded = expandMacros(text, macros);
  const spans: Span[] = [];
  const base = baseStyle(baseColor);
  const state: ParserState = {
    style: cloneStyle(base),
    stack: [cloneStyle(base)],
    lineBreaks: 0,
    spacingLeft: 0,
    spacingRight: 0,
  };

  let cursor = 0;
  COMMAND_PATTERN.lastIndex = 0;
  for (let match = COMMAND_PATTERN.exec(expanded); match; match = COMMAND_PATTERN.exec(expanded)) {
    pushText(spans, state, expanded.slice(cursor, match.index));
    const output = processCommand(state, match[1] ?? "", linkColor);
    if (output) pushText(spans, state, output);
    cursor = match.index + match[0].length;
  }
  pushText(spans, state, expanded.slice(cursor));
  return spans;
}

function isWhitespace(char: string): boolean {
  return /\s/u.test(char);
}

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]/u;
const CLOSING = /^[，。！？；：、）》】〉」』〕］｝”’…,.!?;:%)}\]]$/u;
const OPENING = /^[（《【〈「『〔［｛“‘([{]$/u;
const BREAK_AFTER = /^[，。！？；：、,.;:!?\-‐‑–—/)]$/u;

function collectBreakOffsets(text: string): number[] {
  const chars: Array<{ char: string; start: number }> = [];
  let offset = 0;
  for (const char of text) {
    chars.push({ char, start: offset });
    offset += char.length;
  }
  const breaks: number[] = [];
  for (let index = 1; index < chars.length; index += 1) {
    const previous = chars[index - 1]!.char;
    const current = chars[index]!.char;
    let allowed = false;

    if (!isWhitespace(current) && isWhitespace(previous)) {
      allowed = true;
    } else if (!isWhitespace(current) && !CLOSING.test(current)) {
      if (BREAK_AFTER.test(previous)) {
        allowed = true;
      } else if ((CJK.test(previous) || CJK.test(current)) && !OPENING.test(previous)) {
        allowed = true;
      }
    }
    if (allowed) breaks.push(chars[index]!.start);
  }
  breaks.push(text.length);
  return breaks;
}

function precedingBreak(breaks: number[], target: number): number {
  let answer = 0;
  for (const boundary of breaks) {
    if (boundary >= target) break;
    answer = boundary;
  }
  return answer;
}

interface PendingTail {
  span: Span;
  paragraphStart: number;
  start: number;
  length: number;
  width: number;
}

function createTail(span: Span, paragraphStart: number, start: number): PendingTail {
  const substring = span.text.slice(start);
  const left = start === 0 ? span.spacingLeft : 0;
  const right = start < span.text.length || (span.text.length === 0 && start === 0) ? span.spacingRight : 0;
  const width = measureText(substring, span.bold) + left + right;
  return {
    span,
    paragraphStart,
    start,
    length: span.text.length - start,
    width,
  };
}

interface LayoutPass {
  words: Array<Omit<LayoutWord, "scale" | "height"> & { height: number }>;
  finalY: number;
  smallestOverstep: number;
  forcedBreaks: number;
}

function runLayoutPass(
  spans: Span[],
  options: { x: number; y: number; width: number; lineHeight: number },
): LayoutPass {
  const words: LayoutPass["words"] = [];
  let y = options.y;
  let smallestOverstep = Number.POSITIVE_INFINITY;
  let forcedBreaks = 0;
  let widthSoFar = 0;
  let lineStart = 0;
  let pending: PendingTail[] = [];

  const flush = (): void => {
    let x = options.x;
    for (const tail of pending) {
      const text = tail.span.text.slice(tail.start);
      const left = tail.start === 0 ? tail.span.spacingLeft : 0;
      const right = tail.start < tail.span.text.length || (tail.span.text.length === 0 && tail.start === 0)
        ? tail.span.spacingRight
        : 0;
      if (text) {
        const glyphWidth = measureText(text, tail.span.bold);
        words.push({
          text,
          x: x + left,
          y,
          width: glyphWidth,
          height: BASE_FONT_HEIGHT,
          style: tail.span.style,
        });
        x += left + glyphWidth + right;
      } else if (left + right > 0) {
        x += left + right;
      }
    }
    pending = [];
  };

  const breakLineAt = (textOffset: number): void => {
    let x = options.x;
    let offset = lineStart;
    let index = 0;
    let removeCurrent = false;
    for (; index < pending.length; index += 1) {
      const tail = pending[index]!;
      const left = tail.start === 0 ? tail.span.spacingLeft : 0;
      if (offset + tail.length < textOffset) {
        const text = tail.span.text.slice(tail.start);
        const right = tail.start < tail.span.text.length || (tail.span.text.length === 0 && tail.start === 0)
          ? tail.span.spacingRight
          : 0;
        if (text) {
          const glyphWidth = measureText(text, tail.span.bold);
          words.push({
            text,
            x: x + left,
            y,
            width: glyphWidth,
            height: BASE_FONT_HEIGHT,
            style: tail.span.style,
          });
          x += left + glyphWidth + right;
        } else if (left + right > 0) {
          x += left + right;
        }
        offset += tail.length;
      } else {
        const take = Math.max(0, Math.min(tail.length, textOffset - offset));
        const text = tail.span.text.slice(tail.start, tail.start + take);
        if (text) {
          const glyphWidth = measureText(text, tail.span.bold);
          words.push({
            text,
            x: x + left,
            y,
            width: glyphWidth,
            height: BASE_FONT_HEIGHT,
            style: tail.span.style,
          });
        }
        const nextStart = tail.start + take;
        if (nextStart >= tail.span.text.length) {
          removeCurrent = true;
        } else {
          pending[index] = createTail(tail.span, tail.paragraphStart, nextStart);
        }
        break;
      }
    }
    const lastRemove = Math.min(pending.length - 1, removeCurrent ? index : index - 1);
    for (let remove = lastRemove; remove >= 0; remove -= 1) {
      pending.splice(remove, 1);
    }
    lineStart = textOffset;
    y += options.lineHeight;
  };

  const breakLineFromOverflow = (breaks: number[]): void => {
    const last = pending[pending.length - 1];
    if (!last) {
      flush();
      y += options.lineHeight;
      return;
    }
    let width = 0;
    let offset = 0;
    for (let index = 0; index < pending.length - 1; index += 1) {
      width += pending[index]!.width;
      offset += pending[index]!.length;
    }
    if (last.start === 0) width += last.span.spacingLeft;

    const chars: Array<{ char: string; start: number; end: number }> = [];
    let local = last.start;
    for (const char of last.span.text.slice(last.start)) {
      chars.push({ char, start: local, end: local + char.length });
      local += char.length;
    }

    for (const item of chars) {
      width += measureText(item.char, last.span.bold);
      if (width > options.width) {
        smallestOverstep = Math.min(smallestOverstep, width);
        const overflowOffset = lineStart + offset + (item.start - last.start);
        const charLen = item.end - item.start;
        let breakOffset: number;
        if (isWhitespace(item.char)) {
          breakOffset = overflowOffset + charLen;
        } else {
          breakOffset = precedingBreak(breaks, overflowOffset + charLen);
          if (breakOffset <= lineStart) {
            breakOffset = overflowOffset > lineStart ? overflowOffset : lineStart + charLen;
            forcedBreaks += 1;
          }
        }
        if (breakOffset <= lineStart) {
          flush();
          y += options.lineHeight;
        } else {
          breakLineAt(breakOffset);
        }
        return;
      }
    }

    flush();
    y += options.lineHeight;
  };

  const layoutParagraph = (paragraph: Span[]): void => {
    if (paragraph.length === 0) return;
    const offsets: number[] = [];
    let text = "";
    for (const span of paragraph) {
      offsets.push(text.length);
      text += span.text;
    }
    const breaks = collectBreakOffsets(text);
    lineStart = 0;

    for (let spanIndex = 0; spanIndex < paragraph.length; spanIndex += 1) {
      const span = paragraph[spanIndex]!;
      const paragraphStart = offsets[spanIndex]!;
      const tail = createTail(span, paragraphStart, 0);
      widthSoFar += tail.width;
      pending.push(tail);

      let guard = 0;
      while (widthSoFar > options.width) {
        guard += 1;
        if (guard > 10000) {
          flush();
          y += options.lineHeight;
          widthSoFar = 0;
          forcedBreaks += 1;
          break;
        }
        breakLineFromOverflow(breaks);
        widthSoFar = 0;
        for (const item of pending) widthSoFar += item.width;
      }
    }
    flush();
  };

  let paragraph: Span[] = [];
  for (const span of spans) {
    if (span.lineBreaks > 0) {
      layoutParagraph(paragraph);
      widthSoFar = 0;
      y += span.lineBreaks * options.lineHeight;
      paragraph = [];
    }
    paragraph.push(span);
  }
  if (paragraph.length > 0) layoutParagraph(paragraph);

  return { words, finalY: y, smallestOverstep, forcedBreaks };
}

export interface BookTextLayout {
  words: LayoutWord[];
  metrics: TextMetrics;
  bounds?: Rect;
  content: string;
  plain: string;
}

export interface BookTextLayoutOptions {
  x: number;
  y: number;
  width: number;
  lineHeight: number;
  baseColor: string;
  linkColor?: string;
  macros: Record<string, string>;
  mode: OverflowMode;
}

export function layoutBookText(input: string, options: BookTextLayoutOptions): BookTextLayout {
  const spans = parseBookText(input, options.baseColor, options.macros, options.linkColor);
  // Human-readable rendering of the parsed spans: formatting commands are gone
  // and hard breaks collapse to single spaces, so it is safe for titles,
  // excerpts and issue messages.
  const plain = spans
    .map((span) => `${span.lineBreaks > 0 ? " " : ""}${span.text}`)
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  let pageWidth = options.width;
  let pass = runLayoutPass(spans, {
    x: options.x,
    y: options.y,
    width: pageWidth,
    lineHeight: options.lineHeight,
  });
  let iterations = 1;
  let scale = options.width / pageWidth;
  const availableHeight = PAGE_HEIGHT - options.y;
  let overflow =
    availableHeight > 0 ? (pass.finalY + options.lineHeight - options.y) / availableHeight : Number.POSITIVE_INFINITY;

  while (
    options.mode === "RESIZE" &&
    availableHeight > 0 &&
    overflow * scale > 1 + 1e-9 &&
    iterations < 64
  ) {
    const capped = Math.floor(options.width * overflow);
    const nextWidth = 1 + Math.min(Number.isFinite(pass.smallestOverstep) ? pass.smallestOverstep : capped, capped);
    if (nextWidth <= pageWidth) break;
    pageWidth = nextWidth;
    pass = runLayoutPass(spans, {
      x: options.x,
      y: options.y,
      width: pageWidth,
      lineHeight: options.lineHeight,
    });
    iterations += 1;
    scale = options.width / pageWidth;
    overflow =
      availableHeight > 0 ? (pass.finalY + options.lineHeight - options.y) / availableHeight : Number.POSITIVE_INFINITY;
  }

  let rawWords = pass.words;
  let truncatedLines = 0;
  if (options.mode === "TRUNCATE") {
    const beforeLines = new Set(rawWords.map((word) => word.y)).size;
    rawWords = rawWords.filter((word) => word.y + options.lineHeight <= PAGE_HEIGHT);
    truncatedLines = beforeLines - new Set(rawWords.map((word) => word.y)).size;
  }

  // Patchouli's line breaker intentionally keeps trailing whitespace in a word's
  // advance width (a line may be a few pixels wider than pageWidth because of it).
  // Whitespace draws no glyphs, so it must not count as visible ink for bounds,
  // overflow or collision checks. Underlined text is the one case where trailing
  // spaces are visible (the underline spans them), so those keep their full width.
  const words: LayoutWord[] = rawWords
    .map((word) => {
      const visibleAdvance = word.style.underline
        ? word.width
        : measureText(word.text.trimEnd(), word.style.bold);
      return {
        text: word.text,
        x: options.x + (word.x - options.x) * scale,
        y: options.y + (word.y - options.y) * scale,
        width: visibleAdvance * scale,
        height: BASE_FONT_HEIGHT * scale,
        scale,
        style: word.style,
      };
    })
    .filter((word) => word.width > 0);

  let bounds: Rect | undefined;
  if (words.length > 0) {
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const word of words) {
      minX = Math.min(minX, word.x);
      minY = Math.min(minY, word.y);
      maxX = Math.max(maxX, word.x + word.width);
      maxY = Math.max(maxY, word.y + word.height);
    }
    bounds = { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }

  const lineKeys = new Set(words.map((word) => Math.round(word.y * 1000) / 1000));
  const usedHeight =
    rawWords.length > 0
      ? (Math.max(...rawWords.map((word) => word.y)) + options.lineHeight - options.y) * scale
      : 0;

  return {
    words,
    content: stripFormattingCodes(expandMacros(input, options.macros)),
    plain,
    bounds,
    metrics: {
      mode: options.mode,
      scale: Math.round(scale * 10000) / 10000,
      iterations,
      pageWidth,
      baseWidth: options.width,
      lineHeight: options.lineHeight,
      lineCount: lineKeys.size,
      availableHeight,
      usedHeight: Math.round(usedHeight * 1000) / 1000,
      overflow: Number.isFinite(overflow) ? Math.round(overflow * 10000) / 10000 : 99,
      truncatedLines,
      forcedBreaks: pass.forcedBreaks,
    },
  };
}
