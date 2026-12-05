import { describe, expect, it } from "vitest";
import { isWav, parseWav, pcmToWav, toWav } from "@/lib/wav";
import { UserFacingError } from "@/lib/errors";

const pcm = (seconds: number, rate = 24000) => Buffer.alloc(seconds * rate * 2, 1);

describe("pcmToWav / parseWav", () => {
  it("gera cabeçalho RIFF/WAVE PCM 16-bit mono 24 kHz correto", () => {
    const wav = pcmToWav(pcm(2));
    expect(isWav(wav)).toBe(true);
    expect(wav.length).toBe(44 + 2 * 24000 * 2);
    expect(wav.readUInt32LE(4)).toBe(wav.length - 8);
    const info = parseWav(wav);
    expect(info).toMatchObject({ sampleRate: 24000, channels: 1, bitsPerSample: 16, dataBytes: 96000 });
    expect(info.durationSec).toBeCloseTo(2, 5);
  });
  it("respeita taxa e canais personalizados", () => {
    const info = parseWav(pcmToWav(pcm(1, 16000), 16000, 2));
    expect(info.sampleRate).toBe(16000);
    expect(info.channels).toBe(2);
    expect(info.durationSec).toBeCloseTo(0.5, 5);
  });
  it("tolera tamanho de dados 0/0xFFFFFFFF (cabeçalho de streaming) usando o que existe no buffer", () => {
    for (const declared of [0, 0xffffffff]) {
      const wav = pcmToWav(pcm(1));
      wav.writeUInt32LE(declared, 40);
      expect(parseWav(wav).dataBytes).toBe(48000);
    }
  });
  it("rejeita arquivo sem dados, sem fmt, não-PCM ou que não é WAV", () => {
    expect(() => parseWav(pcmToWav(Buffer.alloc(0)))).toThrow(/vazio/);
    expect(() => parseWav(Buffer.from("isto não é wav"))).toThrow(UserFacingError);
    const notPcm = pcmToWav(pcm(1));
    notPcm.writeUInt16LE(3, 20); // float
    expect(() => parseWav(notPcm)).toThrow(/inválido/);
    const noFmt = pcmToWav(pcm(1));
    noFmt.write("junk", 12, "ascii");
    expect(() => parseWav(noFmt)).toThrow(/inválido/);
  });
});

describe("toWav", () => {
  it("usa WAV completo como está (saída padrão da chamada unária)", () => {
    const wav = pcmToWav(pcm(1));
    const out = toWav(wav, "audio/wav");
    expect(out.wav).toBe(wav);
    expect(out.info.durationSec).toBeCloseTo(1, 5);
  });
  it("detecta WAV pelo conteúdo mesmo com mimeType diferente", () => {
    expect(toWav(pcmToWav(pcm(1)), "application/octet-stream").info.sampleRate).toBe(24000);
  });
  it("converte PCM cru L16 em WAV, lendo a taxa do mimeType", () => {
    const out = toWav(pcm(1, 16000), "audio/L16;codec=pcm;rate=16000");
    expect(isWav(out.wav)).toBe(true);
    expect(out.info.sampleRate).toBe(16000);
    expect(out.info.durationSec).toBeCloseTo(1, 5);
    expect(toWav(pcm(1), "audio/pcm").info.sampleRate).toBe(24000);
  });
  it("rejeita PCM vazio/truncado e formatos inesperados", () => {
    expect(() => toWav(Buffer.alloc(0), "audio/L16;rate=24000")).toThrow(UserFacingError);
    expect(() => toWav(Buffer.alloc(3), "audio/L16;rate=24000")).toThrow(UserFacingError);
    expect(() => toWav(Buffer.from("ID3....."), "audio/mpeg")).toThrow(/inesperado/);
  });
});
