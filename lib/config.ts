/**
 * Configuração lida do ambiente (Vercel > Settings > Environment Variables).
 * Nenhum valor secreto tem default e nenhum é registrado em log.
 */

export const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";
export const DEFAULT_TTS_MODEL = "gemini-3.8-flash-tts";
export const MIN_TOKEN_LENGTH = 32;

function intFromEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function getGeminiModel(): string {
  const raw = (process.env.GEMINI_MODEL ?? "").trim();
  if (!raw) return DEFAULT_GEMINI_MODEL;
  // Evita injeção de caracteres no caminho da URL do SDK (ex.: "../" ou "?").
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(raw)) return DEFAULT_GEMINI_MODEL;
  return raw;
}

/** Modelo de TTS (padrão: gemini-3.8-flash-tts; alternativa mais barata: gemini-3.8-flash-lite-tts). */
export function getTtsModel(): string {
  const raw = (process.env.GEMINI_TTS_MODEL ?? "").trim();
  if (!raw) return DEFAULT_TTS_MODEL;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(raw)) return DEFAULT_TTS_MODEL;
  return raw;
}

export function getAudioLimits() {
  return {
    maxChars: intFromEnv("TTS_MAX_CHARS", 4000, 200, 8000),
    audioPerHour: intFromEnv("AUDIO_PER_HOUR", 30, 1, 1000),
    maxConcurrent: intFromEnv("MAX_CONCURRENT_AUDIO", 2, 1, 10),
    linkTtlMinutes: intFromEnv("AUDIO_LINK_TTL_MIN", 60, 5, 720),
    maxAudioBytes: 40 * 1024 * 1024,
    generationTimeoutMs: 200_000,
    storageTimeoutMs: 40_000
  } as const;
}

export function getLimits() {
  return {
    maxMediaBytes: intFromEnv("MAX_MEDIA_MB", 100, 1, 200) * 1024 * 1024,
    analysesPerHour: intFromEnv("ANALYSES_PER_HOUR", 20, 1, 1000),
    maxConcurrentAnalyses: intFromEnv("MAX_CONCURRENT_ANALYSES", 2, 1, 10),
    failedAuthPerMinute: intFromEnv("FAILED_AUTH_PER_MINUTE", 10, 1, 1000),
    downloadTimeoutMs: 90_000,
    geminiProcessingTimeoutMs: 120_000,
    // Orçamento total da ferramenta; deve ficar abaixo do maxDuration da rota (300 s).
    totalBudgetMs: 270_000,
    maxRedirects: 3,
    maxRequestBodyBytes: 256 * 1024
  } as const;
}
