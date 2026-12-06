import { AsyncLocalStorage } from "node:async_hooks";

const als = new AsyncLocalStorage<{ origin: string }>();

export function runWithOrigin<T>(origin: string, fn: () => T): T {
  return als.run({ origin }, fn);
}

/** Origem pública usada nos links. AUDIO_PUBLIC_BASE_URL tem prioridade (ex.: domínio próprio). */
export function getPublicOrigin(): string | null {
  const fixed = process.env.AUDIO_PUBLIC_BASE_URL?.trim().replace(/\/+$/, "");
  if (fixed && /^https?:\/\/[^\s/]+$/.test(fixed)) return fixed;
  return als.getStore()?.origin ?? null;
}
