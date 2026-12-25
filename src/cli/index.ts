import { createServer } from "node:http";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AssetStore } from "../core/assets";
import { DEFAULT_SETTINGS, inspectStore } from "../core/inspect";
import type { Issue, IssueCategory, LintReport, OverflowMode, ScanOptions, Severity } from "../core/types";
import { TOOL_VERSION } from "../core/version";
import { loadInputStack } from "../node/sources";

class CliError extends Error {}

const HELP = `Patchouli Layout Lint ${TOOL_VERSION}
检查 Patchouli / Hex Casting 手册中的文字重叠、字号过小与内容越界。

用法:
  patchouli-lint inspect [资源路径...] [选项]
  patchouli-lint serve [--port 4173] [--host 127.0.0.1] [--dir dist/web]
  patchouli-lint --help | --version

inspect 资源路径:
  目录、.jar 或 .zip；可同时给出多个。后面的资源层覆盖前面的同名文件。

inspect 选项:
  --mod-jar <文件>            依赖模组 jar（可重复），优先级低于手写资源
  --locale <列表>             逗号分隔的语言，如 en_us,zh_cn；默认自动发现
  --format <json|text>        输出格式（默认 text）
  --out <文件>                写入文件而不是 stdout
  --min-scale <0-1>           最小允许文字缩放比例（默认 ${DEFAULT_SETTINGS.minScale}）
  --overlap-tolerance <px>    允许的重叠像素（默认 ${DEFAULT_SETTINGS.overlapTolerance}）
  --overflow-tolerance <px>   允许的越界像素（默认 ${DEFAULT_SETTINGS.overflowTolerance}）
  --overflow-mode <模式>      强制 RESIZE / TRUNCATE / OVERFLOW（默认跟随书配置）
  --strict-translations       缺失翻译计为 error 而不是 warning
  --no-info                   不输出 info 级提示
  --quiet                     写入 --out 文件时静默 stderr 摘要
  --embed-textures            在 JSON 中内嵌 data URL 贴图（默认关闭以缩小报告）
  --fail-on <error|warning|never>
                              达到该严重级别时以退出码 1 结束（默认 error）

退出码:
  0 未达到失败阈值    1 存在达到阈值的问题    2 参数或运行错误

示例:
  patchouli-lint inspect ./src/main/resources \\
    --mod-jar ./libs/hexcasting-common-1.20.1-0.11.4.jar \\
    --mod-jar ./libs/Patchouli-1.20.1-84-FABRIC.jar \\
    --locale en_us --format json --out report.json
`;

interface ParsedArgs {
  flags: Map<string, string[]>;
  positionals: string[];
}

const VALUE_FLAGS = new Set([
  "mod-jar",
  "locale",
  "format",
  "out",
  "min-scale",
  "overlap-tolerance",
  "overflow-tolerance",
  "overflow-mode",
  "fail-on",
  "port",
  "host",
  "dir",
]);
const BOOLEAN_FLAGS = new Set([
  "help",
  "version",
  "strict-translations",
  "no-info",
  "embed-textures",
  "quiet",
]);

function parseArgs(argv: string[]): ParsedArgs {
  const flags = new Map<string, string[]>();
  const positionals: string[] = [];
  const addFlag = (name: string, value: string): void => {
    const list = flags.get(name) ?? [];
    list.push(value);
    flags.set(name, list);
  };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!;
    if (token === "--") {
      positionals.push(...argv.slice(index + 1));
      break;
    }
    if (token === "-h") {
      addFlag("help", "true");
      continue;
    }
    if (token === "-v") {
      addFlag("version", "true");
      continue;
    }
    if (!token.startsWith("--")) {
      if (token.startsWith("-") && token.length > 1) throw new CliError(`未知选项：${token}`);
      positionals.push(token);
      continue;
    }
    const equals = token.indexOf("=");
    const name = token.slice(2, equals === -1 ? undefined : equals);
    if (BOOLEAN_FLAGS.has(name)) {
      if (equals !== -1) throw new CliError(`选项 --${name} 不接受值`);
      addFlag(name, "true");
      continue;
    }
    if (!VALUE_FLAGS.has(name)) throw new CliError(`未知选项：--${name}`);
    if (equals !== -1) {
      addFlag(name, token.slice(equals + 1));
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined) throw new CliError(`选项 --${name} 需要一个值`);
    index += 1;
    addFlag(name, value);
  }
  return { flags, positionals };
}

function flagValue(args: ParsedArgs, name: string): string | undefined {
  const values = args.flags.get(name);
  return values && values.length > 0 ? values[values.length - 1] : undefined;
}

function numberFlag(
  args: ParsedArgs,
  name: string,
  fallback: number,
  min: number,
  max?: number,
  integer = false,
): number {
  const raw = flagValue(args, name);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || (integer && !Number.isInteger(value)) || value < min || (max !== undefined && value > max)) {
    const range = max === undefined ? `>= ${min}` : `在 ${min} 到 ${max} 之间`;
    throw new CliError(`--${name} 必须是${range}的${integer ? "整数" : "数字"}，收到：${raw}`);
  }
  return value;
}

function severityMeets(severity: Severity, threshold: "error" | "warning"): boolean {
  if (threshold === "error") return severity === "error";
  return severity === "error" || severity === "warning";
}

const CATEGORY_LABELS: Record<IssueCategory, string> = {
  overflow: "溢出",
  overlap: "重叠",
  "small-text": "字号",
  content: "内容",
  structure: "结构",
};

const SEVERITY_TAGS: Record<Severity, string> = {
  error: "ERROR",
  warning: "WARN ",
  info: "INFO ",
};

function renderIssue(issue: Issue): string[] {
  const lines: string[] = [];
  const location = `${issue.entryId} · 第 ${issue.pageNumber} 页 (${issue.pageType})`;
  lines.push(`  ${SEVERITY_TAGS[issue.severity]} [${CATEGORY_LABELS[issue.category]}] ${issue.message}`);
  lines.push(`        ${location}`);
  if (issue.excerpt) lines.push(`        摘录: ${issue.excerpt.replace(/\s+/g, " ").slice(0, 100)}`);
  if (issue.metrics && issue.metrics.mode) {
    const m = issue.metrics;
    const parts = [`模式=${m.mode}`, `缩放=${Math.round((m.scale ?? 1) * 100)}%`];
    if (m.lineCount !== undefined) parts.push(`行数=${m.lineCount}`);
    if (m.usedHeight !== undefined && m.availableHeight !== undefined) {
      parts.push(`占用=${m.usedHeight}/${m.availableHeight}px`);
    }
    if (m.truncatedLines) parts.push(`截断=${m.truncatedLines} 行`);
    lines.push(`        排版: ${parts.join(" · ")}`);
  }
  if (issue.suggestion) lines.push(`        建议: ${issue.suggestion}`);
  lines.push(`        来源: ${issue.source}`);
  return lines;
}

function renderTextReport(report: LintReport): string {
  const lines: string[] = [];
  lines.push(`Patchouli Layout Lint ${report.toolVersion}`);
  lines.push(`生成时间: ${report.generatedAt}`);
  lines.push("");
  lines.push(`资源栈（优先级从低到高，同级后者覆盖前者）:`);
  report.layers.forEach((layer, index) => {
    lines.push(`  [${index}] ${layer.name}  (${layer.kind}, ${layer.fileCount} 个相关文件, priority ${layer.priority})`);
  });
  lines.push("");
  if (report.books.length === 0) {
    lines.push("没有发现任何 Patchouli 手册。");
  }
  for (const book of report.books) {
    lines.push(`手册 ${book.id} · ${book.locale}  ${book.name}`);
    const entryCount = book.entries.length;
    const pageCount = book.entries.reduce((sum, entry) => sum + entry.pages.length, 0);
    const counts: Record<Severity, number> = { error: 0, warning: 0, info: 0 };
    for (const issue of book.issues) counts[issue.severity] += 1;
    lines.push(
      `  条目 ${entryCount} · 页面 ${pageCount} · 错误 ${counts.error} · 警告 ${counts.warning} · 提示 ${counts.info}`,
    );
    const entryNo = new Map(book.entries.map((entry, index) => [entry.id, index + 1]));
    for (const issue of book.issues) {
      lines.push(`  #${entryNo.get(issue.entryId) ?? "?"} ${issue.entryName}`);
      lines.push(...renderIssue(issue));
    }
    lines.push("");
  }
  const s = report.summary;
  lines.push(
    `汇总: ${s.bookCount} 本手册 · ${s.entryCount} 个条目 · ${s.pageCount} 页 · 问题 ${s.issueCount} ` +
      `(错误 ${s.bySeverity.error} / 警告 ${s.bySeverity.warning} / 提示 ${s.bySeverity.info})`,
  );
  lines.push(
    `分类: 溢出 ${s.byCategory.overflow} · 重叠 ${s.byCategory.overlap} · 字号 ${s.byCategory["small-text"]} · ` +
      `内容 ${s.byCategory.content} · 结构 ${s.byCategory.structure}`,
  );
  return `${lines.join("\n")}\n`;
}

function splitList(values: string[] | undefined): string[] {
  if (!values) return [];
  return values
    .flatMap((value) => value.split(","))
    .map((value) => value.trim())
    .filter(Boolean);
}

async function runInspect(args: ParsedArgs): Promise<number> {
  const inputs = args.positionals;
  const modJars = args.flags.get("mod-jar") ?? [];
  if (inputs.length === 0 && modJars.length === 0) {
    throw new CliError("请至少提供一个资源目录 / 压缩包，或使用 --mod-jar 指定依赖模组。");
  }
  const format = (flagValue(args, "format") ?? "text").toLowerCase();
  if (format !== "text" && format !== "json") throw new CliError(`--format 仅支持 text 或 json，收到：${format}`);
  const failOn = (flagValue(args, "fail-on") ?? "error").toLowerCase();
  if (!["error", "warning", "never"].includes(failOn)) {
    throw new CliError(`--fail-on 仅支持 error、warning 或 never，收到：${failOn}`);
  }
  const overflowRaw = flagValue(args, "overflow-mode");
  let defaultOverflowMode: OverflowMode | undefined;
  if (overflowRaw !== undefined) {
    const mode = overflowRaw.toUpperCase();
    if (mode !== "RESIZE" && mode !== "TRUNCATE" && mode !== "OVERFLOW") {
      throw new CliError(`--overflow-mode 仅支持 RESIZE、TRUNCATE 或 OVERFLOW，收到：${overflowRaw}`);
    }
    defaultOverflowMode = mode;
  }
  const locales = splitList(args.flags.get("locale"));
  const options: Partial<ScanOptions> = {
    locales: locales.length > 0 ? locales : undefined,
    minScale: numberFlag(args, "min-scale", DEFAULT_SETTINGS.minScale, 0.05, 1),
    overlapTolerance: numberFlag(args, "overlap-tolerance", DEFAULT_SETTINGS.overlapTolerance, 0, 64),
    overflowTolerance: numberFlag(args, "overflow-tolerance", DEFAULT_SETTINGS.overflowTolerance, 0, 64),
    defaultOverflowMode,
    strictTranslations: args.flags.has("strict-translations"),
    includeInfo: !args.flags.has("no-info"),
    embedTextures: args.flags.has("embed-textures"),
    toolVersion: TOOL_VERSION,
  };

  let layers;
  try {
    layers = await loadInputStack({ inputs, modJars });
  } catch (error) {
    throw new CliError((error as Error).message);
  }
  const store = new AssetStore(layers);
  const report = inspectStore(store, options);
  if (report.books.length === 0) {
    throw new CliError(
      "没有发现任何 Patchouli 手册。请确认目录中包含 assets/<namespace>/patchouli_books/... 或 data/<namespace>/patchouli_books/.../book.json，并为扩展页面类型提供相应模组 jar。",
    );
  }

  const output = format === "json" ? `${JSON.stringify(report, null, 2)}\n` : renderTextReport(report);
  const outFile = flagValue(args, "out");
  if (outFile) {
    const absolute = path.resolve(outFile);
    await mkdir(path.dirname(absolute), { recursive: true });
    await writeFile(absolute, output, "utf8");
    if (!args.flags.has("quiet")) {
      process.stderr.write(
        `已写入 ${absolute}（${report.summary.issueCount} 个问题：错误 ${report.summary.bySeverity.error}，警告 ${report.summary.bySeverity.warning}，提示 ${report.summary.bySeverity.info}）\n`,
      );
    }
  } else {
    process.stdout.write(output);
  }

  if (failOn === "never") return 0;
  const failing = report.books.some((book) =>
    book.issues.some((issue) => severityMeets(issue.severity, failOn as "error" | "warning")),
  );
  return failing ? 1 : 0;
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".map": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

async function findWebRoot(explicit: string | undefined): Promise<string> {
  const candidates = explicit
    ? [path.resolve(explicit)]
    : [
        fileURLToPath(new URL("./web/", import.meta.url)),
        fileURLToPath(new URL("../../dist/web/", import.meta.url)),
      ];
  for (const candidate of candidates) {
    try {
      const info = await stat(path.join(candidate, "index.html"));
      if (info.isFile()) return candidate;
    } catch {
      // Try the next candidate.
    }
  }
  throw new CliError("找不到 Web 前端产物。请先运行 `npm run build:web`，或用 --dir 指定构建目录。");
}

async function runServe(args: ParsedArgs): Promise<number> {
  const webRoot = await findWebRoot(flagValue(args, "dir"));
  const host = flagValue(args, "host") ?? "127.0.0.1";
  const port = numberFlag(args, "port", 4173, 0, 65535, true);
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://localhost");
      let pathname: string;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        response.end("Bad request");
        return;
      }
      const relative = pathname.replace(/^\/+/, "");
      let filePath = path.resolve(webRoot, relative || "index.html");
      const rootWithSep = webRoot.endsWith(path.sep) ? webRoot : `${webRoot}${path.sep}`;
      if (filePath !== webRoot && !filePath.startsWith(rootWithSep)) {
        response.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
        response.end("Forbidden");
        return;
      }
      let info;
      try {
        info = await stat(filePath);
        if (info.isDirectory()) {
          filePath = path.join(filePath, "index.html");
          info = await stat(filePath);
        }
      } catch {
        if (path.extname(relative)) {
          response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          response.end("Not found");
          return;
        }
        filePath = path.join(webRoot, "index.html");
        info = await stat(filePath);
      }
      const data = await readFile(filePath);
      const type = MIME_TYPES[path.extname(filePath).toLowerCase()] ?? "application/octet-stream";
      response.writeHead(200, {
        "Content-Type": type,
        "Content-Length": data.byteLength,
        "Cache-Control": path.extname(filePath) === ".html" ? "no-cache" : "public, max-age=300",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(data);
    } catch (error) {
      response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      response.end(`Internal error: ${(error as Error).message}`);
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", (error: NodeJS.ErrnoException) => {
      reject(
        new CliError(
          error.code === "EADDRINUSE"
            ? `端口 ${port} 已被占用，请用 --port 换一个端口。`
            : `无法启动服务：${error.message}`,
        ),
      );
    });
    server.listen(port, host, () => resolve());
  });
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  const displayHost = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  process.stdout.write(`Patchouli Layout Lint Web 已启动：http://${displayHost}:${actualPort}/\n按 Ctrl+C 停止。\n`);
  await new Promise<void>((resolve) => {
    const stop = (): void => {
      server.close(() => resolve());
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  return 0;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const args = parseArgs(argv);
  if (args.flags.has("version")) {
    process.stdout.write(`${TOOL_VERSION}\n`);
    return;
  }
  if (args.flags.has("help") || argv.length === 0) {
    process.stdout.write(HELP);
    return;
  }
  const command = args.positionals.shift();
  let code: number;
  if (command === "inspect") {
    code = await runInspect(args);
  } else if (command === "serve") {
    code = await runServe(args);
  } else {
    throw new CliError(`未知命令：${command}\n运行 patchouli-lint --help 查看用法。`);
  }
  process.exitCode = code;
}

main().catch((error: unknown) => {
  if (error instanceof CliError) {
    process.stderr.write(`错误：${error.message}\n`);
  } else {
    process.stderr.write(`发生未预期的错误：${(error as Error).stack ?? String(error)}\n`);
  }
  process.exitCode = 2;
});
