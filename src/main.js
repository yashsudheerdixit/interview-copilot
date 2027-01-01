const {
  app,
  BrowserWindow,
  ipcMain,
  globalShortcut,
  desktopCapturer,
  session,
  dialog,
  screen,
  safeStorage,
  clipboard,
} = require('electron');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { spawn, spawnSync } = require('child_process');
const pdfParse = require('pdf-parse');
const {
  streamInterviewAnswer,
  transcribeAudioChunk,
  checkOllamaStatus,
  fetchGitHubProjectsSummary,
  runMockInterviewAction,
  syncActiveGroqModels,
} = require('./ai-service');

let mainWindow = null;
let isVisible = true;
let isCompact = false;
let activeAbortController = null;

// Local Whisper STT Daemon
let sttProcess = null;
let sttPort = null;
let sttToken = '';
let sttStatus = 'stopped'; // stopped | starting | ready | error
let sttError = '';

if (process.platform === 'win32') {
  app.setAppUserModelId('com.yashdixit.interviewcopilot');
}

const EXPANDED_HEIGHT = 400;
const COMPACT_HEIGHT = 56;
const HUD_WIDTH = 840;

const CONFIG_PATH = path.join(app.getPath('userData'), 'copilot-config.json');
const SESSIONS_DIR = path.join(app.getPath('userData'), 'sessions');

const DEFAULT_CONFIG = {
  provider: 'smart',
  sttMode: 'local',
  whisperModel: 'base.en',
  ollamaUrl: 'http://127.0.0.1:11434',
  ollamaModel: 'qwen2.5-coder:3b',
  groqApiKey: '',
  groqModel: 'qwen/qwen3.8-27b',
  groqCodingModel: 'openai/gpt-oss-120b',
  githubUsername: '',
  githubProjectsSummary: '',
  resumeText: '',
  jobDescription: '',
  roleTitle: '',
  interviewMode: 'auto',
  responseStyle: 'concise',
  fontSize: 14,
  autoListen: true,
  autoAnswer: true,
  contentProtection: true,
  opacity: 0.94,
  silenceMs: 1100,
  vadThreshold: 0.018,
};

function decryptSecret(encBase64) {
  if (!encBase64) return '';
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return safeStorage.decryptString(Buffer.from(encBase64, 'base64'));
    }
  } catch (err) {
    console.error('Failed to decrypt secret:', err);
  }
  return '';
}

function encryptSecret(plainText) {
  if (!plainText) return '';
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return safeStorage.encryptString(plainText).toString('base64');
    }
  } catch (err) {
    console.error('Failed to encrypt secret:', err);
  }
  return '';
}

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const raw = fs.readFileSync(CONFIG_PATH, 'utf-8').replace(/^\uFEFF/, '');
      const parsed = { ...DEFAULT_CONFIG, ...JSON.parse(raw) };
      if (parsed.groqApiKeyEnc) {
        parsed.groqApiKey = decryptSecret(parsed.groqApiKeyEnc);
      } else if (parsed.groqApiKey && safeStorage.isEncryptionAvailable()) {
        // Migrate plaintext key to OS-encrypted safeStorage automatically
        saveConfig(parsed);
      }
      return parsed;
    }
  } catch (err) {
    console.error('Failed to load config:', err);
  }
  return { ...DEFAULT_CONFIG };
}

function saveConfig(config) {
  try {
    fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
    const toStore = { ...config };
    if (toStore.groqApiKey && safeStorage.isEncryptionAvailable()) {
      toStore.groqApiKeyEnc = encryptSecret(toStore.groqApiKey);
      delete toStore.groqApiKey;
    }
    delete toStore.hasGroqKey;
    const tmpPath = `${CONFIG_PATH}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(toStore, null, 2), 'utf-8');
    fs.renameSync(tmpPath, CONFIG_PATH);
    return true;
  } catch (err) {
    console.error('Failed to save config:', err);
    return false;
  }
}

function buildSessionMarkdown(items, config) {
  const now = new Date().toLocaleString();
  const lines = [
    '# Interview Copilot — Session Review',
    `- **Date:** ${now}`,
    `- **Target Role:** ${config.roleTitle || 'Not specified'}`,
    `- **Provider:** ${config.provider || 'groq'}`,
    '',
    '---',
    '',
  ];

  items.forEach((item, idx) => {
    lines.push(`## ${idx + 1}. ${item.question}`);
    if (item.elapsedMs) {
      lines.push(`*Response time: ${(item.elapsedMs / 1000).toFixed(2)}s*`);
    }
    lines.push('');
    lines.push(item.answer || item.error || '_No answer recorded_');
    lines.push('');
    lines.push('---');
    lines.push('');
  });

  return lines.join('\n');
}

function notifySttStatus() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('stt-status', {
      status: sttStatus,
      port: sttPort,
      error: sttError,
    });
  }
}

function getSttDir() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'stt')
    : path.join(__dirname, '..', 'stt');
}

function startLocalSttServer(whisperModel = 'base.en') {
  if (sttProcess) return;
  const scriptPath = path.join(getSttDir(), 'stt_server.py');
  if (!fs.existsSync(scriptPath)) {
    sttStatus = 'error';
    sttError = 'stt_server.py not found';
    notifySttStatus();
    return;
  }

  sttStatus = 'starting';
  sttError = '';
  notifySttStatus();

  const safeModel = whisperModel === 'tiny.en' ? 'tiny.en' : 'base.en';
  sttToken = crypto.randomBytes(24).toString('hex');
  const proc = spawn('python', [scriptPath], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    env: { ...process.env, WHISPER_MODEL: safeModel, STT_TOKEN: sttToken },
  });
  sttProcess = proc;

  proc.on('error', (err) => {
    if (sttProcess !== proc) return;
    sttProcess = null;
    sttPort = null;
    sttStatus = 'error';
    sttError = err.message || 'Failed to start Python STT';
    notifySttStatus();
  });

  proc.stdout.on('data', (chunk) => {
    if (sttProcess !== proc) return;
    const text = chunk.toString();
    const match = text.match(/READY\s+(\d+)/);
    if (match) {
      sttPort = Number(match[1]);
      sttStatus = 'ready';
      notifySttStatus();
    }
  });

  proc.stderr.on('data', (chunk) => {
    if (sttProcess !== proc) return;
    const msg = chunk.toString().trim();
    if (msg) {
      console.error('[STT stderr]', msg);
      if (sttStatus !== 'ready') {
        sttError = msg.slice(0, 200);
      }
    }
  });

  proc.on('exit', (code) => {
    if (sttProcess !== proc) return;
    sttProcess = null;
    sttPort = null;
    if (sttStatus !== 'ready') {
      sttStatus = 'error';
      sttError = sttError || `Exited with code ${code}`;
    } else {
      sttStatus = 'stopped';
    }
    notifySttStatus();
  });
}

function stopLocalSttServer() {
  if (sttProcess) {
    const proc = sttProcess;
    sttProcess = null;
    sttPort = null;
    sttToken = '';
    sttStatus = 'stopped';
    try {
      if (process.platform === 'win32' && proc.pid) {
        spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        });
      } else {
        proc.kill('SIGTERM');
      }
    } catch {
      // Ignore
    }
  }
}

function createWindow() {
  const primaryDisplay = screen.getPrimaryDisplay();
  const { width: screenW } = primaryDisplay.workAreaSize;
  const winWidth = Math.min(HUD_WIDTH, screenW - 32);

  mainWindow = new BrowserWindow({
    width: winWidth,
    height: EXPANDED_HEIGHT,
    x: Math.floor((screenW - winWidth) / 2),
    y: 10,
    minWidth: 580,
    minHeight: COMPACT_HEIGHT,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    resizable: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Security: block any external navigation or popup windows
  mainWindow.webContents.on('will-navigate', (e) => e.preventDefault());
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  const config = loadConfig();
  mainWindow.setContentProtection(config.contentProtection !== false);
  mainWindow.setAlwaysOnTop(true, 'screen-saver');
  mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  if (typeof config.opacity === 'number') {
    mainWindow.setOpacity(Math.min(1, Math.max(0.18, config.opacity)));
  }

  // Security: deny all permissions except local media & clipboard write
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    const isLocalFile = !details?.requestingUrl || details.requestingUrl.startsWith('file://');
    if (isLocalFile && (permission === 'media' || permission === 'clipboard-sanitized-write')) {
      return callback(true);
    }
    return callback(false);
  });

  // Enable Windows WASAPI loopback audio capture via getDisplayMedia (local file:// only)
  session.defaultSession.setDisplayMediaRequestHandler(
    async (request, callback) => {
      try {
        if (request?.frame?.url && !request.frame.url.startsWith('file://')) {
          return callback({});
        }
        const sources = await desktopCapturer.getSources({ types: ['screen'] });
        if (sources.length > 0) {
          callback({ video: sources[0], audio: 'loopback' });
        } else {
          callback({});
        }
      } catch (err) {
        console.error('DisplayMediaRequestHandler error:', err);
        callback({});
      }
    },
    { useSystemPicker: false }
  );

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  if ((config.sttMode || 'local') === 'local') {
    startLocalSttServer(config.whisperModel || 'base.en');
  }

  // Silently validate & auto-update active Groq models on startup (re-read latest config to avoid clobbering user edits)
  if (config.groqApiKey) {
    const probeCfg = { ...config };
    syncActiveGroqModels(probeCfg).then((res) => {
      if (res.updated) {
        const latest = loadConfig();
        latest.groqModel = probeCfg.groqModel;
        latest.groqCodingModel = probeCfg.groqCodingModel;
        saveConfig(latest);
      }
    }).catch(() => {});
  }
}

async function capturePrimaryScreenBase64() {
  const primaryDisplay = screen.getPrimaryDisplay();
  const { width, height } = primaryDisplay.size;
  const scaleFactor = primaryDisplay.scaleFactor || 1;
  const targetW = Math.min(1920, Math.round(width * scaleFactor));
  const targetH = Math.min(1080, Math.round(height * scaleFactor));

  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: targetW, height: targetH },
  });

  if (!sources || sources.length === 0 || sources[0].thumbnail.isEmpty()) {
    throw new Error('Could not capture screen image. Make sure your display is active.');
  }

  return sources[0].thumbnail.toPNG().toString('base64');
}

function registerShortcuts() {
  globalShortcut.register('CommandOrControl+Shift+H', () => {
    if (!mainWindow) return;
    if (isVisible) {
      mainWindow.hide();
      isVisible = false;
    } else {
      mainWindow.showInactive();
      mainWindow.setAlwaysOnTop(true, 'screen-saver');
      isVisible = true;
    }
  });

  globalShortcut.register('CommandOrControl+Shift+G', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('hotkey-event', 'toggle-peek');
    }
  });

  globalShortcut.register('CommandOrControl+Shift+Space', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('hotkey-event', 'toggle-listen');
    }
  });

  globalShortcut.register('CommandOrControl+Shift+Enter', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('hotkey-event', 'answer-now');
    }
  });

  globalShortcut.register('CommandOrControl+Shift+S', async () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        const base64 = await capturePrimaryScreenBase64();
        if (!isVisible) {
          mainWindow.showInactive();
          isVisible = true;
        }
        mainWindow.webContents.send('hotkey-event', 'screen-solve', base64);
      } catch (err) {
        mainWindow.webContents.send('hotkey-event', 'screen-error', err.message);
      }
    }
  });

  globalShortcut.register('CommandOrControl+Shift+C', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('hotkey-event', 'clear');
    }
  });
}

// IPC Handlers
ipcMain.handle('load-config', () => {
  const cfg = loadConfig();
  return {
    ...cfg,
    hasGroqKey: Boolean(cfg.groqApiKey),
    groqApiKey: '',
    groqApiKeyEnc: undefined,
  };
});

const ALLOWED_CONFIG_KEYS = new Set([
  'provider',
  'sttMode',
  'whisperModel',
  'ollamaUrl',
  'ollamaModel',
  'groqApiKey',
  'groqModel',
  'groqCodingModel',
  'githubUsername',
  'githubProjectsSummary',
  'resumeText',
  'jobDescription',
  'roleTitle',
  'interviewMode',
  'responseStyle',
  'fontSize',
  'autoListen',
  'autoAnswer',
  'contentProtection',
  'opacity',
  'silenceMs',
  'vadThreshold',
]);

ipcMain.handle('save-config', (_event, incoming) => {
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return false;
  const existing = loadConfig();
  const merged = { ...existing };
  for (const key of Object.keys(incoming)) {
    if (!ALLOWED_CONFIG_KEYS.has(key)) continue;
    merged[key] = incoming[key];
  }
  // Keep existing encrypted key if user left key field blank or masked
  if (typeof incoming.groqApiKey !== 'string' || !incoming.groqApiKey.trim() || incoming.groqApiKey.startsWith('••••')) {
    merged.groqApiKey = existing.groqApiKey;
  } else {
    merged.groqApiKey = incoming.groqApiKey.trim();
  }
  merged.opacity = Math.min(1, Math.max(0.18, Number(merged.opacity) || 0.94));
  merged.silenceMs = Math.min(4000, Math.max(500, Math.round(Number(merged.silenceMs) || 1100)));
  merged.fontSize = Math.min(20, Math.max(11, Math.round(Number(merged.fontSize) || 14)));
  merged.vadThreshold = Math.min(0.2, Math.max(0.005, Number(merged.vadThreshold) || 0.018));

  const modelChanged = incoming.whisperModel && merged.whisperModel !== existing.whisperModel;
  const ok = saveConfig(merged);
  if ((merged.sttMode || 'local') === 'local') {
    if (modelChanged && sttProcess) {
      stopLocalSttServer();
    }
    if (!sttProcess) startLocalSttServer(merged.whisperModel || 'base.en');
  } else {
    stopLocalSttServer();
  }
  return ok;
});

ipcMain.handle('sync-github', async (_event, username) => {
  try {
    const cfg = loadConfig();
    const user = (typeof username === 'string' && username.trim()) || cfg.githubUsername || '';
    if (!user) return { ok: false, error: 'Enter a GitHub username first' };
    const summary = await fetchGitHubProjectsSummary(user);
    cfg.githubUsername = user;
    cfg.githubProjectsSummary = summary;
    saveConfig(cfg);
    return { ok: true, summary };
  } catch (err) {
    return { ok: false, error: err.message || 'GitHub sync failed' };
  }
});

ipcMain.handle('get-stt-status', () => ({
  status: sttStatus,
  port: sttPort,
  error: sttError,
}));

ipcMain.handle('check-ollama', async (_event, url) => {
  return await checkOllamaStatus(typeof url === 'string' ? url : undefined);
});

ipcMain.handle('toggle-compact', (_event, compact) => {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  isCompact = Boolean(compact);
  const [w] = mainWindow.getSize();
  mainWindow.setSize(w, isCompact ? COMPACT_HEIGHT : EXPANDED_HEIGHT, true);
  return isCompact;
});

ipcMain.handle('set-content-protection', (_event, enabled) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setContentProtection(Boolean(enabled));
  }
  return Boolean(enabled);
});

ipcMain.handle('set-opacity', (_event, value) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    const clamped = Math.min(1, Math.max(0.18, Number(value) || 0.94));
    mainWindow.setOpacity(clamped);
    return clamped;
  }
  return 0.94;
});

ipcMain.handle('capture-screen', async () => {
  return await capturePrimaryScreenBase64();
});

ipcMain.handle('copy-text', (_event, text) => {
  clipboard.writeText(String(text || ''));
  return true;
});

ipcMain.handle('export-session', async (_event, items) => {
  if (!Array.isArray(items) || items.length === 0) {
    return { ok: false, reason: 'empty' };
  }
  const config = loadConfig();
  const md = buildSessionMarkdown(items, config);

  try {
    const parentWin = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
    const defaultName = `Interview-Review-${new Date().toISOString().slice(0, 10)}.md`;
    const result = await dialog.showSaveDialog(parentWin, {
      title: 'Export Interview Transcript & Answers',
      defaultPath: path.join(app.getPath('documents'), defaultName),
      filters: [
        { name: 'Markdown Report', extensions: ['md'] },
        { name: 'Text File', extensions: ['txt'] },
      ],
    });

    if (result.canceled || !result.filePath) {
      return { ok: false, reason: 'canceled' };
    }

    fs.writeFileSync(result.filePath, md, 'utf-8');
    fs.mkdirSync(SESSIONS_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    fs.writeFileSync(path.join(SESSIONS_DIR, `interview-${stamp}.md`), md, 'utf-8');
    return { ok: true, filePath: result.filePath };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
});

ipcMain.handle('parse-resume-file', async () => {
  try {
    const parentWin = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
    const result = await dialog.showOpenDialog(parentWin, {
      title: 'Select Resume / CV',
      properties: ['openFile'],
      filters: [
        { name: 'Documents', extensions: ['pdf', 'txt', 'md'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });

    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }

    const filePath = result.filePaths[0];
    const ext = path.extname(filePath).toLowerCase();
    const fileName = path.basename(filePath);

    if (ext === '.pdf') {
      const stat = fs.statSync(filePath);
      if (stat.size > 25 * 1024 * 1024) {
        return { fileName, text: '', error: 'PDF file exceeds 25 MB limit.' };
      }
      const dataBuffer = fs.readFileSync(filePath);
      const parsed = await pdfParse(dataBuffer);
      return { fileName, text: (parsed.text || '').trim() };
    }

    const text = fs.readFileSync(filePath, 'utf-8');
    return { fileName, text: text.trim() };
  } catch (err) {
    return { fileName: 'error', text: '', error: err.message };
  }
});

ipcMain.handle('window-action', (_event, action) => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (action === 'hide') {
    mainWindow.hide();
    isVisible = false;
  } else if (action === 'minimize') {
    mainWindow.minimize();
  } else if (action === 'close') {
    app.quit();
  }
});

ipcMain.handle('transcribe-audio', async (_event, payload) => {
  if (!payload || typeof payload !== 'object' || typeof payload.audioBase64 !== 'string' || !payload.audioBase64) {
    throw new Error('Invalid audio payload');
  }
  if (payload.audioBase64.length > 34 * 1024 * 1024) {
    throw new Error('Audio payload exceeds 25 MB limit.');
  }
  const config = loadConfig();
  return await transcribeAudioChunk(config, {
    audioBase64: payload.audioBase64,
    mimeType: typeof payload.mimeType === 'string' ? payload.mimeType : 'audio/webm',
    sttPort,
    sttToken,
  });
});

ipcMain.handle('generate-answer', async (event, payload) => {
  if (!payload || typeof payload !== 'object') return;
  if (activeAbortController) {
    activeAbortController.abort();
  }
  const currentController = new AbortController();
  activeAbortController = currentController;
  const requestId = String(payload.requestId || '');
  const cleanPayload = {
    requestId,
    questionText: typeof payload.questionText === 'string' ? payload.questionText.slice(0, 12000) : '',
    audioBase64: typeof payload.audioBase64 === 'string' && payload.audioBase64.length <= 34 * 1024 * 1024 ? payload.audioBase64 : '',
    mimeType: typeof payload.mimeType === 'string' ? payload.mimeType : 'audio/webm',
    imageBase64: typeof payload.imageBase64 === 'string' && payload.imageBase64.length <= 20 * 1024 * 1024 ? payload.imageBase64 : '',
    history: Array.isArray(payload.history)
      ? payload.history
          .filter((t) => t && typeof t === 'object')
          .slice(-4)
          .map((t) => ({
            question: typeof t.question === 'string' ? t.question.slice(0, 2000) : '',
            answer: typeof t.answer === 'string' ? t.answer.slice(0, 4000) : '',
          }))
      : [],
  };
  const config = loadConfig();

  try {
    await streamInterviewAnswer(config, cleanPayload, {
      signal: currentController.signal,
      sttPort,
      sttToken,
      onChunk: (textChunk) => {
        if (!event.sender.isDestroyed()) {
          event.sender.send('ai-stream-chunk', { requestId, text: textChunk });
        }
      },
      onTranscript: (transcriptText) => {
        if (!event.sender.isDestroyed()) {
          event.sender.send('ai-stream-transcript', {
            requestId,
            transcript: transcriptText,
          });
        }
      },
    });

    if (!event.sender.isDestroyed()) {
      event.sender.send('ai-stream-done', { requestId });
    }
  } catch (err) {
    if (err.name === 'AbortError') {
      if (!event.sender.isDestroyed()) {
        event.sender.send('ai-stream-done', { requestId, aborted: true });
      }
      return;
    }
    if (!event.sender.isDestroyed()) {
      event.sender.send('ai-stream-error', {
        requestId,
        error: err.message || 'Unknown AI error',
      });
    }
  } finally {
    if (activeAbortController === currentController) {
      activeAbortController = null;
    }
  }
});

ipcMain.handle('abort-generation', () => {
  if (activeAbortController) {
    activeAbortController.abort();
    activeAbortController = null;
  }
});

ipcMain.handle('mock-interview', async (_event, payload) => {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Invalid mock interview payload');
  }
  const config = loadConfig();
  return await runMockInterviewAction(config, payload);
});

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.showInactive();
      mainWindow.setAlwaysOnTop(true, 'screen-saver');
      isVisible = true;
    }
  });

  app.whenReady().then(() => {
    createWindow();
    registerShortcuts();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  });
}

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  stopLocalSttServer();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
