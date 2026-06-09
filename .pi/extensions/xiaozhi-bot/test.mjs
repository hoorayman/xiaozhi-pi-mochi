import { WebSocket } from "ws";

const ws = new WebSocket("ws://127.0.0.1:19989", {
  headers: { "device-id": "esp32-test", "protocol-version": "1" },
});

ws.on("open", () => {
  console.log("=== CONNECTED ===");
  ws.send(
    JSON.stringify({
      type: "hello",
      version: 1,
      audio_params: { format: "opus", sample_rate: 16000, channels: 1, frame_duration: 60 },
    })
  );
});

ws.on("message", (raw, isBinary) => {
  if (isBinary) {
    console.log("BIN:", Buffer.isBuffer(raw) ? raw.length + " bytes" : typeof raw);
    return;
  }
  const str = Buffer.isBuffer(raw) ? raw.toString() : String(raw);
  console.log("TEXT:", str.slice(0, 500));

  try {
    const m = JSON.parse(str);
    if (m.type === "hello") {
      console.log("=== HELLO OK, session=" + m.session_id + " ===");
      ws.send(JSON.stringify({ type: "listen", state: "start", mode: "auto", session_id: m.session_id }));
      console.log("SENT: listen start");

      setTimeout(() => {
        for (let i = 0; i < 3; i++) ws.send(Buffer.alloc(400));
        console.log("SENT: 3 audio frames");
        ws.send(JSON.stringify({ type: "listen", state: "stop", session_id: m.session_id }));
        console.log("SENT: listen stop");
      }, 500);
    } else if (m.type === "stt") {
      console.log("=== ASR: " + m.text + " ===");
    } else if (m.type === "llm") {
      console.log("=== LLM: " + m.text + " ===");
    } else if (m.type === "tts") {
      console.log("=== TTS: " + m.state + (m.text ? " " + m.text : "") + " ===");
    }
  } catch {}
});

ws.on("error", (e) => console.log("ERR:", e.message));

setTimeout(() => {
  console.log("=== TEST COMPLETE ===");
  ws.close();
  process.exit(0);
}, 15000);
