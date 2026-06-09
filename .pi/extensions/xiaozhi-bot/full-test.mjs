import { WebSocket } from "ws";
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TEST_PHRASE = "今天天气真不错，适合出去散步。";

async function generateRawOpus() {
  const d = join(tmpdir(), "xz-gentest");
  try { execSync(`del /f /q "${d}" 2>nul`, { shell: "cmd.exe" }); } catch {}
  try { execSync(`mkdir "${d}" 2>nul`, { shell: "cmd.exe" }); } catch {}
  const mp3 = join(d, "t.mp3");

  try {
    try {
      execSync(`uvx edge-tts --text "${TEST_PHRASE}" --write-media "${mp3}" --voice zh-CN-XiaoxiaoNeural`, { timeout: 30000 });
    } catch {
      execSync(`python -m edge_tts --text "${TEST_PHRASE}" --write-media "${mp3}" --voice zh-CN-XiaoxiaoNeural`, { timeout: 30000 });
    }

    // Use Python + PyAV to extract raw Opus packets from OGG container
    const extractor = join(d, "extract.py");
    const outBin = join(d, "packets.bin");
    writeFileSync(extractor, [
      'import sys, subprocess, tempfile, os, struct',
      'mp3 = sys.argv[1]',
      'out = sys.argv[2]',
      'tmp = tempfile.NamedTemporaryFile(suffix=".opus",delete=False)',
      'tmp.close()',
      'try:',
      '    subprocess.run(["ffmpeg","-y","-i",mp3,"-f","opus","-ar","16000","-ac","1","-frame_duration","60",tmp.name],check=True,capture_output=True,timeout=30)',
    '    import av',
    '    c = av.open(tmp.name)',
    '    frames = []',
    '    for pkt in c.demux():',
    '        if pkt.stream.type=="audio": frames.append(bytes(pkt))',
    '    c.close()',
    '    with open(out,"wb") as f:',
    '        f.write(struct.pack(">I",len(frames)))',
    '        for fr in frames:',
    '            f.write(struct.pack(">I",len(fr)))',
    '            f.write(fr)',
    '    print(f"Extracted {len(frames)} frames", file=sys.stderr)',
    'finally:',
      '    try: os.unlink(tmp.name)',
      '    except: pass',
    ].join("\n"));

    execSync(`python "${extractor}" "${mp3}" "${outBin}"`, { timeout: 60000 });
    const raw = readFileSync(outBin);
    if (raw.length < 4) return [];
    const numFrames = raw.readUInt32BE(0);
    const frames = [];
    let off = 4;
    for (let i = 0; i < numFrames; i++) {
      if (off + 4 > raw.length) break;
      const len = raw.readUInt32BE(off);
      off += 4;
      if (off + len > raw.length) break;
      frames.push(raw.subarray(off, off + len));
      off += len;
    }
    return frames;
  } finally {
    try { execSync(`del /f /q "${d}" 2>nul`, { shell: "cmd.exe" }); } catch {}
  }
}

async function main() {
  console.log("=== Generating test audio ===");
  const frames = await generateRawOpus();
  console.log(`Frames: ${frames.length}, first frame: ${frames[0].length} bytes`);

  console.log("=== Connecting to server ===");
  const ws = new WebSocket("ws://127.0.0.1:19989", {
    headers: { "device-id": "test-full", "protocol-version": "1" },
  });

  ws.on("open", () => {
    console.log("=== CONNECTED ===");
    ws.send(JSON.stringify({
      type: "hello", version: 1,
      audio_params: { format: "opus", sample_rate: 16000, channels: 1, frame_duration: 60 },
    }));
  });

  ws.on("message", (raw, isBinary) => {
    if (isBinary) {
      console.log("← BINARY:", raw.length, "bytes");
      return;
    }
    const str = raw.toString();
    console.log("←", str.slice(0, 300));

    try {
      const m = JSON.parse(str);
      if (m.type === "hello") {
        console.log("=== HELLO OK ===");
        ws.send(JSON.stringify({ type: "listen", state: "start", mode: "auto", session_id: m.session_id }));
        // Send audio frames with real delay
        let i = 0;
        const sendFrames = () => {
          if (i >= frames.length) {
            ws.send(JSON.stringify({ type: "listen", state: "stop", session_id: m.session_id }));
            console.log("=== Sent all frames + stop ===");
            return;
          }
          ws.send(frames[i++]);
          const delay = i < frames.length ? 60 : 0; // 60ms per frame (real-time)
          setTimeout(sendFrames, delay);
        };
        sendFrames();
      }
      if (m.type === "tts" && m.state === "stop") {
        console.log("=== FULL PIPELINE DONE ===");
        setTimeout(() => process.exit(0), 1000);
      }
    } catch {}
  });

  ws.on("error", (e) => console.log("ERR:", e.message));

  setTimeout(() => {
    console.log("=== TIMEOUT ===");
    process.exit(1);
  }, 120000);
}

main();
