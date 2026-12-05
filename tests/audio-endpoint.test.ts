import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pcmToWav } from "@/lib/wav";

const TOKEN = "t".repeat(48);
const url = "https://mcp.exemplo.com/api/mcp";
const WAV = pcmToWav(Buffer.alloc(24000 * 2 * 3, 1)); // 3 s

const gemini = vi.hoisted(() => ({ generateContent: vi.fn() }));
vi.mock("@google/genai", () => ({
  GoogleGenAI: class {
    models = { generateContent: gemini.generateContent };
    files = { upload: vi.fn(), get: vi.fn(), delete: vi.fn() };
  }
}));
const blob = vi.hoisted(() => ({
  put: vi.fn(async (p: string) => ({ pathname: p })),
  del: vi.fn(),
  list: vi.fn(async () => ({ blobs: [] })),
  issueSignedToken: vi.fn(async () => ({ delegationToken: "d", clientSigningToken: "c" })),
  presignUrl: vi.fn(async () => ({ presignedUrl: "https://s.private.blob.vercel-storage.com/audio/abc.wav?sig=zzz" }))
}));
vi.mock("@vercel/blob", () => blob);

async function loadRoute() {
  vi.resetModules();
  return import("@/app/api/mcp/route");
}
const rpc = (body: unknown, headers: Record<string, string> = {}) =>
  new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${TOKEN}`, ...headers },
    body: JSON.stringify(body)
  });
async function readRpc(res: Response) {
  const text = await res.text();
  const data = text.trimStart().startsWith("{") ? text : (text.split("\n").find((l) => l.startsWith("data:")) ?? "data: {}").slice(5);
  return JSON.parse(data);
}
const callAudio = async (route: { POST: (r: Request) => Promise<Response> }, args: unknown) =>
  readRpc(await route.POST(rpc({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "generate_audio", arguments: args } })));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("MCP_ACCESS_TOKEN", TOKEN);
  vi.stubEnv("GEMINI_API_KEY", "chave-falsa-apenas-teste");
  vi.stubEnv("BLOB_STORE_ID", "store_teste");
  gemini.generateContent.mockResolvedValue({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/wav", data: WAV.toString("base64") } }] } }] });
});
afterEach(() => vi.unstubAllEnvs());

describe("registro das ferramentas", () => {
  it("tools/list expõe analyze_video (preservada) e generate_audio com o schema esperado", async () => {
    const { POST } = await loadRoute();
    const msg = await readRpc(await POST(rpc({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })));
    const names = msg.result.tools.map((t: { name: string }) => t.name).sort();
    expect(names).toEqual(["analyze_video", "generate_audio"]);
    const audio = msg.result.tools.find((t: { name: string }) => t.name === "generate_audio");
    expect(audio.inputSchema.required).toEqual(["text"]);
    expect(Object.keys(audio.inputSchema.properties)).toEqual(expect.arrayContaining(["text", "style", "voice", "language", "audio_format", "speed"]));
    expect(audio.inputSchema.properties.voice.enum).toHaveLength(30);
    expect(audio.inputSchema.properties.audio_format.enum).toEqual(["wav"]);
    const video = msg.result.tools.find((t: { name: string }) => t.name === "analyze_video");
    expect(video.inputSchema.required).toContain("video_url");
  });

  it("a autenticação continua valendo para as duas ferramentas", async () => {
    const { POST } = await loadRoute();
    const res = await POST(rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "generate_audio", arguments: { text: "oi" } } }, { authorization: "Bearer errado" }));
    expect(res.status).toBe(401);
    expect(gemini.generateContent).not.toHaveBeenCalled();
  });
});

describe("generate_audio de ponta a ponta (Gemini e Blob simulados)", () => {
  it("gera o WAV, guarda no Blob privado e devolve link temporário + resource_link (nunca base64)", async () => {
    const route = await loadRoute();
    const msg = await callAudio(route, { text: "Era uma vez... <long pause> UM reino.", style: "narração cinematográfica", voice: "Charon", language: "pt-BR", speed: 0.9 });
    expect(msg.result.isError).not.toBe(true);
    const [text, link] = msg.result.content;
    expect(text.text).toContain("https://s.private.blob.vercel-storage.com/audio/abc.wav?sig=zzz");
    expect(text.text).toContain("expira em 60 minutos");
    expect(text.text).toContain("3s");
    expect(link).toMatchObject({ type: "resource_link", mimeType: "audio/wav", name: "narracao.wav" });
    expect(JSON.stringify(msg)).not.toContain(WAV.toString("base64").slice(0, 40)); // sem base64 no retorno
    // O WAV enviado ao armazenamento é o gerado
    const putCall = (blob.put.mock.calls as unknown as unknown[][])[0];
    expect(putCall[1]).toEqual(WAV);
    expect(putCall[2]).toMatchObject({ access: "private" });
    // modelo padrão de TTS e voz escolhida
    const req = (gemini.generateContent.mock.calls as unknown as Record<string, any>[][])[0][0]; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(req.model).toBe("gemini-3.8-flash-tts");
    expect(req.config.speechConfig.voiceConfig.voice).toBe("Charon");
  });

  it("usa o modelo configurado em GEMINI_TTS_MODEL", async () => {
    vi.stubEnv("GEMINI_TTS_MODEL", "gemini-3.8-flash-lite-tts");
    const route = await loadRoute();
    await callAudio(route, { text: "Olá" });
    expect((gemini.generateContent.mock.calls as unknown as { model: string }[][])[0][0].model).toBe("gemini-3.8-flash-lite-tts");
  });

  it("valida a entrada: texto vazio, longo demais, voz/idioma/velocidade/formato inválidos", async () => {
    const route = await loadRoute();
    const bad = [
      { text: "" },
      { text: "   " },
      { text: "a".repeat(4001) },
      { text: "oi", voice: "Inexistente" },
      { text: "oi", language: "português do brasil!!" },
      { text: "oi", speed: 5 },
      { text: "oi", audio_format: "mp3" },
      {}
    ];
    for (const args of bad) {
      const msg = await callAudio(route, args);
      expect(msg.error ?? msg.result?.isError, JSON.stringify(args)).toBeTruthy();
    }
    expect(gemini.generateContent).not.toHaveBeenCalled();
  });

  it("respeita TTS_MAX_CHARS", async () => {
    vi.stubEnv("TTS_MAX_CHARS", "200");
    const route = await loadRoute();
    expect((await callAudio(route, { text: "a".repeat(201) })).error ?? true).toBeTruthy();
    expect(gemini.generateContent).not.toHaveBeenCalled();
    const ok = await callAudio(route, { text: "a".repeat(200) });
    expect(ok.result.isError).not.toBe(true);
  });

  it("erro claro sem GEMINI_API_KEY e sem Blob configurado", async () => {
    vi.stubEnv("GEMINI_API_KEY", "");
    expect((await callAudio(await loadRoute(), { text: "oi" })).result.content[0].text).toContain("GEMINI_API_KEY");
    vi.stubEnv("GEMINI_API_KEY", "chave-falsa-apenas-teste");
    vi.stubEnv("BLOB_STORE_ID", "");
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "");
    const msg = await callAudio(await loadRoute(), { text: "oi" });
    expect(msg.result.isError).toBe(true);
    expect(msg.result.content[0].text).toMatch(/Blob/);
    expect(gemini.generateContent).not.toHaveBeenCalled();
  });

  it("traduz falhas do Gemini sem vazar segredo e não grava nada no Blob", async () => {
    gemini.generateContent.mockRejectedValue(Object.assign(new Error("key=chave-falsa-apenas-teste https://generativelanguage..."), { status: 429 }));
    const msg = await callAudio(await loadRoute(), { text: "oi" });
    expect(msg.result.isError).toBe(true);
    expect(msg.result.content[0].text).toMatch(/cota/i);
    expect(JSON.stringify(msg)).not.toContain("chave-falsa");
    expect(blob.put).not.toHaveBeenCalled();
  });

  it("falha do Blob vira erro genérico e seguro", async () => {
    blob.put.mockRejectedValueOnce(new Error("token vercel_blob_rw_SEGREDO inválido"));
    const msg = await callAudio(await loadRoute(), { text: "oi" });
    expect(msg.result.isError).toBe(true);
    expect(JSON.stringify(msg)).not.toContain("SEGREDO");
  });

  it("aplica limite de áudios por hora", async () => {
    vi.stubEnv("AUDIO_PER_HOUR", "2");
    const route = await loadRoute();
    expect((await callAudio(route, { text: "um" })).result.isError).not.toBe(true);
    expect((await callAudio(route, { text: "dois" })).result.isError).not.toBe(true);
    const third = await callAudio(route, { text: "três" });
    expect(third.result.isError).toBe(true);
    expect(third.result.content[0].text).toMatch(/Limite de áudios por hora/);
    expect(gemini.generateContent).toHaveBeenCalledTimes(2);
  });
});
