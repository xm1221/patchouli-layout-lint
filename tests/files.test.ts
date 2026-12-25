import assert from "node:assert/strict";
import test from "node:test";
import { strToU8, zipSync } from "fflate";
import { inspectLayers } from "../src/core/inspect";
import { addBrowserFiles, normalizeLayers, uploadsFromFileList, type UploadEntry } from "../src/web/files";

function textFile(name: string, content: string): File {
  return new File([content], name, { type: "text/plain" });
}

function upload(path: string, content: string): UploadEntry {
  return { file: textFile(path.split("/").pop() ?? "file", content), path };
}

function archiveFile(name: string, files: Record<string, string>): File {
  const zipped = zipSync(Object.fromEntries(Object.entries(files).map(([path, value]) => [path, strToU8(value)])));
  return new File([zipped as BlobPart], name, { type: "application/java-archive" });
}

const BOOK = "assets/demo/patchouli_books/guide";

test("a selected folder becomes one directory layer and ignores unrelated files", async () => {
  const result = await addBrowserFiles([], [
    upload("myproject/README.md", "# readme"),
    upload(`myproject/${BOOK}/book.json`, JSON.stringify({ name: "Demo", i18n: true })),
    upload(`myproject/${BOOK}/en_us/entries/one.json`, JSON.stringify({ name: "One", pages: ["Hello."] })),
    upload("myproject/assets/demo/textures/block/stone.png", "not really a png"),
  ]);
  assert.equal(result.addedLayers, 1);
  assert.equal(result.addedFiles, 2);
  assert.equal(result.skippedFiles, 2);
  assert.equal(result.warnings.length, 0);
  const layer = result.layers[0]!;
  assert.equal(layer.name, "myproject");
  assert.equal(layer.kind, "directory");
  assert.equal(layer.priority, 0);
  assert.deepEqual([...layer.files.keys()].sort(), [`${BOOK}/book.json`, `${BOOK}/en_us/entries/one.json`]);
});

test("a folder with no relevant resources is skipped with a warning", async () => {
  const result = await addBrowserFiles([], [upload("photos/cat.png", "x"), upload("photos/notes.txt", "y")]);
  assert.equal(result.addedLayers, 0);
  assert.equal(result.layers.length, 0);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0]!, /没有找到/);
});

test("jar uploads are unzipped, filtered, and placed above earlier layers", async () => {
  const folder = await addBrowserFiles([], [
    upload(`myproject/${BOOK}/book.json`, JSON.stringify({ name: "Demo", i18n: true })),
    upload(`myproject/${BOOK}/en_us/entries/one.json`, JSON.stringify({ name: "One", pages: ["Hello."] })),
  ]);
  const jar = archiveFile("demo.jar", {
    [`${BOOK}/en_us/entries/two.json`]: JSON.stringify({ name: "Two", pages: ["From the jar."] }),
    "META-INF/MANIFEST.MF": "Manifest-Version: 1.0",
    "assets/demo/textures/gui/book.png": "not-a-real-png",
  });
  const result = await addBrowserFiles(folder.layers, [{ file: jar, path: "demo.jar" }]);
  assert.equal(result.addedLayers, 1);
  assert.equal(result.addedFiles, 2);
  assert.deepEqual(result.layers.map((layer) => [layer.name, layer.kind, layer.priority]), [
    ["myproject", "directory", 0],
    ["demo.jar", "jar", 1],
  ]);

  const jarLayer = result.layers[1]!;
  assert.ok(jarLayer.files.has(`${BOOK}/en_us/entries/two.json`));
  assert.ok(jarLayer.files.has("assets/demo/textures/gui/book.png"));
  assert.equal(jarLayer.files.has("META-INF/MANIFEST.MF"), false);

  const report = inspectLayers(normalizeLayers(result.layers), { locales: ["en_us"], embedTextures: false });
  assert.equal(report.books.length, 1);
  assert.equal(report.books[0]!.id, "demo:guide");
  assert.deepEqual(report.books[0]!.entries.map((entry) => entry.id), ["demo:one", "demo:two"]);
  const twoText = report.books[0]!.entries[1]!.pages[0]!.elements.find((element) => element.kind === "text")!;
  assert.equal(twoText.words!.map((word) => word.text).join(""), "From the jar.");
});

test("a later archive overrides an earlier layer for the same canonical path", async () => {
  const first = await addBrowserFiles([], [
    upload(`${BOOK}/book.json`, JSON.stringify({ name: "Demo", i18n: true })),
    upload(`${BOOK}/en_us/entries/one.json`, JSON.stringify({ name: "One", pages: ["Old text."] })),
  ]);
  const override = archiveFile("override.zip", {
    [`${BOOK}/en_us/entries/one.json`]: JSON.stringify({ name: "One", pages: ["New text."] }),
  });
  const result = await addBrowserFiles(first.layers, [{ file: override, path: "override.zip" }]);
  assert.equal(result.addedLayers, 1);
  assert.equal(result.layers[1]!.kind, "zip");
  const report = inspectLayers(result.layers, { locales: ["en_us"], embedTextures: false });
  const text = report.books[0]!.entries[0]!.pages[0]!.elements.find((element) => element.kind === "text")!;
  assert.equal(text.words!.map((word) => word.text).join(""), "New text.");
});

test("corrupt or irrelevant archives are reported as warnings and do not throw", async () => {
  const corrupt = new File(["definitely not a zip"], "broken.jar");
  const corruptResult = await addBrowserFiles([], [{ file: corrupt, path: "broken.jar" }]);
  assert.equal(corruptResult.addedLayers, 0);
  assert.equal(corruptResult.warnings.length, 1);
  assert.match(corruptResult.warnings[0]!, /无法解压 broken\.jar/);

  const irrelevant = archiveFile("empty.zip", { "readme.txt": "nothing here" });
  const irrelevantResult = await addBrowserFiles([], [{ file: irrelevant, path: "empty.zip" }]);
  assert.equal(irrelevantResult.addedLayers, 0);
  assert.equal(irrelevantResult.warnings.length, 1);
  assert.match(irrelevantResult.warnings[0]!, /没有找到/);
});

test("uploadsFromFileList keeps plain file names and normalizeLayers renumbers priorities", () => {
  const uploads = uploadsFromFileList([textFile("a.json", "{}"), textFile("b.json", "{}")]);
  assert.deepEqual(uploads.map((entry) => entry.path), ["a.json", "b.json"]);
  const layerA = { name: "a", kind: "memory" as const, priority: 5, files: new Map() };
  const layerB = { name: "b", kind: "memory" as const, priority: 9, files: new Map() };
  assert.deepEqual(normalizeLayers([layerA, layerB]).map((layer) => layer.priority), [0, 1]);
});
