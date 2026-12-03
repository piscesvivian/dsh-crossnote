// merge 契约：output 不得等于 source（否则合并结果会覆盖总纲、丢掉 @import）。
// 这个守卫在 crossnote 装载之前触发，所以不需要真实依赖即可验证。
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { merge } from '../src/merge.js';

let passed = 0;
function ok(cond, msg) { assert.ok(cond, msg); passed++; }

await assert.rejects(
  () => merge({ source: 'a.md', output: './a.md' }),
  /不能与 source 相同/,
);
passed++;

await assert.rejects(() => merge({ source: 'a.md' }), /source 与 output 均为必填/);
passed++;

// 相对/绝对混写也要挡住
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cnx-merge-'));
try {
  const src = path.join(root, 'master.md');
  await fs.writeFile(src, '# M\n', 'utf8');
  let rejected = false;
  try {
    await merge({ source: src, output: path.join(root, '.', 'master.md') });
  } catch (err) {
    rejected = /不能与 source 相同/.test(err.message);
  }
  ok(rejected, '绝对路径规范化后同文件被拒');
} finally {
  await fs.rm(root, { recursive: true, force: true });
}

console.log(`merge.test.js: ${passed} asserts passed`);
