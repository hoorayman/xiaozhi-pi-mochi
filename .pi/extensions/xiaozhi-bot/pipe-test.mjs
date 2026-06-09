// End-to-end pipeline test: simulate audio input → check LLM+TTS output
import { spawn, execSync } from "node:child_process";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function log(tag, msg) { console.log(`[${tag}] ${msg}`); }

function readJson(path) {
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

function getApiKey() {
  const home = process.env.USERPROFILE || process.env.HOME || "";
  const a = readJson(join(home, ".pi", "agent", "auth.json"));
  const settings = getPiSettings();
  return a?.[settings.provider]?.key || process.env.OPENAI_API_KEY || process.env.OPENCODE_API_KEY || "";
}

async function execCapture(cmd, args, input) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] });
    const out = [];
    p.stdout.on("data", (d) => out.push(d));
    let err = "";
    p.stderr.on("data", (d) => { err += d.toString(); });
    p.on("exit", (c) => c === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`exit ${c}: ${err.slice(-200)}`)));
    p.on("error", reject);
    if (input) { p.stdin.write(input); p.stdin.end(); } else p.stdin.end();
  });
}

// Test 1: LLM (pi-ai)
async function testLLM() {
  log("test", "=== LLM Test ===");
  const settings = getPiSettings();
  const apiKey = getApiKey();
  log("test", `Provider: ${settings.provider}, Model: ${settings.model}`);
  log("test", `API Key: ${apiKey ? apiKey.slice(0, 8) + "..." : "NONE"}`);

  if (!apiKey) {
    log("test", "SKIP: No API key");
    return false;
  }

  try {
    const { streamSimple, getModel } = await import("@earendil-works/pi-ai");
    const model = getModel(settings.provider, settings.model);
    if (!model) throw new Error("model not found");
    log("test", `Model loaded: ${model.id}`);

    let out = "";
    const s = streamSimple(model, {
      systemPrompt: "You are Xiaozhi, a cute desktop robot. Respond in Chinese, under 30 chars.",
      messages: [{ role: "user", content: "你好，今天天气怎么样？", timestamp: Date.now() }],
    }, { apiKey });

    for await (const ev of s) {
      if (ev.type === "text") { out += ev.text; process.stdout.write(ev.text); }
    }
    log("", "");
    log("test", `LLM result: "${out}"`);
    return out.length > 0;
  } catch (e) {
    log("test", `LLM error: ${e.message}`);
    return false;
  }
}

// Test 2: TTS (edge-tts)
async function testTTS(text) {
  log("test", "=== TTS Test ===");
  const d = mkdtempSync(join(tmpdir(), "xz-tts-"));
  const mp3 = join(d, "o.mp3");

  try {
    let cmd, args;
    try {
      cmd = "uvx"; args = ["edge-tts", "--text", text, "--write-media", mp3, "--voice", "zh-CN-XiaoxiaoNeural"];
      await execCapture(cmd, args);
    } catch {
      cmd = "python"; args = ["-m", "edge_tts", "--text", text, "--write-media", mp3, "--voice", "zh-CN-XiaoxiaoNeural"];
      await execCapture(cmd, args);
    }

    const mp3Data = readFileSync(mp3);
    log("test", `MP3 size: ${mp3Data.length} bytes`);

    // Convert to Opus
    const opusData = await execCapture("ffmpeg", [
      "-i", mp3, "-f", "opus", "-ar", "24000", "-ac", "1",
      "-frame_duration", "60", "-application", "lowdelay", "pipe:1",
    ]);
    log("test", `Opus size: ${opusData.length} bytes (${Math.ceil(opusData.length / 400)} frames ~60ms each)`);

    return opusData.length > 0;
  } finally {
    try { execSync(`del /f /q "${d}" 2>nul`, { shell: "cmd.exe" }); } catch {}
  }
}

async function main() {
  const llmOk = await testLLM();
  if (llmOk) {
    const ttsOk = await testTTS("今天天气很好，阳光明媚。");
    log("result", `LLM: ${llmOk ? "OK" : "FAIL"} | TTS: ${ttsOk ? "OK" : "FAIL"}`);
  } else {
    log("result", "LLM test failed, skipping TTS");
  }
  log("result", "=== PIPE TEST DONE ===");
}

main().catch((e) => console.error(e));
