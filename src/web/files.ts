import { unzipSync } from "fflate";
import { canonicalizeAssetPath, isRelevantAssetPath } from "../core/paths";
import type { SourceFile, SourceLayer } from "../core/types";

export interface UploadEntry {
  file: File;
  /** Path including the selected folder name, using forward slashes. */
  path: string;
}

export interface AddUploadsResult {
  layers: SourceLayer[];
  addedLayers: number;
  addedFiles: number;
  skippedFiles: number;
  warnings: string[];
}

export function normalizeLayers(layers: SourceLayer[]): SourceLayer[] {
  return layers.map((layer, index) => ({ ...layer, priority: index }));
}

export function uploadsFromFileList(files: FileList | File[]): UploadEntry[] {
  return Array.from(files).map((file) => {
    const relative = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
    return { file, path: relative && relative.length > 0 ? relative : file.name };
  });
}

function archiveMembers(bytes: Uint8Array, layerName: string, priority: number): Map<string, SourceFile> {
  const chosen = new Map<string, { rawLength: number; file: SourceFile }>();
  const unpacked = unzipSync(bytes, {
    filter: (file) => {
      if (file.name.endsWith("/")) return false;
      const canonical = canonicalizeAssetPath(file.name);
      return canonical !== undefined && isRelevantAssetPath(canonical);
    },
  });
  for (const [rawName, data] of Object.entries(unpacked)) {
    const canonical = canonicalizeAssetPath(rawName);
    if (!canonical) continue;
    const previous = chosen.get(canonical);
    // Multi-release jars can carry the same asset several times; prefer the
    // shortest raw path (the base version), matching the Node loader.
    if (previous && previous.rawLength <= rawName.length) continue;
    chosen.set(canonical, {
      rawLength: rawName.length,
      file: { path: canonical, bytes: new Uint8Array(data), layer: layerName, priority },
    });
  }
  return new Map([...chosen.entries()].map(([key, value]) => [key, value.file]));
}

async function archiveLayer(
  upload: UploadEntry,
  priority: number,
): Promise<{ layer?: SourceLayer; warning?: string }> {
  const lower = upload.file.name.toLowerCase();
  const kind = lower.endsWith(".jar") ? "jar" : "zip";
  try {
    const bytes = new Uint8Array(await upload.file.arrayBuffer());
    const files = archiveMembers(bytes, upload.file.name, priority);
    if (files.size === 0) {
      return {
        warning: `${upload.file.name} 中没有找到手册条目、语言、配方或 GUI 贴图，已跳过。`,
      };
    }
    return {
      layer: {
        name: upload.file.name,
        kind,
        priority,
        files,
        metadata: { size: upload.file.size },
      },
    };
  } catch (error) {
    return { warning: `无法解压 ${upload.file.name}：${(error as Error).message}` };
  }
}

async function plainGroupLayer(
  name: string,
  uploads: UploadEntry[],
  priority: number,
): Promise<{ layer?: SourceLayer; skipped: number; warning?: string }> {
  const files = new Map<string, SourceFile>();
  let skipped = 0;
  for (const upload of uploads) {
    const canonical = canonicalizeAssetPath(upload.path);
    if (!canonical || !isRelevantAssetPath(canonical) || files.has(canonical)) {
      skipped += 1;
      continue;
    }
    const bytes = new Uint8Array(await upload.file.arrayBuffer());
    files.set(canonical, { path: canonical, bytes, layer: name, priority });
  }
  if (files.size === 0) {
    return {
      skipped,
      warning: `${name} 中没有找到 Patchouli/Hex 相关资源（entries、templates、lang、recipes 或 GUI 贴图），已跳过。`,
    };
  }
  return {
    skipped,
    layer: { name, kind: "directory", priority, files },
  };
}

/**
 * Add browser files as new higher-priority layers. A selected folder becomes one
 * layer; every jar/zip becomes its own layer. Later uploads override earlier ones.
 */
export async function addBrowserFiles(existing: SourceLayer[], uploads: UploadEntry[]): Promise<AddUploadsResult> {
  const layers = normalizeLayers(existing);
  const warnings: string[] = [];
  let addedLayers = 0;
  let addedFiles = 0;
  let skippedFiles = 0;

  const plainGroups = new Map<string, UploadEntry[]>();
  const plainOrder: string[] = [];
  const queue: Array<
    | { type: "archive"; upload: UploadEntry }
    | { type: "group"; name: string; uploads: UploadEntry[] }
  > = [];

  for (const upload of uploads) {
    const lower = upload.file.name.toLowerCase();
    if (lower.endsWith(".jar") || lower.endsWith(".zip")) {
      queue.push({ type: "archive", upload });
      continue;
    }
    const normalized = upload.path.replaceAll("\\", "/").replace(/^\.?\//, "");
    const segments = normalized.split("/");
    const groupName = segments.length > 1 && segments[0] ? segments[0]! : "选择的资源文件";
    if (!plainGroups.has(groupName)) {
      plainGroups.set(groupName, []);
      plainOrder.push(groupName);
    }
    plainGroups.get(groupName)!.push(upload);
  }
  for (const name of plainOrder) {
    queue.push({ type: "group", name, uploads: plainGroups.get(name)! });
  }

  let priority = layers.length;
  for (const item of queue) {
    if (item.type === "archive") {
      const result = await archiveLayer(item.upload, priority);
      if (result.warning) warnings.push(result.warning);
      if (result.layer) {
        layers.push(result.layer);
        addedLayers += 1;
        addedFiles += result.layer.files.size;
        priority += 1;
      }
    } else {
      const result = await plainGroupLayer(item.name, item.uploads, priority);
      skippedFiles += result.skipped;
      if (result.warning) warnings.push(result.warning);
      if (result.layer) {
        layers.push(result.layer);
        addedLayers += 1;
        addedFiles += result.layer.files.size;
        priority += 1;
      }
    }
  }
  return { layers, addedLayers, addedFiles, skippedFiles, warnings };
}

function entryFile(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

function directoryBatch(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => reader.readEntries(resolve, reject));
}

async function walkEntry(entry: FileSystemEntry): Promise<UploadEntry[]> {
  if (entry.isFile) {
    try {
      const file = await entryFile(entry as FileSystemFileEntry);
      return [{ file, path: entry.fullPath.replace(/^\/+/, "") }];
    } catch {
      return [];
    }
  }
  if (entry.isDirectory) {
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    const result: UploadEntry[] = [];
    for (;;) {
      const batch = await directoryBatch(reader);
      if (batch.length === 0) break;
      for (const child of batch) result.push(...(await walkEntry(child)));
    }
    return result;
  }
  return [];
}

/** Read dropped files and recursively expanded folders from a drag-and-drop event. */
export async function uploadsFromDataTransfer(data: DataTransfer): Promise<UploadEntry[]> {
  const items = Array.from(data.items ?? []).filter((item) => item.kind === "file");
  const roots = items.map((item) => item.webkitGetAsEntry?.() ?? null);
  if (roots.length > 0 && roots.every((entry) => entry !== null)) {
    const uploads: UploadEntry[] = [];
    for (const entry of roots) {
      if (entry) uploads.push(...(await walkEntry(entry)));
    }
    return uploads;
  }
  return Array.from(data.files ?? []).map((file) => ({ file, path: file.name }));
}
