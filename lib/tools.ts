import type { McpServer } from "@modelcontextprotocol/server";
import { registerGenerateAudio } from "./tool-audio";
import { registerAnalyzeVideo } from "./tool";

/** Registra todas as ferramentas do servidor MCP. */
export function registerAllTools(server: McpServer) {
  registerAnalyzeVideo(server);
  registerGenerateAudio(server);
}
