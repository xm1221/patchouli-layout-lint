import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "src", "cli", "index.ts");
const LONG_TEXT = "The quick brown fox jumps over the lazy dog. ".repeat(18);

function runCli(args: string[], cwd = ROOT) {
  return spawnSync(process.execPath, ["--import", "tsx", CLI, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 30000,
  });
}

function writeFixture(root: string, relative: string, value: unknown): void {
  const target = path.join(root, relative);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, typeof value === "string" ? value : JSON.stringify(value, null, 2), "utf8");
}

function makeFixture(): string {
  const root = mkdtempSync(path.join(tmpdir(), "patchouli-lint-test-"));
  const book = "assets/demo/patchouli_books/guide";
  writeFixture(root, `${book}/book.json`, { name: "Demo", i18n: true, text_overflow_mode: "RESIZE" });
  writeFixture(root, `${book}/en_us/entries/dense.json`, { name: "Dense", pages: [LONG_TEXT] });
  writeFixture(root, `${book}/en_us/entries/missing.json`, {
    name: "missing.entry.name",
    pages: ["missing.page.text"],
  });
  writeFixture(root, "assets/demo/lang/en_us.json", { "missing.other": "unused" });
  return root;
}

test("cli --help and --version exit successfully", () => {
  const version = runCli(["--version"]);
  assert.equal(version.status, 0);
  assert.match(version.stdout.trim(), /^\d+\.\d+\.\d+$/);

  const help = runCli(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /用法:/);
  assert.match(help.stdout, /inspect/);
  assert.match(help.stdout, /serve/);
});

test("inspect writes JSON, reports font-too-small, and uses exit code 1 for errors", () => {
  const fixture = makeFixture();
  const out = path.join(fixture, "out", "report.json");
  try {
    const result = runCli(["inspect", fixture, "--format", "json", "--out", out, "--locale", "en_us"]);
    assert.equal(result.status, 1, result.stderr);
    const report = JSON.parse(readFileSync(out, "utf8"));
    assert.equal(report.schemaVersion, 1);
    assert.equal(report.summary.bookCount, 1);
    assert.equal(report.summary.entryCount, 2);
    assert.ok(report.summary.bySeverity.error >= 1);
    assert.ok(report.books[0].issues.some((issue: { code: string }) => issue.code === "font-too-small"));
    assert.equal(report.books[0].entries[0].id, "demo:dense");
    assert.ok(report.books[0].issues.some((issue: { code: string }) => issue.code === "missing-translation"));
    assert.deepEqual(report.textures, {}, "textures are not embedded unless --embed-textures is given");
    assert.match(result.stderr, /已写入/);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test("inspect exits 0 when only warnings remain or thresholds pass", () => {
  const fixture = makeFixture();
  try {
    const warningsOnly = runCli([
      "inspect",
      fixture,
      "--locale",
      "en_us",
      "--min-scale",
      "0.1",
      "--format",
      "json",
      "--fail-on",
      "error",
    ]);
    assert.equal(warningsOnly.status, 0, warningsOnly.stderr);
    const report = JSON.parse(warningsOnly.stdout);
    assert.equal(report.summary.bySeverity.error, 0);
    assert.ok(report.summary.bySeverity.warning >= 1);

    const failOnWarning = runCli(["inspect", fixture, "--locale", "en_us", "--min-scale", "0.1", "--fail-on", "warning"]);
    assert.equal(failOnWarning.status, 1);

    const never = runCli(["inspect", fixture, "--locale", "en_us", "--fail-on", "never", "--quiet"]);
    assert.equal(never.status, 0);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test("strict translations promote missing keys to errors and text output is readable", () => {
  const fixture = makeFixture();
  try {
    const lenient = runCli(["inspect", fixture, "--locale", "en_us", "--min-scale", "0.1", "--fail-on", "error"]);
    assert.equal(lenient.status, 0);

    const strict = runCli([
      "inspect",
      fixture,
      "--locale",
      "en_us",
      "--min-scale",
      "0.1",
      "--strict-translations",
      "--fail-on",
      "error",
    ]);
    assert.equal(strict.status, 1);

    const text = runCli(["inspect", fixture, "--locale", "en_us", "--format", "text"]);
    assert.equal(text.status, 1);
    assert.match(text.stdout, /Patchouli Layout Lint/);
    assert.match(text.stdout, /\[字号\]/);
    assert.match(text.stdout, /汇总:/);
    assert.match(text.stdout, /missing-translation|缺失翻译|翻译键/);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test("operational and argument errors exit with code 2", () => {
  const unknown = runCli(["inspect", ROOT, "--not-a-real-flag"]);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /未知选项/);

  const missing = runCli(["inspect", path.join(ROOT, "does-not-exist")]);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /错误：/);

  const badScale = runCli(["inspect", ROOT, "--min-scale", "1.5"]);
  assert.equal(badScale.status, 2);
  assert.match(badScale.stderr, /--min-scale/);

  const noInput = runCli(["inspect"]);
  assert.equal(noInput.status, 2);
  assert.match(noInput.stderr, /至少提供一个资源/);

  const badFormat = runCli(["inspect", ROOT, "--format", "xml"]);
  assert.equal(badFormat.status, 2);
  assert.match(badFormat.stderr, /仅支持 text 或 json/);
});

test("inspect without a discoverable book is an operational error", () => {
  const empty = mkdtempSync(path.join(tmpdir(), "patchouli-lint-empty-"));
  try {
    writeFixture(empty, "README.md", "nothing to see");
    const result = runCli(["inspect", empty]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /没有发现任何 Patchouli 手册/);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});
