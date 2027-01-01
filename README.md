# Interview Copilot — Local-First Real-Time Voice & Screen AI Assistant

A lightweight Windows desktop AI assistant built with **Electron**, **Python (`faster-whisper`)**, and **Windows WinRT OCR**. It captures system audio in real time, transcribes speech locally on CPU, extracts on-screen text offline, and streams structured responses via **Groq** with automatic fallback to local **Ollama**.

## Architecture & Key Features

- **100% Local Speech-to-Text (`faster-whisper`):** Runs a persistent local Python HTTP daemon (`stt/stt_server.py`) using `int8` quantized `base.en` / `tiny.en` models on CPU—zero audio transcription API costs.
- **Windows WASAPI Loopback Audio + VAD:** Captures system audio or microphone input directly via Electron's `setDisplayMediaRequestHandler` with a `requestAnimationFrame` Voice Activity Detection (VAD) loop.
- **Offline Screen OCR (`Windows.Media.Ocr`):** Extracts text from on-screen problems or documents locally via PowerShell/WinRT (`stt/screen_ocr.ps1`) so raw screenshots never leave the machine.
- **Cross-Model Smart Router & Fallback:** Routes fast queries to `qwen/qwen3.8-27b` and heavy technical/coding prompts to `openai/gpt-oss-120b` on Groq, automatically falling back to local **Ollama** (`qwen2.5-coder:3b`) on rate limits or offline conditions.
- **Context Personalization & GitHub Sync:** Supports PDF/TXT/MD resume parsing (`pdf-parse`), job description context, and one-click GitHub repository syncing via the public GitHub API.
- **Practice Mode & Session Export:** Includes a built-in Mock Practice mode (with Web Speech API readout and AI grading) and Markdown session export.

## Security Hardening

- **OS-Level Secret Encryption:** API keys are encrypted at rest using Electron `safeStorage` (Windows DPAPI) and never exposed to the renderer process.
- **Renderer Isolation:** `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, strict Content-Security-Policy (`CSP`), blocked external navigation (`will-navigate`), and denied popup windows.
- **Permission Lockdown:** `setPermissionRequestHandler` restricts permissions strictly to local `media` capture and `clipboard-sanitized-write` from `file://` origins.
- **Electron Fuses:** `RunAsNode: false`, `EnableCookieEncryption: true`, `EnableNodeOptionsEnvironmentVariable: false`, `EnableNodeCliInspectArguments: false`, and `OnlyLoadAppFromAsar: true` applied via `@electron/fuses`.

## Quick Start

```bash
npm install
npm start
```

### Build Windows Executable
```bash
npm run build:win
```
