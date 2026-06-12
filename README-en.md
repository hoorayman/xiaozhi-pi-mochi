# xiaozhi-bot — Voice mochi Chatbot Backend for xiaozhi-esp32, powered by pi-agent

A [xiaozhi-esp32](https://github.com/78/xiaozhi-esp32) voice chatbot backend built on [pi-agent](https://github.com/earendil-works/pi)'s extension system.

## Features

- **No compilation needed**: Pure TypeScript + Python scripts, zero CGO/DLL
- **Cloud ASR**: Google Speech Recognition — free, no API key, fast response
- **Mochi faces (mochi)**: OLED cute face animations, 8 emotions cycling
- **Cute TTS**: Microsoft neural voices via edge-tts (young female voice + pitch boost), fully customizable
- **Flexible LLM**: pi-ai integration supports 30+ model providers (DeepSeek, OpenAI, Claude, etc.)
- **Per-device persona**: Independent system prompt for each ESP32 device
- **One-command setup**: Install and run instantly

## Requirements

| Dependency | Version | Purpose |
|------------|---------|---------|
| [Node.js](https://nodejs.org/) | >= 18 | pi-agent runtime |
| [pi-agent](https://github.com/earendil-works/pi) | >= 0.78 | AI agent framework |
| [Python](https://www.python.org/) | >= 3.10 | Audio processing scripts |
| [ffmpeg](https://ffmpeg.org/) | any | Audio format conversion |
| [uvx](https://docs.astral.sh/uv/) or Python | - | edge-tts runner |

### Python Packages

| Package | pip name | Purpose |
|---------|----------|---------|
| [PyAV](https://github.com/PyAV-Org/PyAV) | `av` | OGG Opus container mux/demux (Python C extension) |
| [SpeechRecognition](https://github.com/Uberi/speech_recognition) | `SpeechRecognition` | Google Speech Recognition |
| [edge-tts](https://github.com/rany2/edge-tts) | `edge-tts` | Microsoft neural TTS (invoked via `edge-tts` CLI or `python -m edge_tts`) |

```bash
pip install av SpeechRecognition edge-tts
```

> **Note**: `edge-tts` is tried via `uvx edge-tts` first (auto-downloads, no pip install needed), and falls back to `python -m edge_tts`. Installing it via pip is recommended as a safety net.

## Installation

### 1. Clone the repo

```bash
git clone <your-repo>
cd talktoy
git submodule update --init --recursive
```

### 2. Install the extension into pi-agent

```bash
pi install .pi/extensions/xiaozhi-bot
pi list
```

### 3. Install Node.js dependencies

```bash
cd .pi/extensions/xiaozhi-bot
npm install
```

## Running

### Auto-start (recommended)

```powershell
$env:XIAOZHI_BOT=1
pi
```

The server starts automatically on port 8989 when pi launches.

### Manual start

```bash
pi
> /xiaozhi start
```

### Custom port

```powershell
$env:XIAOZHI_PORT=8989
$env:XIAOZHI_BOT=1
pi
```

Or via command:

```bash
> /xiaozhi start 8989
```

## Commands

All commands are used inside pi interactive mode via `/xiaozhi`.

| Command | Description |
|---------|-------------|
| `/xiaozhi start [port]` | Start the WebSocket server |
| `/xiaozhi start [port] --sysprompt "prompt"` | Start with a global system prompt (fallback when no device-specific prompt is set) |
| `/xiaozhi stop` | Stop the server |
| `/xiaozhi status` | Show server and device status |
| `/xiaozhi port <port>` | Set port (requires stop first) |
| `/xiaozhi session <device-id>` | Inspect a device session |
| `/xiaozhi sysprompt <device-id> <prompt>` | Set a device's system prompt (persona) |

### Getting the device ID

```bash
> /xiaozhi status
server: running | 2 device(s)
  esp32-s3-abc123 [idle] hist=3 sp="(default)"    ← device ID
  esp32-c3-def456 [idle] hist=1 sp="(default)"
```

The device ID is sent in the HTTP header `device-id` when the ESP32 connects (usually the MAC address). It's also printed in server logs.

### Persona examples

```bash
> /xiaozhi sysprompt esp32-s3-001 You are a tsundere cat girl, speak with "nya~" and act proud but caring
> /xiaozhi sysprompt esp32-c3-001 You are a gentle older sister, speak softly and encourage the user
> /xiaozhi sysprompt dev-test-device You are a sarcastic吐槽役 who roasts people but has a good heart
```

## Connecting ESP32 devices

Make sure the WebSocket URL in your ESP32 firmware points to the machine running pi:

```
ws://<your-ip-address>:8989
```

If the ESP32 was compiled with a hardcoded WebSocket URL, modify it. Alternatively, use the web console to set it.

### Supported protocol versions

- Protocol v1 (raw Opus frames)
- Protocol v3 (4-byte header + Opus frames)
- Auto-detected from the device's hello message

## Architecture

```
ESP32 ──WebSocket──→ xiaozhi-bot (pi extension)
                        │
                        ├── Receives Opus audio frames
                        ├── Google Speech Recognition (→ text)
                        ├── pi-ai LLM   chat processing (→ reply text)
                        ├── edge-tts   text-to-speech (→ MP3) + pitch boost
                        ├── ffmpeg     format conversion (→ Opus frames)
                        └── WebSocket sends audio frames back to ESP32
```

### Tech stack

| Component | Technology | Details |
|-----------|-----------|---------|
| WebSocket server | `ws` (Node.js) | Handles ESP32 connections and protocol |
| Speech recognition (ASR) | Google Speech Recognition (Python) | Free, no API key, fast |
| Chat generation (LLM) | pi-ai (TypeScript) | Uses pi's configured model |
| Text-to-speech (TTS) | edge-tts (Python) | Microsoft neural voices, customizable |
| Audio conversion | ffmpeg | Opus ↔ WAV/MP3 transcoding |
| OGG container | PyAV (Python) | Opus packet muxing and demuxing |

## Configuration

### System prompt

Each device has its own independent `systemPrompt`. The default is:

> 你是小智，一个可爱的桌面语音助手。用户会对你说各种话，请用中文简短热情地回应（50字以内）。

Set per-device prompts via `/xiaozhi sysprompt`, or set a global fallback via the `--sysprompt` flag or `XIAOZHI_SYSPROMPT` environment variable.

### LLM model

The extension uses pi-agent's default model. Change it with pi's `--model` flag or settings:

```bash
pi --model openai/gpt-4o
# or
pi config
```

### Environment variables

| Variable | Default | Description |
|----------|---------|-------------|
| `XIAOZHI_BOT` | - | Set to `1` to auto-start the server |
| `XIAOZHI_PORT` | `8989` | WebSocket server port |
| `XIAOZHI_TTS_VOICE` | `zh-CN-XiaoyiNeural` | TTS voice (e.g. `zh-CN-XiaobeiNeural` for child voice) |
| `XIAOZHI_TTS_PITCH` | `+20Hz` | TTS pitch shift (e.g. `+30Hz` cuter, `-10Hz` deeper) |

## Development

### File structure

```
.p i/extensions/xiaozhi-bot/
├── index.ts          # Main extension (server + protocol + audio pipeline)
├── package.json      # Node.js dependencies
├── full-test.mjs     # End-to-end integration test
├── test.mjs          # Basic WebSocket protocol test
├── README.md         # 中文文档
└── README-en.md      # English documentation
```

### Running tests

```powershell
# Terminal 1: start the server
$env:XIAOZHI_BOT=1
$env:XIAOZHI_PORT=19989
pi

# Terminal 2: run tests
node .pi/extensions/xiaozhi-bot/test.mjs      # basic protocol test
node .pi/extensions/xiaozhi-bot/full-test.mjs  # full pipeline test
```

## FAQ

### ESP32 audio noisy, speech recognition inaccurate

Onboard microphones (especially INMP441 + MAX98357 sharing power) pick up circuit noise. Enable hardware noise suppression in `idf.py menuconfig`:

```
Component config → ESP Speech Recognition → Select noise suppression model
  → Deep noise suppression v2 (nsnet2)
```

Full path: `idf.py menuconfig` → `Component config` → `ESP Speech Recognition` → `Select noise suppression model` → choose `Deep noise suppression v2 (nsnet2)`

Save, rebuild, and flash. ESP32-S3 + PSRAM builds enable noise suppression by default, but without a model selected it won't actually work.

### Audio playback stutters

Check network latency between the ESP32 and the server. Opus frames are sent at 60ms intervals; poor network causes stuttering. Try adjusting `frame_duration` in the audio settings.

### Port already in use

```bash
> /xiaozhi stop
> /xiaozhi start 8989
```
