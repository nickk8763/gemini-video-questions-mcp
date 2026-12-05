import { beforeEach, describe, expect, it, vi } from "vitest";

const blob = vi.hoisted(() => ({
  put: vi.fn(),
  del: vi.fn(),
  list: vi.fn(),
  issueSignedToken: vi.fn(),
  presignUrl: vi.fn()
}));
vi.mock("@vercel/blob", () => blob);

import { blobAudioStore, resetCleanupClock } from "@/lib/audio-store";

const WAV = Buffer.from("RIFFxxxxWAVE");
const TTL = 60 * 60 * 1000;

beforeEach(() => {
  vi.clearAllMocks();
  resetCleanupClock();
  vi.unstubAllEnvs();
  blob.put.mockImplementation(async (pathname: string) => ({ pathname }));
  blob.issueSignedToken.mockResolvedValue({ delegationToken: "d", clientSigningToken: "c" });
  blob.presignUrl.mockResolvedValue({ presignedUrl: "https://store.private.blob.vercel-storage.com/audio/x.wav?sig=1" });
  blob.list.mockResolvedValue({ blobs: [] });
});

describe("blobAudioStore", () => {
  it("isConfigured depende de BLOB_STORE_ID (OIDC) ou BLOB_READ_WRITE_TOKEN", () => {
    expect(blobAudioStore.isConfigured()).toBe(false);
    vi.stubEnv("BLOB_STORE_ID", "store_1");
    expect(blobAudioStore.isConfigured()).toBe(true);
    vi.stubEnv("BLOB_STORE_ID", "");
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "tok");
    expect(blobAudioStore.isConfigured()).toBe(true);
  });

  it("salva em store PRIVADO com nome aleatório, sem sobrescrever e com TTL de segurança", async () => {
    await blobAudioStore.save(WAV, { linkTtlMs: TTL });
    const [pathname, body, options] = blob.put.mock.calls[0];
    expect(pathname).toMatch(/^audio\/[0-9a-f]{32}\.wav$/);
    expect(body).toBe(WAV);
    expect(options).toMatchObject({ access: "private", contentType: "audio/wav", addRandomSuffix: false, allowOverwrite: false, ttlDays: 1 });
  });

  it("gera URL assinada escopada a UM arquivo, somente leitura, que expira com o link", async () => {
    const before = Date.now();
    const out = await blobAudioStore.save(WAV, { linkTtlMs: TTL });
    const pathname = blob.put.mock.calls[0][0];
    const tokenOpts = blob.issueSignedToken.mock.calls[0][0];
    expect(tokenOpts).toMatchObject({ pathname, operations: ["get"] });
    expect(tokenOpts.validUntil).toBeGreaterThanOrEqual(before + TTL);
    expect(tokenOpts.validUntil).toBeLessThanOrEqual(Date.now() + TTL);
    const presignOpts = blob.presignUrl.mock.calls[0][1];
    expect(presignOpts).toMatchObject({ operation: "get", pathname, access: "private", validUntil: tokenOpts.validUntil });
    expect(out.url.startsWith("https://")).toBe(true);
    expect(out.expiresAt.getTime()).toBe(tokenOpts.validUntil);
  });

  it("recusa URL que não seja HTTPS", async () => {
    blob.presignUrl.mockResolvedValue({ presignedUrl: "http://inseguro/x" });
    await expect(blobAudioStore.save(WAV, { linkTtlMs: TTL })).rejects.toThrow(/link de download/);
  });

  it("apaga só áudios com link já expirado (+ margem) e no máximo a cada 10 minutos", async () => {
    const now = Date.now();
    blob.list.mockResolvedValue({
      blobs: [
        { pathname: "audio/velho.wav", uploadedAt: new Date(now - 3 * TTL) },
        { pathname: "audio/recente.wav", uploadedAt: new Date(now - 60_000) },
        { pathname: "audio/quase.wav", uploadedAt: new Date(now - TTL - 60_000) } // link expirou há 1 min: dentro da margem
      ]
    });
    await blobAudioStore.save(WAV, { linkTtlMs: TTL });
    expect(blob.list).toHaveBeenCalledWith(expect.objectContaining({ prefix: "audio/" }));
    expect(blob.del).toHaveBeenCalledWith(["audio/velho.wav"]);
    await blobAudioStore.save(WAV, { linkTtlMs: TTL });
    expect(blob.list).toHaveBeenCalledTimes(1); // limitado
  });

  it("falha na limpeza não impede a geração do áudio", async () => {
    blob.list.mockRejectedValue(new Error("rate limited"));
    await expect(blobAudioStore.save(WAV, { linkTtlMs: TTL })).resolves.toMatchObject({ url: expect.stringContaining("https://") });
  });
});
