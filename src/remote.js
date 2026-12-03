// Host 侧跨端 RPC：把 crossnote service 暴露为 ctx.remote.crossnote.* 命名空间。
//
// DSH 的 ctx.remote 是静态 Map，只有 $mount(contribution) 能加 namespace；
// Host 侧 gateway 的 SRC fallback 会自动发现带 typertRemote binding 且原型上
// 标记了 Remote 方法的 Service（见 dsh-api-gateway/src/index.ts:401-416, 891-917）。
// TypertRemoteService 的构造即 ctx.reflect.provide(name, self)，所以只要用
// 独立 service key（crossnoteRemote）+ namespace:'crossnote' 就不会和已有的
// ctx.provide('crossnote', service) 冲突。
//
// 我们不依赖 @Remote 装饰器语法（纯 JS 无转译）：直接在原型上写
// Remote method descriptor（字符串常量来自 dsh-typert-protocol/lib/index.js:224）。

import { createRequire } from 'node:module';

const _require = createRequire(import.meta.url);
const REMOTE_METHOD_DESCRIPTOR = '@deepseek-ai/dsh-typert-protocol/remote-methods';

const REMOTE_METHODS = [
  'render',
  'export',
  'detectTools',
  'getConfig',
  'updateConfig',
];

/**
 * 尽力注册 RPC 服务；宿主未提供 typert-protocol 时静默跳过（工具仍可用）。
 * @param {object} ctx DSH Host context
 * @param {object} service crossnote service 实例
 * @returns {boolean} 是否成功建立 RPC 服务
 */
export function registerCrossnoteRemote(ctx, service) {
  let protocol;
  try {
    // 宿主只为 peerDependencies 里声明过的包做解析路由
    // （dsh-app-boot 的 readPeerNames 判定），所以 package.json 必须声明该 peer，
    // 否则这里会 MODULE_NOT_FOUND 并静默降级，预览与导出会全部退化成不渲染。
    protocol = _require('@deepseek-ai/dsh-typert-protocol');
  } catch (error) {
    warn(ctx, `crossnote: typert-protocol unavailable (${error?.code ?? error?.message}); crossnote RPC disabled`);
    return false;
  }
  const { TypertRemoteService } = protocol || {};
  if (typeof TypertRemoteService !== 'function') {
    warn(ctx, 'crossnote: typert-protocol missing TypertRemoteService; crossnote RPC disabled');
    return false;
  }

  class CrossnoteRemoteService extends TypertRemoteService {
    constructor(hostCtx) {
      super(hostCtx, 'crossnoteRemote', { namespace: 'crossnote' });
      this.service = service;
    }
    render(absolutePath) { return this.service.render(absolutePath); }
    export(request) { return this.service.export(request); }
    detectTools() { return this.service.detectTools(); }
    getConfig() { return this.service.getConfig(); }
    updateConfig(patch) { return this.service.updateConfig(patch); }
  }

  // 写 Remote 方法标记：gateway 的 remoteMethods() 读原型上的 descriptor。
  Object.defineProperty(CrossnoteRemoteService.prototype, REMOTE_METHOD_DESCRIPTOR, {
    configurable: true,
    value: Object.freeze({
      version: 1,
      methods: Object.freeze(REMOTE_METHODS.map((method) => ({
        method,
        invocation: { kind: 'direct' },
      }))),
    }),
  });

  try {
    const instance = new CrossnoteRemoteService(ctx);
    ctx.effect?.(() => () => {
      try { ctx.reflect?.unprovide?.('crossnoteRemote'); } catch { /* ignore */ }
      try { instance.dispose?.(); } catch { /* ignore */ }
    });
    return true;
  } catch (error) {
    /* 宿主上下文不支持 Service 注册时跳过，但要留痕，不能静默 */
    warn(ctx, `crossnote: remote service registration failed (${error?.message ?? error})`);
    return false;
  }
}

/** 用宿主 logger 留痕；拿不到 logger 时退回 console，绝不抛。 */
function warn(ctx, message) {
  try {
    const logger = ctx?.logger?.('crossnote');
    if (logger && typeof logger.warn === 'function') {
      logger.warn(message);
      return;
    }
  } catch { /* ignore */ }
  try { console.warn(message); } catch { /* ignore */ }
}
