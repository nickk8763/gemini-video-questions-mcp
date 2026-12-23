import type { McpServer } from "@modelcontextprotocol/server";
import { registerGenerateAudio } from "./tool-audio";
import { registerAnalyzeVideo } from "./tool";
import { registerNickControlTools } from "./tool-nick-control";

/** Registra todas as ferramentas expostas pelo conector unificado. */
export function registerAllTools(server: McpServer) {
  // Ferramentas Gemini existentes: manter sem alterações.
  registerAnalyzeVideo(server);
  registerGenerateAudio(server);

  // Só expõe a ponte quando o endpoint e o Bearer do Nick Control estão configurados.
  const nickControlToken = process.env.NICK_CONTROL_MCP_BEARER_TOKEN;
  if (
    process.env.NICK_CONTROL_MCP_URL?.trim() &&
    nickControlToken &&
    nickControlToken.length >= 32
  ) {
    registerNickControlTools(server);
  }
}
