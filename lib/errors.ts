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
