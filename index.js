/**
 * dsh-lectero — Host 入口。
 * 在既有 ~/dsh/knowledge_base 上做「AI 带读 + 原文可溯」的右栏阅读器。
 * 库只读；插件自有状态在 ${DSH_HOME:-~/.dsh}/lectero/。
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { createState } from './lib/state.js';
import { createAi } from './lib/ai.js';
import { createPaperCache } from './lib/papers.js';
import { createSearchIndex } from './lib/search.js';
import { registerRoutes } from './lib/routes.js';
import { registerTools } from './lib/tools.js';

const NAME = 'dsh-lectero';

function resolveKbPath(config = {}) {
  // LECTERO_LIB_PATH 是新变量；KB_READER_KB 是旧名，老配置继续能启动。
  const candidates = [
    process.env.LECTERO_LIB_PATH,
    process.env.KB_READER_KB,
    config.libPath,
    config.kbPath,
    '~/dsh/knowledge_base',
    path.join(os.homedir(), 'dsh', 'knowledge_base'),
  ];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'string') continue;
    const resolved = path.resolve(candidate.replace(/^~(?=\/)/, os.homedir()));
    try {
      if (fs.statSync(resolved).isDirectory()) return resolved;
    } catch { /* continue */ }
  }
  return path.join(os.homedir(), 'dsh', 'knowledge_base');
}

/**
 * 数据目录：新装默认 ${DSH_HOME:-~/.dsh}/lectero；
 * 如果新目录还不存在、而旧版 kb-reader 目录存在，就继续复用旧目录，
 * 保证标注、笔记、进度、集合一个都不丢（不自动搬移，用户以后想搬再搬）。
 */
function resolveDataDir(config = {}, logger) {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  if (config.dataDir) {
    return path.resolve(String(config.dataDir).replace(/^~(?=\/)/, os.homedir()));
  }
  const current = path.resolve(path.join(home, 'lectero'));
  const legacy = path.resolve(path.join(home, 'kb-reader'));
  if (!fs.existsSync(current) && fs.existsSync(legacy)) {
    if (logger?.info) logger.info(`[${NAME}] 复用旧数据目录 ${legacy}（升级自 dsh-kb-reader，数据保持原位）`);
    return legacy;
  }
  return current;
}

export function apply(ctx, config = {}) {
  if (ctx?.inject === undefined) {
    console.warn(`[${NAME}] 需要 DSH Cordis ctx.inject，插件未启动`);
    return () => {};
  }
  const logger = ctx.logger || console;

  const kbPath = resolveKbPath(config);
  const dataDir = resolveDataDir(config, logger);
  try { fs.mkdirSync(dataDir, { recursive: true }); } catch { /* logger below */ }
  if (logger?.info) logger.info(`[${NAME}] kbPath=${kbPath} dataDir=${dataDir}`);

  const state = createState({ dataDir, logger });
  // 论文清单与全文索引都挂在 service 上：HTTP 路由 / Agent 工具 / 以后的
  // 其它入口共用同一份快照，避免每次调用都全盘扫库。
  const paperCache = createPaperCache({ kbPath, state, logger });
  const searchIndex = createSearchIndex({ kbPath, logger });
  const aiRef = { current: null };
  const ai = {
    available: () => Boolean(aiRef.current?.available?.()),
    modelLabel: () => aiRef.current?.modelLabel?.() || null,
    translate: (...args) => {
      if (!aiRef.current) throw new Error('AI 尚未初始化');
      return aiRef.current.translate(...args);
    },
    guide: (...args) => {
      if (!aiRef.current) throw new Error('AI 尚未初始化');
      return aiRef.current.guide(...args);
    },
  };
  const service = {
    kbPath,
    dataDir,
    state,
    ai,
    paperCache,
    searchIndex,
    getPapers: () => paperCache.get(),
    invalidatePapers: () => paperCache.invalidate(),
    // 状态类写操作（已读/进度/钉译文）只改快照的三个字段，不重扫整库。
    updatePaperState: (id) => paperCache.updateState(id),
  };
  const disposers = [];

  disposers.push(ctx.inject(['webServer'], (httpCtx) => {
    const webServer = httpCtx?.get?.('webServer') || httpCtx?.webServer;
    if (!webServer?.register) {
      if (logger?.warn) logger.warn(`[${NAME}] webServer 不可用，HTTP 接口未注册`);
      return;
    }
    disposers.push(registerRoutes({ webServer, service, logger }));
  }));

  disposers.push(ctx.inject(['tools'], (toolsCtx) => {
    const tools = toolsCtx?.get?.('tools') || toolsCtx?.tools || toolsCtx;
    if (!tools) return;
    disposers.push(registerTools({ tools, service, logger }));
  }));

  disposers.push(ctx.inject(['llm', 'agentDefaultModel'], (aiCtx) => {
    const llm = aiCtx?.get?.('llm');
    const agentDefaultModel = aiCtx?.get?.('agentDefaultModel');
    if (!llm || !agentDefaultModel) {
      if (logger?.warn) logger.warn(`[${NAME}] llm/agentDefaultModel 不可用，翻译与带读降级`);
      return;
    }
    aiRef.current = createAi({ llm, agentDefaultModel, logger });
  }));

  return () => {
    for (const dispose of disposers.splice(0).reverse()) {
      if (typeof dispose === 'function') {
        try { dispose(); } catch (error) {
          if (logger?.warn) logger.warn(`[${NAME}] dispose: ${error.message}`);
        }
      }
    }
    try { state.flush(); } catch { /* ignore */ }
  };
}

// 导出解析函数给测试/排障用：升级兼容（旧环境变量、旧数据目录）在这里可单测。
export { NAME, resolveKbPath, resolveDataDir };

export default { apply, name: NAME };
