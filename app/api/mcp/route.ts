import { createMcpHandler } from "mcp-handler";
import { checkBearerAuth, clientKey } from "@/lib/auth";
import { getLimits } from "@/lib/config";
import { SlidingWindowLimiter } from "@/lib/rate-limit";
import { runWithOrigin } from "@/lib/request-context";
import { registerAllTools } from "@/lib/tools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Hobby com Fluid Compute: padrão e máximo = 300 s. O orçamento interno (270 s) fica abaixo disso.
export const maxDuration = 300;

const limits = getLimits();
const failedAuth = new SlidingWindowLimiter(limits.failedAuthPerMinute, 60_000);

const mcpHandler = createMcpHandler(
  (server) => registerAllTools(server),
  {
    serverInfo: { name: "gemini-video-questions", version: "0.3.0" },
    instructions:
      "Gemini: analyze_video recebe link HTTPS direto para vídeo/áudio e retorna perguntas fundamentadas; generate_audio cria narração WAV via Gemini TTS e retorna link temporário criptografado. Nick Control (quando NICK_CONTROL_MCP_URL e NICK_CONTROL_MCP_BEARER_TOKEN estiverem configurados): send_notification envia uma notificação; request_approval cria uma solicitação de aprovação; check_approval consulta o status persistido; get_pending_approvals lista aprovações pendentes; get_system_status informa saúde do serviço, Supabase e modo do adaptador WhatsApp. O Nick Control Mission 001 usa adaptador WhatsApp simulado: nunca afirmar que uma mensagem foi realmente entregue. Aprovações usam request-and-poll; conversas não retomam automaticamente."
  }
);

const NO_STORE = { "Cache-Control": "no-store" };

function text(status: number, message: string, headers: Record<string, string> = {}) {
  return new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8", ...NO_STORE, ...headers } });
}

async function guarded(req: Request): Promise<Response> {
  const key = clientKey(req);

  const blocked = failedAuth.isBlocked(key);
  if (blocked.blocked) {
    return text(429, "Muitas tentativas inválidas.", { "Retry-After": String(blocked.retryAfterSec) });
  }

  const auth = checkBearerAuth(req, process.env.MCP_ACCESS_TOKEN);
  if (!auth.ok) {
    if (auth.status === 401) failedAuth.take(key);
    return text(auth.status, auth.message, auth.status === 401 ? { "WWW-Authenticate": 'Bearer realm="mcp"' } : {});
  }

  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > limits.maxRequestBodyBytes) return text(413, "Requisição grande demais.");

  const response = await runWithOrigin(new URL(req.url).origin, () => mcpHandler(req));
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export { guarded as GET, guarded as POST };
