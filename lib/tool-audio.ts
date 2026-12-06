import { safeErrorDetail } from "./errors";
import type { McpServer } from "@modelcontextprotocol/server";
import { GoogleGenAI } from "@google/genai";
import { z } from "zod";
import { toUserMessage } from "./analyze";
import { audioCache } from "./audio-store";
import { linkCacheKey, sealAudioLink } from "./audio-link";
import { audioGate, audioHourly } from "./audio-quota";
import { getPublicOrigin } from "./request-context";
import { getAudioLimits, getTtsModel } from "./config";
import { synthesizeSpeech, VOICES, type TtsClient } from "./tts";

export const AUDIO_TOOL_NAME = "generate_audio";

const limits = getAudioLimits();

export const generateAudioInput = z.object({
  text: z
    .string()
    .max(limits.maxChars)
    .refine((v) => v.trim().length > 0, "O texto não pode ficar vazio.")
    .describe(
      `Texto que será narrado, palavra por palavra (máx. ${limits.maxChars} caracteres). Instruções de interpretação NÃO vão aqui: use "style". Para pausas use <short pause> e <long pause>; para ênfase, escreva a palavra em MAIÚSCULAS e use pontuação.`
    ),
  style: z
    .string()
    .max(500)
    .optional()
    .describe('Como interpretar a voz, ex.: "narração cinematográfica, grave e pausada", "voz acolhedora e institucional", "tom documental, sóbrio", "emocionada, quase sussurrando".'),
  voice: z.enum(VOICES).default("Kore").describe("Voz pré-definida do Gemini TTS."),
  language: z
    .string()
    .regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/)
    .max(20)
    .optional()
    .describe('Idioma/sotaque desejado, ex.: "pt-BR". O Gemini também detecta o idioma pelo texto.'),
  audio_format: z.enum(["wav"]).default("wav").describe("Formato de saída. Por enquanto apenas WAV (PCM 16-bit, 24 kHz, mono)."),
  speed: z
    .number()
    .min(0.5)
    .max(2)
    .optional()
    .describe("Velocidade relativa (1 = normal). Não existe parâmetro numérico no modelo: é convertida em instrução de ritmo (mais lenta/rápida), então é aproximada.")
});


export interface AudioToolDeps {
  getClient?: () => TtsClient | null;
  now?: () => number;
}

function defaultClient(): TtsClient | null {
  const apiKey = process.env.GEMINI_API_KEY;
  return apiKey ? new GoogleGenAI({ apiKey }) : null;
}

const fail = (text: string) => ({ isError: true as const, content: [{ type: "text" as const, text }] });

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return m > 0 ? `${m}min ${s}s` : `${s}s`;
}

export function registerGenerateAudio(server: McpServer, deps: AudioToolDeps = {}) {
  const getClient = deps.getClient ?? defaultClient;
  const now = deps.now ?? Date.now;

  server.registerTool(
    AUDIO_TOOL_NAME,
    {
      title: "Gerar narração em áudio (Gemini TTS)",
      description:
        "Converte texto em narração por IA (Gemini TTS) e devolve um LINK temporário (criptografado, com validade) para baixar/ouvir o arquivo WAV; nada fica guardado em disco. Aceita estilo de interpretação (cinematográfica, acolhedora, documental, emocional), voz, idioma (inclui português do Brasil), pausas e ênfases. O link expira; entregue-o ao usuário e avise a validade.",
      inputSchema: generateAudioInput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
    },
    async (args) => {
      const ai = getClient();
      if (!ai) return fail("Configuração ausente no servidor: GEMINI_API_KEY.");
      const origin = getPublicOrigin();
      if (!origin) return fail("Não foi possível determinar a URL pública do servidor. Defina AUDIO_PUBLIC_BASE_URL (ex.: https://seu-app.vercel.app).");

      const expiresAt = new Date(now() + limits.linkTtlMinutes * 60 * 1000);
      let token: string;
      try {
        token = sealAudioLink({ t: args.text, v: args.voice, s: args.style, l: args.language, sp: args.speed, exp: expiresAt.getTime() });
      } catch (e) {
        if ((e as Error).message === "TOKEN_TOO_LONG") return fail("Texto longo demais para gerar o link. Divida a narração em partes menores.");
        throw e;
      }

      const quota = audioHourly.take("global");
      if (!quota.allowed) {
        return fail(`Limite de áudios por hora atingido. Tente novamente em ${Math.ceil(quota.retryAfterSec / 60)} min.`);
      }
      const release = audioGate.tryAcquire();
      if (!release) return fail("Há gerações de áudio demais em andamento. Tente novamente em instantes.");

      try {
        const model = getTtsModel();
        const result = await synthesizeSpeech(
          { text: args.text, voice: args.voice, style: args.style, speed: args.speed, language: args.language },
          { ai, model, signal: AbortSignal.timeout(limits.generationTimeoutMs), maxBytes: limits.maxAudioBytes }
        );
        audioCache.set(linkCacheKey(token), result.wav, expiresAt.getTime());
        const url = `${origin}/api/audio?t=${token}`;

        const mb = (result.wav.length / 1024 / 1024).toFixed(2);
        const text = [
          `Áudio gerado com sucesso (WAV, ${formatDuration(result.info.durationSec)}, ${mb} MB, voz ${args.voice}).`,
          `Link para ouvir/baixar: ${url}`,
          `O link expira em ${limits.linkTtlMinutes} minutos (${expiresAt.toISOString()}) e nenhum arquivo é guardado em disco. Abra no navegador e use "Baixar" para salvar o WAV.`
        ].join("\n");
        return {
          content: [
            { type: "text" as const, text }
          ]
        };
      } catch (error) {
        console.error("generate_audio falhou", {
          name: (error as Error)?.name,
          status: (error as { status?: number })?.status,
          detail: safeErrorDetail(error)
        });
        return fail(toUserMessage(error));
      } finally {
        release();
      }
    }
  );
}
