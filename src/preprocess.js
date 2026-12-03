// 导出前源码预处理：
// 1) 把每个 @import 指向的文件复制成 staging 里的「生成副本」，在副本上完成
//    章节切片 / 改名 / 标题降级（这些 crossnote 原生不支持）；
// 2) 把副本里的相对图片/链接重写为「总纲目录」相对路径 —— 实测 crossnote 展开
//    导入内容后一律按总纲目录解析相对目标，不按被导入文件目录，不重写就会丢图；
// 3) 递归处理被导入文件自身的 @import，并做循环导入检测。
//
// 之所以在副本上做：crossnote 解析 #hash 时会重新切片，改过标题的副本再切片会失败，
// 所以副本指令一律去掉 #hash，切片在本层一次做完。
//
// 两类相对路径的基准不同（实测）：
//   - @import 的路径：相对「当前文件所在目录」
//   - 图片/链接：相对「总纲所在目录」

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseDirectives } from './directive.js';
import { rewriteRelativePaths } from './rewrite.js';

const FENCE_RE = /^\s*(```|~~~)/;
const GEN_DIR = '.dsh-gen';

/** 把标题行 `#{1,6} ` 降级 n 级，clamp 到 1..6；跳过 fenced code。 */
export function demoteHeadings(lines, n) {
  if (!n) return lines.join('\n');
  let inFence = false;
  return lines
    .map((line) => {
      if (FENCE_RE.test(line)) {
        inFence = !inFence;
        return line;
      }
      if (inFence) return line;
      const m = line.match(/^(#{1,6})(\s+.*)$/);
      if (!m) return line;
      const level = Math.min(6, Math.max(1, m[1].length + n));
      return '#'.repeat(level) + m[2];
    })
    .join('\n');
}

/** 把主标题（第一个标题）改名；跳过 fenced code 与 YAML front matter。 */
export function renameMainHeading(text, name) {
  const lines = text.split('\n');
  let inFence = false;
  let seenFrontMatter = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i === 0 && line.trim() === '---') {
      seenFrontMatter = true;
      continue;
    }
    if (seenFrontMatter && line.trim() === '---') {
      seenFrontMatter = false;
      continue;
    }
    if (seenFrontMatter) continue;
    if (FENCE_RE.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = line.match(/^(#{1,6})(\s+.*)$/);
    if (m) {
      lines[i] = `${m[1]} ${name}`;
      break;
    }
  }
  return lines.join('\n');
}

/** 依据 #slug 粗切章节（回退：整个文件）。 */
export function sliceByHeading(text, hash) {
  if (!hash) return text;
  const lines = text.split('\n');
  const headings = [];
  let inFence = false;
  lines.forEach((line, i) => {
    if (FENCE_RE.test(line)) {
      inFence = !inFence;
      return;
    }
    if (inFence) return;
    const m = line.match(/^(#{1,6})\s+(.+)$/);
    if (m) headings.push({ i, level: m[1].length, text: m[2].trim() });
  });
  const norm = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
  const target = headings.find((h) => norm(h.text) === norm(hash));
  if (!target) return text; // 找不到就退化为整文件
  const end = headings.find((h) => h.i > target.i && h.level <= target.level);
  return lines.slice(target.i, end ? end.i : lines.length).join('\n');
}

/**
 * 预处理 master.md。
 * @returns {{masterContent:string, stagingDir:string, cleanup:()=>Promise<void>}}
 */
export async function preprocess(masterPath, { tmpRoot } = {}) {
  const masterAbs = path.resolve(masterPath);
  const masterDir = path.dirname(masterAbs);
  const stagingDir = await fs.mkdtemp(path.join(tmpRoot || os.tmpdir(), 'dsh-crossnote-'));
  await copyDir(masterDir, stagingDir);

  const ctx = { masterDir, stagingDir, counter: 0, stack: [masterAbs] };

  const stagedMaster = path.join(stagingDir, path.basename(masterAbs));
  const masterContent = await inlineDirectives(
    await fs.readFile(masterAbs, 'utf8'),
    masterAbs, // 源文件绝对路径（解析 @import 用）
    stagingDir, // 这段内容在 staging 中的落点目录（生成相对路径用）
    ctx,
  );
  await fs.writeFile(stagedMaster, masterContent, 'utf8');

  return {
    masterContent,
    stagingDir,
    cleanup: () => fs.rm(stagingDir, { recursive: true, force: true }),
  };
}

/**
 * 把内容里的每个 @import 换成指向生成副本的普通指令。
 * @param {string} content
 * @param {string} srcFileAbs  这段内容原始所在文件（@import 相对它解析）
 * @param {string} outDirAbs   这段内容将落在 staging 的哪个目录（生成相对路径基准）
 * @param {object} ctx
 */
async function inlineDirectives(content, srcFileAbs, outDirAbs, ctx) {
  const directives = parseDirectives(content);
  if (!directives.length) return content;
  let out = content;
  for (const d of directives.slice().reverse()) {
    const genAbs = await buildVariant(d, srcFileAbs, ctx);
    const target = path.relative(outDirAbs, genAbs).replace(/\\/g, '/');
    const replacement = d.comment ? `<!-- @import "${target}" -->` : `@import "${target}"`;
    out = out.slice(0, d.start) + replacement + out.slice(d.end);
  }
  return out;
}

/** 生成某个 import 的副本，返回副本绝对路径（位于 staging/.dsh-gen/）。 */
async function buildVariant(d, srcFileAbs, ctx) {
  const srcAbs = path.resolve(path.dirname(srcFileAbs), d.path);
  if (ctx.stack.includes(srcAbs)) {
    const chain = [...ctx.stack, srcAbs].map((p) => path.basename(p)).join(' -> ');
    throw new Error(`检测到循环导入：${chain}`);
  }

  let text;
  try {
    text = await fs.readFile(srcAbs, 'utf8');
  } catch (err) {
    throw new Error(`无法读取导入文件 ${d.path}（解析为 ${srcAbs}）：${err.message}`);
  }

  if (d.hash) text = sliceByHeading(text, d.hash);
  if (d.as) text = renameMainHeading(text, d.as);
  if (d.demote) text = demoteHeadings(text.split('\n'), d.demote);

  const genAbs = path.join(ctx.stagingDir, GEN_DIR, `${ctx.counter++}.md`);
  await fs.mkdir(path.dirname(genAbs), { recursive: true });

  ctx.stack.push(srcAbs);
  try {
    // 图片/链接：被导入文件目录视角 → 总纲目录视角
    text = rewriteRelativePaths(text, path.dirname(srcAbs), ctx.masterDir);
    // 被导入文件自身的 @import 递归处理；它的落点是 .dsh-gen/
    text = await inlineDirectives(text, srcAbs, path.dirname(genAbs), ctx);
  } finally {
    ctx.stack.pop();
  }

  await fs.writeFile(genAbs, text, 'utf8');
  return genAbs;
}

async function copyDir(src, dst) {
  await fs.mkdir(dst, { recursive: true });
  for (const entry of await fs.readdir(src, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    if (entry.name === GEN_DIR || entry.name.startsWith('dsh-crossnote-')) continue;
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) await copyDir(s, d);
    else if (entry.isFile()) await fs.copyFile(s, d);
  }
}
