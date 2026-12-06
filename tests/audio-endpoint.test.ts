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
async function loadAudioRoute() {
  return import("@/app/api/audio/route");
}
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

describe("generate_audio de ponta a ponta (Gemini simulado)", () => {
  it("gera o WAV, devolve link cifrado (sem base64, sem resource_link) e o link serve o WAV exato", async () => {
    const route = await loadRoute();
    const msg = await callAudio(route, { text: "Era uma vez... <long pause> UM reino.", style: "narração cinematográfica", voice: "Charon", language: "pt-BR", speed: 0.9 });
    expect(msg.result.isError).not.toBe(true);
    expect(msg.result.content).toHaveLength(1);
    const text: string = msg.result.content[0].text;
    expect(text).toContain("expira em 60 minutos");
    expect(text).toContain("3s");
    expect(JSON.stringify(msg)).not.toContain(WAV.toString("base64").slice(0, 40));
    expect(text).not.toContain("Era uma vez"); // o texto não aparece no link
    const link = /https:\/\/mcp\.exemplo\.com\/api\/audio\?t=[\w.-]+/.exec(text)?.[0];
    expect(link).toBeTruthy();
    const req = (gemini.generateContent.mock.calls as unknown as Record<string, any>[][])[0][0]; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(req.model).toBe("gemini-3.8-flash-tts");
    expect(req.config.speechConfig.voiceConfig.voice).toBe("Charon");

    const audio = await loadAudioRoute();
    const res = await audio.GET(new Request(link!));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("audio/wav");
    expect(res.headers.get("content-length")).toBe(String(WAV.length));
    expect(res.headers.get("content-disposition")).toContain("attachment");
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(Buffer.from(await res.arrayBuffer()).equals(WAV)).toBe(true);
    expect(gemini.generateContent).toHaveBeenCalledTimes(1); // veio do cache
  });

  it("cache perdido => regenera a partir do link (uma chamada extra) e serve o WAV", async () => {
    const route = await loadRoute();
    const msg = await callAudio(route, { text: "Olá", voice: "Kore" });
    const link = /https:\/\/\S+\/api\/audio\?t=[\w.-]+/.exec(msg.result.content[0].text)![0];
    vi.resetModules(); // simula outra instância / reciclagem
    const audio = await loadAudioRoute();
    const res = await audio.GET(new Request(link));
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(WAV)).toBe(true);
    expect(gemini.generateContent).toHaveBeenCalledTimes(2);
    await audio.GET(new Request(link)); // agora em cache
    expect(gemini.generateContent).toHaveBeenCalledTimes(2);
  });

  it("link inválido/adulterado/expirado => 404 sem chamar o Gemini; sem cabeçalho de auth necessário", async () => {
    const audio = await loadAudioRoute();
    for (const t of ["", "lixo", "1.AAAA"]) {
      expect((await audio.GET(new Request(`https://mcp.exemplo.com/api/audio?t=${t}`))).status).toBe(404);
    }
    const route = await loadRoute();
    const msg = await callAudio(route, { text: "Olá" });
    const link = /https:\/\/\S+\/api\/audio\?t=[\w.-]+/.exec(msg.result.content[0].text)![0];
    expect((await audio.GET(new Request(link.slice(0, -3) + "AAA"))).status).toBe(404);
    vi.stubEnv("MCP_ACCESS_TOKEN", "z".repeat(48)); // girar o token invalida os links
    expect((await audio.GET(new Request(link))).status).toBe(404);
    vi.useFakeTimers();
    vi.stubEnv("MCP_ACCESS_TOKEN", TOKEN);
    vi.setSystemTime(Date.now() + 61 * 60 * 1000);
    expect((await audio.GET(new Request(link))).status).toBe(404);
    vi.useRealTimers();
    expect(gemini.generateContent).toHaveBeenCalledTimes(1);
  });

  it("bloqueia o IP após tentativas inválidas repetidas (429)", async () => {
    const audio = await loadAudioRoute();
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await audio.GET(new Request("https://mcp.exemplo.com/api/audio?t=x", { headers: { "x-forwarded-for": "9.9.9.9" } }))).status;
    expect(last).toBe(429);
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

  it("erro claro sem GEMINI_API_KEY", async () => {
    vi.stubEnv("GEMINI_API_KEY", "");
    expect((await callAudio(await loadRoute(), { text: "oi" })).result.content[0].text).toContain("GEMINI_API_KEY");
  });

  it("traduz falhas do Gemini sem vazar segredo e não gera link", async () => {
    gemini.generateContent.mockRejectedValue(Object.assign(new Error("key=chave-falsa-apenas-teste https://generativelanguage..."), { status: 429 }));
    const msg = await callAudio(await loadRoute(), { text: "oi" });
    expect(msg.result.isError).toBe(true);
    expect(msg.result.content[0].text).toMatch(/cota/i);
    expect(JSON.stringify(msg)).not.toContain("chave-falsa");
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
