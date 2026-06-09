using System;
using System.Net.WebSockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

class TestXiaozhiWS {
  static async Task Main() {
    using var ws = new ClientWebSocket();
    ws.Options.SetRequestHeader("device-id", "test-device-001");
    ws.Options.SetRequestHeader("protocol-version", "1");

    var cts = new CancellationTokenSource(5000);
    await ws.ConnectAsync(new Uri("ws://127.0.0.1:19989"), cts.Token);
    Console.WriteLine("Connected: " + ws.State);

    var buf = new byte[8192];
    var r = await ws.ReceiveAsync(buf, cts.Token);
    Console.WriteLine("Alert: " + Encoding.UTF8.GetString(buf, 0, r.Count));

    // Send hello handshake
    var hello = "{\"type\":\"hello\",\"version\":1,\"audio_params\":{\"format\":\"opus\",\"sample_rate\":16000,\"channels\":1,\"frame_duration\":60}}";
    await ws.SendAsync(Encoding.UTF8.GetBytes(hello), WebSocketMessageType.Text, true, cts.Token);
    r = await ws.ReceiveAsync(buf, cts.Token);
    Console.WriteLine("HelloResp: " + Encoding.UTF8.GetString(buf, 0, r.Count));

    // Send listen start
    var listen = "{\"type\":\"listen\",\"state\":\"start\",\"mode\":\"auto\",\"session_id\":\"test\"}";
    await ws.SendAsync(Encoding.UTF8.GetBytes(listen), WebSocketMessageType.Text, true, cts.Token);
    Console.WriteLine("Sent listen start");

    // Send some dummy audio (a few small Opus frames)
    for (int i = 0; i < 5; i++) {
      var frame = new byte[200];
      new Random().NextBytes(frame);
      await ws.SendAsync(frame, WebSocketMessageType.Binary, true, cts.Token);
    }
    Console.WriteLine("Sent 5 audio frames");

    // Send listen stop
    var listenStop = "{\"type\":\"listen\",\"state\":\"stop\",\"session_id\":\"test\"}";
    await ws.SendAsync(Encoding.UTF8.GetBytes(listenStop), WebSocketMessageType.Text, true, cts.Token);
    Console.WriteLine("Sent listen stop");

    // Wait for responses (ASR will fail due to dummy audio, but protocol should work)
    await Task.Delay(2000);
    Console.WriteLine("Done");
  }
}
