# xiaozhi-bot — 基于 pi-agent 的小智语音麻薯聊天机器人后端

用 [pi-agent](https://github.com/earendil-works/pi) 的扩展系统构建的 [xiaozhi-esp32](https://github.com/78/xiaozhi-esp32) 语音聊天机器人后端。

## 特点

- **免编译**：纯 TypeScript + Python 脚本，无需 CGO、DLL
- **云端 ASR**：用 Google Speech Recognition，免费免 API key，响应极快
- **麻薯表情（mochi）**：OLED 可爱脸动画，8 种情绪循环展示
- **萌系 TTS**：用 edge-tts 微软神经语音（少女音 + 升调），可自定义声线和音高
- **灵活 LLM**：用 pi-ai 对接 30+ 模型提供商 (DeepSeek、OpenAI、Claude 等)
- **设备级性格**：每个 ESP32 设备独立 system prompt，自定义人设
- **即装即用**：一行命令启动

## 系统要求

| 依赖 | 版本 | 用途 |
|------|------|------|
| [Node.js](https://nodejs.org/) | >= 18 | 运行 pi-agent |
| [pi-agent](https://github.com/earendil-works/pi) | >= 0.78 | AI agent 框架 |
| [Python](https://www.python.org/) | >= 3.10 | 运行音频处理脚本 |
| [ffmpeg](https://ffmpeg.org/) | 任意版本 | 音频格式转换 |
| [uvx](https://docs.astral.sh/uv/) 或 Python | - | 运行 edge-tts |

### Python 包

| 包名 | pip 安装名 | 用途 |
|------|-----------|------|
| [PyAV](https://github.com/PyAV-Org/PyAV) | `av` | OGG Opus 容器封装/解封装（Python C 扩展） |
| [SpeechRecognition](https://github.com/Uberi/speech_recognition) | `SpeechRecognition` | Google Speech Recognition 语音识别 |
| [edge-tts](https://github.com/rany2/edge-tts) | `edge-tts` | 微软神经语音 TTS（通过 `edge-tts` CLI 或 `python -m edge_tts` 调用） |

```bash
pip install av SpeechRecognition edge-tts
```

> **注意**：`edge-tts` 优先通过 `uvx edge-tts` 调用（自动下载，无需预先 pip install），失败时回退到 `python -m edge_tts`。推荐装好以防 uvx 不可用。

## 安装

### 1. 克隆项目

```bash
git clone <你的仓库>
cd talktoy
```

### 2. 安装扩展

```bash
# 安装到 pi-agent
pi install .pi/extensions/xiaozhi-bot

# 查看安装列表
pi list
```

### 3. 安装 Node.js 依赖

```bash
cd .pi/extensions/xiaozhi-bot
npm install
```

## 启动

### 方式一：自动启动（推荐）

```bash
set XIAOZHI_BOT=1
pi
```

服务器会在 pi 启动时自动运行在端口 8989。

### 方式二：手动启动

```bash
pi
> /xiaozhi start
```

### 方式三：指定端口

```bash
set XIAOZHI_PORT=8989
set XIAOZHI_BOT=1
pi
```

或通过命令：

```bash
> /xiaozhi start 8989
```

## 命令

所有命令都在 pi 交互模式下通过 `/xiaozhi` 使用。

| 命令 | 说明 |
|------|------|
| `/xiaozhi start [端口]` | 启动服务器 |
| `/xiaozhi start [端口] --sysprompt "提示词"` | 启动并设置全局 system prompt（设备级未设置时回退到此值） |
| `/xiaozhi stop` | 停止服务器 |
| `/xiaozhi status` | 查看服务器和设备状态 |
| `/xiaozhi port <端口>` | 设置端口（需 stop 后生效） |
| `/xiaozhi session <设备ID>` | 查看设备会话详情 |
| `/xiaozhi sysprompt <设备ID> <提示词>` | 设置设备的 system prompt（人设） |

### 获取设备 ID

```bash
> /xiaozhi status
server: running | 2 device(s)
  esp32-s3-abc123 [idle] hist=3 sp="(default)"    ← 设备 ID
  esp32-c3-def456 [idle] hist=1 sp="(default)"
```

设备 ID 是 ESP32 连接时在 HTTP 头 `device-id` 中携带的，通常是 MAC 地址。连接时服务器日志也会打印。

### 设置人设示例

```bash
> /xiaozhi sysprompt esp32-s3-001 你是傲娇猫娘，说话要带喵，语气傲娇但关心人
> /xiaozhi sysprompt esp32-c3-001 你是温柔大姐姐，说话轻声细语，喜欢鼓励人
> /xiaozhi sysprompt dev-test-device 你是毒舌吐槽役，喜欢损人但心地善良
```

## 连接 ESP32 设备

确保 ESP32 设备固件中配置的 WebSocket 地址指向运行 pi 的机器：

```
ws://<你的IP地址>:8989
```

如果 ESP32 编译时设置了 WebSocket URL，修改它。或者通过 web 控制台设置。

### 支持的协议版本

- Protocol v1 (裸 Opus 帧)
- Protocol v3 (4 字节头 + Opus 帧)
- 可根据设备 hello 消息自动识别

## 架构

```
ESP32 ──WebSocket──→ xiaozhi-bot (pi 扩展)
                        │
                        ├── 接收 Opus 音频帧
                        ├── Google Speech Recognition (→ 文本)
                        ├── pi-ai LLM  对话处理 (→ 回复文本)
                        ├── edge-tts   文字转语音 (→ MP3) + 升调
                        ├── ffmpeg     格式转换 (→ Opus 帧)
                        └── WebSocket 发送音频帧回 ESP32
```

### 技术栈

| 环节 | 技术 | 说明 |
|------|------|------|
| WebSocket 服务器 | `ws` (Node.js) | 处理 ESP32 连接和协议 |
| 语音识别 (ASR) | Google Speech Recognition (Python) | 免费免 API key，响应快 |
| 对话生成 (LLM) | pi-ai (TypeScript) | 使用 pi 已配置的模型 |
| 语音合成 (TTS) | edge-tts (Python) | 微软神经语音，可调声线和音高 |
| 音频转换 | ffmpeg | Opus ↔ WAV/MP3 互转 |
| OGG 容器 | PyAV (Python) | Opus 包封装和解包 |

## 配置

### 系统提示词

每个设备连接后有一个独立的 `systemPrompt`。默认值为：

> 你是小智，一个可爱的桌面语音助手。用户会对你说各种话，请用中文简短热情地回应（50字以内）。

可通过 `/xiaozhi sysprompt` 命令为每个设备单独设置。

### LLM 模型

扩展使用 pi-agent 已配置的默认模型。可以通过 pi 的 `--model` 参数或 pi 设置更改：

```bash
# 启动时指定模型
pi --model openai/gpt-4o

# 或修改设置
pi config
```

### 环境变量

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `XIAOZHI_BOT` | - | 设为 `1` 时自动启动服务器 |
| `XIAOZHI_PORT` | `8989` | WebSocket 服务器端口 |
| `XIAOZHI_TTS_VOICE` | `zh-CN-XiaoyiNeural` | TTS 声线（如 `zh-CN-XiaobeiNeural` 童声） |
| `XIAOZHI_TTS_PITCH` | `+20Hz` | TTS 音高偏移（如 `+30Hz` 更萌，`-10Hz` 更沉稳） |

## 开发

### 文件结构

```
.p i/extensions/xiaozhi-bot/
├── index.ts          # 主扩展代码（服务器 + 协议 + 音频管线）
├── package.json      # Node.js 依赖
├── full-test.mjs     # 端到端集成测试
├── test.mjs          # 基础 WebSocket 协议测试
└── README.md         # 本文件
```

### 运行测试

```bash
# 先启动服务器
set XIAOZHI_BOT=1
set XIAOZHI_PORT=19989
pi

# 另一个终端运行测试
node .pi/extensions/xiaozhi-bot/test.mjs      # 基础协议测试
node .pi/extensions/xiaozhi-bot/full-test.mjs  # 完整管线测试
```

## 常见问题

### ESP32 音频噪音大、语音识别不准

ESP32 板载麦克风容易采集到电路噪声（尤其 INMP441 + MAX98357 共用电源时），需要在 `idf.py menuconfig` 中开启硬件降噪：

```
Component config → ESP Speech Recognition → Select noise suppression model
  → Deep noise suppression v2 (nsnet2)
```

路径确认：`idf.py menuconfig` → `Component config` → `ESP Speech Recognition` → `Select noise suppression model` → 选 `Deep noise suppression v2 (nsnet2)`

保存后重新编译烧录即可。ESP32-S3 + PSRAM 默认已启用降噪，但如果没有配置降噪模型，降噪不会生效。

### 音频播放卡顿

检查 ESP32 和服务器之间的网络延迟。Opus 帧按 60ms 间隔发送，如果网络不好会卡顿。可以尝试调整 `audio.py` 中的 `frame_duration` 参数。

### 端口被占用

```bash
> /xiaozhi stop
> /xiaozhi start 8989
```
