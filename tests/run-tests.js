'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
const stripExports = src => src.replace(/^export\s+(async\s+function|function|const)\s+/gm, '$1 ');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log('PASS:', name);
  } catch (err) {
    failed++;
    console.error('FAIL:', name);
    console.error(err);
  }
}

function makeSSEStream(chunks) {
  const enc = new TextEncoder();
  let i = 0;
  return {
    getReader() {
      return {
        async read() {
          if (i >= chunks.length) return { value: undefined, done: true };
          return { value: enc.encode(chunks[i++]), done: false };
        },
        releaseLock() {}
      };
    }
  };
}

(async () => {
  await test('manifest referenced files exist and permissions exclude redundant tabs', async () => {
    const manifest = JSON.parse(read('manifest.json'));
    assert.equal(manifest.permissions.includes('tabs'), false);
    const required = [
      ...Object.values(manifest.icons || {}),
      ...Object.values(manifest.action?.default_icon || {}),
      manifest.side_panel?.default_path,
      manifest.options_page,
      manifest.background?.service_worker,
      'content/extract.js'
    ].filter(Boolean);
    for (const rel of required) {
      assert.equal(fs.existsSync(path.join(root, rel)), true, `Missing file: ${rel}`);
    }
  });

  const apiCtx = vm.createContext({
    console, URL, TextDecoder, TextEncoder, AbortController,
    setTimeout, clearTimeout,
    fetch: async () => { throw new Error('unexpected fetch'); }
  });
  vm.runInContext(stripExports(read('background/api.js')), apiCtx);

  await test('validateApiBase, buildChatEndpoint, isLocalApiBase, and isReasoningModel work accurately', async () => {
    assert.equal(apiCtx.buildChatEndpoint('https://api.deepseek.com'), 'https://api.deepseek.com/chat/completions');
    assert.equal(apiCtx.buildChatEndpoint('https://api.openai.com'), 'https://api.openai.com/v1/chat/completions');
    assert.equal(apiCtx.buildChatEndpoint('http://127.0.0.1:11434/v1/'), 'http://127.0.0.1:11434/v1/chat/completions');
    assert.throws(() => apiCtx.validateApiBase('http://example.com/v1'));

    assert.equal(apiCtx.isLocalApiBase('http://localhost:11434/v1'), true);
    assert.equal(apiCtx.isLocalApiBase('https://api.deepseek.com'), false);

    assert.equal(apiCtx.isReasoningModel('deepseek-reasoner'), true);
    assert.equal(apiCtx.isReasoningModel('o3-mini'), true);
    assert.equal(apiCtx.isReasoningModel('deepseek-chat'), false);
  });

  await test('Leaf Suite v1 config export and cross-extension import work cleanly', async () => {
    const exportedNoKey = apiCtx.buildLeafSuiteExport(
      { apiBase: 'https://api.deepseek.com', apiKey: 'sk-secret', model: 'deepseek-chat', maxChars: 30000, cacheMaxEntries: 200 },
      { includeApiKey: false }
    );
    assert.equal(exportedNoKey.schema, 'leaf-suite/v1');
    assert.equal(exportedNoKey.api.apiKey, '');
    assert.equal(exportedNoKey.read.maxChars, 30000);

    const exportedWithKey = apiCtx.buildLeafSuiteExport({ apiBase: 'https://api.openai.com/v1', apiKey: 'sk-keep', model: 'gpt-4o-mini' }, { includeApiKey: true });
    assert.equal(exportedWithKey.api.apiKey, 'sk-keep');

    const fromQuiz = apiCtx.parseLeafSuiteImport(JSON.stringify({
      schema: 'leaf-suite/v1',
      source: 'leaf-quiz',
      api: { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-q1', model: 'deepseek-reasoner', temperature: 0.2, streamMode: false, jsonMode: false }
    }));
    assert.equal(fromQuiz.apiBase, 'https://api.deepseek.com/v1');
    assert.equal(fromQuiz.apiKey, 'sk-q1');
    assert.equal(fromQuiz.model, 'deepseek-reasoner');
    assert.equal(fromQuiz.streamMode, false);
    assert.equal(fromQuiz.jsonMode, false);

    const fromTranslateRaw = apiCtx.parseLeafSuiteImport({ url: 'https://api.openai.com/v1', key: 'sk-t1', model: 'gpt-4o-mini', stream: true });
    assert.equal(fromTranslateRaw.apiBase, 'https://api.openai.com/v1');
    assert.equal(fromTranslateRaw.apiKey, 'sk-t1');

    assert.throws(() => apiCtx.parseLeafSuiteImport({ schema: 'leaf-suite/v1', api: { baseUrl: 'http://example.com/v1' } }));
  });

  await test('sampleLongText strips trailing bibliography before truncating', async () => {
    const body = 'A'.repeat(4800) + '\nConclusion: our method reduces latency by 42%.';
    const refs = '\nReferences\n[1] Smith et al. (2024) https://arxiv.org/abs/2401.00001\n[2] Doe et al. (2023) doi.org/10.1/x\n' + 'B'.repeat(2000);
    const sampled = apiCtx.sampleLongText(body + refs, 5500);
    assert.equal(sampled.truncated, false);
    assert.equal(sampled.text.includes('reduces latency by 42%'), true);
    assert.equal(sampled.text.includes('Smith et al.'), false);
  });

  await test('extractJsonObject handles raw JSON, fenced JSON, and surrounding prose', async () => {
    const obj = apiCtx.extractJsonObject('Here is result:\n```json\n{"core":"结论","worth_reading":"精读"}\n```');
    assert.equal(obj.core, '结论');
    assert.equal(obj.worth_reading, '精读');
  });

  await test('readChatCompletion tracks reasoning chunks, content deltas, and resets idle timer', async () => {
    let resets = 0;
    const events = [];
    const resp = {
      headers: { get: () => 'text/event-stream' },
      body: makeSSEStream([
        'data: {"choices":[{"delta":{"reasoning_content":"先分析论点"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"{\\"core\\":\\"好文章\\"}"}}]}\n\ndata: [DONE]\n'
      ])
    };
    const res = await apiCtx.readChatCompletion(
      resp,
      (delta, total, meta) => events.push({ delta, total, reasoningChars: meta?.reasoningChars || 0 }),
      { resetTimer: () => { resets++; } }
    );
    assert.equal(res.content, '{"core":"好文章"}');
    assert.equal(resets, 2);
    assert.equal(events[0].total, 0);
    assert.equal(events[0].reasoningChars, 5);
    assert.equal(events[1].total > 0, true);
  });

  await test('callAnalyzeApi allows keyless localhost Ollama endpoint', async () => {
    const localCtx = vm.createContext({
      console, URL, TextDecoder, TextEncoder, AbortController,
      setTimeout, clearTimeout,
      fetch: async (_url, opts) => {
        assert.equal(opts.headers.Authorization, undefined);
        return {
          ok: true,
          headers: { get: () => 'application/json' },
          json: async () => ({
            choices: [{ message: { content: JSON.stringify({ core: '本地总结', worth_reading: '扫读', outline: [], terms: [], questions: [] }) } }]
          })
        };
      }
    });
    vm.runInContext(stripExports(read('background/api.js')), localCtx);
    const out = await localCtx.callAnalyzeApi({
      title: '测试',
      url: 'https://example.com/post',
      text: '这是一段足够长的本地模型测试正文内容，用于验证免密钥直连。',
      mode: 'general',
      settings: { apiBase: 'http://127.0.0.1:11434/v1', apiKey: '', model: 'qwen2.5:7b', streamMode: false }
    });
    assert.equal(out.result.core, '本地总结');
  });

  const cacheCtx = vm.createContext({
    console, URL, TextEncoder,
    crypto: crypto.webcrypto
  });
  vm.runInContext(stripExports(read('background/cache.js')), cacheCtx);

  await test('normalizeUrl strips tracking params and hash while preserving meaningful params', async () => {
    assert.equal(
      cacheCtx.normalizeUrl('https://www.bilibili.com/read/cv12345?id=9&spm_id_from=333.999&utm_source=copy#reply'),
      'https://www.bilibili.com/read/cv12345?id=9'
    );
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
})();
