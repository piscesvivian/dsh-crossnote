// 相对路径重写：被导入文件里的图片/链接是按「被导入文件所在目录」写的，
// 但 crossnote 展开后一律按「总纲所在目录」解析（实测：chapters/a.md 的 images/x.png
// 会被解析到 <master根>/images/x.png）。所以内联前必须把相对目标重写成总纲相对路径。
//
// 覆盖：行内图片 ![alt](t)、行内链接 [t](t)、引用式定义 [id]: t。
// 跳过：行内代码、fenced code、绝对路径、协议（http/mailto/data 等）、纯锚点。

import path from 'node:path';

const FENCE_RE = /^\s*(```|~~~)/;
const PROTOCOL_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const REF_DEF_RE = /^(\s{0,3}\[[^\]]+\]:\s*)(\S+)([\s\S]*)$/;

function normalize(p) {
  return p.replace(/\\/g, '/');
}

/** 把 baseDir 下写的 rel 目标，改成 targetDir 相对写法；不应改写时返回 null。 */
function rebase(target, baseDir, targetDir) {
  const clean = target.trim();
  if (!clean) return null;
  if (clean.startsWith('#')) return null;
  if (clean.startsWith('/') || clean.startsWith('~')) return null;
  if (PROTOCOL_RE.test(clean)) return null;
  const m = clean.match(/^([^?#]+)([?#].*)?$/);
  if (!m) return null;
  const rawPath = m[1];
  const tail = m[2] || '';
  if (!rawPath) return null;
  let decoded = rawPath;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    decoded = rawPath;
  }
  const absolute = path.resolve(baseDir, decoded);
  let rel = normalize(path.relative(targetDir, absolute));
  if (!rel) return null;
  if (rawPath.endsWith('/') && !rel.endsWith('/')) rel += '/';
  return rel + tail;
}

function findClosingParen(line, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < line.length; i++) {
    const c = line[i];
    if (c === '\\') {
      i += 1;
      continue;
    }
    if (c === '(') depth += 1;
    else if (c === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** 处理 `target "title"` 与 `<target with space> "title"` 两种内层内容。 */
function rewriteLinkTarget(inner, baseDir, targetDir) {
  const lead = inner.match(/^\s*/)[0];
  const rest = inner.slice(lead.length);
  if (!rest) return inner;

  // 尖括号形式：<path with spaces>
  if (rest.startsWith('<')) {
    const close = rest.indexOf('>');
    if (close > 0) {
      const raw = rest.slice(1, close);
      const remainder = rest.slice(close + 1);
      const rebased = rebase(raw, baseDir, targetDir);
      if (rebased === null) return inner;
      return lead + `<${rebased}>` + remainder;
    }
  }

  const targetMatch = rest.match(/^(\S+)([\s\S]*)$/);
  if (!targetMatch) return inner;
  const target = targetMatch[1];
  const remainder = targetMatch[2] || '';
  const rebased = rebase(target, baseDir, targetDir);
  if (rebased === null) return inner;
  return lead + rebased + remainder;
}

/** 重写单行内的行内链接/图片目标。 */
function rewriteInline(line, baseDir, targetDir) {
  let out = '';
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === '`') {
      const fenceLen = (line.slice(i).match(/^`+/) || ['`'])[0].length;
      const close = line.indexOf('`'.repeat(fenceLen), i + fenceLen);
      if (close === -1) {
        out += line.slice(i);
        break;
      }
      out += line.slice(i, close + fenceLen);
      i = close + fenceLen;
      continue;
    }
    if (ch === ']' && line[i + 1] === '(') {
      const open = i + 1;
      const close = findClosingParen(line, open);
      if (close === -1) {
        out += ch;
        i += 1;
        continue;
      }
      const inner = line.slice(open + 1, close);
      out += '](' + rewriteLinkTarget(inner, baseDir, targetDir) + ')';
      i = close + 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * 把 text 里所有相对图片/链接目标从 baseDir 视角改写为 targetDir 视角。
 * @param {string} text
 * @param {string} baseDir 这段内容原来所在目录（被导入文件目录）
 * @param {string} targetDir 目标目录（总纲目录）
 */
export function rewriteRelativePaths(text, baseDir, targetDir) {
  if (!text) return text;
  const baseAbs = path.resolve(baseDir);
  const targetAbs = path.resolve(targetDir);
  if (baseAbs === targetAbs) return text;

  const lines = text.split('\n');
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (FENCE_RE.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const ref = line.match(REF_DEF_RE);
    if (ref) {
      const rebased = rebase(ref[2], baseAbs, targetAbs);
      if (rebased !== null) lines[i] = ref[1] + rebased + ref[3];
      continue;
    }
    lines[i] = rewriteInline(line, baseAbs, targetAbs);
  }
  return lines.join('\n');
}
