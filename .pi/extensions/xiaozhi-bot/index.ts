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
  wasSpeaking: boolean;
  silenceStart: number | null;
  listenStart: number;
}

let debugMode = false;
const sessions = new Map<string, DeviceSession>();
let globalSystemPrompt = "";

function info(tag: string, msg: string) {
  console.log(`[xiaozhi:${tag}] ${msg}`);
}

function log(tag: string, msg: string) {
  if (debugMode) console.log(`[xiaozhi:${tag}] ${msg}`);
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
    'def parse_opus(inp):',
    '    with open(inp,"rb") as f: d = f.read()',
    '    if not d or len(d)<4: return []',
    '    cnt = struct.unpack(">I",d[0:4])[0]',
    '    off = 4; pkts = []',
    '    for _ in range(cnt):',
    '        if off+4 > len(d): break',
    '        plen = struct.unpack(">I",d[off:off+4])[0]; off+=4',
    '        if off+plen > len(d): break',
    '        pkts.append(d[off:off+plen]); off+=plen',
    '    return pkts',
    '',
    'def decode_to_wav(pkts):',
    '    t = tempfile.NamedTemporaryFile(suffix=".opus",delete=False); t.close()',
    '    w = tempfile.NamedTemporaryFile(suffix=".wav",delete=False); w.close()',
    '    try:',
    '        out = av.open(t.name, "w", format="opus")',
    '        s = out.add_stream("opus", rate=16000)',
    '        pts = 0',
    '        for pd in pkts:',
    '            pkt = av.Packet(pd)',
    '            pkt.stream = s; pkt.pts = pts; pkt.dts = pts; pkt.duration = 960',
    '            out.mux(pkt); pts += 960',
    '        out.close()',
    '        subprocess.run(["ffmpeg","-y","-i",t.name,"-f","wav","-ar","16000","-ac","1",w.name],',
    '            check=True, capture_output=True, timeout=30)',
    '        return w.name',
    '    finally:',
    '        try: os.unlink(t.name)',
    '        except: pass',
    '',
    'def vad(inp):',
    '    pkts = parse_opus(inp)',
    '    if len(pkts)<3: print(json.dumps({"speaking":False,"rms":0})); return',
    '    wav = decode_to_wav(pkts)',
    '    if not wav: print(json.dumps({"speaking":False,"rms":0})); return',
    '    try:',
    '        import struct, math, os, tempfile',
    '        nf_path = os.path.join(tempfile.gettempdir(),"xz-py","noise_floor.txt")',
    '        with open(wav,"rb") as f: raw = f.read()',
    '        pcm_data = raw[44:]',
    '        shorts = struct.unpack(f"<{len(pcm_data)//2}h", pcm_data)',
    '        chunk_sz = 1600',
    '        chunk_rms = []',
    '        for i in range(0, len(shorts), chunk_sz):',
    '            chunk = shorts[i:i+chunk_sz]',
    '            if len(chunk) < 800: continue',
    '            rms = math.sqrt(sum(s*s for s in chunk)/len(chunk))',
    '            chunk_rms.append(rms)',
    '        if not chunk_rms: print(json.dumps({"speaking":False,"rms":0})); return',
    '        noise = min(chunk_rms)',
    '        try:',
    '            with open(nf_path) as nf: old_nf = float(nf.read().strip())',
    '        except: old_nf = 99999',
    '        new_nf = min(old_nf, noise)',
    '        try:',
    '            with open(nf_path,"w") as nf: nf.write(str(new_nf))',
    '        except: pass',
    '        thresh = new_nf * 2.5 + 1000',
    '        active = sum(1 for r in chunk_rms if r > thresh)',
    '        speaking = active >= max(1, len(chunk_rms)//4)',
    '        print(json.dumps({"speaking":speaking,"rms":round(sum(chunk_rms)/len(chunk_rms),1),"active":active,"total":len(chunk_rms),"nf":round(new_nf,1)}))',
    '    except Exception as e:',
    '        print(json.dumps({"speaking":False,"rms":0,"error":str(e)}))',
    '    finally:',
    '        try: os.unlink(wav)',
    '        except: pass',
    '',
    'def asr(inp):',
    '    pkts = parse_opus(inp)',
    '    if not pkts: print(json.dumps({"text":""})); return',
    '    wav = decode_to_wav(pkts)',
    '    if not wav: print(json.dumps({"text":""})); return',
    '    try:',
    '        import speech_recognition as sr',
    '        r = sr.Recognizer()',
    '        with sr.AudioFile(wav) as source:',
    '            r.adjust_for_ambient_noise(source, duration=0.5)',
    '            audio = r.record(source)',
    '        try:',
    '            text = r.recognize_google(audio, language="zh-CN")',
    '            print(json.dumps({"text":text}))',
    '        except sr.UnknownValueError:',
    '            print(json.dumps({"text":""}))',
    '        except sr.RequestError as e:',
    '            print(json.dumps({"text":"","error":str(e)}))',
    '    except Exception as e:',
    '        print(json.dumps({"text":"","error":str(e)}))',
    '    finally:',
    '        try: os.unlink(wav)',
    '        except: pass',
    '',
    'def tts(inp, out, sr):',
    '    with open(inp,"r",encoding="utf-8") as f: txt = f.read().strip()',
    '    if not txt: open(out,"wb").close(); return',
    '    m = tempfile.NamedTemporaryFile(suffix=".mp3",delete=False); m.close()',
    '    o = tempfile.NamedTemporaryFile(suffix=".opus",delete=False); o.close()',
    '    voice = os.environ.get("XIAOZHI_TTS_VOICE", "zh-CN-XiaoyiNeural")',
    '    pitch = os.environ.get("XIAOZHI_TTS_PITCH", "+20Hz")',
    '    try:',
    '        try: subprocess.run(["uvx","edge-tts","--text",txt,"--write-media",m.name,"--voice",voice,"--pitch",pitch],check=True,capture_output=True,timeout=30)',
    '        except: subprocess.run(["python","-m","edge_tts","--text",txt,"--write-media",m.name,"--voice",voice,"--pitch",pitch],check=True,capture_output=True,timeout=30)',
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
    'elif MODE=="vad": vad(sys.argv[2])',
  ].join("\n"));
  return audioPyHelper;
}
async function asrOpus(opusPackets: Buffer[]): Promise<string> {
  const d = mkdtempSync(join(tmpdir(), "xz-asr-"));
  const rawPath = join(d, "audio.raw");
  log("asr", `processing ${opusPackets.length} packets, ${opusPackets.reduce((s, b) => s + b.length, 0)} bytes`);

  try {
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
    log("asr", "running faster-whisper...");
    const out = execSync(`python "${py}" asr "${rawPath}"`, { timeout: 300000 }).toString().trim();
    log("asr", `python output: ${out.slice(0, 200)}`);
    const r = JSON.parse(out);
    if (r.error) {
      log("asr", `py error: ${r.error}`);
      return "";
    }
    const text = (r.text || "").trim();
    log("asr", text ? `recognized: ${text}` : "empty result");
    return text;
  } catch (e: any) {
    log("asr", `error: ${e.message}`);
    return "";
  } finally {
    try { execSync(`del /f /q "${d}" 2>nul`, { shell: "cmd.exe" }); } catch { }
  }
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
  log("llm", `${settings.provider}/${settings.model}`);

  try {
    const { streamSimple, getModel } = await import("@earendil-works/pi-ai");
    const model = getModel(settings.provider as any, settings.model as any);
    if (!model) throw new Error("model not found");

    // Pi-ai expects assistant message content as Content[] (array), not string
    const piMessages = messages.map(m => ({
      role: m.role,
      content: [{ type: "text" as const, text: m.content }],
      timestamp: Date.now(),
    }));

    let out = "";
    for await (const ev of streamSimple(model, {
      systemPrompt: sp,
      messages: piMessages,
    }, { apiKey, signal })) {
      if (ev.type === "text_delta") out += ev.delta;
    }
    return out.trim();
  } catch (e: any) {
    log("llm", `pi-ai: ${e.message}, fallback to direct API`);
    const baseUrl = settings.provider === "opencode-go"
      ? "https://opencode.ai/zen/go/v1" : "https://api.openai.com/v1";
    try {
      const r = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ model: settings.model, messages: [{ role: "system", content: sp }, ...messages], max_tokens: 200 }),
        signal,
      });
      if (!r.ok) throw new Error(`${r.status}: ${await r.text()}`);
      return ((await r.json() as any).choices?.[0]?.message?.content || "").trim();
    } catch (e2: any) {
      log("llm", `fallback failed: ${e2.message}`);
      return "";
    }
  }
}

async function processPipeline(session: DeviceSession, resume = true) {
  if (session.audioBuffer.length === 0) return;
  session.state = "speaking";
  const packets = session.audioBuffer.splice(0);

  sendJson(session.ws, { type: "stt", session_id: session.sessionId, text: "..." });

  try {
    const text = await asrOpus(packets);
    if (!text) {
      session.state = "idle";
      if (resume) resumeListening(session);
      return;
    }

    log("asr", text);
    sendJson(session.ws, { type: "stt", session_id: session.sessionId, text });

    session.chatHistory.push({ role: "user", content: text });

    const ac = new AbortController();
    session.abortController = ac;
    try {
      const reply = (await llmChat(session.chatHistory, session.systemPrompt || globalSystemPrompt, ac.signal)) || "嗯？你想说什么呀？";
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
      if (resume) resumeListening(session);
    }
  } catch (e: any) {
    log("pipeline", `asr error: ${e.message}`);
    session.state = "idle";
    if (resume) resumeListening(session);
  }
}

function resumeListening(session: DeviceSession) {
  handleListen(session, { state: "start", mode: "auto" });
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
  info("hello", `${session.deviceId} session=${session.sessionId} v${session.protocolVersion}`);
}

let listenTimers = new Map<string, NodeJS.Timeout>();

const VAD_SILENCE_MS = 1000;
const VAD_MAX_LISTEN_MS = 10000;
const VAD_SCHEDULE_MS = 2000; // check every 2s (Python VAD is expensive)

function scheduleVad(session: DeviceSession) {
  listenTimers.set(session.deviceId, setTimeout(() => {
    if (session.state !== "listening") return;
    vadTick(session);
  }, VAD_SCHEDULE_MS));
}

function runVadCheck(frames: Buffer[]): { speaking: boolean; rms: number } {
  if (frames.length < 5) return { speaking: false, rms: 0 };
  const d = mkdtempSync(join(tmpdir(), "xz-vad-"));
  const rawPath = join(d, "audio.raw");
  try {
    // Only check last ~1 second (16 frames at 60ms)
    const recent = frames.slice(-16);
    const header = Buffer.alloc(4);
    header.writeUInt32BE(recent.length);
    const parts = [header];
    for (const pkt of recent) {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(pkt.length);
      parts.push(len, pkt);
    }
    writeFileSync(rawPath, Buffer.concat(parts));
    const py = ensurePyHelper();
    const out = execSync(`python "${py}" vad "${rawPath}"`, { timeout: 10000 }).toString().trim();
    log("vad", `py output: ${out}`);
    const r = JSON.parse(out);
    return { speaking: r.speaking, rms: r.rms || 0 };
  } catch (e: any) {
    log("vad", `check error: ${e.message}`);
    return { speaking: false, rms: 0 };
  } finally {
    try { execSync(`del /f /q "${d}" 2>nul`, { shell: "cmd.exe" }); } catch { }
  }
}

function vadTick(session: DeviceSession) {
  const frames = session.audioBuffer;
  if (Date.now() - session.listenStart > VAD_MAX_LISTEN_MS) {
    log("vad", "max listening time, force processing");
    session.state = "idle";
    processPipeline(session);
    return;
  }
  if (frames.length < 8) { scheduleVad(session); return; }

  const result = runVadCheck(frames);

  if (frames.length % 34 < 17) {
    log("vad", `frames=${frames.length} speaking=${result.speaking} rms=${result.rms} wasSpeaking=${session.wasSpeaking}`);
  }

  if (result.speaking) {
    session.wasSpeaking = true;
    session.silenceStart = null;
    scheduleVad(session);
    return;
  }

  if (!session.wasSpeaking) {
    if (frames.length > 500) session.audioBuffer = frames.slice(-300);
    scheduleVad(session);
    return;
  }

  if (!session.silenceStart) session.silenceStart = Date.now();
  const silenceDuration = Date.now() - session.silenceStart;

  if (silenceDuration >= VAD_SILENCE_MS) {
    log("vad", `speech ended (${silenceDuration}ms silence, ${frames.length} frames)`);
    session.state = "idle";
    processPipeline(session);
  } else {
    scheduleVad(session);
  }
}

function handleListen(session: DeviceSession, msg: any) {
  if (msg.state === "start") {
    session.state = "listening";
    session.audioBuffer = [];
    session.wasSpeaking = false;
    session.silenceStart = null;
    session.listenStart = Date.now();
    log("listen", `start ${msg.mode || "auto"}`);
    clearTimeout(listenTimers.get(session.deviceId));
    scheduleVad(session);
  } else if (msg.state === "stop") {
    clearTimeout(listenTimers.get(session.deviceId));
    session.state = "idle";
    processPipeline(session, false);
  }
}

function cleanSession(id: string) {
  const s = sessions.get(id);
  if (!s) return;
  if (s.abortController) s.abortController.abort();
  try { s.ws.close(); } catch { }
  info("session", `disconnected ${id}`);
  sessions.delete(id);
}

function startServer(port: number) {
  const wss = new WebSocketServer({ port });
  wss.on("listening", () => info("server", `ws://0.0.0.0:${port}`));
  wss.on("error", (e) => info("server", e.message));

  wss.on("connection", (ws, req) => {
    const deviceId = (req.headers["device-id"] as string) || `dev-${genId().slice(0, 6)}`;
    if (sessions.has(deviceId)) cleanSession(deviceId);

    const s: DeviceSession = {
      ws, deviceId, sessionId: "", protocolVersion: 1,
      inputAudioParams: { format: "opus", sample_rate: 16000, channels: 1, frame_duration: 60 },
      outputAudioParams: { format: "opus", sample_rate: 24000, channels: 1, frame_duration: 60 },
      state: "idle", audioBuffer: [], createdAt: Date.now(), lastActivity: Date.now(),
      abortController: null, chatHistory: [], systemPrompt: "",
      wasSpeaking: false, silenceStart: null, listenStart: 0,
    };
    sessions.set(deviceId, s);

    // Confirm connection
    sendJson(ws, { type: "alert", session_id: "", status: "info", message: "xiaozhi-bot ready", emotion: "happy" });

    ws.on("message", (raw, isBinary) => {
      // ws v8+ sends ALL data as Buffer; isBinary distinguishes frame type
      if (isBinary) {
        if (s.state === "listening") {
          s.audioBuffer.push(extractPayload(Buffer.isBuffer(raw) ? raw : Buffer.from(raw), s.protocolVersion));
          if (s.audioBuffer.length % 50 === 0) log("audio", `${s.audioBuffer.length} frames, ~${((s.audioBuffer.length * s.inputAudioParams.frame_duration) / 1000).toFixed(1)}s`);
        }
        return;
      }
      let msg: any;
  try { msg = JSON.parse(raw.toString()); } catch { info("ws", `unparseable: ${raw.toString().slice(0, 100)}`); return; }
  s.lastActivity = Date.now();
  log("ws", `${msg.type} ${JSON.stringify(msg).slice(0, 200)}`);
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
    description: "Manage Xiaozhi server: start [--debug] [--sysprompt ...]|stop|status|port|sysprompt|session",
    getArgumentCompletions: (p) => ["start", "stop", "status", "port", "sysprompt", "session"].filter((c) => c.startsWith(p)).map((c) => ({ value: c, label: c })),
    handler: async (args, ctx) => {
      const parts = args.trim().split(/\s+--sysprompt\s+/);
      const subcmd = parts[0].trim();
      const sysprompt = parts[1]?.trim() || "";
      const [cmd, ...rest] = subcmd.split(/\s+/);
      switch (cmd || "status") {
        case "start": {
          if (server) { ctx.ui.notify("xiaozhi server already running", "info"); return; }
          const portIdx = rest.findIndex(a => /^\d+$/.test(a));
          const p = portIdx >= 0 ? parseInt(rest[portIdx], 10) : XIAOZHI_PORT;
          if (rest.includes("--debug")) debugMode = true;
          if (sysprompt) globalSystemPrompt = sysprompt;
          server = startServer(p);
          const spInfo = globalSystemPrompt ? ` | sysprompt: "${globalSystemPrompt.slice(0, 30)}${globalSystemPrompt.length > 30 ? "..." : ""}"` : "";
          ctx.ui.notify(`xiaozhi server running on ws://0.0.0.0:${p}${spInfo}`, "info");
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
          if (globalSystemPrompt) lines.push(`  global sysprompt: "${globalSystemPrompt.slice(0, 60)}${globalSystemPrompt.length > 60 ? "..." : ""}"`);
          for (const [id, s] of sessions) {
            const sp = s.systemPrompt ? s.systemPrompt.slice(0, 40).replace(/\n/g, " ") : "(global)";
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
        if (process.env.XIAOZHI_DEBUG) debugMode = true;
        if (process.env.XIAOZHI_SYSPROMPT) globalSystemPrompt = process.env.XIAOZHI_SYSPROMPT;
        server = startServer(port);
      }
    });
  }
}
