const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('copilotAPI', {
  loadConfig: () => ipcRenderer.invoke('load-config'),
  saveConfig: (config) => ipcRenderer.invoke('save-config', config),
  getSttStatus: () => ipcRenderer.invoke('get-stt-status'),
  checkOllama: (url) => ipcRenderer.invoke('check-ollama', url),
  syncGitHub: (username) => ipcRenderer.invoke('sync-github', username),
  toggleCompact: (compact) => ipcRenderer.invoke('toggle-compact', compact),
  setContentProtection: (enabled) => ipcRenderer.invoke('set-content-protection', enabled),
  setOpacity: (value) => ipcRenderer.invoke('set-opacity', value),
  captureScreen: () => ipcRenderer.invoke('capture-screen'),
  copyText: (text) => ipcRenderer.invoke('copy-text', text),
  exportSession: (items) => ipcRenderer.invoke('export-session', items),
  parseResumeFile: () => ipcRenderer.invoke('parse-resume-file'),
  windowAction: (action) => ipcRenderer.invoke('window-action', action),
  transcribeAudio: (payload) => ipcRenderer.invoke('transcribe-audio', payload),
  generateAnswer: (payload) => ipcRenderer.invoke('generate-answer', payload),
  mockInterview: (payload) => ipcRenderer.invoke('mock-interview', payload),
  abortGeneration: () => ipcRenderer.invoke('abort-generation'),

  onSttStatus: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('stt-status', handler);
    return () => ipcRenderer.removeListener('stt-status', handler);
  },
  onHotkey: (callback) => {
    const handler = (_event, type, data) => callback(type, data);
    ipcRenderer.on('hotkey-event', handler);
    return () => ipcRenderer.removeListener('hotkey-event', handler);
  },
  onStreamChunk: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('ai-stream-chunk', handler);
    return () => ipcRenderer.removeListener('ai-stream-chunk', handler);
  },
  onStreamTranscript: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('ai-stream-transcript', handler);
    return () => ipcRenderer.removeListener('ai-stream-transcript', handler);
  },
  onStreamDone: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('ai-stream-done', handler);
    return () => ipcRenderer.removeListener('ai-stream-done', handler);
  },
  onStreamError: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('ai-stream-error', handler);
    return () => ipcRenderer.removeListener('ai-stream-error', handler);
  },
});
