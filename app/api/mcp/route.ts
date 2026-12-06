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
    serverInfo: { name: "gemini-video-questions", version: "0.2.0" },
    instructions:
      "analyze_video: link HTTPS direto para vídeo/áudio (e opcionalmente um roteiro) -> perguntas fundamentadas no conteúdo. generate_audio: texto + estilo/voz -> narração em WAV via Gemini TTS, entregue como link temporário criptografado (WAV)."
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
