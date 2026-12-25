import type { SourceFile, SourceLayer } from "./types";

const decoder = new TextDecoder("utf-8");

export function normalizeAssetPath(path: string): string {
  return path.replaceAll("\\", "/").replace(/^\/+/, "");
}

export class AssetStore {
  readonly layers: SourceLayer[];
  private readonly selected: Map<string, SourceFile>;

  constructor(layers: SourceLayer[]) {
    this.layers = [...layers].sort((a, b) => a.priority - b.priority);
    this.selected = new Map();
    for (const layer of this.layers) {
      for (const [path, file] of layer.files) {
        this.selected.set(normalizeAssetPath(path), { ...file, priority: layer.priority, layer: layer.name });
      }
    }
  }

  has(path: string): boolean {
    return this.selected.has(normalizeAssetPath(path));
  }

  get(path: string): SourceFile | undefined {
    return this.selected.get(normalizeAssetPath(path));
  }

  text(path: string): string | undefined {
    return this.get(path)?.bytes ? decoder.decode(this.get(path)!.bytes) : undefined;
  }

  json<T = unknown>(path: string): T | undefined {
    const text = this.text(path);
    if (text === undefined) return undefined;
    return JSON.parse(text) as T;
  }

  paths(): string[] {
    return [...this.selected.keys()].sort();
  }

  findByPrefix(prefix: string): SourceFile[] {
    return [...this.selected.entries()]
      .filter(([path]) => path.startsWith(prefix))
      .map(([, file]) => file);
  }
}

export function resourceLocationToAssetPath(resource: string, fallbackNamespace = "minecraft"): string {
  const normalized = normalizeAssetPath(resource);
  if (normalized.startsWith("assets/") || normalized.startsWith("data/")) {
    return normalized;
  }
  const [namespace, path] = normalized.includes(":") ? normalized.split(":", 2) : [fallbackNamespace, normalized];
  return `assets/${namespace}/${path}`;
}
