import { afterEach, describe, expect, it, vi } from "vitest";
import { buildStyle, createTtsClient, synthesizeSpeech, VOICES, type TtsClient } from "@/lib/tts";
import { pcmToWav } from "@/lib/wav";

const WAV = pcmToWav(Buffer.alloc(24000 * 2 * 2, 1)); // 2 s
const b64 = (b: Buffer) => b.toString("base64");
const reply = (parts: unknown[], extra: object = {}) => ({ candidates: [{ content: { parts } }], ...extra });

function fakeAi(response: unknown) {
  const generateContent = vi.fn(async () => response);
  return { ai: { models: { generateContent } } as unknown as TtsClient, generateContent };
}
const opts = (ai: TtsClient) => ({ ai, model: "gemini-3.8-flash-tts", signal: new AbortController().signal, maxBytes: 5_000_000 });
const firstCall = (g: { mock: { calls: unknown[][] } }) => g.mock.calls[0][0] as {
  model: string;
  contents: { parts: { text: string; speechMetadata?: { style: string } }[] }[];
  config: { responseModalities: string[]; speechConfig: { voiceConfig: { voice: string } } };
};

describe("VOICES", () => {
  it("tem 30 vozes únicas", () => expect(new Set(VOICES).size).toBe(30));
});

describe("buildStyle", () => {
  it("combina estilo, idioma e ritmo", () => {
    expect(buildStyle({ style: "  voz acolhedora ", language: "pt-BR", speed: 0.8 })).toBe(
      "voz acolhedora Speak in Brazilian Portuguese. Speak slowly."
    );
  });
  it("converte velocidade em instrução de ritmo e ignora ~1.0", () => {
    expect(buildStyle({ speed: 0.6 })).toContain("very slowly");
    expect(buildStyle({ speed: 1.25 })).toContain("rapidly");
    expect(buildStyle({ speed: 1.8 })).toContain("very rapidly");
    expect(buildStyle({ speed: 1.05 })).toBeUndefined();
    expect(buildStyle({})).toBeUndefined();
  });
  it("usa o código do idioma quando não há nome conhecido", () => {
    expect(buildStyle({ language: "sv-SE" })).toBe("Speak in sv-SE.");
  });
});

describe("synthesizeSpeech (cliente simulado)", () => {
  it("envia texto LITERAL, estilo em speechMetadata, voz e modalidade AUDIO", async () => {
    const { ai, generateContent } = fakeAi(reply([{ inlineData: { mimeType: "audio/wav", data: b64(WAV) } }]));
    const out = await synthesizeSpeech(
      { text: "Era uma vez <short pause> um REI.", voice: "Charon", style: "narração cinematográfica", speed: 0.8, language: "pt-BR" },
      opts(ai)
    );
    const req = firstCall(generateContent);
    expect(req.model).toBe("gemini-3.8-flash-tts");
    expect(req.contents[0].parts[0].text).toBe("Era uma vez <short pause> um REI."); // sem instruções misturadas
    expect(req.contents[0].parts[0].speechMetadata?.style).toContain("narração cinematográfica");
    expect(req.contents[0].parts[0].speechMetadata?.style).toContain("Speak slowly.");
    expect(req.config.responseModalities).toEqual(["AUDIO"]);
    expect(req.config.speechConfig.voiceConfig.voice).toBe("Charon");
    expect(out.info.durationSec).toBeCloseTo(2, 5);
    expect(out.model).toBe("gemini-3.8-flash-tts");
  });

  it("não envia speechMetadata quando não há estilo", async () => {
    const { ai, generateContent } = fakeAi(reply([{ inlineData: { mimeType: "audio/wav", data: b64(WAV) } }]));
    await synthesizeSpeech({ text: "Olá", voice: "Kore" }, opts(ai));
    expect(firstCall(generateContent).contents[0].parts[0]).not.toHaveProperty("speechMetadata");
  });

  it("converte PCM cru (L16) em WAV", async () => {
    const pcm = Buffer.alloc(24000 * 2, 1);
    const { ai } = fakeAi(reply([{ inlineData: { mimeType: "audio/L16;codec=pcm;rate=24000", data: b64(pcm) } }]));
    const out = await synthesizeSpeech({ text: "Oi", voice: "Kore" }, opts(ai));
    expect(out.wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(out.info.durationSec).toBeCloseTo(1, 5);
  });

  it("falha com mensagens claras: sem áudio, bloqueio, áudio grande demais", async () => {
    await expect(synthesizeSpeech({ text: "x", voice: "Kore" }, opts(fakeAi(reply([{ text: "só texto" }])).ai))).rejects.toThrow(/não retornou áudio/);
    await expect(
      synthesizeSpeech({ text: "x", voice: "Kore" }, opts(fakeAi({ candidates: [], promptFeedback: { blockReason: "SAFETY" } }).ai))
    ).rejects.toThrow(/bloqueou/);
    const big = fakeAi(reply([{ inlineData: { mimeType: "audio/wav", data: b64(WAV) } }])).ai;
    await expect(synthesizeSpeech({ text: "x", voice: "Kore" }, { ...opts(big), maxBytes: 1000 })).rejects.toThrow(/excede/);
  });
});

describe("formato real da requisição HTTP do SDK @google/genai", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("serializa speechMetadata.style, voice e responseModalities no corpo enviado à API", async () => {
    let captured: { url: string; body: Record<string, unknown> } | undefined;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      captured = { url: String(input), body: JSON.parse(String(init?.body)) };
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/wav", data: b64(WAV) } }] } }] }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });
    const ai = createTtsClient("chave-falsa-apenas-teste");
    const out = await synthesizeSpeech(
      { text: "Boa noite.", voice: "Kore", style: "voz acolhedora e institucional" },
      { ai, model: "gemini-3.8-flash-tts", signal: new AbortController().signal, maxBytes: 5_000_000 }
    );
    expect(out.info.sampleRate).toBe(24000);
    expect(captured!.url).toContain("/v1beta/models/gemini-3.8-flash-tts:generateContent"); // v1 não aceita speechConfig (400 real)
    expect(captured!.body).toMatchObject({ generationConfig: { speechConfig: { voiceConfig: { voice: "Kore" } } } });
    const json = JSON.stringify(captured!.body);
    expect(captured!.body).toMatchObject({ generationConfig: { responseModalities: ["AUDIO"] } });
    expect(json).toContain("speechMetadata");
    expect(json).toContain("voz acolhedora e institucional");
    expect(json).toContain('"voice":"Kore"');
    expect(json).toContain("Boa noite.");
  });
});
