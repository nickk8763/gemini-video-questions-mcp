import { describe, expect, it } from "vitest";
import { checkBearerAuth, clientKey, extractBearer } from "@/lib/auth";
import { SlidingWindowLimiter, ConcurrencyGate } from "@/lib/rate-limit";

const TOKEN = "a".repeat(40);
const req = (headers: Record<string, string> = {}) => new Request("https://x.test/api/mcp", { method: "POST", headers });

describe("checkBearerAuth", () => {
  it("aceita o token correto", () => {
    expect(checkBearerAuth(req({ authorization: `Bearer ${TOKEN}` }), TOKEN)).toEqual({ ok: true });
  });
  it("aceita o esquema Bearer em qualquer caixa", () => {
    expect(checkBearerAuth(req({ authorization: `bearer ${TOKEN}` }), TOKEN).ok).toBe(true);
  });
  it("rejeita sem cabeçalho", () => {
    expect(checkBearerAuth(req(), TOKEN)).toMatchObject({ ok: false, status: 401 });
  });
  it("rejeita token errado, com sufixo/prefixo ou comprimento diferente", () => {
    for (const bad of ["b".repeat(40), TOKEN + "x", TOKEN.slice(1), ""]) {
      expect(checkBearerAuth(req({ authorization: `Bearer ${bad}` }), TOKEN)).toMatchObject({ ok: false, status: 401 });
    }
  });
  it("rejeita esquemas diferentes de Bearer", () => {
    expect(checkBearerAuth(req({ authorization: `Basic ${TOKEN}` }), TOKEN).ok).toBe(false);
    expect(checkBearerAuth(req({ authorization: TOKEN }), TOKEN).ok).toBe(false);
  });
  it("falha fechada (503) sem token configurado", () => {
    expect(checkBearerAuth(req({ authorization: "Bearer abc" }), undefined)).toMatchObject({ ok: false, status: 503 });
    expect(checkBearerAuth(req({ authorization: "Bearer " }), "")).toMatchObject({ ok: false, status: 503 });
  });
  it("falha fechada (503) com token configurado fraco (< 32 caracteres)", () => {
    expect(checkBearerAuth(req({ authorization: "Bearer curto" }), "curto")).toMatchObject({ ok: false, status: 503 });
  });
});

describe("extractBearer / clientKey", () => {
  it("extrai o token", () => {
    expect(extractBearer("Bearer abc")).toBe("abc");
    expect(extractBearer("Bearer")).toBeNull();
    expect(extractBearer(null)).toBeNull();
  });
  it("usa o primeiro IP de x-forwarded-for", () => {
    expect(clientKey(req({ "x-forwarded-for": "1.2.3.4, 10.0.0.1" }))).toBe("1.2.3.4");
    expect(clientKey(req())).toBe("unknown");
  });
});

describe("limitadores", () => {
  it("janela deslizante bloqueia ao exceder e libera depois", () => {
    let t = 0;
    const l = new SlidingWindowLimiter(2, 1000, () => t);
    expect(l.take("k").allowed).toBe(true);
    expect(l.take("k").allowed).toBe(true);
    const third = l.take("k");
    expect(third.allowed).toBe(false);
    expect(third.retryAfterSec).toBeGreaterThanOrEqual(1);
    expect(l.take("outra").allowed).toBe(true);
    t = 1001;
    expect(l.take("k").allowed).toBe(true);
  });
  it("isBlocked não consome cota", () => {
    const l = new SlidingWindowLimiter(1, 1000, () => 0);
    expect(l.isBlocked("k").blocked).toBe(false);
    l.take("k");
    expect(l.isBlocked("k").blocked).toBe(true);
  });
  it("portão de concorrência respeita o máximo e libera uma única vez", () => {
    const g = new ConcurrencyGate(1);
    const release = g.tryAcquire();
    expect(release).not.toBeNull();
    expect(g.tryAcquire()).toBeNull();
    release!();
    release!();
    expect(g.tryAcquire()).not.toBeNull();
    expect(g.tryAcquire()).toBeNull();
  });
});
