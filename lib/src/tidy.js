// crossnote 的 markdown 导出会在链接/图片目标后插入一个空格：`[a](b.md )`、`![i](x.png )`。
// CommonMark 允许这种写法，但 Typora 之外的工具、以及 diff 阅读时很脏，这里统一收敛：
// 只做「去掉 `)` 前的尾随空白」这一件事，不改变目标本身。
// 跳过 fenced code 与行内代码；含嵌套括号的目标不动（crossnote 不会产生）。

const FENCE_RE = /^\s*(```|~~~)/;
const TRAILING_WS_RE = /\]\(([^()]*?)[ \t]+\)/g;

/** 去掉 `](dest )` 里 dest 与 `)` 之间的空白。 */
export function tidyLinkTargets(text) {
  if (!text) return text;
  const lines = text.split('\n');
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (FENCE_RE.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    lines[i] = line
      .split(/(`+[^`]*`+)/g)
      .map((seg, idx) => (idx % 2 === 1 ? seg : seg.replace(TRAILING_WS_RE, ']($1)')))
      .join('');
  }
  return lines.join('\n');
}
