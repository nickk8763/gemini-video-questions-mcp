import type { McpServer } from "@modelcontextprotocol/server";
import { GoogleGenAI } from "@google/genai";
import { z } from "zod";
import { analyzeMedia, toUserMessage, type GeminiClient } from "./analyze";
import { getGeminiModel, getLimits } from "./config";
import { downloadMedia } from "./media";
import { ConcurrencyGate, SlidingWindowLimiter } from "./rate-limit";

export const TOOL_NAME = "analyze_video";

export const analyzeVideoInput = z.object({
  video_url: z
    .string()
    .url()
    .max(2048)
    .describe("Link HTTPS direto para o arquivo de vídeo ou áudio (MP4, MOV, WebM, MP3, WAV, AAC, OGG, FLAC)."),
  roteiro: z.string().max(20000).optional().describe("Roteiro, texto de referência ou instruções para orientar as perguntas."),
  objetivo: z.string().max(4000).optional().describe("O que as perguntas devem avaliar ou observar na gravação."),
  num_perguntas: z.number().int().min(1).max(30).default(10).describe("Quantidade de perguntas (1 a 30).")
});

// Estado por instância (ver LIMITAÇÃO em rate-limit.ts).
const limits = getLimits();
const hourly = new SlidingWindowLimiter(limits.analysesPerHour, 60 * 60 * 1000);
const gate = new ConcurrencyGate(limits.maxConcurrentAnalyses);

export interface ToolDeps {
  /** Cria o cliente Gemini no momento da chamada (a chave nunca é lida na importação). */
  getClient?: () => GeminiClient | null;
}

function defaultClient(): GeminiClient | null {
  const apiKey = process.env.GEMINI_API_KEY;
  return apiKey ? new GoogleGenAI({ apiKey }) : null;
}

const fail = (text: string) => ({ isError: true as const, content: [{ type: "text" as const, text }] });

export function registerAnalyzeVideo(server: McpServer, deps: ToolDeps = {}) {
  const getClient = deps.getClient ?? defaultClient;

  server.registerTool(
    TOOL_NAME,
    {
      title: "Analisar vídeo e gerar perguntas",
      description:
        "Baixa um vídeo/áudio de um link HTTPS, envia ao Gemini e retorna perguntas fundamentadas no conteúdo. Aceita um roteiro ou instruções para orientar as perguntas.",
      inputSchema: analyzeVideoInput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
    },
    async (args) => {
      const ai = getClient();
      if (!ai) return fail("Configuração ausente no servidor: GEMINI_API_KEY.");

      const quota = hourly.take("global");
      if (!quota.allowed) {
        return fail(`Limite de análises por hora atingido. Tente novamente em ${Math.ceil(quota.retryAfterSec / 60)} min.`);
      }
      const release = gate.tryAcquire();
      if (!release) return fail("Há análises demais em andamento. Tente novamente em instantes.");

      try {
        const text = await analyzeMedia(
          {
            videoUrl: args.video_url,
            roteiro: args.roteiro,
            objetivo: args.objetivo,
            numPerguntas: args.num_perguntas
          },
          {
            ai,
            model: getGeminiModel(),
            download: (url, signal) =>
              downloadMedia(url, {
                maxBytes: limits.maxMediaBytes,
                maxRedirects: limits.maxRedirects,
                signal: AbortSignal.any([signal, AbortSignal.timeout(limits.downloadTimeoutMs)])
              }),
            processingTimeoutMs: limits.geminiProcessingTimeoutMs,
            totalBudgetMs: limits.totalBudgetMs
          }
        );
        return { content: [{ type: "text" as const, text }] };
      } catch (error) {
        // Log apenas do tipo/status — nunca da mensagem bruta, que pode conter URLs ou segredos.
        console.error("analyze_video falhou", {
          name: (error as Error)?.name,
          status: (error as { status?: number })?.status
        });
        return fail(toUserMessage(error));
      } finally {
        release();
      }
    }
  );
}
