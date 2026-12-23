export interface NickControlToolResult {
  readonly content: Array<{ readonly type: "text"; readonly text: string }>;
  readonly isError?: boolean;
  readonly [key: string]: unknown;
};

export type NickControlToolName =
  | "send_notification"
  | "request_approval"
  | "check_approval"
  | "get_pending_approvals"
  | "get_system_status";

export class NickControlBridgeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NickControlBridgeError";
  }
}

interface JsonRpcResponse {
  readonly jsonrpc?: unknown;
  readonly id?: unknown;
  readonly result?: unknown;
  readonly error?: unknown;
}

export type NickControlEnvironment = Readonly<
  Record<string, string | undefined>
>;

export interface NickControlClientOptions {
  readonly env?: NickControlEnvironment;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}

function getEndpoint(env: NickControlEnvironment): URL {
  const raw = env.NICK_CONTROL_MCP_URL?.trim();
  if (!raw) {
    throw new NickControlBridgeError(
      "Configure NICK_CONTROL_MCP_URL com a URL HTTPS completa do endpoint /api/mcp.",
    );
  }

  let endpoint: URL;
  try {
    endpoint = new URL(raw);
  } catch {
    throw new NickControlBridgeError("NICK_CONTROL_MCP_URL não é uma URL válida.");
  }

  if (
    endpoint.protocol !== "https:" ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash ||
    !endpoint.pathname.replace(/\/+$/, "").endsWith("/api/mcp")
  ) {
    throw new NickControlBridgeError(
      "NICK_CONTROL_MCP_URL deve ser HTTPS e apontar diretamente para /api/mcp.",
    );
  }

  endpoint.pathname = endpoint.pathname.replace(/\/+$/, "");
  return endpoint;
}

function parseJsonRpcResponse(body: string): JsonRpcResponse {
  const trimmed = body.trim();
  if (!trimmed) {
    throw new NickControlBridgeError("Nick Control retornou uma resposta vazia.");
  }

  if (trimmed.startsWith("{")) {
    try {
      return JSON.parse(trimmed) as JsonRpcResponse;
    } catch {
      throw new NickControlBridgeError("Nick Control retornou JSON inválido.");
    }
  }

  // Streamable HTTP pode entregar o resultado como Server-Sent Events.
  for (const event of trimmed.split(/\r?\n\r?\n/)) {
    const data = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");

    if (!data || data === "[DONE]") continue;
    try {
      const parsed = JSON.parse(data) as JsonRpcResponse;
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
      // Ignora eventos SSE que não contenham um objeto JSON-RPC.
    }
  }

  throw new NickControlBridgeError("Nick Control retornou um evento MCP inesperado.");
}

function asCallToolResult(value: unknown): NickControlToolResult {
  if (!value || typeof value !== "object") {
    throw new NickControlBridgeError("Nick Control retornou um resultado MCP inválido.");
  }

  const candidate = value as { content?: unknown; isError?: unknown };
  if (!Array.isArray(candidate.content)) {
    throw new NickControlBridgeError("Nick Control retornou um resultado sem conteúdo.");
  }

  return value as NickControlToolResult;
}

/**
 * Encaminha uma chamada de ferramenta ao MCP stateless do Nick Control.
 * Nenhum token é enviado ao Claude ou incluído em mensagens/logs.
 */
export async function callNickControlTool(
  toolName: NickControlToolName,
  args: Record<string, unknown>,
  options: NickControlClientOptions = {},
): Promise<NickControlToolResult> {
  const env = options.env ?? process.env;
  const endpoint = getEndpoint(env);
  const token = env.NICK_CONTROL_MCP_BEARER_TOKEN;

  if (!token || token.length < 32) {
    throw new NickControlBridgeError(
      "Configure NICK_CONTROL_MCP_BEARER_TOKEN com o Bearer token do Nick Control (mínimo de 32 caracteres).",
    );
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };

  // Necessário somente quando o deployment do Nick Control está protegido por Vercel SSO.
  const protectionBypass = env.NICK_CONTROL_VERCEL_BYPASS?.trim();
  if (protectionBypass) {
    headers["x-vercel-protection-bypass"] = protectionBypass;
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "nick-control-bridge",
        method: "tools/call",
        params: { name: toolName, arguments: args },
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 25_000),
      cache: "no-store",
    });
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new NickControlBridgeError("Nick Control excedeu o tempo limite de resposta.");
    }
    throw new NickControlBridgeError(
      "Não foi possível alcançar o Nick Control. Verifique a URL e a proteção do deployment na Vercel.",
    );
  }

  if (response.status === 401) {
    throw new NickControlBridgeError(
      "Nick Control recusou a autenticação. Verifique NICK_CONTROL_MCP_BEARER_TOKEN.",
    );
  }
  if (response.status === 403) {
    throw new NickControlBridgeError(
      "A Vercel bloqueou o acesso ao Nick Control. Verifique NICK_CONTROL_VERCEL_BYPASS e a allowlist de Origin.",
    );
  }
  if (response.status === 429) {
    throw new NickControlBridgeError("Nick Control aplicou limite de requisições. Tente novamente.");
  }
  if (!response.ok) {
    throw new NickControlBridgeError(
      `Nick Control respondeu com HTTP ${response.status}. Verifique o deployment e os logs.`,
    );
  }

  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (contentType.includes("text/html")) {
    throw new NickControlBridgeError(
      "A Vercel retornou uma página de proteção em vez do MCP. Configure NICK_CONTROL_VERCEL_BYPASS se o deployment estiver protegido.",
    );
  }

  const rpc = parseJsonRpcResponse(await response.text());
  if (rpc.jsonrpc !== "2.0" || rpc.id !== "nick-control-bridge") {
    throw new NickControlBridgeError("Nick Control retornou uma resposta JSON-RPC incompatível.");
  }
  if (rpc.error) {
    throw new NickControlBridgeError("Nick Control retornou um erro JSON-RPC durante a chamada.");
  }

  return asCallToolResult(rpc.result);
}
