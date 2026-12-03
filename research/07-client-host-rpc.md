# 07 — 第三方插件 Client → Host RPC 调研

> 目标：为 `.mdx` 文档预览的 Client 半边调用 Host 半边的 crossnote（Node-only）提供可运行方案。
> 结论先行：**存在更简单的机制（webserver HTTP 路由 + `fetch()`）**；但若要保留现有 `ctx.remote.crossnote.*` 调用点，Typert Remote 也可用纯 JS 手搓，本文给出两条完整配方并推荐后者作为本次修复方案（附理由与回退路径）。
> 所有 DSH 源码路径均以 `DSH_INSTALL_DIR = C:\Users\VivianPC\AppData\Local\Programs\DeepSeek Harness\resources\app.asar\dsh\node_modules\@deepseek-ai` 为前缀，下文简写为 `<DSH>/`。

---

## 0. 已确认的背景（不重复推导）

- `ctx.remote` 是 `ClientRemoteService`（`<DSH>/dsh-api-gateway/src/client/index.ts:145`），只有 `$stream/$host/$mount/$on`，无 `$invoke`、无 Proxy。命名空间只能由 `$mount(contribution)`（`src/client/index.ts:148,214-280`）挂载。`<DSH>/dsh-api-remotes/src/client/index.ts:196-210` 只硬挂载约 30 个官方生成贡献，第三方不在其中。
- 本插件现状：`src/service.js:15` 的 `createCrossnoteService()` 返回**普通对象**；`index.js:72-86` 用 `ctx.provide('crossnote', service)`（实际写法）提供；`lib/client.js:86,157,193,207,218` 直接调 `ctx.remote.crossnote.*` → 运行时 `undefined`。

---

## A. 是否有更简单的既定机制？

### A.1 结论：**有 —— webserver HTTP 路由 + 浏览器 `fetch()`**

DSH 的 webserver 服务允许 Host 半边注册 HTTP 路由，Client 半边用**文档相对路径的原生 `fetch()`** 即可调用；无需 Typert、无需 zod、无需生成代码、无需 base URL/鉴权头（同源 Cookie 自动带上）。

证据：

1. **路由 API**（`<DSH>/docs/subsystems/web-server.zh.md:9-49,106`）
   - `ctx.webServer.register(route)`，返回 disposer；重复 `(kind,path)` 抛错。
   - `kind: 'exact' | 'prefix'`，`path` 为绝对路径且不带尾部斜杠；`handler(req,res)` 全权负责响应；GET/HEAD 可用 `resource(request,peer) => Response`。
   - `ctx.webServer.getOrigin()` 返回形如 `http://127.0.0.1:3080` 的 origin。
2. **事件面**（同文档 `:323-344`）：唯一的 webserver 事件是 `webserver/index-inject(table, peer)`（本插件 `index.js:89-94` 已在用），**没有任何 invoke/route 类事件**——所以不要找“注入一个 RPC 端点”的事件，注册路由就直接调 `ctx.webServer.register`。
3. **真实插件范例**：`<DSH>/dsh-host-open-in-app/src/index.ts:47,84-86,185-204,206-239,241-310`
   - `inject = ['webServer','connection','subprocess']`；
   - `connectionOf(ctx).requestRejection(req)`（`:84-86`）做 401/403 拒绝，防 DNS rebinding/CSRF；
   - `ctx.webServer.register({kind:'exact',path,handler})`（`:193-204`）与 `kind:'prefix'` 图标路由（`:206-239`）、POST 路由（`:241-310`）。
   - 路径常量见同包 `src/shared.ts:11-26`：`'/open-in-app/apps'`、`OPEN_IN_APP_OPEN_ROUTE`。
4. **Client 侧范例**：`<DSH>/dsh-client-ui-open-in-app/src/client/controller.ts:51,85-89,103-105`
   - `fetcher = (input,init) => fetch(input,init)`；
   - `POST(route,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})`；
   - **用文档相对路径**，`fetch('/crossnote/render')` 即可，base URL 与 Cookie 由浏览器自动处理。
5. **没有通用 invoke 桥**：全仓搜 `$invoke`/`cordis-invoke`/`hostInvoke`/`invokeHost` 均为 0 命中。`dynamicCordisRunner.invoke`（`<DSH>/dsh-cordis-host-runner/lib/typert.remote-client.js:64-81`）只服务于“模型挂载的动态双半 cordis 包”（需 `pluginId/pluginRunId/handler/z.json`），**不是**给普通 bundle 用的通用桥。

### A.2 webserver 配方（可直接照抄）

**Host（`index.js` 的 `apply` 内追加）：**

```js
// inject 增加 'webServer','connection'
function apply(ctx, config) {
  // ...原有 crossnote service / ctx.provide / defineTool 逻辑不动...
  const reject = requireRejection(ctx) // ctx.inject(['connection']) → connection.requestRejection
  const service = crossnoteService        // 你的 Node-only crossnote 实例

  const json = (res, code, body) => {
    res.statusCode = code
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.end(JSON.stringify(body))
  }
  const guard = (req) => {
    const reason = reject(req)             // 401 | 403 | undefined
    if (reason !== undefined) { /* 按 reason 写 401/403 并 return false */ }
    return true
  }

  const disposeRender = ctx.webServer.register({
    kind: 'exact', path: '/crossnote/render',
    handler: async (req, res) => {
      if (!guard(req)) return
      try {
        const { path } = await readJson(req)
        const result = await service.render(path)   // Node 侧执行
        json(res, 200, { ok: true, result })
      } catch (e) { json(res, 500, { ok: false, message: String(e) }) }
    },
  })
  // export 同理注册 '/crossnote/export'
  ctx.effect(() => () => { disposeRender(); /* disposeExport() */ }, 'crossnote.webserver.routes')
}
```

**Client（`lib/client.js`，替换现有 `ctx.remote.crossnote.*` 调用）：**

```js
const post = async (path, body) => {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`crossnote ${path}: HTTP ${res.status}`)
  return res.json()
}
// 原 ctx.remote.crossnote.render(absolutePath) →
const out = await post('/crossnote/render', { path: absolutePath })
// 原 ctx.remote.crossnote.export({source,format}) →
const out2 = await post('/crossnote/export', { source, format })
```

- base URL：同源相对路径，无需配置；`ctx.webServer.getOrigin()` 只在需要绝对 URL 时用。
- 鉴权：浏览器同源 Cookie 自动携带；Host 用 `connection.requestRejection(req)` 做 401/403 校验（防 DNS rebinding/CSRF）。

---

## B. 若走 Typert Remote：纯 JS 精确配方

### B.1 依赖可用性

- Host 侧：`require('@deepseek-ai/dsh-typert-protocol')` 与 `require('zod')` 均可从 profile 的 `node_modules` 解析（已实测 `require.resolve` 成功；zod 版本 4.6.6）。
- Client 侧（浏览器模块加载器）：**已确认可在 `factory(require)` 里直接 `require('zod')` 和 `require('@deepseek-ai/dsh-typert-protocol/remote-info')`**。`remote-info` 子路径在 `package.json:25-28` 明确导出，对应 `lib/types/remote-info.js:10-12` 的 `export function createTypertRemoteInfo(spec, zod)`——该文件是“no runtime imports”的惰性装配器（头部注释 `:1`，`RemoteInfo`/`NamedInput`/`ResultValue` 全内联其中），所以在浏览器里可直接用，无需自己内联。**因此 Client 配方优先用直接 require；B.4 的内联实现仅作 loader 不识别该子路径时的兜底。**

### B.2 Host 半边（无装饰器语法）

`TypertRemoteService` 定义在 `<DSH>/dsh-typert-protocol/src/index.ts:250-262`：

```ts
protected constructor(ctx, serviceKey, options = {}) {
  super(ctx, serviceKey)
  this.typertRemote = bindTypertRemote(this, this.name, options) // options.namespace 设定线上 namespace
}
```

- `bindTypertRemote`（`:236-247`）只接收 `{namespace?: string}`；`namespace = options.namespace ?? serviceKey`。
- Cordis `Service` 构造器（`cordis/src/service.ts:42-58`）会 `ctx.reflect.provide(name, self, ...)`，所以 `super(ctx,'crossnote')` **自动注册**，无需再 `ctx.provide('crossnote',...)`。
- `@Remote` 的机制（`:351-476`）：`Remote(name)` 返回标准方法装饰器 `(method, context)=>void`；`context.addInitializer(fn)` 里调用 `mark()`，在原型上写入 `REMOTE_METHOD_DESCRIPTOR`（字符串常量 `'@deepseek-ai/dsh-typert-protocol/remote-methods'`，`:224`，**未导出，需硬编码**），值为 `{version:1, methods:[{method, invocation:{kind:'direct'}, ...}]}`。

**关键坑（已实测）**：`Remote()`（无参数）会抛 `TypeError: typert-protocol: Remote decorator context is missing`（`lib/index.js:369`）。必须用 **`Remote('exportName')`**（字符串，1 参）或 `Remote({name:'exportName'})`。

**可直接粘贴的 Host 配方：**

```js
// index.js（Host 半边，ESM）
import { Remote, TypertRemoteService, remoteMethods } from '@deepseek-ai/dsh-typert-protocol'

const REMOTE_METHOD_DESCRIPTOR =
  '@deepseek-ai/dsh-typert-protocol/remote-methods'

class CrossnoteRemoteService extends TypertRemoteService {
  constructor(ctx, service) {
    super(ctx, 'crossnote', { namespace: 'crossnote' }) // 自动注册为 ctx.typert 可见的 service
    this.service = service                               // 你的 Node-only crossnote 实例
  }
  async render(path) { return this.service.render(path) }
  async export(req)  { return this.service.export(req) }
}

// 手动应用方法装饰器（标准 Stage-3 方法装饰器签名）
function applyRemote(proto, methodName, exportName = methodName) {
  const method = proto[methodName]
  const context = {
    kind: 'method', name: methodName, private: false, static: false,
    addInitializer(fn) { fn.call(Object.create(proto)) },
  }
  Remote(exportName)(method, context) // 必须传 name！不要写 Remote()
}
applyRemote(CrossnoteRemoteService.prototype, 'render')
applyRemote(CrossnoteRemoteService.prototype, 'export')

export function apply(ctx, config) {
  // 原 service 实例化保持不变
  const service = createCrossnoteService(config)
  new CrossnoteRemoteService(ctx, service) // 构造即注册；无需 ctx.provide
  // ...原有 webserver/index-inject、defineTool 等逻辑保留...
}
```

**实测验证**（本机 `_rpc_probe2.mjs`，用真实 `Remote`/`remoteMethods` 跑通）：

```
remoteMethods(fake) =
  [{"method":"render","invocation":{"kind":"direct"}},
   {"method":"export","invocation":{"kind":"direct"}}]
```

Host Gateway 会**自动发现**这些标记方法（SRC fallback），无需生成 strict 定义：

- `<DSH>/dsh-api-gateway/src/index.ts:380-387` `claimsEndpoint`：本地无端点 → `collectSrcClaims()`。
- `:401-416` `collectSrcClaims`：遍历 `ctx.reflect.props` 的 service，取 `Reflect.get(original,'typertRemote')`，`binding.namespace` 为字符串时，对每个 `remoteMethods(original)` 声明 `namespace/exportName` 端点。
- `:878-917` `resolveDescriptor` / `resolveSrcDescriptor`：严格 descriptor 缺失时用 SRC descriptor；按 `binding.namespace` 与标记名匹配，构造 `srcDescriptor`，参数 `{mode:'src-json'}`，结果 `{mode:'src-json'}`。
- 真实服务范例：`<DSH>/dsh-plugin-manager/src/index.ts:323,368-369,415`（`extends TypertRemoteService`，`super(ctx,'pluginManager')`，`@Remote` 方法）。

### B.3 `createTypertRemoteInfo` 规范对象（Client 半边）

官方生成物结构见 `<DSH>/dsh-cordis-host-runner/lib/typert.remote-client.js:2,4,1168-1172`（`createTypertRemoteInfo({package, methods}, z)` + `export default`）。`createTypertRemoteInfo` 定义在 `<DSH>/dsh-typert-protocol/src/remote-info.ts:28-30,41-82`：把每个 `ns/method` 拆成 `namespace`/`method`，给每个参数补 `wire = wire ?? name`，组装 descriptor；direct 方法挂 `.input()`/`.invoke()`（内部 `Reflect.get(remote, namespace)[method].apply(...)`）。

**`requireStrictInputs` 的硬门槛**（`<DSH>/dsh-api-gateway/src/client/index.ts:282-324,803-818`）：对每个**参数**的 `codec.mode` 必须是 `'strict'`，否则抛 `client api: generated Remote <endpoint> field "<wire>" has no strict codec`。**result 的 codec 不检查**（`requireStrictInputs` 只看 parameters/uplink/invocation.codec）。

**最小 spec（string 参数 + object 结果）：**

```js
const z = require('zod') // client factory(require) 内直接可用
const { createTypertRemoteInfo } = require('@deepseek-ai/dsh-typert-protocol/remote-info')
// package.json:25-28 导出该子路径；lib/types/remote-info.js:10-12 定义 createTypertRemoteInfo

const stringCodec = (typeSymbol) => ({
  mode: 'strict', typeSymbol,
  create: () => z.string(),
  jsonSchema: { type: 'string' },
})

const objectResultCodec = (typeSymbol) => ({
  mode: 'strict', typeSymbol,
  create: () => z.object({ ok: z.boolean(), result: z.unknown() }).strict(),
  jsonSchema: {
    type: 'object',
    properties: { ok: { type: 'boolean' }, result: {} },
    required: ['ok', 'result'],
    additionalProperties: false,
  },
})

const info = createTypertRemoteInfo({
  package: '@local/dsh-crossnote',
  methods: {
    'crossnote/render': {
      service: 'crossnote',
      description: 'Render a markdown file in the Node-only Host half.',
      invocation: { kind: 'direct' },
      parameters: [{
        name: 'path', wire: 'path', source: 'json',
        description: 'Absolute markdown file path.',
        codec: stringCodec('@local/dsh-crossnote#crossnote/render:path'),
        strictCodec: stringCodec('@local/dsh-crossnote#crossnote/render:path:strict'),
      }],
      result: objectResultCodec('@local/dsh-crossnote#crossnote/render:result'),
      sourceLocation: { file: 'lib/client.js', line: 1, column: 1 },
    },
    'crossnote/export': {
      service: 'crossnote',
      description: 'Export markdown to a target format in the Node-only Host half.',
      invocation: { kind: 'direct' },
      parameters: [{
        name: 'request', wire: 'request', source: 'json',
        description: '{ source, format } export request.',
        codec: {
          mode: 'strict',
          typeSymbol: '@local/dsh-crossnote#crossnote/export:request',
          create: () => z.object({ source: z.string(), format: z.string() }).strict(),
          jsonSchema: {
            type: 'object',
            properties: { source: { type: 'string' }, format: { type: 'string' } },
            required: ['source', 'format'], additionalProperties: false,
          },
        },
        strictCodec: { /* 同上，mode:'strict'，jsonSchema.additionalProperties:false */ },
      }],
      result: objectResultCodec('@local/dsh-crossnote#crossnote/export:result'),
      sourceLocation: { file: 'lib/client.js', line: 1, column: 1 },
    },
  },
}, z)
```

**挂载与调用：**

```js
export const inject = ['slots', 'documentPreviews', 'commandUi', 'remote'] // 必须含 'remote'

export function apply(ctx) {
  const dispose = ctx.remote.$mount(info) // 同步挂载；返回 disposer
  ctx.effect(() => () => dispose(), 'crossnote.remote.contribution')
  // 现有调用点原样可用：
  const out = await ctx.remote.crossnote.render(absolutePath)
  const out2 = await ctx.remote.crossnote.export({ source, format })
}
```

- 安装命名空间：`<DSH>/dsh-api-gateway/src/client/index.ts:336-393` `installNamespace` 创建 `RemoteNamespaceService`（service key `remote.<namespace>`），`:688-700` 定义 getter → `(...args) => invokeRemote(...)`。
- 方法名校验：`RemoteNamespaceService.assertMethodAvailable`（`:642-645`）只禁止 `$stream/$host/$mount/$on` 等保留名，`render/export` 合法。
- 传参：`:500-546` `prepareInvocation` 按 `parameter.wire` 组装 args；เรียก `ctx.remote.crossnote.render(path)` 即 `args.path = path`，最终匹配 Host 的 `render(path)`。

### B.4 兜底：在 Client 内联 `createTypertRemoteInfo`

正常情况直接用 `require('@deepseek-ai/dsh-typert-protocol/remote-info')`（见 B.3）。若某版本浏览器 loader 不注册该子路径，官方 `dsh-api-remote-access/lib/client.js:2` 是把 `RemoteInfo`/`NamedInput`/`ResultValue` 内联进 bundle 的——照抄该文件可得最小实现：

```js
function createTypertRemoteInfo(spec, zod) { return new RemoteInfo(spec, zod) }
class RemoteInfo {
  constructor(spec, zod) { this.spec = spec; this.zod = zod }
  get package() { return this.spec.package }
  get descriptors() { return this.resolve().descriptors }
  get methods() { return this.resolve().methods }
  resolve() {
    if (this.index !== undefined) return this.index
    const zod = this.zod, descriptors = [], methods = Object.create(null)
    for (const [endpoint, definition] of Object.entries(this.spec.methods)) {
      const sep = endpoint.indexOf('/')
      const namespace = endpoint.slice(0, sep), method = endpoint.slice(sep + 1)
      const parameters = definition.parameters.map(p => ({ ...p, wire: p.wire ?? p.name }))
      const descriptor = {
        ...definition, id: `${this.spec.package}#${endpoint}`, namespace, method, parameters,
        result: definition.result.description === undefined
          ? definition.result : new ResultValue(definition.result),
      }
      if (definition.invocation.kind === 'direct') {
        methods[endpoint] = Object.assign(descriptor, {
          input(options) {
            const strict = options?.strict === true
            return (inputs[strict ? 1 : 0] ??= new NamedInput(parameters, strict, zod))
          },
          invoke(remote, input, signal) {
            const values = parameters.map(p => input[p.wire])
            if (definition.cancellation !== undefined) values.push(signal)
            const receiver = Reflect.get(remote, namespace)
            return Reflect.get(receiver, method).apply(receiver, values)
          },
        })
        var inputs = [undefined, undefined] // 放在 resolve 顶部作用域即可
      }
      descriptors.push(descriptor)
    }
    return this.index = { descriptors, methods }
  }
}
class NamedInput {
  constructor(parameters, strict, zod) { this.parameters = parameters; this.strict = strict; this.zod = zod }
  codec(p) { return this.strict ? p.strictCodec : p.codec }
  create = () => this.schema ??= this.zod.strictObject(
    Object.fromEntries(this.parameters.map(p => [p.wire, this.codec(p).create()]))
  )
}
class ResultValue {
  constructor(spec) { this.spec = spec }
  get mode() { return this.spec.mode }
  get create() { return this.spec.create }
  get description() { return this.spec.description }
  get jsonSchema() { return this.spec.jsonSchema }
}
```

> 注意：上面 `inputs` 需按原 bundle 放在 `resolve()` 内部方法定义之前声明（原文为闭包变量 `const inputs=[]`）；粘贴时以官方 `client.js:2` 为准，勿改语义。

---

## C. 推荐与取舍

### 推荐：**Typert Remote（B 方案）作为本次修复方案**

理由：

1. **保留现有调用点**：`lib/client.js` 里已有的 `ctx.remote.crossnote.render/export/...` 全部不用改，只在 `apply` 里加一次 `$mount(info)`；webserver 方案要改 6 处调用点。
2. **与 DSH 自身 API 面一致**：Typert 是 DSH 官方 Client↔Host 调用协议，`ctx.remote.$mount` 是公开入口；SRC fallback（`src/index.ts:401-416,891-917`）是内建机制，官方 `dsh-plugin-manager` 等就在用。
3. **强类型边界**：strict codec 让跨进程参数/结果有运行时校验。

风险与取舍：

- **版本稳定性弱于 webserver**：SRC fallback 依赖内部 `Reflect.get(original,'typertRemote')` 与私有字符串常量 `REMOTE_METHOD_DESCRIPTOR`（未导出），DSH 升级可能变动；webserver 的 `ctx.webServer.register` + `fetch()` 是公开且极稳定的接口。
- **Client 依赖**：`require('zod')` 与 `require('@deepseek-ai/dsh-typert-protocol/remote-info')` 都已确认在 client factory 可用（官方 bundle 亦依赖 zod）；万一某版本 loader 不注册 remote-info 子路径，按 B.4 内联兜底。
- 若 DSH 升级后 SRC fallback 失效，可无缝切到 A.2 的 webserver 配方（只改 Client 6 个调用点，Host 路由与 service 复用）。

**若把“版本稳定性”置于最低改动之上，则应改选 webserver HTTP**（A.2）——它不碰任何私有 Typert 内部面，风险最低。两者都能达成目标，区别只在“改调用点 vs 依赖内部协议”。

### 文件级实施计划（Typert）

1. `index.js`：import `{ Remote, TypertRemoteService }`（保留 `Remote` 字符串名形式）；新增 `CrossnoteRemoteService` 类 + `applyRemote()`；`apply` 里 `new CrossnoteRemoteService(ctx, service)`（保留原 `ctx.provide('crossnote',service)` 亦可，二者不冲突）。inject 不变。
2. `lib/client.js`：`factory(require)` 内 `require('zod')` + `require('@deepseek-ai/dsh-typert-protocol/remote-info')`；定义 `info`（B.3）；`inject` 增加 `'remote'`；`apply` 内 `ctx.remote.$mount(info)` 并用 `ctx.effect` 注册 disposer；现有 `ctx.remote.crossnote.*` 调用点不动。
3. 验证：加载插件后，在预览里触发渲染，确认 `ctx.remote.crossnote.render(path)` 返回 Host 结果；再测 `export`。
4. 回退预案：若 `$mount` 报 "has no strict codec"，检查每个参数的 `codec.mode === 'strict'`；若 Host 端 "invocation unavailable"，确认 `Remote(name)` 已用 1 参形式且 namespace 为 `'crossnote'`。
