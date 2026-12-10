/**
 * scripts/test-thumbs.mjs — lib/thumbs.js 的独立测试。
 *
 * 不再依赖本机真实文献库里的 PDF：脚本内生成一份最小合法单页 PDF。
 * 环境没装 mutool 时，跳过需要真正渲染的断言并打印提示（CI 默认没有 mutool）；
 * 路径安全、参数校验、mutool 解析优先级这些不需要 mutool 的部分始终跑。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createThumbnailer, dpiForWidth, resolveMutool } from '../lib/thumbs.js';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const logger = { warn() {}, info() {}, error() {} };

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lectero-thumbs-test-'));
const dataDir = path.join(tmpRoot, 'data');
const samplePdf = path.join(tmpRoot, 'sample.pdf');
const SAMPLE_ID = 'test-sample-paper';

/**
 * 拼一份最小合法单页 PDF（300×300pt，一页，Helvetica 一行字）。
 * 不引第三方库：xref 偏移自己算，mutool/pdftotext 都能正常读。
 */
function buildPdf() {
  const content = 'BT /F1 12 Tf 20 150 Td (Hello Lectero) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] '
      + '/Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

fs.writeFileSync(samplePdf, buildPdf());

/** 读 PNG 的 IHDR，拿到真实像素宽高。 */
function pngSize(file) {
  const buf = fs.readFileSync(file);
  assert.ok(buf.length >= 24, 'PNG 至少要有一个 IHDR 块');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), buf };
}

function cleanup() {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

try {
  // ---- mutool 解析：环境变量优先（新名 > 旧名），没有硬编码绝对路径 ----
  {
    const saved = {
      LECTERO_MUTOOL: process.env.LECTERO_MUTOOL,
      KB_READER_MUTOOL: process.env.KB_READER_MUTOOL,
    };
    try {
      process.env.LECTERO_MUTOOL = '/tmp/lectero-new-mutool';
      process.env.KB_READER_MUTOOL = '/tmp/lectero-old-mutool';
      assert.equal(resolveMutool(), '/tmp/lectero-new-mutool', 'LECTERO_MUTOOL must win');
      delete process.env.LECTERO_MUTOOL;
      assert.equal(resolveMutool(), '/tmp/lectero-old-mutool', 'KB_READER_MUTOOL is the legacy fallback');
      delete process.env.KB_READER_MUTOOL;
      const detected = resolveMutool();
      assert.ok(detected === null || path.basename(detected) === 'mutool',
        'without env, resolution must be a mutool path or null: ' + detected);
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }

  const mutool = resolveMutool();
  const thumb = createThumbnailer({ dataDir, logger });

  // ---- 缓存目录位置 ----
  assert.equal(thumb.cacheDir, path.join(dataDir, 'thumbs'));

  // ---- 没有 PDF 的论文：返回失败，不抛错 ----
  {
    const result = await thumb.render({ id: 'no-pdf-paper', source: null }, 1);
    assert.equal(result.ok, false, 'source 为 null 必须失败');
    assert.equal(result.reason, 'no_pdf');
    assert.ok(!fs.existsSync(path.join(dataDir, 'thumbs', 'no-pdf-paper')), '没有 PDF 不该建缓存目录');
  }

  // ---- 非法 paperId：一律拒掉（这个 id 要拼进文件系统路径） ----
  for (const badId of ['../evil', 'a/b', '..', '', '-leading-dash', '.hidden', 'sp ace', '中文']) {
    const result = await thumb.render({ id: badId, source: samplePdf }, 1);
    assert.equal(result.ok, false, `paperId ${JSON.stringify(badId)} 必须被拒`);
    assert.equal(result.reason, 'invalid_id');
  }
  assert.ok(!fs.existsSync(path.join(path.dirname(dataDir), 'evil')), '不能写到缓存目录外面');

  // ---- 非法页码 ----
  for (const badPage of [0, -1, 1.5, NaN]) {
    const result = await thumb.render({ id: SAMPLE_ID, source: samplePdf }, badPage);
    assert.equal(result.ok, false, `页码 ${badPage} 必须失败`);
    assert.equal(result.reason, 'invalid_page');
  }

  // ---- PDF 路径不存在 ----
  {
    const result = await thumb.render({ id: 'ghost', source: path.join(tmpRoot, '__no_such__.pdf') }, 1);
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'pdf_missing');
  }

  // ---- 明确传入 mutoolBin:null：报 mutool_missing，而不是偷偷用 PATH 里的 ----
  {
    const noMutool = createThumbnailer({ dataDir, logger, mutoolBin: null });
    const result = await noMutool.render({ id: SAMPLE_ID, source: samplePdf }, 1);
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'mutool_missing');
  }

  // ---- dpi 换算：目标宽度越大 dpi 越高，但有上下限 ----
  assert.equal(dpiForWidth(96), 11);
  assert.equal(dpiForWidth(8), 10, 'dpi 下限 10');
  assert.equal(dpiForWidth(100000), 72, 'dpi 上限 72');

  if (!mutool) {
    console.log('thumbs tests passed (mutool not found — render assertions skipped)');
    console.log('  install mutool or set LECTERO_MUTOOL to exercise page rendering');
  } else {
    // ---- 单页 PDF 渲染第 1 页 ----
    const started = process.hrtime.bigint();
    const first = await thumb.render({ id: SAMPLE_ID, source: samplePdf }, 1);
    const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;

    assert.equal(first.ok, true, '最小单页 PDF 必须渲染成功: ' + JSON.stringify(first));
    assert.ok(fs.existsSync(first.pngPath), 'pngPath 必须真实存在');
    assert.ok(first.pngPath.startsWith(path.join(dataDir, 'thumbs', SAMPLE_ID)),
      'pngPath 必须在缓存目录里: ' + first.pngPath);

    const { width, height, buf } = pngSize(first.pngPath);
    assert.ok(buf.subarray(0, 8).equals(PNG_MAGIC), '必须是合法 PNG（magic bytes 89 50 4E 47）');
    assert.ok(first.bytes > 100, `缩略图字节数应大于 100，实际 ${first.bytes}`);
    assert.equal(buf.length, first.bytes, 'bytes 应等于磁盘上的文件大小');
    assert.ok(width > 20 && width <= 400, `缩略图宽度应合理，实际 ${width}`);
    assert.ok(height > 20 && height <= 600, `缩略图高度应合理，实际 ${height}`);

    // ---- 第二次请求同一页：走缓存，路径不变 ----
    const second = await thumb.render({ id: SAMPLE_ID, source: samplePdf }, 1);
    assert.equal(second.ok, true);
    assert.equal(second.pngPath, first.pngPath, '缓存命中应返回同一个路径');
    assert.equal(second.bytes, first.bytes);

    // ---- 源 PDF 更新后，旧缩略图必须失效重渲 ----
    {
      const now = new Date();
      fs.utimesSync(samplePdf, now, now);
      const refreshed = await thumb.render({ id: SAMPLE_ID, source: samplePdf }, 1);
      assert.equal(refreshed.ok, true);
      const outStat = fs.statSync(refreshed.pngPath);
      const srcStat = fs.statSync(samplePdf);
      assert.ok(outStat.mtimeMs >= srcStat.mtimeMs, '重渲后的缩略图不能比源 PDF 旧');
    }

    // ---- 不同宽度不能复用第一次的缩略图缓存 ----
    {
      const wide = await thumb.render({ id: SAMPLE_ID, source: samplePdf }, 1, { width: 192 });
      assert.equal(wide.ok, true);
      assert.notEqual(wide.pngPath, first.pngPath, '不同宽度必须使用独立缓存文件');
      const widePng = pngSize(wide.pngPath);
      assert.ok(widePng.width > width, `宽缩略图应比默认图更宽：${widePng.width} vs ${width}`);
    }

    // ---- 超出实际页数：返回失败，而不是把末页当成功页 ----
    {
      const result = await thumb.render({ id: SAMPLE_ID, source: samplePdf }, 9999);
      assert.equal(result.ok, false, '越界页码必须失败');
      assert.equal(result.reason, 'page_out_of_range');
      assert.ok(!fs.existsSync(path.join(dataDir, 'thumbs', SAMPLE_ID, 'p9999.png')),
        '越界页码不该留下缓存文件');
    }

    // ---- 同一页并发请求：只渲一次，结果一致 ----
    {
      const paper = { id: 'concurrent-paper', source: samplePdf };
      const results = await Promise.all([
        thumb.render(paper, 1),
        thumb.render(paper, 1),
        thumb.render(paper, 1),
      ]);
      for (const result of results) {
        assert.equal(result.ok, true, '并发请求都要成功');
        assert.equal(result.pngPath, results[0].pngPath, '并发请求应共享同一次渲染');
      }
      assert.ok(fs.existsSync(results[0].pngPath));
      assert.ok(results[0].bytes > 100);
    }

    console.log('thumbs tests passed');
    console.log(`  mutool: ${mutool}`);
    console.log(`  sample: ${first.pngPath}`);
    console.log(`  size:   ${width}x${height}px, ${first.bytes} bytes, ${elapsedMs.toFixed(1)}ms`);
    console.log(`  dpi:    ${dpiForWidth(96)} (width=96)`);
  }
} finally {
  cleanup();
}
