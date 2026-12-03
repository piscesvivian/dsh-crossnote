# dsh-crossnote

基于 [crossnote](https://github.com/shd101wyy/crossnote)（Markdown Preview Enhanced 的底层引擎）二次开发的 DSH 插件：把多个 Markdown 碎片文件合并导出为**单个纯 `.md`**，可直接用 Typora 打开并由 Typora 导出 PDF。

## 为什么

- AI 写长文档时把单文件控制在 ~500 行更好，但需要"总纲 + 章节文件"的整体视角。
- Typora 没有原生 include，Markdown Extended 不可移植；最终产物必须是标准 `.md`。
- crossnote 原生已支持：整文件 `@import`、`#heading` 章节切片、图片/相对链接重写、纯 `.md` 导出。
- 但原生**不支持标题降级与章节改名**，且有数学/图表栅格化副作用。本插件补齐这两点。

## 语法

```md
@import "chapters/intro.md"
@import "chapters/design.md#架构设计"

<!-- @import "chapters/api.md#概述" { as="系统概览", demote=1 } -->
```

- `as="新标题"`：把导入章节的主标题改名。
- `demote=N`：导入内容所有标题下移 N 级（clamp 到 1..6）。
- 支持递归 `@import`（被导入文件里还能再 import），并检测循环导入、给出链路错误。
- 两种写法等价：裸 `@import` 行，或 `<!-- @import -->` 注释形式。

> ⚠️ crossnote 会剥离普通 HTML 注释，所以本插件在**导出前**改写源码副本实现 as/demote/递归/路径重写，不依赖导出后处理。

## 路径语义（实测结论，容易踩）

crossnote 展开 import 后，**被导入文件里的相对图片/链接一律按「总纲所在目录」解析**，不是按被导入文件目录。本插件在展开前把每个导入副本里的相对目标重写成总纲相对路径，所以：

| 写法位置 | 相对谁解析 |
| --- | --- |
| `@import "chapters/a.md"` 的路径 | 当前文件所在目录 |
| 被导入内容里的 `![](img/x.png)` | 会被重写成 `chapters/img/x.png`（总纲相对） |

绝对路径、协议链接（`http:`/`data:` 等）、纯锚点 `#frag` 不改写；fenced code 与行内代码内的内容不动。

## DSH 使用

安装为 workspace bundle 后，Agent 可调用两个工具：

```
工具：crossnote_merge
参数：{ "source": "master.md", "output": "book.md" }

工具：crossnote_export
参数：{ "source": "master.md", "format": "pdf" }   // markdown | html | pdf | pdf-prince | epub
```

- `crossnote_merge` 只做 `.md` 合并；`output` 不能等于 `source`（防止写回总纲、丢掉 `@import`）。
- 缺外部工具时 `crossnote_export` 立刻返回 `{ reason: 'tool-missing', tool, warnings }`，不会挂起，也不会去 npx 装东西。
- Mermaid/PlantUML 围栏在导出期间被临时占位、导出后原样还原，避免触发无头浏览器下载。

## 独立调用（Node）

```js
import { merge } from './src/merge.js';
import { renderMdx } from './src/render.js';

await merge({ source: 'master.md', output: 'book.md' });
const { html } = await renderMdx('C:/abs/master.md');
```

依赖：`npm install`（`crossnote@^0.9.44` + `dompurify`，Node >= 18.17）。

## 文档

- [PRD](docs/PRD.md)
- 调研报告：[01 工具横评](research/01-include-tools.md)、[02 Rust/Typora](research/02-rust-typora.md)、[03 Rust 复用](research/03-rust-reuse.md)、[04 crossnote](research/04-crossnote.md)、[05 预览扩展](research/05-dsh-preview-extension.md)、[06 导出能力](research/06-crossnote-exports.md)、[07 Client↔Host RPC](research/07-client-host-rpc.md)

## License

Apache-2.0——见 [LICENSE](LICENSE)。本插件依赖 crossnote（NCSA 许可），不复制其源码。
