import type { McpServer } from "@modelcontextprotocol/server";
import { registerGenerateAudio } from "./tool-audio";
import { registerAnalyzeVideo } from "./tool";
import { registerNickControlTools } from "./tool-nick-control";

/** Registra todas as ferramentas expostas pelo conector unificado. */
export function registerAllTools(server: McpServer) {
  // Ferramentas Gemini existentes: manter sem alterações.
  registerAnalyzeVideo(server);
  registerGenerateAudio(server);

  // Ferramentas Nick Control: chamadas remotas autenticadas ao MCP privado.
  registerNickControlTools(server);
}
