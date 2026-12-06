import { clientKey } from "@/lib/auth";
import { openAudioLink } from "@/lib/audio-link";
import { audioGate, audioHourly } from "@/lib/audio-quota";
import { defaultTtsClient, getOrGenerate, synthesizeFromPayload, validPayloadVoice } from "@/lib/audio-generate";
import { audioCache } from "@/lib/audio-store";
import { linkCacheKey } from "@/lib/audio-link";
import { toUserMessage } from "@/lib/analyze";
import { safeErrorDetail } from "@/lib/errors";
import { SlidingWindowLimiter } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Downloads por IP e tentativas inválidas por IP (por instância, melhor esforço).
const downloads = new SlidingWindowLimiter(30, 60_000);
const invalid = new SlidingWindowLimiter(10, 60_000);

const BASE_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer"
};

function text(status: number, message: string, extra: Record<string, string> = {}) {
  return new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8", ...BASE_HEADERS, ...extra } });
}

/** Corpo em streaming (necessário para respostas > 4,5 MB na Vercel) com Content-Length exato. */
function streamWav(wav: Buffer): Response {
  const CHUNK = 64 * 1024;
  let offset = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= wav.length) return controller.close();
      controller.enqueue(new Uint8Array(wav.subarray(offset, offset + CHUNK)));
      offset += CHUNK;
    }
  });
  return new Response(body, {
    status: 200,
    headers: {
      ...BASE_HEADERS,
      "Content-Type": "audio/wav",
      "Content-Length": String(wav.length),
      "Content-Disposition": 'attachment; filename="narracao.wav"',
      "Accept-Ranges": "none"
    }
  });
}

export async function GET(req: Request): Promise<Response> {
  const key = clientKey(req);
  const b = invalid.isBlocked(key);
  if (b.blocked) return text(429, "Muitas tentativas inválidas.", { "Retry-After": String(b.retryAfterSec) });
  const d = downloads.take(key);
  if (!d.allowed) return text(429, "Muitas requisições.", { "Retry-After": String(d.retryAfterSec) });

  const token = new URL(req.url).searchParams.get("t") ?? "";
  const payload = openAudioLink(token);
  if (!payload || !validPayloadVoice(payload.v)) {
    invalid.take(key);
    return text(404, "Link inválido ou expirado.");
  }

  const cached = audioCache.get(linkCacheKey(token));
  if (cached) return streamWav(cached);

  // Cache perdido (outra instância ou instância reciclada): regenera a partir do link.
  const ai = defaultTtsClient();
  if (!ai) return text(503, "Servidor não configurado.");

  try {
    const wav = await getOrGenerate(token, payload, async () => {
      const quota = audioHourly.take("global");
      if (!quota.allowed) throw Object.assign(new Error("quota"), { code: "AUDIO_QUOTA", retryAfterSec: quota.retryAfterSec });
      const release = audioGate.tryAcquire();
      if (!release) throw Object.assign(new Error("busy"), { code: "AUDIO_BUSY" });
      try {
        return await synthesizeFromPayload(payload, ai);
      } finally {
        release();
      }
    });
    return streamWav(wav);
  } catch (error) {
    const e = error as { code?: string; retryAfterSec?: number };
    if (e.code === "AUDIO_QUOTA") return text(429, "Limite de áudios por hora atingido.", { "Retry-After": String(e.retryAfterSec ?? 60) });
    if (e.code === "AUDIO_BUSY") return text(503, "Gerações demais em andamento. Tente novamente em instantes.", { "Retry-After": "5" });
    console.error("regeneração de áudio falhou", { name: (error as Error)?.name, status: (error as { status?: number })?.status, detail: safeErrorDetail(error) });
    return text(502, toUserMessage(error));
  }
}
