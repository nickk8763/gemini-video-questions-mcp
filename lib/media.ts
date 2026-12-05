import https from "node:https";
import { createWriteStream } from "node:fs";
import { mkdtemp, open, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { randomUUID } from "node:crypto";
import { UserFacingError } from "./errors";
import { guardedLookup, validateMediaUrl } from "./net-guard";

export interface HttpResponseLike {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  body: Readable;
}
export type Transport = (url: URL, opts: { signal: AbortSignal }) => Promise<HttpResponseLike>;

/** Transporte real: HTTPS com `lookup` protegido contra SSRF e sem seguir redirecionamentos. */
export const httpsTransport: Transport = (url, { signal }) =>
  new Promise((resolve, reject) => {
    const req = https.request(
      {
        protocol: "https:",
        hostname: url.hostname.replace(/^\[|\]$/g, ""),
        port: 443,
        path: `${url.pathname}${url.search}`,
        method: "GET",
        agent: false,
        lookup: guardedLookup as unknown as https.RequestOptions["lookup"],
        signal,
        headers: {
          Accept: "video/*,audio/*;q=0.9,*/*;q=0.1",
          "Accept-Encoding": "identity",
          "User-Agent": "gemini-video-questions-mcp/0.2"
        }
      },
      (res) => resolve({ statusCode: res.statusCode ?? 0, headers: res.headers, body: res })
    );
    req.on("error", reject);
    req.end();
  });

const GENERIC_TYPES = new Set(["application/octet-stream", "binary/octet-stream", ""]);
export const ALLOWED_MIME = new Set([
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "audio/mpeg",
  "audio/mp3",
  "audio/mp4",
  "audio/x-m4a",
  "audio/wav",
  "audio/x-wav",
  "audio/wave",
  "audio/aac",
  "audio/ogg",
  "audio/flac",
  "audio/x-flac"
]);

/** Identifica o formato pelos primeiros bytes (não confia apenas no Content-Type do servidor). */
export function sniffMime(head: Buffer): string | null {
  if (head.length >= 12 && head.toString("latin1", 4, 8) === "ftyp") {
    const brand = head.toString("latin1", 8, 12);
    if (brand === "qt  ") return "video/quicktime";
    if (brand === "M4A " || brand === "M4B ") return "audio/mp4";
    return "video/mp4";
  }
  if (head.length >= 4 && head.readUInt32BE(0) === 0x1a45dfa3) return "video/webm";
  if (head.length >= 12 && head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WAVE") {
    return "audio/wav";
  }
  if (head.length >= 4 && head.toString("latin1", 0, 4) === "OggS") return "audio/ogg";
  if (head.length >= 4 && head.toString("latin1", 0, 4) === "fLaC") return "audio/flac";
  if (head.length >= 3 && head.toString("latin1", 0, 3) === "ID3") return "audio/mpeg";
  if (head.length >= 2 && head[0] === 0xff) {
    if ((head[1] & 0xf6) === 0xf0) return "audio/aac"; // ADTS
    if ((head[1] & 0xe0) === 0xe0) return "audio/mpeg"; // quadro MPEG
  }
  return null;
}

export interface DownloadedMedia {
  filePath: string;
  mimeType: string;
  bytes: number;
  cleanup: () => Promise<void>;
}

export interface DownloadOptions {
  maxBytes: number;
  maxRedirects: number;
  signal: AbortSignal;
  transport?: Transport;
  tmpRoot?: string;
}

function headerValue(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

/**
 * Baixa a mídia para um arquivo temporário (em streaming, sem carregar tudo na memória).
 * Cada redirecionamento é seguido manualmente e revalidado (HTTPS, porta, host, DNS).
 */
export async function downloadMedia(rawUrl: string, opts: DownloadOptions): Promise<DownloadedMedia> {
  const transport = opts.transport ?? httpsTransport;
  let current = rawUrl;
  let response: HttpResponseLike | undefined;

  for (let hop = 0; hop <= opts.maxRedirects; hop += 1) {
    const url = validateMediaUrl(current);
    let res: HttpResponseLike;
    try {
      res = await transport(url, { signal: opts.signal });
    } catch (error) {
      if (error instanceof UserFacingError) throw error;
      const cause = (error as { cause?: unknown })?.cause;
      if (cause instanceof UserFacingError) throw cause;
      if (opts.signal.aborted) throw new UserFacingError("O download do arquivo excedeu o tempo limite.");
      throw new UserFacingError("Não foi possível baixar o arquivo.");
    }
    if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
      res.body.destroy();
      const location = headerValue(res.headers.location);
      if (!location) throw new UserFacingError("Redirecionamento inválido ao baixar o arquivo.");
      if (hop === opts.maxRedirects) throw new UserFacingError("Redirecionamentos demais ao baixar o arquivo.");
      current = new URL(location, url).toString();
      continue;
    }
    response = res;
    break;
  }
  if (!response) throw new UserFacingError("Não foi possível baixar o arquivo.");

  if (response.statusCode !== 200) {
    response.body.destroy();
    throw new UserFacingError(`Não foi possível baixar o arquivo (HTTP ${response.statusCode}).`);
  }

  const declaredType = headerValue(response.headers["content-type"]).split(";")[0].trim().toLowerCase();
  if (!GENERIC_TYPES.has(declaredType) && !ALLOWED_MIME.has(declaredType)) {
    response.body.destroy();
    throw new UserFacingError(
      `Formato não aceito: ${declaredType.slice(0, 60)}. Envie MP4, MOV, WebM ou um áudio compatível.`
    );
  }
  const declaredLength = Number(headerValue(response.headers["content-length"]));
  if (Number.isFinite(declaredLength) && declaredLength > opts.maxBytes) {
    response.body.destroy();
    throw new UserFacingError(`O arquivo ultrapassa o limite de ${Math.floor(opts.maxBytes / 1024 / 1024)} MB.`);
  }

  const dir = await mkdtemp(path.join(opts.tmpRoot ?? tmpdir(), "gemini-mcp-"));
  const filePath = path.join(dir, randomUUID());
  const cleanup = () => rm(dir, { recursive: true, force: true });

  try {
    let total = 0;
    const limiter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        total += chunk.length;
        if (total > opts.maxBytes) {
          cb(new UserFacingError(`O arquivo ultrapassa o limite de ${Math.floor(opts.maxBytes / 1024 / 1024)} MB.`));
        } else cb(null, chunk);
      }
    });
    try {
      await pipeline(response.body, limiter, createWriteStream(filePath, { mode: 0o600 }), { signal: opts.signal });
    } catch (error) {
      if (error instanceof UserFacingError) throw error;
      if (opts.signal.aborted) throw new UserFacingError("O download do arquivo excedeu o tempo limite.");
      throw new UserFacingError("A conexão foi interrompida durante o download do arquivo.");
    }

    const size = (await stat(filePath)).size;
    if (size === 0) throw new UserFacingError("O arquivo baixado está vazio.");
    const handle = await open(filePath, "r");
    let head: Buffer;
    try {
      head = Buffer.alloc(32);
      const { bytesRead } = await handle.read(head, 0, 32, 0);
      head = head.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
    const mimeType = sniffMime(head);
    if (!mimeType) {
      throw new UserFacingError("O conteúdo do arquivo não é um vídeo ou áudio reconhecido (MP4, MOV, WebM, MP3, WAV, AAC, OGG, FLAC).");
    }
    return { filePath, mimeType, bytes: size, cleanup };
  } catch (error) {
    await cleanup().catch(() => {});
    throw error;
  }
}
