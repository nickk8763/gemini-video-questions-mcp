import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { MIN_TOKEN_LENGTH } from "./config";

/**
 * Link de áudio sem armazenamento: um "capability token" que carrega os PARÂMETROS da narração
 * (texto, voz, estilo...) cifrados com AES-256-GCM. A chave é derivada de MCP_ACCESS_TOKEN
 * (HKDF), então só este servidor consegue criar/abrir um link, o conteúdo não é legível por
 * quem recebe a URL, qualquer alteração invalida a autenticação do GCM e girar o MCP_ACCESS_TOKEN
 * invalida todos os links. O link expira (campo `exp` autenticado) e nunca contém segredos.
 */
export interface AudioLinkPayload {
  t: string; // texto
  v: string; // voz
  s?: string; // estilo
  l?: string; // idioma
  sp?: number; // velocidade
  exp: number; // epoch ms
}

const VERSION = "1";
/** Limite do comprimento do token para a URL final ficar bem abaixo dos limites de cabeçalho. */
export const MAX_TOKEN_LENGTH = 7000;

function deriveKey(secret: string): Buffer {
  return Buffer.from(hkdfSync("sha256", Buffer.from(secret, "utf8"), Buffer.alloc(0), "gemini-video-questions/audio-link/v1", 32));
}

function secretOrThrow(secret = process.env.MCP_ACCESS_TOKEN): string {
  if (!secret || secret.length < MIN_TOKEN_LENGTH) throw new Error("MCP_ACCESS_TOKEN ausente ou fraco.");
  return secret;
}

export function sealAudioLink(payload: AudioLinkPayload, secret?: string): string {
  const key = deriveKey(secretOrThrow(secret));
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const plain = deflateRawSync(Buffer.from(JSON.stringify(payload), "utf8"));
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  const token = `${VERSION}.${Buffer.concat([iv, cipher.getAuthTag(), ct]).toString("base64url")}`;
  if (token.length > MAX_TOKEN_LENGTH) throw new Error("TOKEN_TOO_LONG");
  return token;
}

/** Abre o token. Devolve null para qualquer problema (formato, adulteração, expiração). */
export function openAudioLink(token: string, now = Date.now(), secret?: string): AudioLinkPayload | null {
  try {
    if (typeof token !== "string" || token.length > MAX_TOKEN_LENGTH || !token.startsWith(`${VERSION}.`)) return null;
    const raw = Buffer.from(token.slice(VERSION.length + 1), "base64url");
    if (raw.length < 12 + 16 + 1) return null;
    const decipher = createDecipheriv("aes-256-gcm", deriveKey(secretOrThrow(secret)), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    const plain = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
    // Limita a descompressão (anti "zip bomb"), embora o conteúdo já seja autenticado.
    const json = inflateRawSync(plain, { maxOutputLength: 64 * 1024 }).toString("utf8");
    const p = JSON.parse(json) as AudioLinkPayload;
    if (typeof p.t !== "string" || typeof p.v !== "string" || typeof p.exp !== "number") return null;
    if (now >= p.exp) return null;
    return p;
  } catch {
    return null;
  }
}

/** Chave de cache estável e não reversível para um token. */
export function linkCacheKey(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
