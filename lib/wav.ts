import { UserFacingError } from "./errors";

export interface WavInfo {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  dataBytes: number;
  durationSec: number;
}

/** Envolve PCM 16-bit little-endian em um contêiner WAV (RIFF) válido. */
export function pcmToWav(pcm: Buffer, sampleRate = 24000, channels = 1, bitsPerSample = 16): Buffer {
  const blockAlign = (channels * bitsPerSample) / 8;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16); // tamanho do bloco fmt
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * blockAlign, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

export function isWav(buf: Buffer): boolean {
  return buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WAVE";
}

/** Lê e valida o cabeçalho WAV (PCM inteiro). Lança erro se estiver corrompido ou vazio. */
export function parseWav(buf: Buffer): WavInfo {
  if (!isWav(buf)) throw new UserFacingError("O áudio gerado não está em formato WAV válido.");
  let offset = 12;
  let fmt: { sampleRate: number; channels: number; bitsPerSample: number; format: number } | null = null;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === "fmt " && body + 16 <= buf.length) {
      fmt = {
        format: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bitsPerSample: buf.readUInt16LE(body + 14)
      };
    } else if (id === "data") {
      if (!fmt || fmt.format !== 1 || !fmt.sampleRate || !fmt.channels || !fmt.bitsPerSample) {
        throw new UserFacingError("O áudio gerado tem cabeçalho WAV inválido.");
      }
      // Cabeçalhos de streaming podem declarar 0 ou 0xFFFFFFFF: usa o que realmente existe no buffer.
      const available = buf.length - body;
      const dataBytes = size === 0 || size > available ? available : size;
      if (dataBytes <= 0) throw new UserFacingError("O Gemini retornou um áudio vazio.");
      const bytesPerSec = (fmt.sampleRate * fmt.channels * fmt.bitsPerSample) / 8;
      return {
        sampleRate: fmt.sampleRate,
        channels: fmt.channels,
        bitsPerSample: fmt.bitsPerSample,
        dataBytes,
        durationSec: dataBytes / bytesPerSec
      };
    }
    offset = body + size + (size % 2);
  }
  throw new UserFacingError("O áudio gerado tem cabeçalho WAV inválido.");
}

/**
 * Normaliza a saída do Gemini TTS para um arquivo WAV completo.
 * - `audio/wav` (padrão da chamada unária): validado e usado como está.
 * - PCM cru (`audio/L16;rate=24000`, `audio/pcm`): recebe cabeçalho WAV (16-bit little-endian, conforme a doc).
 */
export function toWav(data: Buffer, mimeType: string | undefined): { wav: Buffer; info: WavInfo } {
  const mime = (mimeType ?? "").toLowerCase();
  if (isWav(data)) return { wav: data, info: parseWav(data) };
  if (/^audio\/(l16|pcm|x-raw|raw)/.test(mime) || mime === "") {
    if (data.length === 0 || data.length % 2 !== 0) throw new UserFacingError("O Gemini retornou um áudio vazio ou truncado.");
    const rate = Number(/rate=(\d{4,6})/.exec(mime)?.[1] ?? 24000);
    const channels = Number(/channels=(\d)/.exec(mime)?.[1] ?? 1);
    const wav = pcmToWav(data, rate, channels, 16);
    return { wav, info: parseWav(wav) };
  }
  throw new UserFacingError(`Formato de áudio inesperado retornado pelo Gemini (${mime.slice(0, 40)}).`);
}
