// tidy 契约：收敛 crossnote 在链接目标后插入的多余空格。
import assert from 'node:assert/strict';
import { tidyLinkTargets } from '../src/tidy.js';

let passed = 0;
function ok(cond, msg) { assert.ok(cond, msg); passed++; }
const eq = (a, b, msg) => ok(a === b, `${msg}\n  actual:   ${JSON.stringify(a)}\n  expected: ${JSON.stringify(b)}`);

eq(tidyLinkTargets('![a](images/demo.png )'), '![a](images/demo.png)', '图片去尾随空格');
eq(tidyLinkTargets('[d](chapters/design.md )'), '[d](chapters/design.md)', '链接去尾随空格');
eq(tidyLinkTargets('[t](x.png "title" )'), '[t](x.png "title")', '带 title 去尾随空格');
eq(tidyLinkTargets('[a](b.md)'), '[a](b.md)', '无尾随空格保持原样');
eq(tidyLinkTargets('[a](b.md ) 后置'), '[a](b.md) 后置', '保留后置文字');
eq(tidyLinkTargets('`![a](x.png )`'), '`![a](x.png )`', '行内代码不动');
eq(tidyLinkTargets('```\n![a](x.png )\n```'), '```\n![a](x.png )\n```', 'fenced code 不动');
eq(tidyLinkTargets(''), '', '空串安全');
eq(tidyLinkTargets(null), null, 'null 安全');

console.log(`tidy.test.js: ${passed} asserts passed`);
