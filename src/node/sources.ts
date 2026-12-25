import { promises as fs } from "node:fs";
import path from "node:path";
import { unzipSync } from "fflate";
import { canonicalizeAssetPath, isRelevantAssetPath } from "../core/paths";
import type { SourceFile, SourceLayer } from "../core/types";

const SKIP_DIRECTORIES = new Set([
  ".git",
  ".gradle",
  ".idea",
  ".vscode",
  ".venv",
  "build",
  "dist",
  "node_modules",
  "run",
  "runs",
  ".cache",
  "__pycache__",
]);

async function walkDirectory(
  root: string,
  current: string,
  files: Map<string, SourceFile>,
  layerName: string,
  priority: number,
): Promise<void> {
  let entries;
  try {
    entries = await fs.readdir(current, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const absolute = path.join(current, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRECTORIES.has(entry.name)) continue;
      await walkDirectory(root, absolute, files, layerName, priority);
      continue;
    }
    if (!entry.isFile()) continue;
    const relative = path.relative(root, absolute).replaceAll("\\", "/");
    const canonical = canonicalizeAssetPath(relative);
    if (!canonical || !isRelevantAssetPath(canonical) || files.has(canonical)) continue;
    const bytes = new Uint8Array(await fs.readFile(absolute));
    files.set(canonical, { path: canonical, bytes, layer: layerName, priority });
  }
}

function loadJar(jarPath: string, priority: number): SourceLayer {
  return {
    name: path.basename(jarPath),
    kind: jarPath.toLowerCase().endsWith(".zip") ? "zip" : "jar",
    priority,
    files: new Map(),
    metadata: { sourcePath: jarPath },
  };
}

async function readJar(jarPath: string, priority: number): Promise<SourceLayer> {
  const layer = loadJar(jarPath, priority);
  const archive = new Uint8Array(await fs.readFile(jarPath));
  let unpacked: Record<string, Uint8Array>;
  try {
    unpacked = unzipSync(archive, {
      filter: (file) => {
        const canonical = canonicalizeAssetPath(file.name);
        return canonical !== undefined && isRelevantAssetPath(canonical) && !file.name.endsWith("/");
      },
    });
  } catch (error) {
    throw new Error(`无法解压 ${jarPath}：${(error as Error).message}`);
  }
  const chosenLength = new Map<string, number>();
  for (const [rawName, bytes] of Object.entries(unpacked)) {
    const canonical = canonicalizeAssetPath(rawName);
    if (!canonical) continue;
    const previousLength = chosenLength.get(canonical);
    if (previousLength !== undefined && previousLength <= rawName.length) continue;
    chosenLength.set(canonical, rawName.length);
    layer.files.set(canonical, {
      path: canonical,
      bytes: new Uint8Array(bytes),
      layer: layer.name,
      priority,
    });
  }
  return layer;
}

export async function loadDirectoryLayer(
  directory: string,
  priority: number,
): Promise<SourceLayer> {
  const absolute = path.resolve(directory);
  const stat = await fs.stat(absolute);
  if (!stat.isDirectory()) {
    throw new Error(`${directory} 不是目录`);
  }
  const layer: SourceLayer = {
    name: path.basename(absolute),
    kind: "directory",
    priority,
    files: new Map(),
    metadata: { sourcePath: absolute },
  };
  await walkDirectory(absolute, absolute, layer.files, layer.name, priority);
  return layer;
}

export async function loadPathLayer(
  inputPath: string,
  priority: number,
): Promise<SourceLayer> {
  const absolute = path.resolve(inputPath);
  const stat = await fs.stat(absolute);
  if (stat.isDirectory()) return loadDirectoryLayer(absolute, priority);
  if (/\.(jar|zip)$/i.test(absolute)) return readJar(absolute, priority);
  throw new Error(`仅支持目录、.jar 或 .zip：${inputPath}`);
}

export async function loadInputStack(options: {
  inputs: string[];
  modJars?: string[];
}): Promise<SourceLayer[]> {
  const layers: SourceLayer[] = [];
  let priority = 0;
  for (const jar of options.modJars ?? []) {
    layers.push(await loadPathLayer(jar, priority));
    priority += 1;
  }
  for (const input of options.inputs) {
    layers.push(await loadPathLayer(input, priority));
    priority += 1;
  }
  return layers;
}
