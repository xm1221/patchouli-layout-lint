# Patchouli Layout Lint · 手册排版体检

一个独立的 **Patchouli / Hex Casting 手册排版检查器**，同时提供 **Web 工作台** 与 **CLI**。
它不启动 Minecraft，而是依据 Patchouli 1.20.1 的真实源码规则、Minecraft 1.20.1 位图字体宽度表与 Hex Casting 的模板运行时，重建每一页的文字布局，检查：

- **文字重叠**：文字与文字、文字与视觉元素（图案、配方、物品、图片、展示框等）是否相交；
- **字号过小**：`RESIZE` 模式下 `BookTextRenderer` 为塞进页面而缩小的比例是否低于阈值；
- **内容越界**：文字、标题、图片或组件是否超出 `116 × 156` 的书页范围；
- 附带：`TRUNCATE` 截断行、缺失翻译、未知页面类型、损坏的 JSON、资源缺失等警告。

> 本项目只做静态/规则级排版检查，不替代游戏内实际截图；物品、实体、配方内部像素与任意 Java 自定义组件不在校验范围内。详见「已知近似与限制」。

## 为什么不是 hexdoc 或 Writouli

调研过现有项目后的结论：

| 项目 | 它实际做什么 | 是否满足需求 |
| --- | --- | --- |
| [hexdoc](https://github.com/object-Object/hexdoc) | 把 Hex Casting 手册导出为**网页书**的渲染/生成框架，有自己的 HTML/CSS 版式 | 否。它没有复刻 Patchouli 的 `116×156` 页面、`TextLayouter`、`RESIZE/TRUNCATE/OVERFLOW` 与配方/模板页面模型，不能作为 Patchouli 排版是否正确的依据 |
| [williambl/writouli](https://github.com/williambl/writouli) | MIT 许可的 Patchouli JSON 编辑器（`text`、`image` 等），提供文本/条目编辑 | 否。没有排版求解、文字测量或任何越界/重叠检查 |
| [VazkiiMods/Patchouli](https://github.com/VazkiiMods/Patchouli) | Patchouli 本身 | 规则来源。本项目直接对照 `1.20.1-84-FABRIC` 源码实现页面与文字模型 |
| [object-Object/HexMod](https://github.com/object-Object/HexMod)（Hex Casting） | Hex Casting 本体与手册模板 | 规则来源。读取 `hexcasting:pattern`、`manual_pattern` 等模板并模拟其 `PatternProcessor` 等变量 |

因此没有复用 hexdoc 的渲染逻辑，也没有在 Writouli 上二次开发；检查规则直接来自 Patchouli 与 Hex Casting 源码、实际资源与字体。

## 快速开始

环境要求：Node.js ≥ 20。

```powershell
cd E:\xm1221\tools\patchouli-layout-lint
npm install
npm run build          # 构建 dist/cli.js 与 dist/web
npm test               # 50 项单元/集成测试
npm run check          # typecheck + test + build
```

### 1. Web 工作台

```powershell
node dist/cli.js serve                 # http://127.0.0.1:4173/
node dist/cli.js serve --port 8080     # 指定端口
npm run dev:web                        # 开发模式（Vite HMR）
```

使用流程：

1. 在左侧「资源栈」先添加依赖模组：`hexcasting-common-*.jar`、`Patchouli-*.jar`（IDE 构建产物在 `build/libs/`，本机 Gradle 缓存在 `~/.gradle/caches/modules-2/files-2.1/...`）。
2. 再添加你的手册资源文件夹，例如 `common/src/main/resources`（也可以直接添加资源根目录或包含 `assets/` 的整个目录）。
3. 资源栈**从下到上优先级递增**：后加入的层覆盖同名文件，和游戏内资源包覆盖顺序一致。左侧用 `0, 1, 2…` 标示优先级，可逐层移除。
4. 语言留空即可：自动发现**手册目录里出现的语言**，加上**后加入的手写资源层所带 `lang/*.json` 的语言**。例如 MieHexRevolution 项目层带 `en_us / lzh / zh_cn` 三份语言文件，留空就会扫描这三种语言；也可以显式填写 `en_us,zh_cn` 只扫列出的语言。最小字号比例、溢出策略、容差与严格翻译按需调整。
5. 点击「开始检查」。左侧问题列表可按类别筛选和搜索；点击问题会跳转到对应书页，在 `116 × 156` 逻辑坐标的羊皮纸预览上高亮问题框；右侧检查器展示缩放比例、占用/可用高度、行数、迭代次数、摘录与修改建议。点击书页里的文字或占位组件可查看元素详情。

导入方式支持：拖入任意位置（文件夹会递归展开）、「文件夹」选择目录、「JAR / ZIP」选择压缩包、「资源文件」多选散文件。所有文件都在浏览器本地解析，不会上传。

**语言键如何解析**：`book.json` 的 `i18n` 为 `true` 时，条目名、分类名、标题、正文、模板文本、物品与配方标题都按键查语言表——先汇总所有层的 `en_us`，再用目标语言（所有命名空间）覆盖；目标语言缺键时保留 `en_us`，仍缺才报 `missing-translation`。`i18n` 为 `false` 时与 Patchouli 一样按字面文本处理。只导入附加包资源而没有任何 `book.json` 时（例如只拖入 MieHexRevolution 的 `resources` 目录），这个隐式手册按 `i18n: true` 宽松回退，让语言键照常解析；依赖基础模组模板的页面会报 `unknown-page`。

### 2. CLI

```powershell
# 文本报告
node dist/cli.js inspect .\common\src\main\resources `
  --mod-jar .\libs\Patchouli-1.20.1-84-FABRIC.jar `
  --mod-jar .\libs\hexcasting-common-1.20.1-0.11.4.jar `
  --locale en_us,zh_cn

# JSON 报告写文件（不内嵌贴图，体积小）
node dist/cli.js inspect .\common\src\main\resources `
  --mod-jar .\libs\Patchouli-1.20.1-84-FABRIC.jar `
  --mod-jar .\libs\hexcasting-common-1.20.1-0.11.4.jar `
  --locale en_us,zh_cn --format json --out reports\miehex.json

# 只校验自己的条目：提高阈值或强制策略，用于 CI
node dist/cli.js inspect .\common\src\main\resources `
  --mod-jar .\libs\hexcasting-common-1.20.1-0.11.4.jar `
  --locale zh_cn --min-scale 0.85 --overflow-mode TRUNCATE --fail-on error
```

也可以直接运行源码：

```powershell
npm run dev:cli -- inspect <资源路径...> --mod-jar <jar> --format text
```

`npm link` 或全局安装后可使用 `patchouli-lint` / `hexbook-lint` 命令。

#### `inspect` 选项

| 选项 | 说明 |
| --- | --- |
| `路径...` | 目录、`.jar` 或 `.zip`，可多个；后面的层优先级更高。 |
| `--mod-jar <文件>` | 依赖模组 jar，可重复。优先级低于位置参数中的手写资源。 |
| `--locale <列表>` | 逗号分隔，如 `en_us,zh_cn`，只扫描列出的语言。不传则自动发现：手册 `entries/templates/categories` 目录出现的语言 ∪ 高于 `book.json` 所在层的资源层里 `lang/*.json` 提供的语言（即你后加的手写资源层实际维护的翻译）；若没有更高层提供语言文件，则退回 `book.json` 所在层自带的语言。`en_us` 条目 JSON 会作为其它语言的回退；语言文件先读 `en_us` 再读目标语言覆盖。 |
| `--format <text\|json>` | 输出格式，默认 `text`。 |
| `--out <文件>` | 写入文件（自动创建目录），默认 stdout。 |
| `--min-scale <0.05-1>` | 允许的最小文字缩放比例，默认 `0.85`（8px 字高不低于约 6.8px）。 |
| `--overlap-tolerance <px>` | 重叠宽/高需同时超过该值才报告，默认 `0.75`。 |
| `--overflow-tolerance <px>` | 允许的越界像素，默认 `0.75`；顶部允许到 `y = -8` 以容纳无标题正文的负起点。 |
| `--overflow-mode <RESIZE\|TRUNCATE\|OVERFLOW>` | **强制覆盖** `book.json` 的 `text_overflow_mode` 与默认值；不传时跟随书配置，未配置则 `RESIZE`。 |
| `--strict-translations` | 缺失翻译从 `warning` 提升为 `error`。 |
| `--no-info` | 不输出 `info` 级问题。 |
| `--embed-textures` | 在 JSON 的 `textures` 中内嵌 `data:` URL 贴图（Web 预览默认内嵌，CLI 默认关闭）。 |
| `--fail-on <error\|warning\|never>` | 达到该严重级别时退出码为 `1`，默认 `error`；`never` 永远为 `0`（仍输出报告）。 |
| `--quiet` | 配合 `--out` 时不打印“已写入…”提示。 |

退出码：`0` 正常（未达到失败阈值）；`1` 达到 `--fail-on` 阈值；`2` 参数、路径或运行错误（例如没有发现任何手册）。

### 3. `serve`

```powershell
node dist/cli.js serve [--port 4173] [--host 127.0.0.1] [--dir dist/web]
```

启动一个只读静态服务器托管构建好的 Web 工作台，带 MIME、SPA 回退与目录穿越防护，仅监听本机回环地址。需要先 `npm run build:web`。

## 检查规则（对齐 Patchouli 1.20.1-84-FABRIC 源码）

### 页面与文字

- 页面逻辑尺寸 `116 × 156`；正文行高 `9`、位图字高 `8`；正文默认起点 `(0, -4)`、有标题为 `(0, 12)`、第一页为 `(0, 22)`。
- 字宽表 `src/core/data/fontWidths.ts` 由 `scripts/generate-font-widths.py` 从 Minecraft 1.20.1 客户端资源生成；粗体每个可见字符多 1px；Unicode 缺省 9px、空格 4px。
- Patchouli 文本命令：`$(0)`–`$(f)`、`$(#rgb)`/`$(#rrggbb)`、`$(l)`/`$(bold)`、`$(o)`/`$(italic)`、`$(n)`/`$(underline)`、`$(m)`/`$(strike)`、`$(k)`/`$(obf)`、`$()`/`$(reset)`、`$(br)`/`$(br2)`/`$(p)`、`$(li)`、`$(l:...)`、`$(/l)`、`$(t:...)`、`$(/t)`、`$(c:...)`、`$(/c)`、宏，以及 `§` 格式码。未知命令按原样保留。
- 排版与 Patchouli `TextLayouter` / `BookTextRenderer` 对应：
  - `RESIZE`：按 `pageWidth = 1 + min(smallestOverstep, ⌊baseWidth × overflow⌋)` 反复放宽内部换行宽度，缩放 `baseWidth / pageWidth`，并以首词为原点映射坐标。页面可能“通过越界检查”但缩到很小——所以单独检查字号。
  - `TRUNCATE`：保持比例 1，丢弃 `y + lineHeight > 156` 的词；被丢弃的行报告 `text-truncated`。
  - `OVERFLOW`：保持比例 1，放任文字超出页面高度并报告 `text-overflow`。
- 与 Patchouli 一致，换行保留行尾空格宽度，因此原始行宽可能略大于 `pageWidth`；**行尾空白不绘制字形，不计入可见墨水边界**（下划线样式除外）。这避免了把带尾随空格的正常行误报为越界。
- `BookTextRenderer` 的无标题页面 `y = -4`、页眉 `-6` 等负坐标在允许范围内，不视为越界。

### 内置页面

- `patchouli:text` / `link`：第一页显示条目名作页眉与分隔线，正文 `y=22`；后续带 `title` 页眉 `y=0`、正文 `y=12`；无标题正文 `y=-4`。
- 配方族（统一模拟 `PageDoubleRecipe`）：
  - `patchouli:crafting`：`recipeY=4`、`getRecipeHeight()=78`、贴图原点 `(7,2)` 尺寸 `100×62`。单配方正文 `y=4+78-13=69`，双配方且第二标题为空时正文 `y=137`；两个输出不同的标题时 `textY=147` 且 `getTextHeight()+10 < 156` 不成立，**Patchouli 不渲染 `page.text`**，检查器也不渲染。
  - 双配方第二标题为空的条件：`title` 非空，或两个配方输出同名；否则第二标题非空，标题位于 `secondY-10`，贴图位于 `secondY-2`。
  - `smelting` / `blasting` / `smoking` / `campfire_cooking` / `stonecutting`：`getRecipeHeight()=45`，贴图 `96×24` 于 `(9,4)`，单配方正文 `y=36`。
  - `smithing`：`getRecipeHeight()=60`，贴图 `96×43` 于 `(9,4)`，单配方正文 `y=51`。
  - 配方输出名从 `data/<ns>/recipes|recipe/<path>.json` 的 `result` 解析并查语言表；解析不到时标题留空（不影响配方占位范围）。若 `recipe` 读取失败而 `recipe2` 存在，Patchouli 会把后者提升到第一位；工具在未运行游戏的情况下把给出的 id 都视作可加载。
- `spotlight`（展示物 `y=40`）、`image`（`106×106` 于 `(5,7)`，正文 `y=120`）、`entity` / `multiblock`（展示框 `106×106` 于 `(5,7)`，正文 `y=115`）、`relations`（`y=22+11×条目数`）、`quest`（`y=22`）。

### 模板与 Hex Casting

- 读取 `assets/<ns>/patchouli_books/<book>/<locale>/templates/*.json`，目标语言缺失时回退 `en_us`。
- `hexcasting:pattern` → `pattern.json`，`manual_pattern`、`manual_pattern_nosig`、`crafting_multi`、`brainsweep` 等同样按模板文件解析；也可在页面显式指定 `template`。
- 模板组件：`patchouli:header`、`separator`、`text`、`image`、`frame`、`item`、`entity`、`tooltip`、`custom`。`x/y = -1` 的默认位置、`max_width`、`line_height`、`scale`、`centered`、`color` 按 Patchouli 语义处理。
- 变量插值：`#var`、`#var#`、内联 `文字#var#文字`、函数 `->inv`、`->exists`、`->i18n`、`->lower`、`->upper`、`->trim`、`->capital`、`->fcapital`，`guard` 为假时跳过组件。
- 内置 `PatternProcessor` / `MultiCraftingProcessor` / `BrainsweepProcessor` 的常用变量：`translation_key`、`has_signature`、`heading`、`shapeless`、`header`、`recipe` 等。`hexcasting:pattern` 的 `custom` 图案区域占 `(0,16,116,64)`，签名行 `y=80`，正文 `y=89`。

### 问题代码

| code | 类别 | 默认级别 | 说明 |
| --- | --- | --- | --- |
| `text-overlap` | overlap | error | 文字与文字的词矩形相交超过容差 |
| `text-asset-overlap` | overlap | error | 文字词矩形与视觉元素（`visual`）矩形相交 |
| `font-too-small` | small-text | error | `RESIZE` 比例低于 `minScale` |
| `text-overflow` | overflow | error | 文字/标题超出页面左右或底部 |
| `box-overflow` | overflow | error | 视觉组件越界 |
| `text-truncated` | overflow | error | `TRUNCATE` 截掉了行 |
| `missing-translation` | content | warning（严格模式 error） | 翻译键不存在 |
| `unknown-page` | structure | warning | 未注册的内置页面与模板，按普通文本回落 |
| `invalid-json` | structure | error | 条目或模板 JSON 解析失败 |

**为什么许多 Hex Casting 页报 `text-overlap`？** 官方 `pattern.json` / `manual_pattern.json` 把签名行放在 `y=80`，正文放在 `y=89`，默认行高 9。当 `input → output` 签名超过 116px 时会像普通正文一样折行，第二行落在 `y=89`，正好与正文第一行重叠。


## 架构

```
src/core/          纯 TypeScript、浏览器与 Node 共用
  types.ts         页面/元素/问题/报告/设置类型与 Patchouli 常量
  font.ts          字宽测量 + 生成的字宽表 data/fontWidths.ts
  text.ts          宏与格式命令解析、换行、RESIZE/TRUNCATE/OVERFLOW
  books.ts         发现手册、资源栈语言合并、条目与模板加载
  layout.ts        内置页面模型、配方几何、模板运行时、重叠/越界/字号检查
  inspect.ts       汇总报告、阈值、统计、贴图内嵌
  assets.ts        分层 AssetStore（高优先级覆盖低优先级）
  paths.ts         assets/ 与 data/ 路径归一化及相关性过滤
src/node/sources.ts  目录 / jar / zip 递归加载（fflate）
src/cli/index.ts     命令行：inspect / serve、文本与 JSON 输出、退出码
src/web/             浏览器端
  index.html         单页工作台结构
  styles.css         深色编辑台 + 羊皮纸页面预览样式
  main.ts            状态、导入、扫描、筛选、逐页预览与检查器渲染
  files.ts           浏览器端文件夹/JAR/ZIP/拖放加载与分层
tests/               node:test + tsx：50 项测试
scripts/
  build-cli.mjs      esbuild 打包 CLI（仅外部依赖 fflate）
  generate-font-widths.py  从 Minecraft 1.20.1 资源生成字宽表
```

浏览器直接复用 `src/core`，没有服务端扫描接口；CLI 使用同一套核心，因此 Web 与 CLI 的规则和结果一致（Web 额外内嵌贴图用于预览）。

## 已知近似与限制

- **非实际游戏渲染**：结果是源码规则级预估，不调用 Minecraft 客户端；字形外观、抗锯齿与最终截图由游戏/浏览器字体决定。预览里的文字用本机字体按测得宽度做水平校准，仅用于判断位置与间距。
- **换行边界**：Patchouli 使用 Java `BreakIterator.getLineInstance(locale)`；本项目用 Unicode 空白 + CJK/标点禁则的启发式实现，正常中英文文本与实测结果一致，但极少数语言/标点组合可能有 1 词差异。
- **列表缩进**：`$(li)` 的行首间距、花式项目符号做了近似；普通段落/Hex 签名/正文不受影响。
- **配方**：不执行配方管理器；仅解析 `data/<ns>/recipes|recipe/<path>.json` 的 `result.item|id` 与语言表。无法解析输出时标题留空，双配方是否显示正文按“第二标题非空”处理（常见情况），同名输出与自定义标题精确处理。
- **模板 `include`**：未实现 Patchouli 的 `TemplateInclusion` 变量作用域合并（Hex Casting 自带模板与 MieHexRevolution 当前模板均未使用 `include`）；遇到使用 `include` 的第三方模板会缺少被包含组件，建议对照游戏确认。
- **自定义组件**：只识别图案类 `custom`（`AbstractPatternComponent`、`ManualPatternComponent`、`LookupPatternComponent` 等）并占用 `(0,16,116,64)`；其它 Java 自定义组件按占位矩形 `width×height` 处理或跳过，不执行其渲染代码。未知的任意自定义 `IComponentProcessor` 只做通用变量查找，不执行 Java 逻辑。
- **占位图与内部像素**：配方、图案、物品、实体、多方块、展示框在预览中为示意占位；不校验图案笔画是否正确、配方材料是否合法、图片像素是否越界。只有 `patchouli:image` 等带 GUI 贴图资源的元素会在报告中内嵌真实贴图。
- **资源范围**：只加载手册相关 JSON、语言文件、配方结果 JSON 与 `textures/gui/` 贴图；不解析模型、方块状态、物品贴图或完整 KubeJS/数据包。第三方模组若以非标准路径提供手册，需要把其资源展开为目录后添加。
- **语言与条目回退**：条目 ID 集合以 `en_us` 的 `entries/` 为主（缺失时用目标语言）；目标语言不存在条目 JSON 时回退 `en_us` 文件并用目标语言翻译。不模拟游戏内语言切换后的资源重载细节。
- **语言文件容错**：语言 JSON 按严格 JSON 解析，坏文件整份跳过（与 Minecraft 使用的 Gson 一致；Gson 的宽松模式不接受缺失的逗号）。例如上游 `Patchouli-1.20.1-84-FABRIC.jar` 的 `assets/patchouli/lang/zh_cn.json` 第 98 行附近缺逗号，其中约 150 个 Patchouli 界面词条会回退到 `en_us`；手册正文、条目名与物品名不受影响。
- **隐式手册的 `i18n` 回退**：仅当所有导入层都没有 `book.json` 时才按 `i18n: true` 处理；存在显式 `book.json` 但未写 `i18n` 时，与 Patchouli 源码一致按 `false` 处理。
- **性能**：扫描在浏览器主线程同步执行（大项目可到数百毫秒），尚未移到 Web Worker。

## 许可

[MIT](./LICENSE)。Patchouli 与 Hex Casting 的源码/资源归各自作者所有；本仓库不包含它们的代码或素材，字宽表只保存从 Minecraft 1.20.1 字体度量推导出的数值。
