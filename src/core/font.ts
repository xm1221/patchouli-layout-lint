import { BITMAP_FONT_WIDTHS } from "./data/fontWidths";

export const UNIFONT_ADVANCE = 9;

const ZERO_WIDTH = /^[\p{Mn}\p{Me}\p{Cf}]$/u;

export function codepointWidth(codepoint: number): number {
  const bitmap = BITMAP_FONT_WIDTHS[codepoint];
  if (bitmap !== undefined) return bitmap;
  if (codepoint === 0x09) return 16;
  if (codepoint < 0x20 || (codepoint >= 0x7f && codepoint < 0xa0)) return 0;
  if (ZERO_WIDTH.test(String.fromCodePoint(codepoint))) return 0;
  if (codepoint >= 0x1100) return UNIFONT_ADVANCE;
  return 6;
}

export function measureText(text: string, bold = false): number {
  let width = 0;
  for (const char of text) {
    const codepoint = char.codePointAt(0);
    if (codepoint === undefined) continue;
    const advance = codepointWidth(codepoint);
    width += advance;
    if (bold && advance > 0) width += 1;
  }
  return width;
}

export function stripFormattingCodes(text: string): string {
  return text.replace(/§[0-9a-fk-or]/gi, "");
}
