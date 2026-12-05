import { randomUUID } from "node:crypto";
import { del, issueSignedToken, list, presignUrl, put } from "@vercel/blob";
import { UserFacingError } from "./errors";

export interface StoredAudio {
  url: string;
  expiresAt: Date;
  pathname: string;
}

export interface AudioStore {
  isConfigured(): boolean;
  save(wav: Buffer, opts: { linkTtlMs: number; signal?: AbortSignal }): Promise<StoredAudio>;
}

const PREFIX = "audio/";
const CLEANUP_EVERY_MS = 10 * 60 * 1000;
// Margem além da validade do link antes de apagar (o link já não funciona após `linkTtlMs`).
const CLEANUP_GRACE_MS = 10 * 60 * 1000;
let lastCleanup = 0;

/**
 * Armazenamento em Vercel Blob **privado**:
 * - o arquivo só é legível com credencial do projeto (OIDC/token) ou com URL assinada;
 * - a URL entregue ao usuário é assinada, escopada a UM arquivo, somente leitura e expira;
 * - o blob é apagado ao expirar o link (limpeza preguiçosa) e, como garantia, via `ttlDays: 1`.
 */
export const blobAudioStore: AudioStore = {
  isConfigured() {
    return Boolean(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);
  },

  async save(wav, { linkTtlMs, signal }) {
    await cleanupExpired(linkTtlMs).catch(() => {});

    const pathname = `${PREFIX}${randomUUID().replaceAll("-", "")}.wav`;
    const uploaded = await put(pathname, wav, {
      access: "private",
      contentType: "audio/wav",
      addRandomSuffix: false,
      allowOverwrite: false,
      ttlDays: 1,
      cacheControlMaxAge: 60,
      abortSignal: signal
    });

    const expiresAt = new Date(Date.now() + linkTtlMs);
    const token = await issueSignedToken({
      pathname: uploaded.pathname,
      operations: ["get"],
      validUntil: expiresAt.getTime(),
      abortSignal: signal
    });
    const { presignedUrl } = await presignUrl(token, {
      operation: "get",
      pathname: uploaded.pathname,
      access: "private",
      validUntil: expiresAt.getTime()
    });
    if (!presignedUrl.startsWith("https://")) {
      throw new UserFacingError("Não foi possível gerar o link de download do áudio.");
    }
    return { url: presignedUrl, expiresAt, pathname: uploaded.pathname };
  }
};

/** Apaga áudios cujo link já expirou. No máximo uma vez a cada 10 minutos por instância. */
async function cleanupExpired(linkTtlMs: number): Promise<void> {
  const now = Date.now();
  if (now - lastCleanup < CLEANUP_EVERY_MS) return;
  lastCleanup = now;
  const { blobs } = await list({ prefix: PREFIX, limit: 200 });
  const cutoff = now - linkTtlMs - CLEANUP_GRACE_MS;
  const stale = blobs.filter((b) => b.uploadedAt.getTime() < cutoff).map((b) => b.pathname);
  if (stale.length) await del(stale);
}

/** Somente para testes. */
export function resetCleanupClock() {
  lastCleanup = 0;
}
