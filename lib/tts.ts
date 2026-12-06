import { GoogleGenAI } from "@google/genai";
import { UserFacingError } from "./errors";
import { toWav, type WavInfo } from "./wav";

export type TtsClient = Pick<GoogleGenAI, "models">;

/** Vozes pré-definidas do Gemini TTS (30). */
export const VOICES = [
  "Zephyr", "Puck", "Charon", "Kore", "Fenrir", "Leda", "Orus", "Aoede", "Callirrhoe", "Autonoe",
  "Enceladus", "Iapetus", "Umbriel", "Algieba", "Despina", "Erinome", "Algenib", "Rasalgethi", "Laomedeia", "Achernar",
  "Alnilam", "Schedar", "Gacrux", "Pulcherrima", "Achird", "Zubenelgenubi", "Vindemiatrix", "Sadachbia", "Sadaltager", "Sulafat"
] as const;
export type Voice = (typeof VOICES)[number];

const LANGUAGE_NAMES: Record<string, string> = {
  "pt-br": "Brazilian Portuguese",
  "pt-pt": "European Portuguese",
  pt: "Portuguese",
  "en-us": "American English",
  "en-gb": "British English",
  en: "English",
  es: "Spanish",
  "es-es": "Castilian Spanish",
  fr: "French",
  it: "Italian",
  de: "German"
};

/**
 * Monta o campo `style` (speech_metadata.style).
 * A doc do Gemini 3.8 TTS trata `text` como transcrição LITERAL: instruções de estilo
 * dentro do texto seriam lidas em voz alta, por isso vão separadas, em `style`.
 * Não há parâmetro numérico de velocidade: `speed` é convertido em instrução de ritmo.
 */
export function buildStyle(opts: { style?: string; speed?: number; language?: string }): string | undefined {
  const parts: string[] = [];
  if (opts.style?.trim()) parts.push(opts.style.trim());
  if (opts.language) {
    const name = LANGUAGE_NAMES[opts.language.toLowerCase()] ?? opts.language;
    parts.push(`Speak in ${name}.`);
  }
  if (opts.speed !== undefined && Math.abs(opts.speed - 1) >= 0.1) {
    const s = opts.speed;
    const pace =
      s <= 0.7 ? "very slowly" : s < 0.9 ? "slowly" : s >= 1.5 ? "very rapidly" : "rapidly";
    parts.push(`Speak ${pace}.`);
  }
  return parts.length ? parts.join(" ") : undefined;
}

export interface SynthesizeInput {
  text: string;
  voice: Voice;
  style?: string;
  speed?: number;
  language?: string;
}

export interface SynthesizeResult {
  wav: Buffer;
  info: WavInfo;
  model: string;
}

export async function synthesizeSpeech(
  input: SynthesizeInput,
  deps: { ai: TtsClient; model: string; signal: AbortSignal; maxBytes: number }
): Promise<SynthesizeResult> {
  const style = buildStyle(input);
  const response = await deps.ai.models.generateContent({
    model: deps.model,
    contents: [
      {
        role: "user",
        parts: [{ text: input.text, ...(style ? { speechMetadata: { style } } : {}) }]
      }
    ],
    config: {
      abortSignal: deps.signal,
      responseModalities: ["AUDIO"],
      speechConfig: { voiceConfig: { voice: input.voice } }
    }
  });

  const parts = response.candidates?.[0]?.content?.parts ?? [];
  const audio = parts.find((p) => p.inlineData?.data);
  if (!audio?.inlineData?.data) {
    const blocked = response.promptFeedback?.blockReason;
    throw new UserFacingError(
      blocked ? "O Gemini bloqueou o texto por política de segurança." : "O Gemini não retornou áudio."
    );
  }
  const data = Buffer.from(audio.inlineData.data, "base64");
  if (data.length > deps.maxBytes) {
    throw new UserFacingError("O áudio gerado excede o tamanho máximo permitido. Use um texto menor.");
  }
  const { wav, info } = toWav(data, audio.inlineData.mimeType);
  return { wav, info, model: deps.model };
}

/**
 * O SDK usa a API "v1" por padrão, onde `generationConfig.speechConfig` não existe (a API responde
 * 400 "Unknown name speechConfig"). O TTS precisa de "v1beta", como nos exemplos oficiais.
 */
export function createTtsClient(apiKey: string): TtsClient {
  return new GoogleGenAI({ apiKey, httpOptions: { apiVersion: "v1beta" } });
}
