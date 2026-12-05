import { createHash, timingSafeEqual } from "node:crypto";
import { MIN_TOKEN_LENGTH } from "./config";

export type AuthResult =
  | { ok: true }
  | { ok: false; status: 401 | 503; message: string };

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/** Extrai o token de `Authorization: Bearer <token>` (esquema case-insensitive). */
export function extractBearer(header: string | null): string | null {
  if (!header) return null;
  const match = /^Bearer[ \t]+([^\s]+)$/i.exec(header.trim());
  return match ? match[1] : null;
}

/**
 * Valida o Bearer Token em tempo constante (compara hashes SHA-256 de tamanho fixo,
 * o que também evita vazar o comprimento do segredo).
 * Falha fechada: sem token configurado ou com token fraco, o endpoint fica indisponível.
 */
export function checkBearerAuth(req: Request, expected: string | undefined): AuthResult {
  if (!expected || expected.length < MIN_TOKEN_LENGTH) {
    return { ok: false, status: 503, message: "Servidor não configurado." };
  }
  const supplied = extractBearer(req.headers.get("authorization"));
  if (!supplied) return { ok: false, status: 401, message: "Não autorizado." };
  const equal = timingSafeEqual(digest(supplied), digest(expected));
  return equal ? { ok: true } : { ok: false, status: 401, message: "Não autorizado." };
}

/** IP do cliente conforme os cabeçalhos definidos pela Vercel. */
export function clientKey(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || req.headers.get("x-real-ip") || "unknown";
}
