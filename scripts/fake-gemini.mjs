// Gemini falso (só para o teste e2e local): responde generateContent com 2 s de WAV PCM 16-bit 24 kHz mono.
// Uso: node scripts/fake-gemini.mjs [porta]  — e inicie o app com GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:<porta>
import http from "node:http";
const port = Number(process.argv[2] ?? 3199);
let calls = 0;
function wav() {
  const pcm = Buffer.alloc(24000 * 2 * 2);
  for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(8000 * Math.sin(i / 20)), i * 2);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(24000, 24); h.writeUInt32LE(48000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
http.createServer((req, res) => {
  if (req.url === "/__count") return res.end(String(calls));
  if (req.method === "POST" && /:generateContent/.test(req.url)) {
    calls++;
    req.resume();
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/wav", data: wav().toString("base64") } }] } }] }));
    });
    return;
  }
  res.statusCode = 404; res.end();
}).listen(port, "127.0.0.1", () => console.log("fake gemini on", port));
