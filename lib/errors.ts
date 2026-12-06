/**
 * Erro cuja mensagem é segura para ser exibida ao cliente MCP.
 * Qualquer outro erro é tratado como interno e substituído por uma mensagem genérica.
 */
export class UserFacingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserFacingError";
  }
}

/** Detalhe curto e sem segredos de um erro, só para os logs do servidor (nunca devolvido ao cliente). */
export function safeErrorDetail(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw
    .replace(/AIza[\w-]{20,}/g, "[chave]")
    .replace(/Bearer\s+[\w.~+/=-]+/gi, "Bearer [oculto]")
    .replace(/\s+/g, " ")
    .slice(0, 400);
}
