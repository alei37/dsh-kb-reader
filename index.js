/**
 * dsh-kb-reader — Host 入口。
 * 在既有 ~/dsh/knowledge_base 上做「AI 带读 + 原文可溯」的右栏阅读器。
 * 库只读；插件自有状态在 ${DSH_HOME:-~/.dsh}/kb-reader/。
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { createState } from './lib/state.js';
import { createAi } from './lib/ai.js';
import { registerRoutes } from './lib/routes.js';
import { registerTools } from './lib/tools.js';

const NAME = 'dsh-kb-reader';

function resolveKbPath(config = {}) {
  const candidates = [
    process.env.KB_READER_KB,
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

function resolveDataDir(config = {}) {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const base = config.dataDir || path.join(home, NAME.replace(/^dsh-/, ''));
  return path.resolve(String(base).replace(/^~(?=\/)/, os.homedir()));
}

export function apply(ctx, config = {}) {
  if (ctx?.inject === undefined) {
    console.warn(`[${NAME}] 需要 DSH Cordis ctx.inject，插件未启动`);
    return () => {};
  }
  const logger = ctx.logger || console;

  const kbPath = resolveKbPath(config);
  const dataDir = resolveDataDir(config);
  try { fs.mkdirSync(dataDir, { recursive: true }); } catch { /* logger below */ }
  if (logger?.info) logger.info(`[${NAME}] kbPath=${kbPath} dataDir=${dataDir}`);

  const state = createState({ dataDir, logger });
  const scanCache = {
    current: null,
    get() { return this.current; },
    set(value) { this.current = value; },
    clear() { this.current = null; state.flush?.(); },
  };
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
  const service = { kbPath, dataDir, state, ai, scanCache };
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

export default { apply, name: NAME };
