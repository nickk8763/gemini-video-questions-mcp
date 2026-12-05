import { describe, expect, it } from "vitest";
import { createGuardedLookup, isPublicIp, validateMediaUrl } from "@/lib/net-guard";
import { UserFacingError } from "@/lib/errors";

describe("isPublicIp", () => {
  it.each([
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1",
    "0.0.0.0", "224.0.0.1", "255.255.255.255", "198.18.0.1",
    "::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:7f00:1",
    "::ffff:169.254.169.254", "64:ff9b::7f00:1", "2002:7f00:1::1", "fe80::1%eth0", "não-é-ip"
  ])("bloqueia %s", (ip) => expect(isPublicIp(ip)).toBe(false));

  it.each(["8.8.8.8", "1.1.1.1", "172.32.0.1", "142.250.80.46", "2606:4700:4700::1111", "::ffff:8.8.8.8"])(
    "permite %s",
    (ip) => expect(isPublicIp(ip)).toBe(true)
  );
});

describe("validateMediaUrl", () => {
  it("aceita HTTPS público", () => {
    expect(validateMediaUrl("https://cdn.exemplo.com/video.mp4").hostname).toBe("cdn.exemplo.com");
    expect(validateMediaUrl("https://cdn.exemplo.com:443/v.mp4").href).toContain("cdn.exemplo.com");
  });
  it.each([
    "http://exemplo.com/v.mp4",
    "ftp://exemplo.com/v.mp4",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "data:video/mp4;base64,AAAA",
    "https://user:pass@exemplo.com/v.mp4",
    "https://exemplo.com:8443/v.mp4",
    "https://localhost/v.mp4",
    "https://app.localhost/v.mp4",
    "https://servidor.local/v.mp4",
    "https://db.internal/v.mp4",
    "https://intranet/v.mp4",
    "https://127.0.0.1/v.mp4",
    "https://2130706433/v.mp4",
    "https://0x7f.1/v.mp4",
    "https://0177.0.0.1/v.mp4",
    "https://[::1]/v.mp4",
    "https://[::ffff:127.0.0.1]/v.mp4",
    "https://169.254.169.254/latest/meta-data/",
    "https://10.0.0.5/v.mp4",
    "nao e url"
  ])("rejeita %s", (raw) => expect(() => validateMediaUrl(raw)).toThrow(UserFacingError));
});

describe("createGuardedLookup (anti DNS rebinding)", () => {
  const run = (resolver: Parameters<typeof createGuardedLookup>[0], all: boolean) =>
    new Promise<{ err: Error | null; address?: unknown; family?: number }>((resolve) => {
      createGuardedLookup(resolver)("x.exemplo.com", all ? { all: true } : {}, (err, address, family) =>
        resolve({ err, address, family })
      );
    });

  it("devolve endereços públicos (modo all e modo único)", async () => {
    const resolver = async () => [{ address: "8.8.8.8", family: 4 }];
    expect((await run(resolver, true)).address).toEqual([{ address: "8.8.8.8", family: 4 }]);
    const single = await run(resolver, false);
    expect(single.address).toBe("8.8.8.8");
    expect(single.family).toBe(4);
  });
  it("bloqueia nome que resolve para IP privado", async () => {
    expect((await run(async () => [{ address: "10.0.0.1", family: 4 }], true)).err).toBeInstanceOf(UserFacingError);
    expect((await run(async () => [{ address: "169.254.169.254", family: 4 }], false)).err).toBeInstanceOf(UserFacingError);
  });
  it("bloqueia se QUALQUER resposta for privada (resposta mista)", async () => {
    const mixed = async () => [{ address: "8.8.8.8", family: 4 }, { address: "::1", family: 6 }];
    expect((await run(mixed, true)).err).toBeInstanceOf(UserFacingError);
  });
  it("bloqueia IPv4 mapeado em IPv6", async () => {
    expect((await run(async () => [{ address: "::ffff:7f00:1", family: 6 }], true)).err).toBeInstanceOf(UserFacingError);
  });
  it("trata falha de DNS e resposta vazia", async () => {
    expect((await run(async () => { throw new Error("ENOTFOUND"); }, true)).err).toBeInstanceOf(UserFacingError);
    expect((await run(async () => [], true)).err).toBeInstanceOf(UserFacingError);
  });
});
