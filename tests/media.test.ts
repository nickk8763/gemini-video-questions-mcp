import { Readable } from "node:stream";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { downloadMedia, httpsTransport, sniffMime, type HttpResponseLike, type Transport } from "@/lib/media";
import { UserFacingError } from "@/lib/errors";

const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypmp42"), Buffer.alloc(32)]);
const HTML = Buffer.from("<html>nao sou video</html>");

function reply(status: number, headers: Record<string, string>, body: Buffer | Buffer[]): HttpResponseLike {
  const chunks = Array.isArray(body) ? body : [body];
  return { statusCode: status, headers, body: Readable.from(chunks) };
}
const ctl = () => new AbortController().signal;
let tmpRoot: string;
beforeEach(async () => { tmpRoot = await mkdtemp(path.join(tmpdir(), "mcp-test-")); });
afterEach(async () => { await rm(tmpRoot, { recursive: true, force: true }); });
const base = (transport: Transport, extra = {}) => ({ maxBytes: 1024 * 1024, maxRedirects: 3, signal: ctl(), transport, tmpRoot, ...extra });

describe("sniffMime", () => {
  it("reconhece formatos suportados e rejeita o resto", () => {
    expect(sniffMime(MP4)).toBe("video/mp4");
    expect(sniffMime(Buffer.from("....ftypqt  rest"))).toBe("video/quicktime");
    expect(sniffMime(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe("video/webm");
    expect(sniffMime(Buffer.from("RIFF1234WAVEfmt "))).toBe("audio/wav");
    expect(sniffMime(Buffer.from("ID3\x04\x00"))).toBe("audio/mpeg");
    expect(sniffMime(Buffer.from("OggS\x00"))).toBe("audio/ogg");
    expect(sniffMime(HTML)).toBeNull();
    expect(sniffMime(Buffer.alloc(0))).toBeNull();
  });
});

describe("downloadMedia", () => {
  it("baixa, identifica o tipo pelo conteúdo e limpa o arquivo temporário", async () => {
    const media = await downloadMedia("https://cdn.exemplo.com/v.mp4", base(async () => reply(200, { "content-type": "application/octet-stream" }, MP4)));
    expect(media.mimeType).toBe("video/mp4");
    expect(media.bytes).toBe(MP4.length);
    await media.cleanup();
    expect(await readdir(tmpRoot)).toEqual([]);
  });

  it("segue redirecionamentos revalidando cada destino", async () => {
    const seen: string[] = [];
    const transport: Transport = async (url) => {
      seen.push(url.href);
      return url.pathname === "/a"
        ? reply(302, { location: "/b" }, Buffer.alloc(0))
        : reply(200, { "content-type": "video/mp4" }, MP4);
    };
    const media = await downloadMedia("https://cdn.exemplo.com/a", base(transport));
    expect(seen).toEqual(["https://cdn.exemplo.com/a", "https://cdn.exemplo.com/b"]);
    await media.cleanup();
  });

  it.each([
    ["http://exemplo.com/x", "HTTP (não-HTTPS)"],
    ["https://169.254.169.254/x", "IP de metadados"],
    ["https://localhost/x", "localhost"]
  ])("rejeita redirecionamento para %s (%s)", async (target) => {
    const transport: Transport = async (url) =>
      url.pathname === "/start" ? reply(302, { location: target }, Buffer.alloc(0)) : reply(200, { "content-type": "video/mp4" }, MP4);
    await expect(downloadMedia("https://cdn.exemplo.com/start", base(transport))).rejects.toBeInstanceOf(UserFacingError);
  });

  it("limita a quantidade de redirecionamentos", async () => {
    const transport: Transport = async () => reply(302, { location: "/loop" }, Buffer.alloc(0));
    await expect(downloadMedia("https://cdn.exemplo.com/loop", base(transport, { maxRedirects: 2 }))).rejects.toThrow(/Redirecionamentos demais/);
  });

  it("rejeita Content-Type não permitido e HTTP != 200", async () => {
    await expect(downloadMedia("https://c.exemplo.com/x", base(async () => reply(200, { "content-type": "text/html" }, HTML)))).rejects.toThrow(/Formato não aceito/);
    await expect(downloadMedia("https://c.exemplo.com/x", base(async () => reply(404, {}, Buffer.alloc(0))))).rejects.toThrow(/HTTP 404/);
  });

  it("rejeita conteúdo que não é mídia mesmo com Content-Type enganoso", async () => {
    await expect(downloadMedia("https://c.exemplo.com/x", base(async () => reply(200, { "content-type": "video/mp4" }, HTML)))).rejects.toThrow(/não é um vídeo ou áudio/);
    expect(await readdir(tmpRoot)).toEqual([]);
  });

  it("rejeita pelo Content-Length declarado", async () => {
    await expect(downloadMedia("https://c.exemplo.com/x", base(async () => reply(200, { "content-type": "video/mp4", "content-length": "999999999" }, MP4)))).rejects.toThrow(/limite/);
  });

  it("interrompe quando o corpo real excede o limite (sem Content-Length)", async () => {
    const big = [MP4, Buffer.alloc(600 * 1024), Buffer.alloc(600 * 1024)];
    await expect(downloadMedia("https://c.exemplo.com/x", base(async () => reply(200, { "content-type": "video/mp4" }, big)))).rejects.toThrow(/limite/);
    expect(await readdir(tmpRoot)).toEqual([]);
  });

  it("rejeita arquivo vazio", async () => {
    await expect(downloadMedia("https://c.exemplo.com/x", base(async () => reply(200, { "content-type": "video/mp4" }, Buffer.alloc(0))))).rejects.toThrow(/vazio/);
  });

  it("converte erro de rede em mensagem segura", async () => {
    await expect(downloadMedia("https://c.exemplo.com/x", base(async () => { throw new Error("ECONNRESET 10.0.0.1:443"); }))).rejects.toThrow("Não foi possível baixar o arquivo.");
  });
});

describe("httpsTransport (conexão real, sem rede externa)", () => {
  it("recusa conectar em hostname que resolve para loopback", async () => {
    const url = new URL("https://localhost/x"); // passa pela rede: o lookup guardado deve barrar
    await expect(httpsTransport(url, { signal: ctl() })).rejects.toBeDefined();
  });
});
