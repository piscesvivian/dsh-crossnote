// preprocess 契约：镜像总纲目录 + 展开 @import + as/demote/#hash + 相对路径重写 + cleanup。
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  preprocess,
  demoteHeadings,
  renameMainHeading,
  sliceByHeading,
} from '../src/preprocess.js';

let passed = 0;
function ok(cond, msg) { assert.ok(cond, msg); passed++; }

ok(demoteHeadings(['# A', '## B'], 1) === '## A\n### B', 'demoteHeadings');
ok(demoteHeadings(['##### A'], 3) === '###### A', 'demoteHeadings clamp 到 6');
ok(renameMainHeading('# 旧标题\n正文', '新标题').startsWith('# 新标题'), 'renameMainHeading');
ok(renameMainHeading('---\ntitle: x\n---\n# 旧标题', '新').includes('# 新'), 'renameMainHeading 跳过 front matter');
const sliced = sliceByHeading('# A\na1\n## B\nb1\n# C\nc1', 'B');
ok(sliced.includes('b1') && !sliced.includes('c1'), 'sliceByHeading 取章节');
ok(sliceByHeading('# A\na1', '不存在的标题') === '# A\na1', 'sliceByHeading 找不到时退化为整文件');

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cnx-test-'));
try {
  await fs.writeFile(
    path.join(root, 'master.md'),
    '# 总纲\n@import "./child.md" { as="子章", demote=1 }\n',
  );
  await fs.writeFile(path.join(root, 'child.md'), '# 子标题\n正文\n<img src="./pic.png">\n');
  await fs.writeFile(path.join(root, 'pic.png'), 'PNGDATA');

  const pre = await preprocess(path.join(root, 'master.md'), { tmpRoot: os.tmpdir() });
  ok(pre.stagingDir && pre.stagingDir.startsWith(os.tmpdir()), 'staging 目录创建');
  const stagedMaster = await fs.readFile(path.join(pre.stagingDir, 'master.md'), 'utf8');
  ok(!stagedMaster.includes('as="子章"') && !stagedMaster.includes('demote=1'), '入口扩展属性已被剥离');
  ok(stagedMaster.includes('.dsh-gen/0.md'), '入口 @import 已被改写为生成副本');

  const genPath = path.join(pre.stagingDir, '.dsh-gen', '0.md');
  const gen = await fs.readFile(genPath, 'utf8');
  ok(gen.includes('## 子章'), 'as 改名 + demote 降级同时生效于副本');
  ok(!gen.includes('#hash'), '副本指令不带 hash');

  const files = await fs.readdir(pre.stagingDir);
  ok(files.includes('pic.png'), '相对图片被镜像');

  await pre.cleanup();
  let gone = false;
  try { await fs.stat(pre.stagingDir); } catch { gone = true; }
  ok(gone, 'cleanup 删除 staging 目录');
} finally {
  await fs.rm(root, { recursive: true, force: true });
}

// 子目录被导入文件：相对图片必须重写为总纲相对路径（缺陷 B 回归）
const root2 = await fs.mkdtemp(path.join(os.tmpdir(), 'cnx-test2-'));
try {
  await fs.mkdir(path.join(root2, 'chapters'), { recursive: true });
  await fs.mkdir(path.join(root2, 'chapters', 'img'), { recursive: true });
  await fs.writeFile(
    path.join(root2, 'master.md'),
    '# 总纲\n@import "chapters/a.md"\n',
  );
  await fs.writeFile(
    path.join(root2, 'chapters', 'a.md'),
    '# A\n\n![本地图](img/local.png)\n\n[外链](../other.md)\n\n[绝对](https://x.com/y.png)\n',
  );
  await fs.writeFile(path.join(root2, 'chapters', 'img', 'local.png'), 'PNG');

  const pre2 = await preprocess(path.join(root2, 'master.md'), { tmpRoot: os.tmpdir() });
  const gen2 = await fs.readFile(path.join(pre2.stagingDir, '.dsh-gen', '0.md'), 'utf8');
  ok(gen2.includes('![本地图](chapters/img/local.png)'), '子目录图片重写为总纲相对路径');
  ok(gen2.includes('[外链](other.md)'), '向上跳一级的相对链接重写');
  ok(gen2.includes('[绝对](https://x.com/y.png)'), '协议链接不被改写');
  await pre2.cleanup();
} finally {
  await fs.rm(root2, { recursive: true, force: true });
}

// 嵌套 import + 循环导入
const root3 = await fs.mkdtemp(path.join(os.tmpdir(), 'cnx-test3-'));
try {
  await fs.mkdir(path.join(root3, 'sub'), { recursive: true });
  await fs.writeFile(path.join(root3, 'master.md'), '# M\n@import "sub/a.md"\n');
  await fs.writeFile(path.join(root3, 'sub', 'a.md'), '# A\n@import "b.md"\n');
  await fs.writeFile(path.join(root3, 'sub', 'b.md'), '# B\nb body\n');

  const pre3 = await preprocess(path.join(root3, 'master.md'), { tmpRoot: os.tmpdir() });
  const genA = await fs.readFile(path.join(pre3.stagingDir, '.dsh-gen', '0.md'), 'utf8');
  ok(/@import "\.\.\/\.dsh-gen\/1\.md"/.test(genA) || /@import ".*1\.md"/.test(genA), '嵌套 import 递归改写');
  const genB = await fs.readFile(path.join(pre3.stagingDir, '.dsh-gen', '1.md'), 'utf8');
  ok(genB.includes('b body'), '嵌套被导入文件内容存在');
  await pre3.cleanup();

  // 循环：a -> b -> a
  await fs.writeFile(path.join(root3, 'sub', 'b.md'), '# B\n@import "a.md"\n');
  let circular = null;
  try {
    await preprocess(path.join(root3, 'master.md'), { tmpRoot: os.tmpdir() });
  } catch (err) {
    circular = err;
  }
  ok(circular && /循环导入/.test(circular.message), '循环导入被检测并报错');
} finally {
  await fs.rm(root3, { recursive: true, force: true });
}

// 缺文件时给出可读错误
const root4 = await fs.mkdtemp(path.join(os.tmpdir(), 'cnx-test4-'));
try {
  await fs.writeFile(path.join(root4, 'master.md'), '# M\n@import "nope.md"\n');
  let missing = null;
  try {
    await preprocess(path.join(root4, 'master.md'), { tmpRoot: os.tmpdir() });
  } catch (err) {
    missing = err;
  }
  ok(missing && /无法读取导入文件/.test(missing.message), '缺失导入文件报可读错误');
} finally {
  await fs.rm(root4, { recursive: true, force: true });
}

console.log(`preprocess.test.js: ${passed} asserts passed`);
