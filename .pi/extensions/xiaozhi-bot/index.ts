import { randomUUID } from "node:crypto";
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocketServer, WebSocket } from "ws";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const XIAOZHI_PORT = 8989;

interface AudioParams {
  format: string;
  sample_rate: number;
  channels: number;
  frame_duration: number;
}

interface DeviceSession {
  ws: WebSocket;
  deviceId: string;
  sessionId: string;
  protocolVersion: number;
  inputAudioParams: AudioParams;
  outputAudioParams: AudioParams;
  state: "idle" | "listening" | "speaking";
  audioBuffer: Buffer[];
  createdAt: number;
  lastActivity: number;
  abortController: AbortController | null;
  chatHistory: Array<{ role: string; content: string }>;
  systemPrompt: string;
}

const sessions = new Map<string, DeviceSession>();

function log(tag: string, msg: string) {
  console.log(`[xiaozhi:${tag}] ${msg}`);
}

function genId(): string {
  return randomUUID().replace(/-/g, "").slice(0, 16);
}

function sendJson(ws: WebSocket, data: Record<string, unknown>) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
  }
}

function sendBinary(ws: WebSocket, buf: Buffer, ver: number) {
  if (ws.readyState !== WebSocket.OPEN) return;
  if (ver === 1) {
    ws.send(buf);
  } else if (ver === 3) {
    const h = Buffer.alloc(4);
    h[0] = 1; h[1] = 0; h.writeUInt16BE(buf.length, 2);
    ws.send(Buffer.concat([h, buf]));
  } else {
    const h = Buffer.alloc(16);
    h.writeUInt16BE(2, 0); h.writeUInt16BE(0, 2);
    h.writeUInt32BE(0, 4); h.writeUInt32BE(buf.length, 8);
    h.writeUInt32BE(Date.now(), 12);
    ws.send(Buffer.concat([h, buf]));
  }
}

function extractPayload(data: Buffer, ver: number): Buffer {
  if (ver === 1) return data;
  if (ver === 3 && data.length > 4) {
    return data.subarray(4, 4 + data.readUInt16BE(2));
  }
  if (ver === 2 && data.length > 16) {
    return data.subarray(16, 16 + data.readUInt32BE(8));
  }
  return data;
}

function readJson(path: string): any {
  try { return JSON.parse(readFileSync(path, "utf-8")); } catch { return null; }
}

function getPiSettings() {
  const home = process.env.USERPROFILE || process.env.HOME || "";
  const s = readJson(join(home, ".pi", "agent", "settings.json"));
  return {
    provider: s?.defaultProvider || "openai",
    model: s?.defaultModel || "gpt-4o",
  };
}

function getApiKey(): string {
  const home = process.env.USERPROFILE || process.env.HOME || "";
  const a = readJson(join(home, ".pi", "agent", "auth.json"));
  const settings = getPiSettings();
  return (a?.[settings.provider]?.key) || process.env.OPENAI_API_KEY || "";
}

let audioPyHelper: string | null = null;

function ensurePyHelper(): string {
  if (audioPyHelper) return audioPyHelper;
  const d = join(tmpdir(), "xz-py");
  try { execSync(`del /f /q "${d}\\*.*" 2>nul`, { shell: "cmd.exe" }); } catch { }
  try { execSync(`mkdir "${d}" 2>nul`, { shell: "cmd.exe" }); } catch { }
  audioPyHelper = join(d, "audio.py");
  writeFileSync(audioPyHelper, [
    'import sys, json, subprocess, tempfile, os, struct, av',
    'MODE = sys.argv[1]',
    '',
    'def asr(inp):',
    '    with open(inp,"rb") as f: d = f.read()',
    '    if not d: print(json.dumps({"text":""})); return',
    '    # Parse raw Opus packets: [4-byte count][4-byte len+data]*',
    '    if len(d) < 4: print(json.dumps({"text":""})); return',
    '    cnt = struct.unpack(">I",d[0:4])[0]',
    '    off = 4; pkts = []',
    '    for _ in range(cnt):',
    '        if off+4 > len(d): break',
    '        plen = struct.unpack(">I",d[off:off+4])[0]; off+=4',
    '        if off+plen > len(d): break',
    '        pkts.append(d[off:off+plen]); off+=plen',
    '    if not pkts: print(json.dumps({"text":""})); return',
    '    # Wrap in OGG container using ffmpeg subprocess',
    '    t = tempfile.NamedTemporaryFile(suffix=".opus",delete=False)',
    '    t.close()',
    '    w = tempfile.NamedTemporaryFile(suffix=".wav",delete=False)',
    '    w.close()',
    '    try:',
    '        # Write raw packets to temp, use Python to build OGG',
    '        import av',
    '        out = av.open(t.name, "w", format="opus")',
    '        s = out.add_stream("opus", rate=16000)',
    '        pts = 0',
    '        for pd in pkts:',
    '            pkt = av.Packet(pd)',
    '            pkt.stream = s; pkt.pts = pts; pkt.dts = pts; pkt.duration = 960',
    '            out.mux(pkt)',
    '            pts += 960',
    '        out.close()',
    '        # Now decode with ffmpeg to WAV',
    '        subprocess.run(["ffmpeg","-y","-i",t.name,"-f","wav","-ar","16000","-ac","1",w.name],',
    '            check=True, capture_output=True, timeout=30)',
    '        from faster_whisper import WhisperModel',
    '        m = WhisperModel("base",device="cpu",compute_type="int8")',
    '        segs,_ = m.transcribe(w.name, beam_size=5, language="zh")',
    '        print(json.dumps({"text":"".join(s.text for s in segs)}))',
    '    except Exception as e:',
    '        print(json.dumps({"text":"","error":str(e)}))',
    '    finally:',
    '        for p in [t.name,w.name]:',
    '            try: os.unlink(p)',
    '            except: pass',
    '',
    'def tts(inp, out, sr):',
    '    with open(inp,"r",encoding="utf-8") as f: txt = f.read().strip()',
    '    if not txt: open(out,"wb").close(); return',
    '    m = tempfile.NamedTemporaryFile(suffix=".mp3",delete=False); m.close()',
    '    o = tempfile.NamedTemporaryFile(suffix=".opus",delete=False); o.close()',
    '    try:',
    '        try: subprocess.run(["uvx","edge-tts","--text",txt,"--write-media",m.name,"--voice","zh-CN-XiaoxiaoNeural"],check=True,capture_output=True,timeout=30)',
    '        except: subprocess.run(["python","-m","edge_tts","--text",txt,"--write-media",m.name,"--voice","zh-CN-XiaoxiaoNeural"],check=True,capture_output=True,timeout=30)',
    '        subprocess.run(["ffmpeg","-y","-i",m.name,"-f","opus","-ar",str(sr),"-ac","1","-frame_duration","60",o.name],check=True,capture_output=True,timeout=30)',
    '        # Extract raw Opus packets from OGG',
    '        frames = []',
    '        c = av.open(o.name)',
    '        for pkt in c.demux():',
    '            if pkt.stream.type=="audio": frames.append(bytes(pkt))',
    '        c.close()',
    '        # Write as [4-byte count][4-byte len+data]*',
    '        with open(out,"wb") as f:',
    '            f.write(struct.pack(">I",len(frames)))',
    '            for fr in frames:',
    '                f.write(struct.pack(">I",len(fr)))',
    '                f.write(fr)',
    '    finally:',
    '        for p in [m.name,o.name]:',
    '            try: os.unlink(p)',
    '            except: pass',
    '',
    'if MODE=="asr": asr(sys.argv[2])',
    'elif MODE=="tts": tts(sys.argv[2],sys.argv[3],int(sys.argv[4]))',
  ].join("\n"));
  return audioPyHelper;
}

async function asrOpus(opusPackets: Buffer[]): Promise<string> {
  const d = mkdtempSync(join(tmpdir(), "xz-asr-"));
  const rawPath = join(d, "audio.raw");

  try {
    // Write packets as: [4-byte count][4-byte len+data]*
    const header = Buffer.alloc(4);
    header.writeUInt32BE(opusPackets.length);
    const parts = [header];
    for (const pkt of opusPackets) {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(pkt.length);
      parts.push(len, pkt);
    }
    writeFileSync(rawPath, Buffer.concat(parts));

    const py = ensurePyHelper();
    const out = execSync(`python "${py}" asr "${rawPath}"`, { timeout: 300000 }).toString().trim();
    const r = JSON.parse(out);
    if (r.error) log("asr", `py error: ${r.error}`);
    return (r.text || "").trim();
  } catch (e: any) { log("asr", `error: ${e.message}`); return ""; }
  finally { try { execSync(`del /f /q "${d}" 2>nul`, { shell: "cmd.exe" }); } catch { } }
}

async function ttsToOpusFrames(text: string, sampleRate: number): Promise<Buffer[]> {
  const d = mkdtempSync(join(tmpdir(), "xz-tts-"));
  const txtPath = join(d, "text.txt");
  const outPath = join(d, "out.bin");

  try {
    writeFileSync(txtPath, text.replace(/[\[\](){}*_~`#|\\]/g, "").slice(0, 500), "utf-8");
    const py = ensurePyHelper();
    execSync(`python "${py}" tts "${txtPath}" "${outPath}" ${sampleRate}`, { timeout: 120000 });

    const raw = readFileSync(outPath);
    if (raw.length < 4) return [];
    const frames: Buffer[] = [];
    const count = raw.readUInt32BE(0);
    let i = 4;
    for (let f = 0; f < count; f++) {
      if (i + 4 > raw.length) break;
      const len = raw.readUInt32BE(i);
      i += 4;
      if (i + len > raw.length) break;
      frames.push(raw.subarray(i, i + len));
      i += len;
    }
    return frames;
  } catch (e: any) { log("tts", `${e.message}`); return []; }
  finally { try { execSync(`del /f /q "${d}" 2>nul`, { shell: "cmd.exe" }); } catch { } }
}

const DEFAULT_SYSTEM_PROMPT = "你是小智，一个可爱的桌面语音助手。用户会对你说各种话，请用中文简短热情地回应（50字以内）。";

async function llmChat(messages: Array<{ role: string; content: string }>, systemPrompt?: string, signal?: AbortSignal): Promise<string> {
  const settings = getPiSettings();
  const apiKey = getApiKey();
  const sp = systemPrompt || DEFAULT_SYSTEM_PROMPT;

  try {
    const { streamSimple, getModel } = await import("@earendil-works/pi-ai");
    const model = getModel(settings.provider as any, settings.model as any);
    if (!model) throw new Error("model not found");

    let out = "";
    const s = streamSimple(model, {
      systemPrompt: sp,
      messages: messages.map((m) => ({ role: m.role as "user" | "assistant", content: m.content, timestamp: Date.now() })),
    }, { apiKey, signal });

    for await (const ev of s) { if (ev.type === "text") out += ev.text; }
    return out.trim();
  } catch (e: any) {
    log("llm", `pi-ai: ${e.message}, fallback to direct API`);

    const baseUrl = settings.provider === "opencode-go"
      ? "https://api.opencode.ai/v1" : "https://api.openai.com/v1";

    const r = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model: settings.model, messages: [{ role: "system", content: sp }, ...messages], max_tokens: 200 }),
      signal,
    });
    if (!r.ok) throw new Error(`${r.status}: ${await r.text()}`);
    return ((await r.json() as any).choices?.[0]?.message?.content || "").trim();
  }
}

async function processPipeline(session: DeviceSession) {
  if (session.audioBuffer.length === 0) return;
  session.state = "speaking";
  const packets = session.audioBuffer.splice(0);

  sendJson(session.ws, { type: "stt", session_id: session.sessionId, text: "..." });

  const text = await asrOpus(packets);
  if (!text) { session.state = "idle"; return; }

  log("asr", text);
  sendJson(session.ws, { type: "stt", session_id: session.sessionId, text });

  session.chatHistory.push({ role: "user", content: text });

  const ac = new AbortController();
  session.abortController = ac;
  try {
    const reply = await llmChat(session.chatHistory, session.systemPrompt, ac.signal);
    if (ac.signal.aborted) return;

    log("llm", reply);
    session.chatHistory.push({ role: "assistant", content: reply });
    sendJson(session.ws, { type: "llm", session_id: session.sessionId, emotion: "happy", text: reply });
    sendJson(session.ws, { type: "tts", state: "start", session_id: session.sessionId });
    sendJson(session.ws, { type: "tts", state: "sentence_start", session_id: session.sessionId, text: reply });

    const frames = await ttsToOpusFrames(reply, session.outputAudioParams.sample_rate);
    for (const f of frames) {
      if (ac.signal.aborted) break;
      sendBinary(session.ws, f, session.protocolVersion);
      await new Promise((r) => setTimeout(r, 50));
    }

    if (!ac.signal.aborted) {
      sendJson(session.ws, { type: "tts", state: "stop", session_id: session.sessionId });
    }
  } catch (e: any) {
    log("pipeline", e.message);
  } finally {
    session.abortController = null;
    session.state = "idle";
  }
}

function handleHello(session: DeviceSession, msg: any) {
  session.protocolVersion = msg.version || 1;
  if (msg.audio_params) {
    session.inputAudioParams = {
      format: msg.audio_params.format || "opus",
      sample_rate: msg.audio_params.sample_rate || 16000,
      channels: msg.audio_params.channels || 1,
      frame_duration: msg.audio_params.frame_duration || 60,
    };
  }
  session.sessionId = genId();
  session.outputAudioParams = { format: "opus", sample_rate: 24000, channels: 1, frame_duration: 60 };

  sendJson(session.ws, {
    type: "hello", transport: "websocket",
    session_id: session.sessionId,
    audio_params: session.outputAudioParams,
  });
  log("hello", `${session.deviceId} session=${session.sessionId} v${session.protocolVersion}`);
}

function handleListen(session: DeviceSession, msg: any) {
  if (msg.state === "start") {
    session.state = "listening";
    session.audioBuffer = [];
    log("listen", `start ${msg.mode || "auto"}`);
  } else if (msg.state === "stop") {
    session.state = "idle";
    processPipeline(session);
  }
}

function cleanSession(id: string) {
  const s = sessions.get(id);
  if (!s) return;
  if (s.abortController) s.abortController.abort();
  try { s.ws.close(); } catch { }
  sessions.delete(id);
}

function startServer(port: number) {
  const wss = new WebSocketServer({ port });
  wss.on("listening", () => log("server", `ws://0.0.0.0:${port}`));
  wss.on("error", (e) => log("server", e.message));

  wss.on("connection", (ws, req) => {
    const deviceId = (req.headers["device-id"] as string) || `dev-${genId().slice(0, 6)}`;
    if (sessions.has(deviceId)) cleanSession(deviceId);

    const s: DeviceSession = {
      ws, deviceId, sessionId: "", protocolVersion: 1,
      inputAudioParams: { format: "opus", sample_rate: 16000, channels: 1, frame_duration: 60 },
      outputAudioParams: { format: "opus", sample_rate: 24000, channels: 1, frame_duration: 60 },
      state: "idle", audioBuffer: [], createdAt: Date.now(), lastActivity: Date.now(),
      abortController: null, chatHistory: [], systemPrompt: "",
    };
    sessions.set(deviceId, s);

    // Confirm connection
    sendJson(ws, { type: "alert", session_id: "", status: "info", message: "xiaozhi-bot ready", emotion: "happy" });

    ws.on("message", (raw, isBinary) => {
      // ws v8+ sends ALL data as Buffer; isBinary distinguishes frame type
      if (isBinary) {
        if (s.state === "listening") s.audioBuffer.push(extractPayload(Buffer.isBuffer(raw) ? raw : Buffer.from(raw), s.protocolVersion));
        return;
      }
      let msg: any;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      s.lastActivity = Date.now();
      switch (msg.type) {
        case "hello": handleHello(s, msg); break;
        case "listen": handleListen(s, msg); break;
        case "abort":
          if (s.abortController) s.abortController.abort();
          s.abortController = null;
          s.state = "idle";
          sendJson(ws, { type: "tts", state: "stop", session_id: s.sessionId });
          break;
        case "goodbye": cleanSession(deviceId); break;
      }
    });
    ws.on("close", () => cleanSession(deviceId));
    ws.on("error", () => cleanSession(deviceId));
  });

  return wss;
}

export default function (pi: ExtensionAPI) {
  let server: ReturnType<typeof startServer> | null = null;

  pi.registerCommand("xiaozhi", {
    description: "Manage Xiaozhi server: start|stop|status|port|sysprompt|session",
    getArgumentCompletions: (p) => ["start", "stop", "status", "port", "sysprompt", "session"].filter((c) => c.startsWith(p)).map((c) => ({ value: c, label: c })),
    handler: async (args, ctx) => {
      const [cmd, ...rest] = args.trim().split(/\s+/);
      switch (cmd || "status") {
        case "start": {
          if (server) { ctx.ui.notify("xiaozhi server already running", "info"); return; }
          const p = parseInt(rest[0] || String(XIAOZHI_PORT), 10);
          server = startServer(p);
          ctx.ui.notify(`xiaozhi server running on ws://0.0.0.0:${p}`, "info");
          break;
        }
        case "stop": {
          if (!server) { ctx.ui.notify("not running", "info"); return; }
          server.close(() => {
            server = null;
            for (const [id] of sessions) cleanSession(id);
          });
          ctx.ui.notify("xiaozhi server stopped", "info");
          break;
        }
        case "status": {
          const lines = [`server: ${server ? "running" : "stopped"} | ${sessions.size} device(s)`];
          for (const [id, s] of sessions) {
            const sp = s.systemPrompt ? s.systemPrompt.slice(0, 40).replace(/\n/g, " ") : "(default)";
            lines.push(`  ${id} [${s.state}] hist=${s.chatHistory.length} sp="${sp}"`);
          }
          ctx.ui.notify(lines.join("\n"), "info");
          break;
        }
        case "port": {
          if (server) { ctx.ui.notify("stop first", "info"); return; }
          process.env.XIAOZHI_PORT = rest[0] || String(XIAOZHI_PORT);
          ctx.ui.notify(`port=${process.env.XIAOZHI_PORT}`, "info");
          break;
        }
        case "sysprompt": {
          const devId = rest[0];
          const prompt = rest.slice(1).join(" ");
          if (!devId || !prompt) { ctx.ui.notify("usage: /xiaozhi sysprompt <device-id> <prompt>", "error"); return; }
          const s = sessions.get(devId);
          if (!s) { ctx.ui.notify(`device ${devId} not found`, "error"); return; }
          s.systemPrompt = prompt;
          ctx.ui.notify(`system prompt set for ${devId}: ${prompt.slice(0, 60)}`, "info");
          break;
        }
        case "session": {
          const devId = rest[0];
          if (!devId) { ctx.ui.notify("usage: /xiaozhi session <device-id>", "error"); break; }
          const s = sessions.get(devId);
          if (!s) { ctx.ui.notify(`device ${devId} not found`, "error"); break; }
          const sp = s.systemPrompt || "(default)";
          ctx.ui.notify([
            `Device: ${s.deviceId}`,
            `Session: ${s.sessionId}`,
            `State: ${s.state}`,
            `Protocol: v${s.protocolVersion}`,
            `Messages: ${s.chatHistory.length}`,
            `System prompt: ${sp}`,
          ].join("\n"), "info");
          break;
        }
        default:
          ctx.ui.notify(`unknown: ${cmd}`, "error");
      }
    },
  });

  // Auto-start if XIAOZHI_BOT env is set
  if (process.env.XIAOZHI_BOT) {
    setImmediate(() => {
      if (!server) {
        const port = parseInt(process.env.XIAOZHI_PORT || String(XIAOZHI_PORT), 10);
        server = startServer(port);
      }
    });
  }
}
