const api = window.copilotAPI;

// HUD Elements
const btnListen = document.getElementById('btnListen');
const pipelineText = document.getElementById('pipelineText');
const stealthBadge = document.getElementById('stealthBadge');
const sttBadge = document.getElementById('sttBadge');
const providerTag = document.getElementById('providerTag');
const latencyBadge = document.getElementById('latencyBadge');

const audioSourceSelect = document.getElementById('audioSourceSelect');
const vuFill = document.getElementById('vuFill');
const btnScreenSolve = document.getElementById('btnScreenSolve');
const modeSelect = document.getElementById('modeSelect');
const btnClear = document.getElementById('btnClear');
const btnExport = document.getElementById('btnExport');
const btnPeek = document.getElementById('btnPeek');
const btnCompact = document.getElementById('btnCompact');
const hudShell = document.getElementById('hudShell');
const splitBody = document.getElementById('splitBody');

const transcriptList = document.getElementById('transcriptList');
const transcriptEmpty = document.getElementById('transcriptEmpty');
const answerView = document.getElementById('answerView');
const manualInput = document.getElementById('manualInput');
const btnSendManual = document.getElementById('btnSendManual');

// Settings Elements
const settingsDrawer = document.getElementById('settingsDrawer');
const btnSettings = document.getElementById('btnSettings');
const btnCloseSettings = document.getElementById('btnCloseSettings');
const btnSaveSettings = document.getElementById('btnSaveSettings');
const btnUploadResume = document.getElementById('btnUploadResume');
const btnSyncGitHub = document.getElementById('btnSyncGitHub');
const btnCheckOllama = document.getElementById('btnCheckOllama');
const btnFontDown = document.getElementById('btnFontDown');
const btnFontUp = document.getElementById('btnFontUp');
const btnCopyAnswer = document.getElementById('btnCopyAnswer');
const ollamaStatusText = document.getElementById('ollamaStatusText');

const cfgProvider = document.getElementById('cfgProvider');
const cfgGroqKey = document.getElementById('cfgGroqKey');
const cfgGroqModel = document.getElementById('cfgGroqModel');
const cfgGroqCodingModel = document.getElementById('cfgGroqCodingModel');
const cfgOllamaUrl = document.getElementById('cfgOllamaUrl');
const cfgOllamaModel = document.getElementById('cfgOllamaModel');
const cfgSttMode = document.getElementById('cfgSttMode');
const cfgWhisperModel = document.getElementById('cfgWhisperModel');
const cfgAutoAnswer = document.getElementById('cfgAutoAnswer');
const cfgAutoListen = document.getElementById('cfgAutoListen');
const cfgGithubUser = document.getElementById('cfgGithubUser');
const cfgRole = document.getElementById('cfgRole');
const cfgResume = document.getElementById('cfgResume');
const cfgJD = document.getElementById('cfgJD');
const cfgStyle = document.getElementById('cfgStyle');
const cfgContentProtection = document.getElementById('cfgContentProtection');
const cfgOpacity = document.getElementById('cfgOpacity');
const opacityVal = document.getElementById('opacityVal');
const cfgSilenceMs = document.getElementById('cfgSilenceMs');
const silenceVal = document.getElementById('silenceVal');

// State
let config = {};
let isListening = false;
let isStartingListening = false;
let listenSessionId = 0;
let activeAudioSource = 'system';
let pausedForMock = false;
let isCompact = false;
let isPeek = false;
let autoAnswer = true;
let qaItems = []; // { id, question, answer, elapsedMs }
let selectedId = null;
let activeStreams = new Map();

// Audio / VAD State
let activeStreamsList = [];
let audioCtx = null;
let mixedDest = null;
let analyser = null;
let mediaRecorder = null;
let recordedChunks = [];
let vadRafId = null;
let isSpeaking = false;
let speechStartTime = 0;
let lastSpeechTime = 0;

function setPipelineState(state, label) {
  btnListen.className = `status-toggle state-${state}`;
  pipelineText.textContent = label;
}

function updateSttBadge({ status, error }) {
  if (config.sttMode === 'cloud') {
    sttBadge.textContent = 'STT: Cloud';
    sttBadge.className = 'stt-pill';
    return;
  }
  if (status === 'ready') {
    sttBadge.textContent = 'STT: Whisper ✓';
    sttBadge.className = 'stt-pill ready';
  } else if (status === 'starting') {
    sttBadge.textContent = 'STT: Loading...';
    sttBadge.className = 'stt-pill';
  } else if (status === 'error') {
    sttBadge.textContent = 'STT: Error';
    sttBadge.title = error || 'Local Whisper error';
    sttBadge.className = 'stt-pill';
  } else {
    sttBadge.textContent = 'STT: Off';
    sttBadge.className = 'stt-pill';
  }
}

function renderMarkdown(md) {
  const escaped = md
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  const codeBlocks = [];
  let text = escaped.replace(/```(\w*)\r?\n([\s\S]*?)```/g, (_m, lang, code) => {
    const idx = codeBlocks.length;
    const safeLang = lang || 'code';
    codeBlocks.push(
      `<div class="code-block-wrap"><div class="code-block-header"><span>${safeLang}</span><button class="copy-btn">Copy</button></div><pre><code>${code.trimEnd()}</code></pre></div>`
    );
    return `\uE000CODEBLOCK_${idx}\uE001`;
  });

  const inlineCodes = [];
  text = text.replace(/`([^`\r\n]+)`/g, (_m, code) => {
    const idx = inlineCodes.length;
    inlineCodes.push(`<code>${code}</code>`);
    return `\uE000INLINECODE_${idx}\uE001`;
  });

  text = text
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>');

  const lines = text.split(/\r?\n/);
  let html = '';
  let inList = false;

  for (const line of lines) {
    const bulletMatch = line.match(/^\s*[-*•]\s+(.*)$/);
    const numMatch = line.match(/^\s*\d+\.\s+(.*)$/);
    if (bulletMatch || numMatch) {
      if (!inList) {
        html += '<ul>';
        inList = true;
      }
      html += `<li>${(bulletMatch || numMatch)[1]}</li>`;
    } else {
      if (inList) {
        html += '</ul>';
        inList = false;
      }
      if (line.trim() === '') continue;
      const headingMatch = line.match(/^\s*#{1,3}\s+(.*)$/);
      if (headingMatch) {
        html += `<p><strong>${headingMatch[1]}</strong></p>`;
      } else {
        html += line.startsWith('\uE000CODEBLOCK_') ? line : `<p>${line}</p>`;
      }
    }
  }
  if (inList) html += '</ul>';

  html = html.replace(/\uE000INLINECODE_(\d+)\uE001/g, (_m, i) => inlineCodes[Number(i)] || '');
  return html.replace(/\uE000CODEBLOCK_(\d+)\uE001/g, (_m, i) => codeBlocks[Number(i)] || '');
}

function renderTranscriptList() {
  if (qaItems.length === 0) {
    transcriptList.innerHTML = '';
    transcriptList.appendChild(transcriptEmpty);
    transcriptEmpty.style.display = 'block';
    return;
  }

  transcriptEmpty.style.display = 'none';
  transcriptList.innerHTML = '';
  for (const item of qaItems) {
    const div = document.createElement('div');
    div.className = `transcript-item ${item.id === selectedId ? 'active' : ''}`;
    div.textContent = item.question;
    div.addEventListener('click', () => {
      selectedId = item.id;
      renderTranscriptList();
      renderSelectedAnswer();
    });
    transcriptList.appendChild(div);
  }
  transcriptList.scrollTop = transcriptList.scrollHeight;
}

function showSafeError(el, message) {
  el.innerHTML = '';
  const banner = document.createElement('div');
  banner.className = 'error-banner';
  banner.textContent = String(message || 'Unknown error');
  el.appendChild(banner);
}

function renderSelectedAnswer() {
  const item = qaItems.find((x) => x.id === selectedId);
  if (!item) return;
  if (item.error) {
    showSafeError(answerView, item.error);
    latencyBadge.textContent = '';
  } else if (!item.answer) {
    answerView.innerHTML = '<p style="color:#94a3b8;">Generating answer...</p>';
    latencyBadge.textContent = '';
  } else {
    answerView.innerHTML = renderMarkdown(item.answer);
    latencyBadge.textContent = item.elapsedMs ? `${(item.elapsedMs / 1000).toFixed(2)}s` : '';
  }
  answerView.scrollTop = answerView.scrollHeight;
}

function triggerAI({ questionText = '', audioBase64 = '', mimeType = 'audio/webm', imageBase64 = '' }) {
  const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const initialQ = imageBase64
    ? '📷 Screen Capture (Analyzing...)'
    : questionText || '🎙 Transcribing audio...';

  const item = {
    id: requestId,
    question: initialQ,
    answer: '',
    error: '',
    startTime: Date.now(),
    elapsedMs: null,
  };
  qaItems.push(item);
  selectedId = requestId;
  activeStreams.set(requestId, item);

  renderTranscriptList();
  renderSelectedAnswer();
  setPipelineState('generating', 'Generating...');

  const history = qaItems
    .filter((x) => x.id !== requestId && x.answer && !x.error)
    .slice(-4)
    .map((x) => ({ question: x.question, answer: x.answer }));

  api.generateAnswer({
    requestId,
    questionText,
    audioBase64,
    mimeType,
    imageBase64,
    history,
  });
}

// IPC Stream Listeners
api.onSttStatus(updateSttBadge);

api.onStreamTranscript(({ requestId, transcript }) => {
  const item = activeStreams.get(requestId);
  if (!item) return;
  item.question = transcript;
  renderTranscriptList();
});

let renderRafPending = false;
function scheduleRenderSelectedAnswer() {
  if (renderRafPending) return;
  renderRafPending = true;
  requestAnimationFrame(() => {
    renderRafPending = false;
    renderSelectedAnswer();
  });
}

api.onStreamChunk(({ requestId, text }) => {
  const item = activeStreams.get(requestId);
  if (!item) return;
  item.answer += text;
  if (selectedId === requestId) {
    scheduleRenderSelectedAnswer();
  }
});

api.onStreamDone(({ requestId, aborted }) => {
  const item = activeStreams.get(requestId);
  if (!item) return;
  item.elapsedMs = Date.now() - item.startTime;
  if (!item.answer.trim() && !aborted && !item.error) {
    qaItems = qaItems.filter((x) => x.id !== requestId);
    if (selectedId === requestId) {
      selectedId = qaItems.length ? qaItems[qaItems.length - 1].id : null;
    }
    renderTranscriptList();
  }
  if (selectedId === requestId) renderSelectedAnswer();
  activeStreams.delete(requestId);
  setPipelineState(isListening ? 'listening' : 'ready', isListening ? 'Listening' : 'Answer Ready');
});

api.onStreamError(({ requestId, error }) => {
  const item = activeStreams.get(requestId);
  if (!item) return;
  item.error = error;
  if (selectedId === requestId) renderSelectedAnswer();
  activeStreams.delete(requestId);
  setPipelineState(isListening ? 'listening' : 'idle', isListening ? 'Listening' : 'Idle');
});

answerView.addEventListener('click', async (e) => {
  const btn = e.target.closest('.copy-btn');
  if (!btn) return;
  const code = btn.closest('.code-block-wrap')?.querySelector('code')?.textContent || '';
  await api.copyText(code);
  btn.textContent = 'Copied!';
  setTimeout(() => (btn.textContent = 'Copy'), 1200);
});

// Audio Capture & VAD
async function startListening() {
  if (isListening || isStartingListening) return;
  isStartingListening = true;
  const sessionId = ++listenSessionId;
  const sourceMode = audioSourceSelect.value;

  try {
    audioCtx = new AudioContext();
    mixedDest = audioCtx.createMediaStreamDestination();
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 1024;

    if (sourceMode === 'system' || sourceMode === 'both') {
      const displayStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      displayStream.getVideoTracks().forEach((t) => t.stop());
      if (sessionId !== listenSessionId) {
        displayStream.getTracks().forEach((t) => t.stop());
        return;
      }
      if (displayStream.getAudioTracks().length === 0) {
        throw new Error('No system loopback audio track available.');
      }
      activeStreamsList.push(displayStream);
      const sysSrc = audioCtx.createMediaStreamSource(displayStream);
      sysSrc.connect(mixedDest);
      sysSrc.connect(analyser);
    }

    if (sourceMode === 'mic' || sourceMode === 'both') {
      const micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (sessionId !== listenSessionId) {
        micStream.getTracks().forEach((t) => t.stop());
        return;
      }
      activeStreamsList.push(micStream);
      const micSrc = audioCtx.createMediaStreamSource(micStream);
      micSrc.connect(mixedDest);
      micSrc.connect(analyser);
    }

    if (sessionId !== listenSessionId) return;
    isListening = true;
    activeAudioSource = sourceMode;
    setPipelineState('listening', 'Listening');
    startRecorderCycle();
    monitorVAD();
  } catch (err) {
    if (sessionId === listenSessionId) {
      stopListening();
      showSafeError(answerView, err.message);
    }
  } finally {
    isStartingListening = false;
  }
}

function stopListening() {
  listenSessionId++;
  isListening = false;
  if (vadRafId) cancelAnimationFrame(vadRafId);
  vadRafId = null;

  if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop();
  mediaRecorder = null;

  for (const s of activeStreamsList) s.getTracks().forEach((t) => t.stop());
  activeStreamsList = [];

  if (audioCtx) {
    audioCtx.close().catch(() => {});
    audioCtx = null;
  }

  vuFill.style.width = '0%';
  setPipelineState('idle', 'Paused');
}

function startRecorderCycle() {
  if (!isListening || !mixedDest) return;
  recordedChunks = [];
  isSpeaking = false;
  speechStartTime = 0;
  lastSpeechTime = 0;

  const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
    ? 'audio/webm;codecs=opus'
    : MediaRecorder.isTypeSupported('audio/webm')
      ? 'audio/webm'
      : '';

  try {
    mediaRecorder = mimeType
      ? new MediaRecorder(mixedDest.stream, { mimeType })
      : new MediaRecorder(mixedDest.stream);
  } catch {
    mediaRecorder = new MediaRecorder(mixedDest.stream);
  }
  mediaRecorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) recordedChunks.push(e.data);
  };
  mediaRecorder.start(250);
}

async function flushAndAnswerAudio() {
  const rec = mediaRecorder;
  if (!rec || rec.state === 'inactive') return;

  const blob = await new Promise((resolve) => {
    const chunks = recordedChunks;
    rec.onstop = () => {
      resolve(new Blob(chunks, { type: rec.mimeType || 'audio/webm' }));
    };
    rec.stop();
  });

  if (isListening) startRecorderCycle();
  if (blob.size < 2500) return;

  const base64 = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || '');
      const commaIdx = result.indexOf(',');
      resolve(commaIdx !== -1 ? result.slice(commaIdx + 1) : '');
    };
    reader.onerror = () => reject(new Error('Failed to encode audio chunk'));
    reader.readAsDataURL(blob);
  });

  if (base64) {
    triggerAI({ audioBase64: base64, mimeType: 'audio/webm' });
  }
}

function monitorVAD() {
  if (!isListening || !analyser) return;
  const data = new Uint8Array(analyser.fftSize);

  const tick = () => {
    if (!isListening || !analyser) return;
    analyser.getByteTimeDomainData(data);

    let sumSq = 0;
    for (let i = 0; i < data.length; i++) {
      const norm = (data[i] - 128) / 128;
      sumSq += norm * norm;
    }
    const rms = Math.sqrt(sumSq / data.length);
    vuFill.style.width = `${Math.min(100, Math.round(rms * 450))}%`;

    const threshold = Number(config.vadThreshold) || 0.018;
    const silenceLimit = Number(config.silenceMs) || 1100;
    const now = Date.now();

    if (rms > threshold) {
      if (!isSpeaking) {
        isSpeaking = true;
        speechStartTime = now;
      }
      lastSpeechTime = now;
    } else if (isSpeaking && autoAnswer) {
      if (now - lastSpeechTime >= silenceLimit && lastSpeechTime - speechStartTime >= 800) {
        isSpeaking = false;
        flushAndAnswerAudio();
      }
    }
    vadRafId = requestAnimationFrame(tick);
  };

  vadRafId = requestAnimationFrame(tick);
}

// Controls
btnListen.addEventListener('click', () => (isListening ? stopListening() : startListening()));

cfgAutoAnswer.addEventListener('change', () => {
  autoAnswer = cfgAutoAnswer.checked;
});

btnScreenSolve.addEventListener('click', async () => {
  try {
    const base64 = await api.captureScreen();
    triggerAI({ imageBase64: base64 });
  } catch (err) {
    showSafeError(answerView, err.message);
  }
});

modeSelect.addEventListener('change', async () => {
  config.interviewMode = modeSelect.value;
  await api.saveConfig(config);
});

btnClear.addEventListener('click', () => {
  api.abortGeneration();
  qaItems = [];
  selectedId = null;
  activeStreams.clear();
  latencyBadge.textContent = '';
  renderTranscriptList();
  answerView.innerHTML = '<div class="answer-empty"><div class="empty-title">Cleared</div><p>Ready for the next question.</p></div>';
  setPipelineState(isListening ? 'listening' : 'idle', isListening ? 'Listening' : 'Idle');
  btnClear.textContent = 'Cleared ✓';
  setTimeout(() => { btnClear.textContent = '🗑 Clear'; }, 1500);
});

btnCompact.addEventListener('click', async () => {
  if (!isCompact) {
    settingsDrawer.classList.add('hidden');
    if (!mockDrawer.classList.contains('hidden')) btnCloseMock.click();
  }
  isCompact = !isCompact;
  await api.toggleCompact(isCompact);
  splitBody.classList.toggle('hidden', isCompact);
  btnCompact.textContent = isCompact ? '▼' : '▲';
});

async function togglePeekMode() {
  isPeek = !isPeek;
  hudShell.classList.toggle('peek-mode', isPeek);
  btnPeek.classList.toggle('active-peek', isPeek);
  const targetOpacity = isPeek ? 0.22 : (config.opacity || 0.94);
  await api.setOpacity(targetOpacity);
}

btnPeek.addEventListener('click', togglePeekMode);

btnExport.addEventListener('click', async () => {
  const exportable = qaItems.filter((x) => x.answer || x.error);
  const res = await api.exportSession(exportable);
  if (res && res.ok) {
    btnExport.textContent = 'Exported ✓';
    latencyBadge.textContent = 'Exported ✓';
    setTimeout(() => {
      btnExport.textContent = '📄 Export Review';
      latencyBadge.textContent = '';
    }, 2200);
  } else if (res && res.reason === 'empty') {
    btnExport.textContent = 'Nothing yet';
    setTimeout(() => { btnExport.textContent = '📄 Export Review'; }, 1800);
  } else if (res && res.reason && res.reason !== 'canceled') {
    btnExport.textContent = 'Export Failed';
    btnExport.title = res.reason;
    setTimeout(() => { btnExport.textContent = '📄 Export Review'; }, 2500);
  }
});

function sendManual() {
  const q = manualInput.value.trim();
  if (!q) return;
  manualInput.value = '';
  triggerAI({ questionText: q });
}

btnSendManual.addEventListener('click', sendManual);
manualInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') sendManual();
});

document.getElementById('btnHide').addEventListener('click', () => api.windowAction('hide'));
document.getElementById('btnClose').addEventListener('click', () => api.windowAction('close'));

// Settings
function updateProviderFields() {
  const p = cfgProvider.value;
  document.getElementById('groqFields').classList.toggle('hidden', p === 'ollama');
  document.getElementById('ollamaFields').classList.toggle('hidden', p === 'groq');
}

function updateProviderTag() {
  const names = { smart: 'Smart Auto', groq: 'Groq', ollama: 'Ollama Local' };
  providerTag.textContent = names[config.provider || 'smart'] || 'Smart Auto';
}

cfgProvider.addEventListener('change', updateProviderFields);
cfgOpacity.addEventListener('input', () => {
  opacityVal.textContent = `${cfgOpacity.value}%`;
  if (isPeek) {
    isPeek = false;
    hudShell.classList.remove('peek-mode');
    btnPeek.classList.remove('active-peek');
  }
  api.setOpacity(Number(cfgOpacity.value) / 100);
});
cfgSilenceMs.addEventListener('input', () => {
  silenceVal.textContent = `${cfgSilenceMs.value}ms`;
});

btnSettings.addEventListener('click', () => {
  if (isCompact) btnCompact.click();
  settingsDrawer.classList.remove('hidden');
});
btnCloseSettings.addEventListener('click', () => {
  settingsDrawer.classList.add('hidden');
  // Restore saved opacity if user closed Settings without saving
  const opPct = Math.round((config.opacity || 0.94) * 100);
  cfgOpacity.value = opPct;
  opacityVal.textContent = `${opPct}%`;
  if (!isPeek) api.setOpacity(config.opacity || 0.94);
});

btnCheckOllama.addEventListener('click', async () => {
  ollamaStatusText.textContent = 'Checking...';
  const res = await api.checkOllama(cfgOllamaUrl.value.trim());
  if (res.running) {
    ollamaStatusText.textContent = res.models.length
      ? `Running (${res.models.slice(0, 3).join(', ')})`
      : 'Running (no models pulled)';
  } else {
    ollamaStatusText.textContent = res.error ? res.error : 'Not running (install/start Ollama)';
  }
});

btnUploadResume.addEventListener('click', async () => {
  const res = await api.parseResumeFile();
  if (res && res.error) {
    btnUploadResume.textContent = 'Parse Error';
    btnUploadResume.title = res.error;
    setTimeout(() => { btnUploadResume.textContent = 'Upload PDF / TXT'; }, 2500);
    return;
  }
  if (res && res.text) {
    cfgResume.value = res.text;
    config.resumeText = res.text;
    await api.saveConfig(config);
    btnUploadResume.textContent = 'Saved ✓';
    setTimeout(() => { btnUploadResume.textContent = 'Upload PDF / TXT'; }, 2000);
  }
});

btnSyncGitHub.addEventListener('click', async () => {
  const user = cfgGithubUser.value.trim();
  if (!user) return;
  btnSyncGitHub.textContent = 'Syncing...';
  try {
    const res = await api.syncGitHub(user);
    if (res && res.ok) {
      config.githubProjectsSummary = res.summary;
      btnSyncGitHub.textContent = 'Synced ✓';
      setTimeout(() => { btnSyncGitHub.textContent = '🔄 Sync GitHub'; }, 2200);
    } else {
      btnSyncGitHub.textContent = 'Sync Failed';
      setTimeout(() => { btnSyncGitHub.textContent = '🔄 Sync GitHub'; }, 2200);
    }
  } catch (err) {
    btnSyncGitHub.textContent = 'Sync Failed';
    setTimeout(() => { btnSyncGitHub.textContent = '🔄 Sync GitHub'; }, 2200);
  }
});

btnFontDown.addEventListener('click', async () => {
  const next = Math.max(11, (config.fontSize || 14) - 1);
  config.fontSize = next;
  answerView.style.fontSize = `${next}px`;
  await api.saveConfig(config);
});

btnFontUp.addEventListener('click', async () => {
  const next = Math.min(20, (config.fontSize || 14) + 1);
  config.fontSize = next;
  answerView.style.fontSize = `${next}px`;
  await api.saveConfig(config);
});

btnCopyAnswer.addEventListener('click', async () => {
  const item = qaItems.find((x) => x.id === selectedId);
  if (!item || !item.answer) return;
  await api.copyText(item.answer);
  btnCopyAnswer.textContent = '✓';
  setTimeout(() => { btnCopyAnswer.textContent = '📋'; }, 1200);
});

btnSaveSettings.addEventListener('click', async () => {
  const typedKey = cfgGroqKey.value.trim();
  config = {
    ...config,
    provider: cfgProvider.value,
    sttMode: cfgSttMode.value,
    whisperModel: cfgWhisperModel.value,
    autoAnswer: cfgAutoAnswer.checked,
    autoListen: cfgAutoListen.checked,
    groqApiKey: typedKey && !typedKey.startsWith('••••') ? typedKey : '',
    groqModel: cfgGroqModel.value.trim() || 'qwen/qwen3.8-27b',
    groqCodingModel: cfgGroqCodingModel.value.trim() || 'openai/gpt-oss-120b',
    ollamaUrl: cfgOllamaUrl.value.trim() || 'http://127.0.0.1:11434',
    ollamaModel: cfgOllamaModel.value.trim() || 'qwen2.5-coder:3b',
    githubUsername: cfgGithubUser.value.trim(),
    roleTitle: cfgRole.value.trim(),
    resumeText: cfgResume.value.trim(),
    jobDescription: cfgJD.value.trim(),
    responseStyle: cfgStyle.value,
    contentProtection: cfgContentProtection.checked,
    opacity: Number(cfgOpacity.value) / 100,
    silenceMs: Number(cfgSilenceMs.value),
  };
  await api.saveConfig(config);
  await api.setContentProtection(config.contentProtection);
  if (isPeek) {
    isPeek = false;
    hudShell.classList.remove('peek-mode');
    btnPeek.classList.remove('active-peek');
  }
  await api.setOpacity(config.opacity);
  stealthBadge.classList.toggle('active', config.contentProtection);
  updateProviderTag();
  updateSttBadge(await api.getSttStatus());
  settingsDrawer.classList.add('hidden');

  if (isListening && audioSourceSelect.value !== activeAudioSource) {
    stopListening();
    startListening();
  }
});

api.onHotkey((type, data) => {
  if (type === 'toggle-listen') (isListening ? stopListening() : startListening());
  else if (type === 'toggle-peek') togglePeekMode();
  else if (type === 'answer-now' && isListening) flushAndAnswerAudio();
  else if (type === 'screen-solve' && data) triggerAI({ imageBase64: data });
  else if (type === 'screen-error') showSafeError(answerView, data);
  else if (type === 'clear') btnClear.click();
});

async function init() {
  config = await api.loadConfig();
  cfgProvider.value = config.provider || 'smart';
  cfgSttMode.value = config.sttMode || 'local';
  cfgWhisperModel.value = config.whisperModel || 'base.en';
  autoAnswer = config.autoAnswer !== false;
  cfgAutoAnswer.checked = autoAnswer;
  cfgAutoListen.checked = config.autoListen !== false;
  cfgGroqKey.value = config.hasGroqKey ? '••••••••••••••••••••••••' : '';
  cfgGroqKey.placeholder = config.hasGroqKey ? 'Encrypted & Saved ✓ (paste to replace)' : 'gsk_...';
  cfgGroqModel.value = config.groqModel || 'qwen/qwen3.8-27b';
  cfgGroqCodingModel.value = config.groqCodingModel || 'openai/gpt-oss-120b';
  cfgOllamaUrl.value = config.ollamaUrl || 'http://127.0.0.1:11434';
  cfgOllamaModel.value = config.ollamaModel || 'qwen2.5-coder:3b';
  cfgGithubUser.value = config.githubUsername || '';
  cfgRole.value = config.roleTitle || '';
  answerView.style.fontSize = `${config.fontSize || 14}px`;
  cfgResume.value = config.resumeText || '';
  cfgJD.value = config.jobDescription || '';
  cfgStyle.value = config.responseStyle || 'concise';
  modeSelect.value = config.interviewMode || 'auto';
  cfgContentProtection.checked = config.contentProtection !== false;
  stealthBadge.classList.toggle('active', cfgContentProtection.checked);

  const opPct = Math.round((config.opacity || 0.94) * 100);
  cfgOpacity.value = opPct;
  opacityVal.textContent = `${opPct}%`;

  const silMs = config.silenceMs || 1100;
  cfgSilenceMs.value = silMs;
  silenceVal.textContent = `${silMs}ms`;

  updateProviderFields();
  updateProviderTag();
  updateSttBadge(await api.getSttStatus());

  if (config.autoListen !== false) {
    startListening();
  }
}

// Mock Interview Practice Mode
const mockDrawer = document.getElementById('mockDrawer');
const btnOpenMock = document.getElementById('btnOpenMock');
const btnCloseMock = document.getElementById('btnCloseMock');
const mockTopicSelect = document.getElementById('mockTopicSelect');
const btnMockVoice = document.getElementById('btnMockVoice');
const btnMockNewQ = document.getElementById('btnMockNewQ');
const mockQuestionText = document.getElementById('mockQuestionText');
const btnMockRecord = document.getElementById('btnMockRecord');
const mockAnswerInput = document.getElementById('mockAnswerInput');
const btnMockGrade = document.getElementById('btnMockGrade');
const mockFeedbackView = document.getElementById('mockFeedbackView');

let mockVoiceEnabled = true;
let mockRecorder = null;
let mockRecStream = null;
let mockChunks = [];
let mockCancelled = false;
let currentMockQuestion = '';

btnOpenMock.addEventListener('click', () => {
  settingsDrawer.classList.add('hidden');
  mockDrawer.classList.remove('hidden');
  if (isListening) {
    pausedForMock = true;
    stopListening();
  }
});

btnCloseMock.addEventListener('click', () => {
  if (window.speechSynthesis) window.speechSynthesis.cancel();
  mockCancelled = true;
  if (mockRecorder && mockRecorder.state !== 'inactive') {
    mockRecorder.stop();
  }
  if (mockRecStream) {
    mockRecStream.getTracks().forEach((t) => t.stop());
    mockRecStream = null;
  }
  btnMockRecord.disabled = false;
  btnMockRecord.textContent = '🎙 Speak Answer';
  mockDrawer.classList.add('hidden');
  if (pausedForMock) {
    pausedForMock = false;
    startListening();
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!mockDrawer.classList.contains('hidden')) {
    btnCloseMock.click();
  } else if (!settingsDrawer.classList.contains('hidden')) {
    btnCloseSettings.click();
  }
});

btnMockVoice.addEventListener('click', () => {
  mockVoiceEnabled = !mockVoiceEnabled;
  btnMockVoice.textContent = mockVoiceEnabled ? '🔊 Voice On' : '🔇 Muted';
  if (!mockVoiceEnabled && window.speechSynthesis) window.speechSynthesis.cancel();
});

btnMockNewQ.addEventListener('click', async () => {
  btnMockNewQ.disabled = true;
  btnMockNewQ.textContent = 'Generating...';
  mockFeedbackView.classList.add('hidden');
  mockAnswerInput.value = '';
  try {
    const q = await api.mockInterview({
      action: 'generate-question',
      topic: mockTopicSelect.value,
    });
    currentMockQuestion = q;
    mockQuestionText.textContent = q;
    if (mockVoiceEnabled && window.speechSynthesis) {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(q);
      utter.rate = 1.05;
      window.speechSynthesis.speak(utter);
    }
  } catch (err) {
    mockQuestionText.textContent = `Error: ${err.message}`;
  } finally {
    btnMockNewQ.disabled = false;
    btnMockNewQ.textContent = 'Next Question';
  }
});

btnMockRecord.addEventListener('click', async () => {
  if (window.speechSynthesis) window.speechSynthesis.cancel();
  if (mockRecorder && mockRecorder.state !== 'inactive') {
    btnMockRecord.disabled = true;
    btnMockRecord.textContent = 'Transcribing...';
    mockRecorder.stop();
    return;
  }
  try {
    mockCancelled = false;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (mockCancelled) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    mockRecStream = stream;
    mockChunks = [];
    const rec = new MediaRecorder(stream);
    mockRecorder = rec;
    rec.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) mockChunks.push(e.data);
    };
    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      if (mockRecStream === stream) mockRecStream = null;
      if (mockRecorder === rec) mockRecorder = null;
      if (mockCancelled) {
        btnMockRecord.disabled = false;
        btnMockRecord.textContent = '🎙 Speak Answer';
        return;
      }
      const blob = new Blob(mockChunks, { type: rec.mimeType || 'audio/webm' });
      if (blob.size < 1000) {
        btnMockRecord.disabled = false;
        btnMockRecord.textContent = '🎙 Speak Answer';
        return;
      }
      const base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => {
          const s = String(reader.result || '');
          const idx = s.indexOf(',');
          resolve(idx !== -1 ? s.slice(idx + 1) : '');
        };
        reader.onerror = () => reject(new Error('Failed to encode recorded audio'));
        reader.readAsDataURL(blob);
      }).catch(() => '');
      if (!base64) {
        btnMockRecord.disabled = false;
        btnMockRecord.textContent = '🎙 Speak Answer';
        return;
      }
      try {
        const text = await api.transcribeAudio({ audioBase64: base64, mimeType: rec.mimeType || 'audio/webm' });
        mockAnswerInput.value = (mockAnswerInput.value ? `${mockAnswerInput.value} ` : '') + (text || '');
      } catch (err) {
        showSafeError(mockFeedbackView, err.message);
        mockFeedbackView.classList.remove('hidden');
      } finally {
        btnMockRecord.disabled = false;
        btnMockRecord.textContent = '🎙 Speak Answer';
      }
    };
    rec.start();
    btnMockRecord.textContent = '⏹ Stop Recording';
  } catch (err) {
    btnMockRecord.disabled = false;
    btnMockRecord.textContent = '🎙 Speak Answer';
    showSafeError(mockFeedbackView, err.message);
    mockFeedbackView.classList.remove('hidden');
  }
});

btnMockGrade.addEventListener('click', async () => {
  const ans = mockAnswerInput.value.trim();
  if (!currentMockQuestion) {
    mockQuestionText.textContent = 'Click "Next Question" first to get a question!';
    return;
  }
  if (!ans) return;
  btnMockGrade.disabled = true;
  btnMockGrade.textContent = 'Grading...';
  try {
    const feedback = await api.mockInterview({
      action: 'grade-answer',
      question: currentMockQuestion,
      userAnswer: ans,
    });
    mockFeedbackView.innerHTML = renderMarkdown(feedback);
    mockFeedbackView.classList.remove('hidden');
  } catch (err) {
    showSafeError(mockFeedbackView, err.message);
    mockFeedbackView.classList.remove('hidden');
  } finally {
    btnMockGrade.disabled = false;
    btnMockGrade.textContent = 'Grade My Answer';
  }
});

init();
