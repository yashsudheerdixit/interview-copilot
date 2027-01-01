const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

function buildSystemPrompt(config) {
  const modeInstructions = {
    auto: 'Detect whether the question is Behavioral, Technical/Coding, System Design, or General, and apply the best structure automatically.',
    behavioral:
      'Use the STAR method (Situation, Task, Action, Result). Anchor every story in specific experiences, metrics, and projects from the candidate resume.',
    coding:
      'Provide: 1) Quick intuition/approach (2-3 bullets), 2) Time & Space Complexity (Big-O), 3) Clean, bug-free code, 4) Key edge cases to mention aloud.',
    system_design:
      'Structure the answer clearly: 1) Clarifying questions & scale assumptions, 2) High-level architecture, 3) Data model & APIs, 4) Bottlenecks, caching, sharding & trade-offs.',
  };

  const styleInstructions = {
    concise:
      'Keep answers crisp, scannable, and easy to glance at while speaking live. Use bold lead-ins and short bullet points. Write in first person ("I...") as natural talking points.',
    detailed:
      'Provide a comprehensive, well-structured answer with examples and technical depth, written in first person.',
    code_first:
      'Lead immediately with clean, production-quality code, followed by a brief complexity analysis and talking points.',
  };

  const parts = [
    'You are a real-time, stealth AI interview copilot speaking AS the candidate during a live interview.',
    'Voice & Delivery: Sound completely natural, confident, and conversational in first person ("I built...", "At my previous role, I...", "The way I handle that is..."). Start with a crisp 1-sentence spoken opener you can say aloud in 2 seconds, followed by 3–4 scannable bullet talking points.',
    `Interview Mode: ${modeInstructions[config.interviewMode] || modeInstructions.auto}`,
    `Response Style: ${styleInstructions[config.responseStyle] || styleInstructions.concise}`,
  ];

  if (config.roleTitle && config.roleTitle.trim()) {
    parts.push(`Target Role: ${config.roleTitle.trim()}`);
  }
  if (config.jobDescription && config.jobDescription.trim()) {
    parts.push(`Job Description:\n${config.jobDescription.trim().slice(0, 4000)}`);
  }
  if (config.resumeText && config.resumeText.trim()) {
    parts.push(`Candidate Background & Projects:\n${config.resumeText.trim().slice(0, 6000)}`);
  }
  if (config.githubProjectsSummary && config.githubProjectsSummary.trim()) {
    parts.push(`Latest GitHub Repositories (auto-synced):\n${config.githubProjectsSummary.trim().slice(0, 2000)}`);
  }

  parts.push(
    'Never mention being an AI or include filler like "Here is a suggested answer". Output only natural, interview-ready talking points or code.'
  );

  return parts.join('\n\n');
}

function validateLoopbackUrl(rawUrl) {
  const input = (rawUrl || 'http://127.0.0.1:11434').trim();
  const parsed = new URL(input);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http/https Ollama URLs are permitted.');
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1' && host !== '[::1]') {
    throw new Error('Only localhost / 127.0.0.1 Ollama URLs are permitted.');
  }
  return parsed.origin;
}

async function parseSSEStream(response, onEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith('data:')) continue;
      const data = trimmed.slice(5).trim();
      if (data === '[DONE]') return;
      try {
        onEvent(JSON.parse(data));
      } catch {
        // Ignore partial SSE lines
      }
    }
  }
  const rem = buffer.trim();
  if (rem.startsWith('data:')) {
    const data = rem.slice(5).trim();
    if (data && data !== '[DONE]') {
      try { onEvent(JSON.parse(data)); } catch {}
    }
  }
}

async function parseNDJSONStream(response, onEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        onEvent(JSON.parse(trimmed));
      } catch {
        // Ignore partial JSON
      }
    }
  }
  const rem = buffer.trim();
  if (rem) {
    try { onEvent(JSON.parse(rem)); } catch {}
  }
}

function extractScreenTextWindowsOCR(imageBase64) {
  return new Promise((resolve, reject) => {
    const tmpPath = path.join(os.tmpdir(), `copilot_ocr_${crypto.randomUUID()}.png`);
    const packagedPath = process.resourcesPath ? path.join(process.resourcesPath, 'stt', 'screen_ocr.ps1') : '';
    const scriptPath = packagedPath && fs.existsSync(packagedPath)
      ? packagedPath
      : path.join(__dirname, '..', 'stt', 'screen_ocr.ps1');

    try {
      fs.writeFileSync(tmpPath, Buffer.from(imageBase64, 'base64'));
    } catch (err) {
      return reject(err);
    }

    execFile(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-ImagePath', tmpPath],
      { timeout: 20000, windowsHide: true },
      (err, stdout, stderr) => {
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {
          // Ignore cleanup failure
        }
        if (err) {
          return reject(new Error(stderr || err.message || 'Screen OCR failed'));
        }
        resolve((stdout || '').trim());
      }
    );
  });
}

async function transcribeWithLocalWhisper(sttPort, audioBase64, sttToken = '') {
  if (!sttPort) {
    throw new Error('Local Whisper STT server is still starting or unavailable.');
  }
  const buffer = Buffer.from(audioBase64, 'base64');
  const headers = { 'Content-Type': 'application/octet-stream' };
  if (sttToken) headers['X-STT-Token'] = sttToken;
  const res = await fetch(`http://127.0.0.1:${sttPort}/transcribe`, {
    method: 'POST',
    headers,
    body: buffer,
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Local Whisper error (${res.status}): ${errText}`);
  }
  const json = await res.json();
  return (json.text || '').trim();
}

function extensionForMime(mimeType = 'audio/webm') {
  const low = String(mimeType || '').toLowerCase();
  if (low.includes('wav')) return 'wav';
  if (low.includes('ogg')) return 'ogg';
  if (low.includes('mp4') || low.includes('m4a')) return 'm4a';
  if (low.includes('mpeg') || low.includes('mp3')) return 'mp3';
  return 'webm';
}

async function transcribeWithGroqWhisper(config, audioBase64, mimeType = 'audio/webm') {
  if (!config.groqApiKey) {
    throw new Error('Groq API key is missing.');
  }
  const buffer = Buffer.from(audioBase64, 'base64');
  const ext = extensionForMime(mimeType);
  const formData = new FormData();
  formData.append('file', new Blob([buffer], { type: mimeType }), `audio.${ext}`);
  formData.append('model', 'whisper-large-v3-turbo');

  const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.groqApiKey}` },
    body: formData,
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Groq Whisper error (${res.status}): ${errText}`);
  }
  const json = await res.json();
  return (json.text || '').trim();
}

async function transcribeAudioChunk(config, { audioBase64, mimeType = 'audio/webm', sttPort = null, sttToken = '' }) {
  if (config.sttMode !== 'cloud' && sttPort) {
    try {
      return await transcribeWithLocalWhisper(sttPort, audioBase64, sttToken);
    } catch (err) {
      if (config.groqApiKey) {
        return await transcribeWithGroqWhisper(config, audioBase64, mimeType);
      }
      throw err;
    }
  }
  if (config.groqApiKey) {
    return await transcribeWithGroqWhisper(config, audioBase64, mimeType);
  }
  return await transcribeWithLocalWhisper(sttPort, audioBase64, sttToken);
}

async function resolveInputToText(config, payload, { sttPort, sttToken, onTranscript }) {
  let questionText = (payload.questionText || '').trim();

  if (payload.audioBase64 && !questionText) {
    questionText = await transcribeAudioChunk(config, {
      audioBase64: payload.audioBase64,
      mimeType: payload.mimeType || 'audio/webm',
      sttPort,
      sttToken,
    });
    if (!questionText || questionText.length < 4) return '';
    if (onTranscript) onTranscript(questionText);
    return questionText;
  }

  if (payload.imageBase64 && !questionText) {
    const ocrText = await extractScreenTextWindowsOCR(payload.imageBase64);
    if (!ocrText || ocrText.length < 8) {
      throw new Error('Could not read text from the captured screen. Make sure the problem text is visible.');
    }
    const preview = ocrText.replace(/\s+/g, ' ').slice(0, 120);
    if (onTranscript) onTranscript(`📷 Screen OCR: ${preview}${ocrText.length > 120 ? '...' : ''}`);
    return `Here is the text captured from my interview/coding screen. Solve or answer it clearly:\n\n${ocrText.slice(0, 6000)}`;
  }

  return questionText;
}

function selectGroqModel(config, payload, questionText) {
  const isCodingOrHeavy =
    Boolean(payload.imageBase64) ||
    config.interviewMode === 'coding' ||
    config.interviewMode === 'system_design' ||
    /\b(leetcode|time complexity|space complexity|algorithm|binary tree|dynamic programming|sql query|system design|architecture|implement|function|class)\b/i.test(
      questionText
    );

  if (isCodingOrHeavy && config.groqCodingModel) {
    return config.groqCodingModel;
  }
  return config.groqModel || 'qwen/qwen3.8-27b';
}

async function streamGroq(config, questionText, payload, { signal, onChunk, systemPromptOverride }) {
  if (!config.groqApiKey) {
    throw new Error('Groq API key is missing. Open Settings (⚙) to add your key.');
  }

  const model = selectGroqModel(config, payload, questionText);
  const messages = [{ role: 'system', content: systemPromptOverride || buildSystemPrompt(config) }];

  if (Array.isArray(payload.history)) {
    for (const turn of payload.history.slice(-4)) {
      if (turn.question) messages.push({ role: 'user', content: turn.question });
      if (turn.answer) messages.push({ role: 'assistant', content: turn.answer });
    }
  }
  messages.push({ role: 'user', content: questionText });

  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.groqApiKey}`,
    },
    body: JSON.stringify({
      model,
      messages,
      stream: true,
      temperature: 0.35,
      max_tokens: 700,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Groq API error (${res.status}): ${errText}`);
  }

  await parseSSEStream(res, (json) => {
    const delta = json.choices?.[0]?.delta?.content;
    if (delta) onChunk(delta);
  });
}

async function streamOllama(config, questionText, payload, { signal, onChunk, systemPromptOverride }) {
  const baseUrl = validateLoopbackUrl(config.ollamaUrl);
  const model = config.ollamaModel || 'qwen2.5-coder:3b';

  const messages = [{ role: 'system', content: systemPromptOverride || buildSystemPrompt(config) }];
  if (Array.isArray(payload.history)) {
    for (const turn of payload.history.slice(-4)) {
      if (turn.question) messages.push({ role: 'user', content: turn.question });
      if (turn.answer) messages.push({ role: 'assistant', content: turn.answer });
    }
  }
  messages.push({ role: 'user', content: questionText });

  let res;
  try {
    res = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages,
        stream: true,
        options: { temperature: 0.35, num_predict: 900 },
      }),
    });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new Error(
      `Cannot connect to Ollama at ${baseUrl}. Make sure Ollama is running (ollama serve).`
    );
  }

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Ollama error (${res.status}): ${errText}`);
  }

  await parseNDJSONStream(res, (json) => {
    const delta = json.message?.content;
    if (delta) onChunk(delta);
  });
}

async function streamInterviewAnswer(config, payload, callbacks) {
  const { signal, sttPort, sttToken, onChunk, onTranscript, systemPromptOverride } = callbacks;
  const questionText = await resolveInputToText(config, payload, { sttPort, sttToken, onTranscript });
  if (signal && signal.aborted) {
    const abortErr = new Error('Aborted');
    abortErr.name = 'AbortError';
    throw abortErr;
  }
  if (!questionText) return;

  const provider = config.provider || 'smart';

  if (provider === 'ollama') {
    return await streamOllama(config, questionText, payload, { signal, onChunk, systemPromptOverride });
  }

  if (provider === 'groq') {
    return await streamGroq(config, questionText, payload, { signal, onChunk, systemPromptOverride });
  }

  // Smart Auto-Router: Try Groq (~0.3s-1.5s) first, automatically fallback to Ollama if Groq fails
  if (config.groqApiKey) {
    let emittedAny = false;
    try {
      await streamGroq(config, questionText, payload, {
        signal,
        systemPromptOverride,
        onChunk: (chunk) => {
          emittedAny = true;
          onChunk(chunk);
        },
      });
      return;
    } catch (groqErr) {
      if (groqErr.name === 'AbortError' || emittedAny) throw groqErr;
      // Fallback to local Ollama automatically
      try {
        await streamOllama(config, questionText, payload, { signal, onChunk, systemPromptOverride });
        return;
      } catch (ollamaErr) {
        throw new Error(`Groq failed (${groqErr.message}) & Ollama fallback failed (${ollamaErr.message})`);
      }
    }
  }

  return await streamOllama(config, questionText, payload, { signal, onChunk, systemPromptOverride });
}

async function checkOllamaStatus(ollamaUrl = 'http://127.0.0.1:11434') {
  try {
    const baseUrl = validateLoopbackUrl(ollamaUrl);
    const res = await fetch(`${baseUrl}/api/tags`, {
      method: 'GET',
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return { running: false, models: [] };
    const data = await res.json();
    const models = (data.models || []).map((m) => m.name);
    return { running: true, models };
  } catch (err) {
    return { running: false, models: [], error: err.message };
  }
}

async function fetchGitHubProjectsSummary(username) {
  const cleanUser = String(username || '').trim().replace(/[^a-zA-Z0-9-]/g, '');
  if (!cleanUser) throw new Error('Invalid GitHub username');

  const res = await fetch(
    `https://api.github.com/users/${encodeURIComponent(cleanUser)}/repos?sort=updated&per_page=20`,
    {
      headers: {
        'User-Agent': 'interview-copilot',
        Accept: 'application/vnd.github+json',
      },
      signal: AbortSignal.timeout(6000),
    }
  );
  if (!res.ok) {
    throw new Error(`GitHub API error (${res.status})`);
  }
  const repos = await res.json();
  if (!Array.isArray(repos) || repos.length === 0) {
    return '';
  }
  return repos
    .filter((r) => !r.fork)
    .slice(0, 8)
    .map((r) => `- ${r.name}${r.language ? ` [${r.language}]` : ''}: ${r.description || 'Software/AI repository'}`)
    .join('\n');
}

async function runMockInterviewAction(config, { action, topic = 'mixed', question = '', userAnswer = '' }) {
  const topicPrompts = {
    mixed: 'Ask a realistic technical or behavioral interview question tailored to the candidate background.',
    behavioral: 'Ask a challenging behavioral interview question (STAR format) relevant to the candidate projects or internship.',
    coding: 'Ask a practical coding, SQL, FastAPI, or system design interview question for an AI/Backend engineer.',
    resume: 'Pick one specific project or skill from the candidate background and ask a deep follow-up interview question about it.',
  };

  let prompt = '';
  if (action === 'generate-question') {
    prompt = [
      `Candidate Background:\n${(config.resumeText || '').slice(0, 3000)}`,
      config.jobDescription ? `Target JD:\n${config.jobDescription.slice(0, 1500)}` : '',
      topicPrompts[topic] || topicPrompts.mixed,
      'Output ONLY the interview question itself (1-2 sentences, spoken interviewer tone, no preamble).',
    ]
      .filter(Boolean)
      .join('\n\n');
  } else if (action === 'grade-answer') {
    prompt = [
      `You are a strict, constructive technical interviewer.`,
      `Question asked: "${question}"`,
      `Candidate's spoken/typed answer: "${userAnswer}"`,
      `Candidate Background:\n${(config.resumeText || '').slice(0, 2000)}`,
      `Evaluate the answer concisely using this exact structure:\n**Score:** X/10\n**What Worked:** 1-2 bullets\n**What to Improve:** 1-2 bullets\n**Stronger Sample Answer:** 2-3 crisp sentences in first person.`,
    ].join('\n\n');
  } else {
    throw new Error('Unknown mock interview action');
  }

  const systemPromptOverride =
    action === 'generate-question'
      ? 'You are a senior technical interviewer conducting a live interview. Output ONLY one crisp interview question (1-2 sentences) with zero preamble, zero bullets, and zero answers.'
      : 'You are a strict, constructive technical interviewer evaluating a candidate response. Follow the exact requested feedback format concisely.';

  let output = '';
  await streamInterviewAnswer(
    { ...config, interviewMode: 'auto', responseStyle: 'concise' },
    { questionText: prompt },
    {
      systemPromptOverride,
      onChunk: (c) => {
        output += c;
      },
    }
  );
  return output.trim();
}

async function syncActiveGroqModels(config) {
  if (!config.groqApiKey) return { updated: false, models: [] };
  try {
    const res = await fetch('https://api.groq.com/openai/v1/models', {
      headers: { Authorization: `Bearer ${config.groqApiKey}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return { updated: false, models: [] };
    const json = await res.json();
    const chatModels = (json.data || [])
      .filter((m) => m.active !== false)
      .map((m) => m.id)
      .filter((id) => !/whisper|guard|orpheus|tts|embed/i.test(id));

    if (chatModels.length === 0) return { updated: false, models: [] };

    let updated = false;
    if (!chatModels.includes(config.groqModel)) {
      config.groqModel =
        chatModels.find((id) => /qwen|llama.*8b|flash/i.test(id)) || chatModels[0];
      updated = true;
    }
    if (!chatModels.includes(config.groqCodingModel)) {
      config.groqCodingModel =
        chatModels.find((id) => /120b|70b|qwen/i.test(id)) || chatModels[0];
      updated = true;
    }
    return { updated, models: chatModels };
  } catch {
    return { updated: false, models: [] };
  }
}

module.exports = {
  streamInterviewAnswer,
  transcribeAudioChunk,
  extractScreenTextWindowsOCR,
  checkOllamaStatus,
  fetchGitHubProjectsSummary,
  runMockInterviewAction,
  syncActiveGroqModels,
  selectGroqModel,
};
