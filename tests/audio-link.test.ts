import { describe, expect, it } from "vitest";
import { openAudioLink, sealAudioLink, MAX_TOKEN_LENGTH } from "@/lib/audio-link";
import { AudioCache } from "@/lib/audio-store";

const SECRET = "s".repeat(48);
const base = { t: "Olá, mundo! Narração em português do Brasil.", v: "Kore", s: "tom documental", l: "pt-BR", sp: 0.9 };

describe("link cifrado", () => {
  it("round-trip e não vaza o texto no token", () => {
    const tok = sealAudioLink({ ...base, exp: Date.now() + 60_000 }, SECRET);
    expect(tok).not.toContain("Ol");
    expect(Buffer.from(tok.slice(2), "base64url").toString("utf8")).not.toContain("mundo");
    expect(openAudioLink(tok, Date.now(), SECRET)).toMatchObject(base);
  });
  it("expira", () => {
    const tok = sealAudioLink({ ...base, exp: 1000 }, SECRET);
    expect(openAudioLink(tok, 999, SECRET)).not.toBeNull();
    expect(openAudioLink(tok, 1000, SECRET)).toBeNull();
  });
  it("rejeita adulteração, segredo errado e lixo", () => {
    const tok = sealAudioLink({ ...base, exp: Date.now() + 60_000 }, SECRET);
    const i = Math.floor(tok.length / 2);
    const tampered = tok.slice(0, i) + (tok[i] === "A" ? "B" : "A") + tok.slice(i + 1);
    expect(openAudioLink(tampered, Date.now(), SECRET)).toBeNull();
    expect(openAudioLink(tok, Date.now(), "x".repeat(48))).toBeNull();
    for (const bad of ["", "1.", "1.abc", "2.abc", "lixo", "1." + "A".repeat(100), "1." + "A".repeat(MAX_TOKEN_LENGTH)]) {
      expect(openAudioLink(bad, Date.now(), SECRET)).toBeNull();
    }
  });
  it("tokens diferentes para a mesma entrada (IV aleatório)", () => {
    const p = { ...base, exp: Date.now() + 60_000 };
    expect(sealAudioLink(p, SECRET)).not.toBe(sealAudioLink(p, SECRET));
  });
  it("exige segredo forte", () => {
    expect(() => sealAudioLink({ ...base, exp: 1 }, "curto")).toThrow();
  });
  it("texto de 4000 caracteres cabe no limite de URL", () => {
    const t = Array.from({ length: 4000 }, (_, i) => String.fromCharCode(97 + ((i * 7919) % 26))).join("");
    expect(sealAudioLink({ ...base, t, exp: Date.now() + 1 }, SECRET).length).toBeLessThanOrEqual(MAX_TOKEN_LENGTH);
  });
});

describe("AudioCache", () => {
  it("TTL", () => {
    let now = 0;
    const c = new AudioCache(1000, () => now);
    c.set("a", Buffer.alloc(10), 100);
    expect(c.get("a")).not.toBeNull();
    now = 100;
    expect(c.get("a")).toBeNull();
    expect(c.totalBytes).toBe(0);
  });
  it("LRU por bytes e ignora item maior que o teto", () => {
    const c = new AudioCache(25, () => 0);
    c.set("a", Buffer.alloc(10), 1e9);
    c.set("b", Buffer.alloc(10), 1e9);
    c.get("a");
    c.set("c", Buffer.alloc(10), 1e9); // remove "b"
    expect(c.get("b")).toBeNull();
    expect(c.get("a")).not.toBeNull();
    c.set("big", Buffer.alloc(100), 1e9);
    expect(c.get("big")).toBeNull();
    expect(c.totalBytes).toBeLessThanOrEqual(25);
  });
});
