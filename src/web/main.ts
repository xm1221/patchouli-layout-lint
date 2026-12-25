import { DEFAULT_SETTINGS, inspectLayers } from "../core/inspect";
import type {
  BookReport,
  EntryReport,
  Issue,
  IssueCategory,
  LayoutWord,
  LintReport,
  OverflowMode,
  PageElement,
  PageReport,
  Rect,
  ScanOptions,
  Severity,
  SourceLayer,
} from "../core/types";
import { TOOL_VERSION } from "../core/version";
import { addBrowserFiles, normalizeLayers, uploadsFromDataTransfer, uploadsFromFileList, type UploadEntry } from "./files";

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`页面缺少元素 #${id}`);
  return node as T;
}

interface IssueLocation {
  issue: Issue;
  bookIndex: number;
  entryIndex: number;
  pageIndex: number;
}

type CategoryFilter = "all" | IssueCategory;

const state = {
  layers: [] as SourceLayer[],
  report: null as LintReport | null,
  stale: false,
  current: { bookIndex: 0, entryIndex: 0, pageIndex: 0 },
  selectedIssueId: null as string | null,
  selectedElementId: null as string | null,
  category: "all" as CategoryFilter,
  search: "",
  onlyCurrentPage: false,
  showBoxes: true,
  zoom: 2.6,
  uploading: false,
  scanning: false,
  notice: null as { kind: "error" | "info"; text: string } | null,
};

let issueIndex: IssueLocation[] = [];
let lastPageKey = "";

// ---------------------------------------------------------------------------
// Static references
// ---------------------------------------------------------------------------

const body = document.body;
const landing = byId("landing");
const workbench = byId("workbench");
const noticeEl = byId("notice");
const dropzone = byId("dropzone");
const layerList = byId("layer-list");
const layerEmpty = byId("layer-empty");
const layerCount = byId("layer-count");
const btnClear = byId<HTMLButtonElement>("btn-clear");
const btnScan = byId<HTMLButtonElement>("btn-scan");
const scanNote = byId("scan-note");
const statusPill = byId("status-pill");
const statusText = byId("status-text");
const staleBanner = byId("stale-banner");
const summaryStrip = byId("summary-strip");
const issuesPanel = byId("issues-panel");
const issueCount = byId("issue-count");
const issueSearch = byId<HTMLInputElement>("issue-search");
const filterChips = byId("filter-chips");
const onlyPageCheck = byId<HTMLInputElement>("opt-only-page");
const issueList = byId("issue-list");
const bookSelect = byId<HTMLSelectElement>("book-select");
const entrySelect = byId<HTMLSelectElement>("entry-select");
const pagerLabel = byId("pager-label");
const btnPrev = byId<HTMLButtonElement>("btn-prev");
const btnNext = byId<HTMLButtonElement>("btn-next");
const entryCategory = byId("entry-category");
const entryTitle = byId("entry-title");
const pageDesc = byId("page-desc");
const chkBoxes = byId<HTMLInputElement>("chk-boxes");
const zoomRange = byId<HTMLInputElement>("zoom-range");
const zoomLabel = byId("zoom-label");
const sheetViewport = byId("sheet-viewport");
const sheet = byId("sheet");
const inspector = byId("inspector");
const inputFolder = byId<HTMLInputElement>("input-folder");
const inputArchives = byId<HTMLInputElement>("input-archives");
const inputFiles = byId<HTMLInputElement>("input-files");
const optLocales = byId<HTMLInputElement>("opt-locales");
const optOverflow = byId<HTMLSelectElement>("opt-overflow");
const optMinScale = byId<HTMLInputElement>("opt-minscale");
const optMinScaleOut = byId<HTMLOutputElement>("opt-minscale-out");
const optOverlapTol = byId<HTMLInputElement>("opt-overlap-tol");
const optOverflowTol = byId<HTMLInputElement>("opt-overflow-tol");
const optStrict = byId<HTMLInputElement>("opt-strict");
const optInfo = byId<HTMLInputElement>("opt-info");

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

function esc(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

function round(value: number, digits = 2): string {
  return String(Math.round(value * 10 ** digits) / 10 ** digits);
}

function rectStyle(rect: Rect): string {
  return `left:${round(rect.x, 3)}px;top:${round(rect.y, 3)}px;width:${round(rect.width, 3)}px;height:${round(rect.height, 3)}px`;
}

function rectArea(rect: Rect | undefined): number {
  return rect ? rect.width * rect.height : 0;
}

const SEVERITY_LABELS: Record<Severity, string> = { error: "严重", warning: "警告", info: "提示" };

const CATEGORY_LABELS: Record<IssueCategory, string> = {
  overflow: "溢出",
  overlap: "重叠",
  "small-text": "字号",
  content: "内容",
  structure: "结构",
};

const ISSUE_CODE_LABELS: Record<string, string> = {
  "text-overflow": "文字越界",
  "box-overflow": "组件越界",
  "text-overlap": "文字重叠",
  "text-asset-overlap": "文字与视觉元素重叠",
  "font-too-small": "字号过小",
  "text-truncated": "文字被截断",
  "missing-translation": "缺失翻译",
  "unknown-template": "未知模板",
  "unknown-page": "未知页面",
  "empty-page": "空白页",
  "invalid-json": "JSON 无法解析",
  "missing-asset": "资源缺失",
};

const PAGE_TYPE_LABELS: Record<string, string> = {
  "patchouli:text": "纯文本",
  "patchouli:link": "链接页",
  "patchouli:crafting": "合成配方",
  "patchouli:smelting": "熔炼配方",
  "patchouli:blasting": "高炉配方",
  "patchouli:smoking": "烟熏配方",
  "patchouli:campfire_cooking": "营火配方",
  "patchouli:stonecutting": "切石配方",
  "patchouli:smithing": "锻造配方",
  "patchouli:spotlight": "展示物",
  "patchouli:image": "图片页",
  "patchouli:entity": "实体页",
  "patchouli:multiblock": "多方块结构",
  "patchouli:relations": "关联条目",
  "patchouli:quest": "任务页",
  "patchouli:empty": "空白页",
  "hexcasting:pattern": "Hex 图案",
  "hexcasting:manual_pattern": "手册图案（带签名）",
  "hexcasting:manual_pattern_nosig": "手册图案（无签名）",
  "hexcasting:crafting_multi": "多配方合成",
  "hexcasting:brainsweep": "脑裂配方",
};

const ELEMENT_KIND_LABELS: Record<string, string> = {
  text: "文本",
  header: "页眉",
  separator: "分隔线",
  image: "图片",
  pattern: "Hex 图案",
  item: "物品",
  recipe: "配方",
  frame: "展示框",
  entity: "实体",
  button: "按钮",
  placeholder: "占位组件",
};

function pageTypeLabel(type: string): string {
  return PAGE_TYPE_LABELS[type] ?? type;
}

function categoryLabel(category: IssueCategory): string {
  return CATEGORY_LABELS[category] ?? category;
}

function layerKindLabel(kind: string): string {
  switch (kind) {
    case "directory":
      return "目录";
    case "jar":
      return "JAR";
    case "zip":
      return "ZIP";
    default:
      return kind;
  }
}

function iconSvg(name: "folder" | "archive" | "trash" | "close" | "check" | "inbox"): string {
  const paths: Record<string, string> = {
    folder: '<path d="M3.5 7.5A1.5 1.5 0 0 1 5 6h4l1.8 2H19a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 19 18H5a1.5 1.5 0 0 1-1.5-1.5z"/>',
    archive: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 9h16M9 4v16"/><path d="M13 12h3m-3 3h3"/>',
    trash: '<path d="M5 7h14M10 7V5h4v2m-7 0 .8 12h8.4L17 7"/><path d="M10.5 10.5v5m3-5v5"/>',
    close: '<path d="m7 7 10 10M17 7 7 17"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    inbox: '<path d="M4 13.5 6.5 5h11L20 13.5V19H4z"/><path d="M4 13.5h4.5l1.2 2h4.6l1.2-2H20"/>',
  };
  return `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] ?? ""}</svg>`;
}

// ---------------------------------------------------------------------------
// Current selection helpers
// ---------------------------------------------------------------------------

function currentBook(): BookReport | undefined {
  return state.report?.books[state.current.bookIndex];
}

function currentEntry(): EntryReport | undefined {
  return currentBook()?.entries[state.current.entryIndex];
}

function currentPage(): PageReport | undefined {
  return currentEntry()?.pages[state.current.pageIndex];
}

function buildIssueIndex(report: LintReport): IssueLocation[] {
  const index: IssueLocation[] = [];
  report.books.forEach((book, bookIndex) => {
    for (const issue of book.issues) {
      const entryIndex = book.entries.findIndex((entry) => entry.id === issue.entryId);
      if (entryIndex === -1) {
        index.push({ issue, bookIndex, entryIndex: -1, pageIndex: -1 });
        continue;
      }
      const entry = book.entries[entryIndex]!;
      let pageIndex = entry.pages.findIndex((page) => page.index === issue.pageIndex);
      if (pageIndex === -1) pageIndex = 0;
      index.push({ issue, bookIndex, entryIndex, pageIndex });
    }
  });
  return index;
}

function flatPages(book: BookReport): Array<{ entryIndex: number; pageIndex: number }> {
  const flat: Array<{ entryIndex: number; pageIndex: number }> = [];
  book.entries.forEach((entry, entryIndex) => {
    entry.pages.forEach((_, pageIndex) => flat.push({ entryIndex, pageIndex }));
  });
  return flat;
}

function flatPosition(book: BookReport): number {
  return flatPages(book).findIndex(
    (item) => item.entryIndex === state.current.entryIndex && item.pageIndex === state.current.pageIndex,
  );
}

// ---------------------------------------------------------------------------
// Sidebar: notice, layers, settings
// ---------------------------------------------------------------------------

function setNotice(kind: "error" | "info", text: string | null): void {
  state.notice = text ? { kind, text } : null;
  renderNotice();
}

function renderNotice(): void {
  if (!state.notice) {
    noticeEl.hidden = true;
    noticeEl.innerHTML = "";
    return;
  }
  noticeEl.hidden = false;
  noticeEl.className = `notice notice-${state.notice.kind}`;
  noticeEl.innerHTML = `<span>${esc(state.notice.text)}</span><button type="button" class="icon-btn tiny" data-action="dismiss-notice" aria-label="关闭提示">${iconSvg("close")}</button>`;
}

function updateStatus(): void {
  let pillState: string = "idle";
  let text = "等待导入";
  if (state.uploading) {
    pillState = "working";
    text = "导入中…";
  } else if (state.scanning) {
    pillState = "working";
    text = "检查中…";
  } else if (state.report && state.stale) {
    pillState = "stale";
    text = "结果已过期";
  } else if (state.report) {
    const count = state.report.summary.issueCount;
    if (state.report.summary.bySeverity.error > 0) {
      pillState = "issues";
      text = `发现 ${count} 个问题`;
    } else if (count > 0) {
      pillState = "warn";
      text = `发现 ${count} 条提示`;
    } else {
      pillState = "ok";
      text = "全部通过";
    }
  } else if (state.layers.length > 0) {
    pillState = "ready";
    text = "资源就绪，待检查";
  }
  statusPill.dataset.state = pillState;
  statusText.textContent = text;
}

function updateScanButton(): void {
  btnScan.disabled = state.layers.length === 0 || state.scanning || state.uploading;
  btnScan.classList.toggle("is-loading", state.scanning);
  const label = btnScan.querySelector<HTMLElement>(".btn-label");
  if (label) label.textContent = state.scanning ? "正在检查…" : state.report ? "重新检查" : "开始检查";
  if (state.scanning) {
    scanNote.textContent = "正在解析资源栈并逐页排版，请稍候…";
  } else if (state.layers.length === 0) {
    scanNote.textContent = "先在上方添加依赖 jar 与资源目录，才能开始检查。";
  } else {
    scanNote.textContent = "资源只在本机浏览器内解析，不会上传到任何服务器。";
  }
}

function renderLayers(): void {
  layerCount.textContent = `${state.layers.length} 层`;
  layerEmpty.hidden = state.layers.length > 0;
  btnClear.hidden = state.layers.length === 0;
  layerList.innerHTML = state.layers
    .map((layer, index) => {
      const newest = index === state.layers.length - 1;
      const icon = layer.kind === "jar" || layer.kind === "zip" ? iconSvg("archive") : iconSvg("folder");
      return `<div class="layer-item">
        <span class="layer-prio" title="优先级 ${index}，数字越大越优先">${index}</span>
        <span class="layer-icon">${icon}</span>
        <div class="layer-main">
          <span class="layer-name" title="${esc(layer.name)}">${esc(layer.name)}</span>
          <span class="layer-meta">${esc(layerKindLabel(layer.kind))} · ${layer.files.size} 个相关文件${newest && state.layers.length > 1 ? " · 最高优先级" : ""}</span>
        </div>
        <button type="button" class="icon-btn tiny" data-action="remove-layer" data-index="${index}" aria-label="移除 ${esc(layer.name)}" title="移除这一层">${iconSvg("trash")}</button>
      </div>`;
    })
    .join("");
  updateScanButton();
}

function readOptions(): Partial<ScanOptions> {
  const locales = optLocales.value
    .split(/[,\s，]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  const numberValue = (input: HTMLInputElement, fallback: number): number => {
    const value = Number(input.value);
    return Number.isFinite(value) ? value : fallback;
  };
  const overflow = optOverflow.value;
  return {
    locales: locales.length > 0 ? locales : undefined,
    minScale: Math.min(1, Math.max(0.05, numberValue(optMinScale, 85) / 100)),
    overlapTolerance: Math.min(64, Math.max(0, numberValue(optOverlapTol, DEFAULT_SETTINGS.overlapTolerance))),
    overflowTolerance: Math.min(64, Math.max(0, numberValue(optOverflowTol, DEFAULT_SETTINGS.overflowTolerance))),
    defaultOverflowMode: overflow === "" ? undefined : (overflow as OverflowMode),
    strictTranslations: optStrict.checked,
    includeInfo: optInfo.checked,
    embedTextures: true,
    toolVersion: TOOL_VERSION,
  };
}

function markStale(): void {
  if (state.report && !state.stale) {
    state.stale = true;
    staleBanner.hidden = false;
    updateStatus();
  }
}

// ---------------------------------------------------------------------------
// Report rendering: summary, filters, issue list
// ---------------------------------------------------------------------------

function renderSummary(): void {
  const report = state.report;
  if (!report) {
    summaryStrip.innerHTML = "";
    return;
  }
  const s = report.summary;
  summaryStrip.innerHTML = `
    <div class="stat-card">
      <span class="stat-label">手册范围</span>
      <span class="stat-value">${s.bookCount}<small> 本 · ${s.pageCount} 页</small></span>
      <span class="stat-sub">${s.entryCount} 个条目 · ${report.layers.length} 层资源</span>
    </div>
    <div class="stat-card">
      <span class="stat-label">严重问题</span>
      <span class="stat-value error">${s.bySeverity.error}</span>
      <span class="stat-sub">重叠 ${s.byCategory.overlap} · 溢出 ${s.byCategory.overflow} · 字号 ${s.byCategory["small-text"]}</span>
    </div>
    <div class="stat-card">
      <span class="stat-label">警告</span>
      <span class="stat-value warn">${s.bySeverity.warning}</span>
      <span class="stat-sub">内容 ${s.byCategory.content} · 结构 ${s.byCategory.structure}</span>
    </div>
    <div class="stat-card">
      <span class="stat-label">提示</span>
      <span class="stat-value info">${s.bySeverity.info}</span>
      <span class="stat-sub">${s.issueCount === 0 ? "未发现任何排版问题" : "info 级提示，不影响通过判定"}</span>
    </div>`;
}

function filteredLocations(): IssueLocation[] {
  if (!state.report) return [];
  const query = state.search.trim().toLowerCase();
  const bookIndex = state.current.bookIndex;
  const entryIndex = state.current.entryIndex;
  const pageIndex = state.current.pageIndex;
  return issueIndex.filter((location) => {
    const { issue } = location;
    if (state.category !== "all" && issue.category !== state.category) return false;
    if (
      state.onlyCurrentPage &&
      (location.bookIndex !== bookIndex || location.entryIndex !== entryIndex || location.pageIndex !== pageIndex)
    ) {
      return false;
    }
    if (!query) return true;
    const haystack = `${issue.message} ${issue.entryName} ${issue.entryId} ${issue.code} ${issue.excerpt ?? ""} ${issue.pageType} ${issue.source}`.toLowerCase();
    return haystack.includes(query);
  });
}

function renderFilterChips(): void {
  const report = state.report;
  if (!report) {
    filterChips.innerHTML = "";
    return;
  }
  const c = report.summary.byCategory;
  const chips: Array<{ key: CategoryFilter; label: string; count: number }> = [
    { key: "all", label: "全部", count: report.summary.issueCount },
    { key: "overlap", label: "重叠", count: c.overlap },
    { key: "overflow", label: "溢出", count: c.overflow },
    { key: "small-text", label: "字号", count: c["small-text"] },
    { key: "content", label: "内容", count: c.content },
    { key: "structure", label: "结构", count: c.structure },
  ];
  filterChips.innerHTML = chips
    .map(
      (chip) =>
        `<button type="button" class="filter-chip${state.category === chip.key ? " active" : ""}" data-action="filter" data-category="${chip.key}" aria-pressed="${state.category === chip.key}">${chip.label}<span>${chip.count}</span></button>`,
    )
    .join("");
}

function renderIssueList(): void {
  const report = state.report;
  if (!report) {
    issueList.innerHTML = "";
    return;
  }
  const scrollTop = issueList.scrollTop;
  const items = filteredLocations();
  const total = report.summary.issueCount;
  issueCount.textContent = items.length === total ? String(total) : `${items.length} / ${total}`;
  if (total === 0) {
    issueList.innerHTML = `<div class="empty-state"><span class="empty-icon ok">${iconSvg("check")}</span><strong>没有发现问题</strong><p>当前阈值下，手册的文字重叠、字号与边界检查全部通过。</p></div>`;
    return;
  }
  if (items.length === 0) {
    issueList.innerHTML = `<div class="empty-state"><span class="empty-icon">${iconSvg("inbox")}</span><strong>没有符合条件的问题</strong><p>试试清空搜索、切换类别，或取消「只看当前页」。</p><button type="button" class="btn tiny" data-action="reset-filters">清除筛选</button></div>`;
    return;
  }
  issueList.innerHTML = items
    .map(({ issue }) => {
      const selected = issue.id === state.selectedIssueId;
      return `<button type="button" class="issue-item${selected ? " active" : ""}" data-action="select-issue" data-issue-id="${esc(issue.id)}" aria-pressed="${selected}">
        <span class="sev-dot ${issue.severity}" aria-hidden="true"></span>
        <span class="issue-body">
          <span class="issue-msg">${esc(issue.message)}</span>
          <span class="issue-meta"><span class="issue-code">${esc(ISSUE_CODE_LABELS[issue.code] ?? issue.code)}</span><span class="issue-entry">${esc(issue.entryName)}</span><span>第 ${issue.pageNumber} 页</span></span>
        </span>
      </button>`;
    })
    .join("");
  issueList.scrollTop = scrollTop;
}

// ---------------------------------------------------------------------------
// Workspace: toolbar + page preview
// ---------------------------------------------------------------------------

function renderStage(): void {
  const report = state.report;
  const book = currentBook();
  if (!report || !book) return;

  bookSelect.innerHTML = report.books
    .map(
      (candidate, index) =>
        `<option value="${index}"${index === state.current.bookIndex ? " selected" : ""}>${esc(candidate.name)} · ${esc(candidate.locale)}</option>`,
    )
    .join("");
  bookSelect.value = String(state.current.bookIndex);

  entrySelect.innerHTML = book.entries
    .map((candidate, index) => {
      const issues = candidate.pages.reduce((sum, p) => sum + p.issues.length, 0);
      return `<option value="${index}"${index === state.current.entryIndex ? " selected" : ""}>${esc(candidate.name)}${issues > 0 ? ` · ${issues} 个问题` : ""}</option>`;
    })
    .join("");
  if (book.entries.length > 0 && state.current.entryIndex >= 0) {
    entrySelect.value = String(state.current.entryIndex);
  }

  const entry = currentEntry();
  const page = currentPage();
  const flat = flatPages(book);
  const position = flatPosition(book);
  pagerLabel.textContent = flat.length > 0 && position >= 0 ? `${position + 1} / ${flat.length}` : `– / ${flat.length}`;
  btnPrev.disabled = position <= 0;
  btnNext.disabled = position < 0 || position >= flat.length - 1;

  if (!entry || !page) {
    entryCategory.hidden = true;
    entryCategory.textContent = "";
    entryTitle.textContent = entry?.name ?? book.name;
    pageDesc.textContent = entry ? "该条目暂无页面" : "该手册暂无可预览条目";
    sheet.innerHTML = "";
    applyZoom();
    renderInspector();
    return;
  }

  entryCategory.hidden = !entry.category;
  entryCategory.textContent = entry.category ? entry.category.replace(":", " · ") : "";
  entryTitle.textContent = entry.name;
  pageDesc.textContent = `第 ${state.current.pageIndex + 1} / ${entry.pages.length} 页 · ${pageTypeLabel(page.type)}`;

  renderSheet(page);
  applyZoom();
  renderInspector();
}

function roleRank(role: string): number {
  switch (role) {
    case "background":
      return 0;
    case "decoration":
      return 1;
    case "visual":
      return 2;
    case "text":
      return 3;
    default:
      return -1;
  }
}

const FONT_STACK = '"Minecraft", "Unifont", "宋体", "PingFang SC", "Noto Sans SC", "SimHei", monospace';
const measureContext = document.createElement("canvas").getContext("2d");

function calibrateScaleX(word: LayoutWord, bold: boolean, italic: boolean): number {
  if (!measureContext || word.scale <= 0) return 1;
  measureContext.font = `${italic ? "italic " : ""}${bold ? "700 " : ""}8px ${FONT_STACK}`;
  const measuredText = word.style.underline ? word.text : word.text.trimEnd();
  const natural = measureContext.measureText(measuredText).width;
  if (natural <= 0) return 1;
  const target = word.width / word.scale;
  return Math.min(3, Math.max(0.3, target / natural));
}

function renderWords(element: PageElement, words: LayoutWord[]): string {
  const bounds = element.bounds;
  return words
    .map((word) => {
      const bold = word.style.bold || element.kind === "header";
      const italic = word.style.italic;
      const scaleX = calibrateScaleX(word, bold, italic);
      const styles = [
        `left:${round(word.x - bounds.x, 3)}px`,
        `top:${round(word.y - bounds.y, 3)}px`,
        `font-size:${round(word.height, 3)}px`,
        `font-weight:${bold ? 700 : 400}`,
        `font-style:${italic ? "italic" : "normal"}`,
        `color:${esc(word.style.color)}`,
        `transform:scaleX(${round(scaleX, 4)})`,
      ];
      const decorations: string[] = [];
      if (word.style.underline) decorations.push("underline");
      if (word.style.strike) decorations.push("line-through");
      if (decorations.length > 0) styles.push(`text-decoration:${decorations.join(" ")}`);
      return `<span class="word${word.style.obfuscated ? " is-obfuscated" : ""}" style="${styles.join(";")}">${esc(word.text)}</span>`;
    })
    .join("");
}

function renderTextElement(element: PageElement, selectedRelated: string[] | undefined): string {
  const related = selectedRelated?.includes(element.id) ? " is-related" : "";
  const selected = element.id === state.selectedElementId ? " is-selected" : "";
  const words = element.words ?? [];
  return `<div class="el el-text el-${esc(element.kind)}${related}${selected}" data-element-id="${esc(element.id)}" style="${rectStyle(element.bounds)}" title="${esc(element.label)}">${renderWords(element, words)}</div>`;
}

function patternPoints(signature: string, startDirection: string | undefined): Array<[number, number]> {
  const vectors: Record<string, [number, number]> = {
    e: [1, 0],
    d: [0.5, 0.866],
    w: [-1, 0],
    q: [-0.5, -0.866],
    s: [0.5, -0.866],
    a: [0, 0],
  };
  const startOffsets: Record<string, [number, number]> = {
    EAST: [22, 0],
    WEST: [-22, 0],
    NORTH: [0, -15],
    SOUTH: [0, 15],
    NORTH_EAST: [18, -11],
    NORTH_WEST: [-18, -11],
    SOUTH_EAST: [18, 11],
    SOUTH_WEST: [-18, 11],
  };
  const offset = startOffsets[startDirection ?? ""] ?? [0, 0];
  let x = 58 + offset[0]! * 0.55;
  let y = 32 + offset[1]! * 0.55;
  const points: Array<[number, number]> = [[x, y]];
  for (const raw of signature) {
    const vector = vectors[raw.toLowerCase()];
    if (!vector) continue;
    x = Math.min(98, Math.max(18, x + vector[0] * 9));
    y = Math.min(52, Math.max(12, y + vector[1] * 9));
    points.push([x, y]);
  }
  if (points.length === 1) points.push([x + 14, y - 6], [x + 22, y + 5]);
  return points;
}

function patternBody(element: PageElement): string {
  const signature = element.pattern?.signatures[0] ?? "";
  const startDirection = element.pattern?.startDirections[0];
  const points = patternPoints(signature, startDirection);
  const path = points.map(([x, y], index) => `${index === 0 ? "M" : "L"}${round(x, 1)} ${round(y, 1)}`).join(" ");
  const nodes = points
    .map(([x, y]) => `<circle cx="${round(x, 1)}" cy="${round(y, 1)}" r="1.25" fill="rgba(255,250,235,.9)" stroke="rgba(72,58,128,.7)" stroke-width=".55"/>`)
    .join("");
  const ringNodes: string[] = [];
  for (let index = 0; index < 6; index += 1) {
    const angle = (Math.PI / 3) * index - Math.PI / 2;
    ringNodes.push(`${round(58 + Math.cos(angle) * 22, 1)},${round(32 + Math.sin(angle) * 22, 1)}`);
  }
  const ring = ringNodes
    .map((pair, index) => `<path d="M${pair} L${ringNodes[(index + 1) % 6]}" />`)
    .join("");
  const spokes = ringNodes.map((pair) => `<path d="M58 32 L${pair}" />`).join("");
  return `<div class="ph ph-pattern">
    <svg viewBox="0 0 116 64" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
      <g stroke="rgba(80,66,130,.16)" stroke-width=".45" fill="none">${ring}${spokes}</g>
      <g stroke="rgba(80,66,130,.16)" stroke-width=".45" fill="none">
        <circle cx="92" cy="25" r="22"/><circle cx="42" cy="48" r="22"/><circle cx="76" cy="50" r="22"/>
      </g>
      <path d="${path}" fill="none" stroke="rgba(70,56,128,.68)" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round"/>
      ${nodes}
    </svg>
    <span class="ph-caption">图案示意${element.pattern?.signatures.length && element.pattern.signatures.length > 1 ? ` ×${element.pattern.signatures.length}` : ""}</span>
  </div>`;
}

function textureUrl(resource: string | undefined): string | undefined {
  const report = state.report;
  if (!report || !resource) return undefined;
  let key = resource.replaceAll("\\", "/");
  if (!key.startsWith("assets/") && !key.startsWith("data/")) {
    const [namespace, path] = key.includes(":") ? key.split(":", 2) : ["minecraft", key];
    key = `assets/${namespace}/${path}`;
  }
  return report.textures[key];
}

function visualBody(element: PageElement): string {
  switch (element.kind) {
    case "pattern":
      return patternBody(element);
    case "recipe": {
      const large = element.bounds.height >= 40;
      return `<div class="ph ph-recipe ${large ? "large" : "compact"}"><span class="recipe-icon" aria-hidden="true"></span><span class="recipe-label">${esc(element.label)}</span>${large ? '<small class="recipe-note">布局占位 · 不校验内部像素</small>' : ""}</div>`;
    }
    case "image": {
      if (element.label === "展示物") {
        return `<div class="ph ph-spotlight"><span class="spotlight-orb" aria-hidden="true"></span><span>展示物</span></div>`;
      }
      const texture = textureUrl(element.resource);
      if (texture) return `<img class="tex" src="${esc(texture)}" alt="${esc(element.label)}" draggable="false" />`;
      return `<div class="ph ph-image-empty"><span>图片占位</span><small>${esc(element.resource ?? "未找到贴图")}</small></div>`;
    }
    case "frame":
      return `<div class="ph ph-frame"><span>展示框 · 结构示意</span></div>`;
    case "entity":
      return `<div class="ph ph-entity"><span>实体</span></div>`;
    case "item": {
      const trimmed = element.label.trim();
      const initial = trimmed ? Array.from(trimmed)[0]! : "?";
      return `<div class="ph ph-item"><span>${esc(initial.toUpperCase())}</span></div>`;
    }
    case "button":
    case "separator":
      return "";
    default:
      return `<div class="ph ph-generic"><span>${esc(element.label || "组件占位")}</span></div>`;
  }
}

function renderElement(element: PageElement, selectedRelated: string[] | undefined): string {
  if (element.role === "nonvisual") return "";
  if (element.role === "text") return renderTextElement(element, selectedRelated);
  const related = selectedRelated?.includes(element.id) ? " is-related" : "";
  const selected = element.id === state.selectedElementId ? " is-selected" : "";
  const title = element.kind === "item" && element.label ? element.label : element.label || element.kind;
  return `<div class="el el-${esc(element.kind)} role-${esc(element.role)}${related}${selected}" data-element-id="${esc(element.id)}" style="${rectStyle(element.bounds)}" title="${esc(title)}">${visualBody(element)}</div>`;
}

function renderOverlay(issue: Issue): string {
  if (!issue.bounds) return "";
  if (issue.category !== "overlap" && issue.category !== "overflow" && issue.category !== "small-text") return "";
  const kind = issue.category === "small-text" ? "ov-small-text" : issue.category === "overlap" ? "ov-overlap" : "ov-overflow";
  const tag =
    issue.category === "small-text"
      ? `${issue.metrics?.scale !== undefined ? Math.round(issue.metrics.scale * 100) : "?"}%`
      : issue.category === "overlap"
        ? "重叠"
        : "越界";
  const active = issue.id === state.selectedIssueId ? " is-active" : "";
  return `<button type="button" class="ov ${kind}${active}" data-action="select-issue" data-issue-id="${esc(issue.id)}" style="${rectStyle(issue.bounds)}" title="${esc(issue.message)}" aria-label="${esc(issue.message)}"><span class="ov-tag">${esc(tag)}</span></button>`;
}

function renderSheet(page: PageReport): void {
  const elements = page.elements ?? [];
  const selectedIssue = state.selectedIssueId ? issueIndex.find((item) => item.issue.id === state.selectedIssueId)?.issue : undefined;
  const related = selectedIssue?.relatedElementIds;
  const sorted = [...elements].sort((a, b) => {
    const roleDifference = roleRank(a.role) - roleRank(b.role);
    if (roleDifference !== 0) return roleDifference;
    return rectArea(b.bounds) - rectArea(a.bounds);
  });
  const overlays = [...page.issues]
    .filter((issue) => issue.bounds)
    .sort((a, b) => rectArea(b.bounds) - rectArea(a.bounds))
    .map(renderOverlay)
    .join("");
  let selection = "";
  if (state.selectedElementId) {
    const selected = elements.find((element) => element.id === state.selectedElementId);
    if (selected) selection = `<div class="selection-box" style="${rectStyle(selected.bounds)}" aria-hidden="true"></div>`;
  }
  sheet.classList.toggle("hide-boxes", !state.showBoxes);
  sheet.innerHTML = sorted.map((element) => renderElement(element, related)).join("") + overlays + selection;

  const pageKey = `${state.current.bookIndex}:${state.current.entryIndex}:${state.current.pageIndex}`;
  if (pageKey !== lastPageKey) {
    lastPageKey = pageKey;
    sheet.classList.remove("page-enter");
    // Force a reflow so the entry animation can replay on page change.
    void sheet.offsetWidth;
    sheet.classList.add("page-enter");
  }
}

function applyZoom(): void {
  const zoom = state.zoom;
  sheetViewport.style.width = `${round(116 * zoom, 2)}px`;
  sheetViewport.style.height = `${round(156 * zoom, 2)}px`;
  sheet.style.transform = `scale(${zoom})`;
  zoomRange.value = String(zoom);
  zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
}

function setZoom(zoom: number): void {
  state.zoom = Math.min(4, Math.max(1.5, Math.round(zoom * 10) / 10));
  applyZoom();
}

// ---------------------------------------------------------------------------
// Inspector panel
// ---------------------------------------------------------------------------

function severityBadge(severity: Severity): string {
  return `<span class="badge-sev ${severity}">${SEVERITY_LABELS[severity]}</span>`;
}

function metricsHtml(issue: Issue): string {
  const metrics = issue.metrics;
  const cards: Array<[string, string]> = [];
  if (issue.bounds) {
    cards.push(["问题区域", `${round(issue.bounds.x, 1)}, ${round(issue.bounds.y, 1)} · ${round(issue.bounds.width, 1)} × ${round(issue.bounds.height, 1)} px`]);
  }
  if (metrics) {
    if (metrics.mode) cards.push(["溢出策略", metrics.mode]);
    if (metrics.scale !== undefined) {
      const percent = Math.round(metrics.scale * 1000) / 10;
      cards.push(["缩放比例", `${percent}% · ${round(8 * metrics.scale, 1)}px 字高`]);
    }
    if (metrics.usedHeight !== undefined && metrics.availableHeight !== undefined) {
      cards.push(["占用 / 可用高度", `${round(metrics.usedHeight, 1)} / ${round(metrics.availableHeight, 1)} px`]);
    }
    if (metrics.lineCount !== undefined) {
      cards.push([
        "文字行数",
        `${metrics.lineCount} 行${(metrics.forcedBreaks ?? 0) > 0 ? ` · 强制断词 ${metrics.forcedBreaks}` : ""}`,
      ]);
    }
    if (metrics.baseWidth !== undefined && metrics.pageWidth !== undefined) {
      cards.push(["换行宽度", `${metrics.baseWidth} → ${metrics.pageWidth}px · ${metrics.iterations ?? "?"} 次迭代`]);
    }
    if ((metrics.truncatedLines ?? 0) > 0) cards.push(["被截断的行", `${metrics.truncatedLines} 行`]);
  }
  if (cards.length === 0) return "";
  return `<div class="metric-grid">${cards.map(([label, value]) => `<div class="metric"><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`).join("")}</div>`;
}

function issueDetailHtml(issue: Issue): string {
  const excerpt = issue.excerpt?.trim();
  return `
    <div class="insp-head">
      <span class="insp-kicker">ISSUE · ${esc(ISSUE_CODE_LABELS[issue.code] ?? issue.code)}</span>
      ${severityBadge(issue.severity)}
    </div>
    <div class="insp-tags"><span class="tag category-${issue.category}">${esc(categoryLabel(issue.category))}</span><span class="tag">${esc(pageTypeLabel(issue.pageType))}</span></div>
    <h3 class="insp-title">${esc(issue.message)}</h3>
    ${excerpt ? `<blockquote class="excerpt">${esc(excerpt)}</blockquote>` : ""}
    ${metricsHtml(issue)}
    ${issue.suggestion ? `<div class="suggestion"><strong>修改建议</strong>${esc(issue.suggestion)}</div>` : ""}
    <div class="source"><span>来源</span><code>${esc(issue.source)}</code></div>
    <div class="insp-actions"><button type="button" class="btn tiny" data-action="clear-selection">返回本页概览</button></div>`;
}

function elementDetailHtml(element: PageElement, page: PageReport): string {
  const metrics = element.metrics;
  const cards: Array<[string, string]> = [
    ["位置", `${round(element.bounds.x, 1)}, ${round(element.bounds.y, 1)}`],
    ["尺寸", `${round(element.bounds.width, 1)} × ${round(element.bounds.height, 1)} px`],
  ];
  if (metrics) {
    cards.push(["溢出策略", metrics.mode]);
    cards.push(["缩放比例", `${Math.round(metrics.scale * 1000) / 10}% · ${round(8 * metrics.scale, 1)}px 字高`]);
    cards.push(["占用 / 可用高度", `${round(metrics.usedHeight, 1)} / ${round(metrics.availableHeight, 1)} px`]);
    cards.push(["文字行数", `${metrics.lineCount} 行`]);
    cards.push(["换行宽度", `${metrics.baseWidth} → ${metrics.pageWidth}px · ${metrics.iterations} 次迭代`]);
    if (metrics.truncatedLines > 0) cards.push(["被截断的行", `${metrics.truncatedLines} 行`]);
  }
  const patterns =
    element.kind === "pattern" && element.pattern
      ? `<div class="source"><span>图案签名</span><code>${esc(element.pattern.signatures.join("  ·  ") || "（未提供）")}</code></div>
         <p class="insp-note">图案区域只检查所占矩形是否越界或与其他元素冲突；内部笔画、节点与颜色为示意，不在检查范围内。</p>`
      : "";
  return `
    <div class="insp-head">
      <span class="insp-kicker">ELEMENT · ${esc(ELEMENT_KIND_LABELS[element.kind] ?? element.kind)}</span>
      <span class="tag role-${element.role}">${esc(element.role === "text" ? "文字" : element.role === "visual" ? "视觉" : element.role === "background" ? "背景" : "装饰")}</span>
    </div>
    <h3 class="insp-title">${esc(element.label || element.kind)}</h3>
    <div class="metric-grid">${cards.map(([label, value]) => `<div class="metric"><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`).join("")}</div>
    ${element.plain || element.content ? `<div class="source"><span>渲染文本</span><blockquote class="excerpt small">${esc(element.plain || element.content || "")}</blockquote></div>` : ""}
    ${patterns}
    <div class="source"><span>所在页面</span><code>${esc(page.source)} · 第 ${page.number} 页</code></div>
    <div class="insp-actions"><button type="button" class="btn tiny" data-action="clear-selection">返回本页概览</button></div>`;
}

function pageDetailHtml(book: BookReport, entry: EntryReport, page: PageReport): string {
  const textCount = page.elements.filter((element) => element.role === "text").length;
  const visualCount = page.elements.filter((element) => element.role === "visual").length;
  const structure = page.elements
    .filter((element) => element.role === "text" || element.role === "visual")
    .map((element) => {
      const label = element.label.length > 34 ? `${element.label.slice(0, 34)}…` : element.label;
      return `<button type="button" class="structure-item" data-action="select-element" data-element-id="${esc(element.id)}">
        <span class="structure-kind">${esc(ELEMENT_KIND_LABELS[element.kind] ?? element.kind)}</span>
        <span class="structure-label">${esc(label || "（无标题）")}</span>
        <span class="structure-pos">${round(element.bounds.x, 0)}, ${round(element.bounds.y, 0)}</span>
      </button>`;
    })
    .join("");
  const issues =
    page.issues.length > 0
      ? `<div class="insp-issues">${page.issues
          .map(
            (issue) =>
              `<button type="button" class="insp-issue" data-action="select-issue" data-issue-id="${esc(issue.id)}"><span class="sev-dot ${issue.severity}"></span><span>${esc(issue.message)}</span></button>`,
          )
          .join("")}</div>`
      : `<div class="insp-ok"><span>${iconSvg("check")}</span>本页没有发现问题</div>`;
  return `
    <div class="insp-head">
      <span class="insp-kicker">PAGE · ${esc(book.locale)}</span>
      <span class="tag">${esc(pageTypeLabel(page.type))}</span>
    </div>
    <h3 class="insp-title">${esc(entry.name)}</h3>
    <p class="insp-sub">第 ${page.number} 页 / 共 ${entry.pages.length} 页 · <code>${esc(page.type)}</code></p>
    <div class="mini-stats">
      <div><strong>${page.elements.length}</strong><span>元素</span></div>
      <div><strong>${textCount}</strong><span>文本框</span></div>
      <div><strong>${visualCount}</strong><span>视觉块</span></div>
      <div><strong>${page.issues.length}</strong><span>本页问题</span></div>
    </div>
    <div class="insp-section">
      <h4>本页问题</h4>
      ${issues}
    </div>
    <div class="insp-section">
      <h4>页面结构 <small>点击定位</small></h4>
      <div class="structure-list">${structure || '<p class="insp-note">本页没有可见的文本或视觉元素。</p>'}</div>
    </div>
    <div class="source"><span>条目 ID</span><code>${esc(entry.id)}</code></div>
    <div class="source"><span>资源来源</span><code>${esc(entry.source)} · ${esc(page.source)}</code></div>
    <p class="insp-note">提示：点击书页里的文字、占位图或红框，可以在这里查看对应元素或问题的详细信息。</p>`;
}

function renderInspector(): void {
  const report = state.report;
  const book = currentBook();
  if (!report || !book) {
    inspector.innerHTML = "";
    return;
  }
  const entry = currentEntry();
  const page = currentPage();
  if (state.selectedIssueId) {
    const issue =
      page?.issues.find((candidate) => candidate.id === state.selectedIssueId) ??
      issueIndex.find((location) => location.issue.id === state.selectedIssueId)?.issue;
    if (issue) {
      inspector.innerHTML = issueDetailHtml(issue);
      return;
    }
  }
  if (!entry || !page) {
    inspector.innerHTML = `<div class="insp-head"><span class="insp-kicker">BOOK · ${esc(book.locale)}</span></div><h3 class="insp-title">${esc(book.name)}</h3><p class="insp-note">当前没有可预览的书页；可在左侧问题列表查看结构错误。</p>`;
    return;
  }
  if (state.selectedElementId) {
    const element = page.elements.find((candidate) => candidate.id === state.selectedElementId);
    if (element) {
      inspector.innerHTML = elementDetailHtml(element, page);
      return;
    }
  }
  inspector.innerHTML = pageDetailHtml(book, entry, page);
}

// ---------------------------------------------------------------------------
// Master render
// ---------------------------------------------------------------------------

function renderAll(): void {
  const hasReport = Boolean(state.report);
  body.dataset.hasReport = hasReport ? "true" : "false";
  landing.hidden = hasReport;
  workbench.hidden = !hasReport;
  staleBanner.hidden = !(hasReport && state.stale);
  renderNotice();
  renderLayers();
  renderSummary();
  renderFilterChips();
  renderIssueList();
  if (hasReport) renderStage();
  updateStatus();
}

// ---------------------------------------------------------------------------
// Navigation & selection
// ---------------------------------------------------------------------------

function setLocation(bookIndex: number, entryIndex: number, pageIndex: number): void {
  state.current = { bookIndex, entryIndex, pageIndex };
  state.selectedIssueId = null;
  state.selectedElementId = null;
  renderAll();
}

function selectIssue(id: string): void {
  const location = issueIndex.find((item) => item.issue.id === id);
  if (!location) return;
  const entryIndex = location.entryIndex >= 0 ? location.entryIndex : 0;
  const pageIndex = location.pageIndex >= 0 ? location.pageIndex : 0;
  state.current = { bookIndex: location.bookIndex, entryIndex, pageIndex };
  state.selectedIssueId = id;
  state.selectedElementId = null;
  renderAll();
}

function selectElement(id: string): void {
  const page = currentPage();
  if (!page) return;
  const element = page.elements.find((candidate) => candidate.id === id);
  if (!element) return;
  state.selectedIssueId = null;
  state.selectedElementId = id;
  renderStage();
  renderIssueList();
  if (window.matchMedia("(max-width: 1160px)").matches) {
    inspector.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

function clearSelection(): void {
  state.selectedIssueId = null;
  state.selectedElementId = null;
  renderStage();
  renderIssueList();
}

function stepPage(delta: number): void {
  const book = currentBook();
  if (!book) return;
  const flat = flatPages(book);
  const position = flatPosition(book);
  const target = flat[position + delta];
  if (!target) return;
  setLocation(state.current.bookIndex, target.entryIndex, target.pageIndex);
}

// ---------------------------------------------------------------------------
// Uploads & scanning
// ---------------------------------------------------------------------------

async function handleUploads(uploads: UploadEntry[]): Promise<void> {
  if (uploads.length === 0 || state.uploading || state.scanning) return;
  state.uploading = true;
  setNotice("info", null);
  renderLayers();
  updateStatus();
  try {
    const result = await addBrowserFiles(state.layers, uploads);
    state.layers = result.layers;
    if (state.report) state.stale = true;
    if (result.warnings.length > 0) {
      setNotice("info", result.warnings.join(" "));
    } else if (result.addedLayers > 0) {
      setNotice("info", `已添加 ${result.addedLayers} 层，共 ${result.addedFiles} 个相关文件。`);
    }
  } catch (error) {
    setNotice("error", `导入失败：${(error as Error).message}`);
  } finally {
    state.uploading = false;
    renderAll();
  }
}

function removeLayer(index: number): void {
  if (state.uploading || state.scanning) return;
  state.layers = normalizeLayers(state.layers.filter((_, current) => current !== index));
  if (state.report) state.stale = true;
  renderAll();
}

function clearLayers(): void {
  if (state.uploading || state.scanning) return;
  state.layers = [];
  if (state.report) state.stale = true;
  setNotice("info", null);
  renderAll();
}

async function runScan(): Promise<void> {
  if (state.scanning || state.uploading || state.layers.length === 0) return;
  state.scanning = true;
  setNotice("info", null);
  updateScanButton();
  updateStatus();
  await new Promise<void>((resolve) => setTimeout(resolve, 40));
  try {
    const report = inspectLayersSafe();
    if (report.books.length === 0) {
      setNotice(
        "error",
        "没有发现任何 Patchouli 手册。请确认资源中包含 assets/<命名空间>/patchouli_books/.../book.json 或条目目录；Hex Casting 等扩展页面还需要加入对应模组 jar。",
      );
      return;
    }
    state.report = report;
    state.stale = false;
    state.category = "all";
    state.search = "";
    state.onlyCurrentPage = false;
    issueSearch.value = "";
    onlyPageCheck.checked = false;
    issueIndex = buildIssueIndex(report);
    state.selectedElementId = null;
    const first = issueIndex.find((location) => location.issue.severity === "error") ?? issueIndex[0];
    if (first) {
      state.current = {
        bookIndex: first.bookIndex,
        entryIndex: first.entryIndex >= 0 ? first.entryIndex : 0,
        pageIndex: first.pageIndex >= 0 ? first.pageIndex : 0,
      };
      state.selectedIssueId = first.issue.id;
    } else {
      state.current = { bookIndex: 0, entryIndex: 0, pageIndex: 0 };
      state.selectedIssueId = null;
    }
    lastPageKey = "";
  } catch (error) {
    setNotice("error", `检查失败：${(error as Error).message}`);
  } finally {
    state.scanning = false;
    renderAll();
  }
}

function inspectLayersSafe(): LintReport {
  // Imported lazily through the bundled core; kept as a function so the scan UI
  // can paint its loading state before the synchronous pass begins.
  return inspectLayers(state.layers, readOptions());
}

// ---------------------------------------------------------------------------
// Event wiring
// ---------------------------------------------------------------------------

document.addEventListener("click", (event) => {
  const target = event.target as Element | null;
  if (!target) return;
  const actionNode = target.closest<HTMLElement>("[data-action]");
  if (actionNode) {
    const action = actionNode.dataset.action;
    switch (action) {
      case "pick-folder":
        inputFolder.click();
        break;
      case "pick-archives":
        inputArchives.click();
        break;
      case "pick-files":
        inputFiles.click();
        break;
      case "clear-layers":
        clearLayers();
        break;
      case "remove-layer":
        removeLayer(Number(actionNode.dataset.index));
        break;
      case "scan":
        void runScan();
        break;
      case "dismiss-notice":
        setNotice("info", null);
        break;
      case "filter":
        state.category = (actionNode.dataset.category ?? "all") as CategoryFilter;
        renderFilterChips();
        renderIssueList();
        break;
      case "reset-filters":
        state.category = "all";
        state.search = "";
        state.onlyCurrentPage = false;
        issueSearch.value = "";
        onlyPageCheck.checked = false;
        renderFilterChips();
        renderIssueList();
        break;
      case "select-issue":
        if (actionNode.dataset.issueId) selectIssue(actionNode.dataset.issueId);
        break;
      case "select-element":
        if (actionNode.dataset.elementId) selectElement(actionNode.dataset.elementId);
        break;
      case "clear-selection":
        clearSelection();
        break;
      case "prev-page":
        stepPage(-1);
        break;
      case "next-page":
        stepPage(1);
        break;
      case "zoom-in":
        setZoom(state.zoom + 0.2);
        break;
      case "zoom-out":
        setZoom(state.zoom - 0.2);
        break;
      default:
        break;
    }
    return;
  }
  const sheetNode = target.closest<HTMLElement>("#sheet [data-element-id]");
  if (sheetNode?.dataset.elementId) selectElement(sheetNode.dataset.elementId);
});

dropzone.addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    inputFolder.click();
  }
});

inputFolder.addEventListener("change", () => {
  if (inputFolder.files) void handleUploads(uploadsFromFileList(inputFolder.files));
  inputFolder.value = "";
});
inputArchives.addEventListener("change", () => {
  if (inputArchives.files) void handleUploads(uploadsFromFileList(inputArchives.files));
  inputArchives.value = "";
});
inputFiles.addEventListener("change", () => {
  if (inputFiles.files) void handleUploads(uploadsFromFileList(inputFiles.files));
  inputFiles.value = "";
});

let dragDepth = 0;
function dragHasFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes("Files");
}
window.addEventListener("dragenter", (event) => {
  if (!dragHasFiles(event)) return;
  dragDepth += 1;
  dropzone.classList.add("dragging");
});
window.addEventListener("dragover", (event) => {
  if (!dragHasFiles(event)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
});
window.addEventListener("dragleave", (event) => {
  if (!dragHasFiles(event)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dropzone.classList.remove("dragging");
});
window.addEventListener("drop", (event) => {
  if (!dragHasFiles(event)) return;
  event.preventDefault();
  dragDepth = 0;
  dropzone.classList.remove("dragging");
  if (event.dataTransfer) {
    void uploadsFromDataTransfer(event.dataTransfer).then((uploads) => handleUploads(uploads));
  }
});

bookSelect.addEventListener("change", () => {
  setLocation(Number(bookSelect.value), 0, 0);
});
entrySelect.addEventListener("change", () => {
  setLocation(state.current.bookIndex, Number(entrySelect.value), 0);
});
zoomRange.addEventListener("input", () => {
  setZoom(Number(zoomRange.value));
});
chkBoxes.addEventListener("change", () => {
  state.showBoxes = chkBoxes.checked;
  sheet.classList.toggle("hide-boxes", !state.showBoxes);
});
issueSearch.addEventListener("input", () => {
  state.search = issueSearch.value;
  renderIssueList();
});
onlyPageCheck.addEventListener("change", () => {
  state.onlyCurrentPage = onlyPageCheck.checked;
  renderIssueList();
});
optMinScale.addEventListener("input", () => {
  optMinScaleOut.textContent = `${optMinScale.value}%`;
  markStale();
});
for (const input of [optLocales, optOverflow, optMinScale, optOverlapTol, optOverflowTol, optStrict, optInfo]) {
  input.addEventListener("change", markStale);
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

optMinScaleOut.textContent = `${optMinScale.value}%`;
updateScanButton();
renderAll();
