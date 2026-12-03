// rewrite 契约：把「被导入文件目录」视角的相对目标改成「总纲目录」视角。
import assert from 'node:assert/strict';
import path from 'node:path';
import { rewriteRelativePaths } from '../src/rewrite.js';

let passed = 0;
function ok(cond, msg) { assert.ok(cond, msg); passed++; }

const base = path.resolve('/proj/chapters');
const target = path.resolve('/proj');

ok(
  rewriteRelativePaths('![a](img/x.png)', base, target) === '![a](chapters/img/x.png)',
  '行内图片重写',
);
ok(
  rewriteRelativePaths('[d](../other.md)', base, target) === '[d](other.md)',
  '行内链接重写',
);
ok(
  rewriteRelativePaths('[r]: img/y.png', base, target) === '[r]: chapters/img/y.png',
  '引用式定义重写',
);
ok(
  rewriteRelativePaths('![a](https://x/y.png)', base, target) === '![a](https://x/y.png)',
  '协议链接不改写',
);
ok(
  rewriteRelativePaths('![a](/abs/y.png)', base, target) === '![a](/abs/y.png)',
  '绝对路径不改写',
);
ok(
  rewriteRelativePaths('[b](#frag)', base, target) === '[b](#frag)',
  '纯锚点不改写',
);
ok(
  rewriteRelativePaths('![a](img/x.png#f)', base, target) === '![a](chapters/img/x.png#f)',
  '保留 #fragment',
);
ok(
  rewriteRelativePaths('![a](<img/a b.png>)', base, target) === '![a](<chapters/img/a b.png>)',
  '尖括号包住含空格路径',
);
ok(
  rewriteRelativePaths('![a](img/x.png "标题")', base, target) === '![a](chapters/img/x.png "标题")',
  '保留 title',
);
ok(
  rewriteRelativePaths('`![a](img/x.png)`', base, target) === '`![a](img/x.png)`',
  '行内代码不改写',
);
ok(
  rewriteRelativePaths('```\n![a](img/x.png)\n```', base, target) === '```\n![a](img/x.png)\n```',
  'fenced code 不改写',
);
ok(
  rewriteRelativePaths('![a](img/x.png)', base, base) === '![a](img/x.png)',
  '同目录原样返回',
);

console.log(`rewrite.test.js: ${passed} asserts passed`);
