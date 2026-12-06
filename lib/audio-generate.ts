import { GoogleGenAI } from "@google/genai";
import type { AudioLinkPayload } from "./audio-link";
import { audioCache } from "./audio-store";
import { linkCacheKey } from "./audio-link";
import { getAudioLimits, getTtsModel } from "./config";
import { synthesizeSpeech, type TtsClient } from "./tts";
import { VOICES } from "./tts";

const limits = getAudioLimits();
const inflight = new Map<string, Promise<Buffer>>();

export function defaultTtsClient(): TtsClient | null {
  const apiKey = process.env.GEMINI_API_KEY;
  return apiKey ? new GoogleGenAI({ apiKey }) : null;
}

export function validPayloadVoice(v: string): boolean {
  return (VOICES as readonly string[]).includes(v);
}

export async function synthesizeFromPayload(p: AudioLinkPayload, ai: TtsClient): Promise<Buffer> {
  const r = await synthesizeSpeech(
    { text: p.t, voice: p.v as (typeof VOICES)[number], style: p.s, speed: p.sp, language: p.l },
    { ai, model: getTtsModel(), signal: AbortSignal.timeout(limits.generationTimeoutMs), maxBytes: limits.maxAudioBytes }
  );
  return r.wav;
}

/** Cache por token com deduplicação de gerações simultâneas do mesmo link. */
export async function getOrGenerate(token: string, p: AudioLinkPayload, generate: () => Promise<Buffer>): Promise<Buffer> {
  const key = linkCacheKey(token);
  const hit = audioCache.get(key);
  if (hit) return hit;
  let pending = inflight.get(key);
  if (!pending) {
    pending = generate()
      .then((wav) => {
        audioCache.set(key, wav, p.exp);
        return wav;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, pending);
  }
  return pending;
}
