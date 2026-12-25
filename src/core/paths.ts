export function canonicalizeAssetPath(rawPath: string): string | undefined {
  const normalized = rawPath.replaceAll("\\", "/").replace(/^\.?\//, "");
  const match = /(^|\/)((?:assets|data)\/.+)$/.exec(normalized);
  if (!match) return undefined;
  return match[2]!.replace(/\/+/g, "/");
}

export function isRelevantAssetPath(path: string): boolean {
  const lower = path.toLowerCase();
  if (lower.endsWith(".json")) {
    return (
      lower.includes("/patchouli_books/") ||
      lower.includes("/lang/") ||
      lower.includes("/recipes/") ||
      lower.includes("/recipe/")
    );
  }
  if (/\.(png|jpg|jpeg)$/i.test(lower)) {
    return lower.includes("/textures/gui/");
  }
  return false;
}
