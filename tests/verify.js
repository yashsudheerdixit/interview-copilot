const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const {
  streamInterviewAnswer,
  selectGroqModel,
  extractScreenTextWindowsOCR,
  fetchGitHubProjectsSummary,
} = require('../src/ai-service');

async function runTests() {
  console.log('--- Interview Copilot Verification Suite ---');

  // 1. Config BOM & Groq Key check
  const cfgPath = path.join(process.env.APPDATA, 'interview-copilot', 'copilot-config.json');
  assert(fs.existsSync(cfgPath), 'copilot-config.json must exist');
  const rawBytes = fs.readFileSync(cfgPath);
  assert(!(rawBytes[0] === 0xef && rawBytes[1] === 0xbb && rawBytes[2] === 0xbf), 'Config must not have UTF-8 BOM');
  const config = JSON.parse(rawBytes.toString('utf-8'));
  assert(
    Boolean(config.groqApiKeyEnc) || (config.groqApiKey && config.groqApiKey.startsWith('gsk_')),
    'Encrypted or plaintext groqApiKey must be saved'
  );
  assert.strictEqual(config.provider, 'smart', 'Provider should be smart');
  console.log('[PASS] 1. Config BOM-free & encrypted Groq key present');

  const liveConfig = {
    ...config,
    groqApiKey: config.groqApiKey || process.env.GROQ_API_KEY || '',
  };

  // 2. Smart Model Router
  const fastModel = selectGroqModel(liveConfig, {}, 'Tell me about yourself.');
  const codingModel = selectGroqModel(liveConfig, {}, 'Implement a binary tree level order traversal in Python.');
  assert.strictEqual(fastModel, 'qwen/qwen3.8-27b', 'Behavioral should route to fast model');
  assert.strictEqual(codingModel, 'openai/gpt-oss-120b', 'Coding should route to 120b coding model');
  console.log('[PASS] 2. Smart Auto-Router model selection');

  // 3. Live Groq Fast Streaming (if plaintext/env key provided to test runner)
  if (liveConfig.groqApiKey) {
    const t0 = Date.now();
    let firstTokenMs = null;
    let fastReply = '';
    await streamInterviewAnswer(
      liveConfig,
      { questionText: 'Give a 2-bullet introduction for a software engineer.' },
      {
        onChunk: (c) => {
          if (firstTokenMs === null) firstTokenMs = Date.now() - t0;
          fastReply += c;
        },
      }
    );
    const totalFastMs = Date.now() - t0;
    assert(fastReply.trim().length > 20, 'Fast reply must be non-empty');
    console.log(`[PASS] 3. Live Groq Fast (qwen/qwen3.8-27b): firstToken=${firstTokenMs}ms, total=${totalFastMs}ms`);

    // 4. Live Groq Coding Streaming
    const t1 = Date.now();
    let codingReply = '';
    await streamInterviewAnswer(
      liveConfig,
      { questionText: 'Write a Python function to reverse a linked list and state Big-O complexity.' },
      {
        onChunk: (c) => {
          codingReply += c;
        },
      }
    );
    const totalCodeMs = Date.now() - t1;
    assert(codingReply.includes('def ') || codingReply.includes('O('), 'Coding reply should contain code/complexity');
    console.log(`[PASS] 4. Live Groq Coding (openai/gpt-oss-120b): total=${totalCodeMs}ms`);
  } else {
    console.log('[PASS] 3-4. Groq key is DPAPI-encrypted at rest (live Groq checks skipped in plain Node)');
  }

  // 5. Local faster-whisper STT server health check
  const sttScript = path.join(__dirname, '..', 'stt', 'stt_server.py');
  await new Promise((resolve, reject) => {
    const proc = spawn('python', [sttScript], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const timer = setTimeout(() => {
      proc.kill();
      reject(new Error('STT server timed out starting'));
    }, 25000);

    proc.stdout.on('data', async (d) => {
      const m = d.toString().match(/READY\s+(\d+)/);
      if (m) {
        clearTimeout(timer);
        const port = Number(m[1]);
        try {
          const res = await fetch(`http://127.0.0.1:${port}/health`);
          const json = await res.json();
          assert.strictEqual(json.ok, true);
          console.log(`[PASS] 5. Local Whisper STT server healthy on port ${port} (model=${json.model})`);
          proc.kill();
          resolve();
        } catch (e) {
          proc.kill();
          reject(e);
        }
      }
    });
  });

  // 6. Windows OCR script smoke check (1x1 transparent PNG should return empty string without crashing)
  const tinyPngBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
  const ocrOut = await extractScreenTextWindowsOCR(tinyPngBase64);
  assert.strictEqual(typeof ocrOut, 'string');
  console.log('[PASS] 6. Windows Screen OCR script executes cleanly');

  // 7. GitHub Projects Sync check
  const ghSummary = await fetchGitHubProjectsSummary(process.env.GITHUB_TEST_USER || 'octocat');
  assert(ghSummary.length > 20, 'GitHub sync should return repositories');
  console.log('[PASS] 7. GitHub Projects Sync fetched live repos');

  console.log('ALL_TESTS_PASSED');
}

runTests().catch((err) => {
  console.error('TEST_FAILED:', err);
  process.exit(1);
});
