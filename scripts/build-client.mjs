/**
 * Assemble the single-file Client half (client.js) from src/client/parts.
 * DSH's bundle client is one window.__ModuleLoader__.load({ id, factory }).
 * No import/export in parts; node --check before replacing client.js.
 */
import { readFile, writeFile, stat, rename, rm, copyFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const SRC = resolve(ROOT, 'src/client');
const OUT = resolve(ROOT, 'client.js');
// 单一权威文件：vendor/client.pdf.js 入库；包根 client.pdf.js 是构建产物，
// 已在 .gitignore 里忽略，避免 6.5MB × 2 的重复提交。
const PDF_VENDOR = resolve(ROOT, 'vendor/client.pdf.js');
const PDF_OUT = resolve(ROOT, 'client.pdf.js');
const TMP = resolve(ROOT, 'client.js.tmp.mjs');

const PARTS = [
  'parts/10-shared.js',
  'parts/20-library.js',
  'parts/30-guide.js',
  'parts/35-review.js',
  'parts/36-notes.js',
  'parts/37-outline.js',
  'parts/37-find.js',
  'parts/38-annot.js',
  'parts/39-scroll.js',
  'parts/39-tools.js',
  'parts/40-reader.js',
  'parts/41-pdf-engine.js',
  'parts/42-pdf-page.js',
  'parts/43-reader-v2.js',
  'parts/44-reader-bookmarks.js',
  'parts/90-app.js',
];

const STYLE_BLOCK = `
    function injectPackageStyles() {
      if (typeof document === 'undefined' || !document.head) return () => {};
      const style = document.createElement('style');
      try { style.setAttribute('data-plugin', NS); } catch { /* ignore */ }
      style.textContent = CSS_CHUNKS.join('\\n');
      document.head.appendChild(style);
      return () => { try { style.remove(); } catch { /* ignore */ } };
    }
    injectPackageStyles();
`;

const INTERNALS = `
    if (typeof window !== 'undefined') {
      window.__dshLecteroInternals = {
        messages: MESSAGES,
        parsePaperAddress,
        paperAddress,
        todayPick,
        findWordsForText,
        scale: SCALE,
        // 侧栏只注册一个 body 了，测试与预览脚本需要直接取到各个面板。
        panels: { LibraryPanel, WorkspacePanel, ReviewPanel, ReaderBody },
        bus: kbrBus,
        // PDF 阅读器的纯 UI 组件：渲染冒烟测试直接挂载，不必造 PDF 引擎。
        pdf: { PdfToolbar, PdfSelectionBubble },
      };
      // 旧名字保留一个版本：外部书签/脚本还引用 __dshKbReaderInternals 时不至于炸。
      try { window.__dshKbReaderInternals = window.__dshLecteroInternals; } catch { /* ignore */ }
    }
`;

const FOOTER = `
    return buildRegistration();
  },
});
`;

function banner(files) {
  const list = files.map((file) => ` *   ${file}`).join('\n');
  return `/* dsh-lectero — generated Client half. Do not edit by hand.
 *
 * Sources concatenated by scripts/build-client.mjs:
${list}
 *
 * Built at ${new Date().toISOString()}
 */
`;
}

async function exists(target) {
  try { await stat(target); return true; } catch { return false; }
}

async function readSource(relative) {
  const target = resolve(SRC, relative);
  if (!(await exists(target))) throw new Error(`missing client source: ${relative}`);
  const source = await readFile(target, 'utf8');
  if (/^\s*(?:import|export)\s/m.test(source)) {
    throw new Error(`${relative}: client sources must not use import/export (single factory closure)`);
  }
  if (source.includes('</script')) throw new Error(`${relative}: source must not contain a </script sequence`);
  return { relative, source };
}

async function main() {
  // PDF.js chunk 是懒加载的独立 bundle；先落盘，再写 client.js（client.js 的
  // mtime/size 变化才是 HMR 的 reload 信号）。
  try {
    await stat(PDF_VENDOR);
    await copyFile(PDF_VENDOR, PDF_OUT);
  } catch (error) {
    throw new Error(`missing PDF.js vendor chunk: ${error.message}`);
  }
  const parts = [];
  for (const file of PARTS) parts.push(await readSource(file));
  const files = parts.map((item) => item.relative);
  const body = parts
    .map((item) => `\n    // ===== ${item.relative} ${'='.repeat(Math.max(4, 66 - item.relative.length))}\n${item.source.trimEnd()}\n`)
    .join('');
  const output = `${banner(files)}
window.__ModuleLoader__.load({
  id: 'dsh-lectero',
  factory(require) {
    'use strict';
    const React = require('react');
    const h = React.createElement;
${body}${STYLE_BLOCK}${INTERNALS}${FOOTER}`;

  await writeFile(TMP, output, 'utf8');
  try {
    await execFileAsync(process.execPath, ['--check', TMP]);
  } catch (error) {
    await rm(TMP, { force: true });
    throw new Error(`client syntax check failed: ${error.stderr || error.message}`);
  }
  await rename(TMP, OUT);
  process.stdout.write(`built ${OUT} (${Buffer.byteLength(output, 'utf8')} bytes)\n`);
  process.stdout.write(`copied ${PDF_OUT} (${(await stat(PDF_OUT)).size} bytes)\n`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
