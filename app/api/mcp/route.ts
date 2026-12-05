import { createMcpHandler } from "mcp-handler";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { GoogleGenAI } from "@google/genai";
import { z } from "zod";
import { mkdtemp, writeFile, unlink, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
const ALLOWED_MIME = new Set(["video/mp4", "video/quicktime", "audio/mpeg", "audio/mp4", "audio/wav", "audio/x-wav", "audio/aac", "audio/ogg", "video/webm"]);

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Configuração ausente no servidor: ${name}`);
  return value;
}

function validatePublicHttpsUrl(raw: string): URL {
  const url = new URL(raw);
  if (url.protocol !== "https:") throw new Error("O link do arquivo precisa usar HTTPS.");
  if (url.username || url.password) throw new Error("Links com usuário/senha embutidos não são aceitos.");
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" ||
      host.endsWith(".local") || host === "0.0.0.0") {
    throw new Error("Endereço local não permitido.");
  }
  return url;
}

async function downloadToTemp(urlText: string) {
  const url = validatePublicHttpsUrl(urlText);
  const response = await fetch(url, { signal: AbortSignal.timeout(45_000), redirect: "error" });
  if (!response.ok || !response.body) throw new Error(`Não foi possível baixar o arquivo (HTTP ${response.status}).`);
  const mime = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (!ALLOWED_MIME.has(mime)) throw new Error(`Formato não aceito: ${mime || "desconhecido"}. Envie MP4 ou um formato de áudio compatível.`);
  const declared = Number(response.headers.get("content-length") || 0);
  if (declared > MAX_VIDEO_BYTES) throw new Error("O arquivo ultrapassa o limite de 100 MB desta versão.");

  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = response.body.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_VIDEO_BYTES) {
      await reader.cancel();
      throw new Error("O arquivo ultrapassa o limite de 100 MB desta versão.");
    }
    chunks.push(value);
  }

  const bytes = Buffer.concat(chunks);
  const dir = await mkdtemp(path.join(tmpdir(), "gemini-mcp-"));
  const ext = mime.startsWith("video/") ? ".mp4" : ".audio";
  const filePath = path.join(dir, `${randomUUID()}${ext}`);
  await writeFile(filePath, bytes);
  return { dir, filePath, mime };
}

const server = new McpServer({
  name: "gemini-video-questions",
  version: "0.1.0"
});

server.tool(
  "analyze_video",
  "Analisa um vídeo ou áudio acessível por link HTTPS e retorna um resumo estruturado.",
  {
    video_url: z.string().url().describe("Link HTTPS direto para o arquivo MP4 ou áudio."),
    roteiro: z.string().max(20000).optional().describe("Roteiro ou texto de referência para orientar a análise."),
    objetivo: z.string().max(4000).optional().describe("O que deve ser observado na gravação.")
  },
  async ({ video_url, roteiro, objetivo }) => {
    let temp: Awaited<ReturnType<typeof downloadToTemp>> | undefined;
    let uploadedName: string | undefined;
    try {
      const apiKey = requireEnv("GEMINI_API_KEY");
      const ai = new GoogleGenAI({ apiKey });
      temp = await downloadToTemp(video_url);

      const uploaded = await ai.files.upload({
        file: temp.filePath,
        config: { mimeType: temp.mime }
      });
      if (!uploaded.name || !uploaded.uri) throw new Error("O Gemini não retornou os dados do arquivo enviado.");
      uploadedName = uploaded.name;

      let current = uploaded;
      const deadline = Date.now() + 45_000;
      while (current.state === "PROCESSING" && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 2000));
        current = await ai.files.get({ name: uploaded.name! });
      }
      if (current.state === "FAILED") throw new Error("O Gemini não conseguiu processar esse arquivo.");
      if (current.state === "PROCESSING") throw new Error("O processamento demorou demais. Tente novamente com um arquivo menor.");

      const instructions = [
        "Analise o conteúdo audiovisual enviado.",
        objetivo ? `Objetivo da análise: ${objetivo}` : "",
        roteiro ? `Roteiro de referência:\n${roteiro}` : "",
        "Responda em português do Brasil. Separe fatos observados de inferências. Se houver partes inaudíveis ou pouco claras, informe isso. Não invente falas nem acontecimentos."
      ].filter(Boolean).join("\n\n");

      const result = await ai.models.generateContent({
        model: process.env.GEMINI_MODEL || "gemini-2.5-flash",
        contents: [{
          role: "user",
          parts: [
            { fileData: { fileUri: uploaded.uri, mimeType: temp.mime } },
            { text: instructions }
          ]
        }]
      });

      return {
        content: [{ type: "text", text: result.text || "O Gemini não retornou texto." }]
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Erro inesperado ao analisar o arquivo.";
      return { isError: true, content: [{ type: "text", text: message }] };
    } finally {
      if (temp) {
        await unlink(temp.filePath).catch(() => {});
        await rmdir(temp.dir).catch(() => {});
      }
      // A exclusão remota é intencionalmente omitida nesta primeira versão:
      // arquivos enviados ao Files API seguem a política de retenção do Google.
    }
  }
);

const handler = createMcpHandler(server, {});

async function authenticated(req: Request) {
  const expected = process.env.MCP_ACCESS_TOKEN;
  if (!expected) return new Response("Servidor não configurado.", { status: 503 });
  const supplied = req.headers.get("authorization") || "";
  if (supplied !== `Bearer ${expected}`) {
    return new Response("Não autorizado.", { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
  }
  return handler(req);
}

export { authenticated as GET, authenticated as POST, authenticated as DELETE };