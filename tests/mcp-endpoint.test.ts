import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const TOKEN = "t".repeat(48);
const url = "https://mcp.exemplo.com/api/mcp";

async function loadRoute() {
  vi.resetModules();
  return import("@/app/api/mcp/route");
}
const rpc = (body: unknown, headers: Record<string, string> = {}) =>
  new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify(body)
  });
const bearer = { authorization: `Bearer ${TOKEN}` };

/** Lê a resposta (JSON ou SSE) e devolve o primeiro objeto JSON-RPC. */
async function readRpc(res: Response) {
  const text = await res.text();
  const data = text.trimStart().startsWith("{") ? text : (text.split("\n").find((l) => l.startsWith("data:")) ?? "data: {}").slice(5);
  return JSON.parse(data);
}

beforeEach(() => {
  vi.stubEnv("MCP_ACCESS_TOKEN", TOKEN);
  vi.stubEnv("GEMINI_API_KEY", "");
  vi.stubEnv("NICK_CONTROL_MCP_URL", "https://nick-control.example.com/api/mcp");
  vi.stubEnv("NICK_CONTROL_MCP_BEARER_TOKEN", "n".repeat(48));
});
afterEach(() => { vi.unstubAllEnvs(); });

describe("autenticação no endpoint /api/mcp", () => {
  it("401 sem token, com WWW-Authenticate e sem cache", async () => {
    const { POST } = await loadRoute();
    const res = await POST(rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("Bearer");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
  it("401 com token errado (também em GET)", async () => {
    const { POST, GET } = await loadRoute();
    expect((await POST(rpc({}, { authorization: "Bearer errado" }))).status).toBe(401);
    expect((await GET(new Request(url, { headers: { authorization: "Bearer errado" } }))).status).toBe(401);
  });
  it("503 quando MCP_ACCESS_TOKEN não está configurado ou é fraco", async () => {
    vi.stubEnv("MCP_ACCESS_TOKEN", "");
    expect((await (await loadRoute()).POST(rpc({}, bearer))).status).toBe(503);
    vi.stubEnv("MCP_ACCESS_TOKEN", "curto");
    expect((await (await loadRoute()).POST(rpc({}, { authorization: "Bearer curto" }))).status).toBe(503);
  });
  it("429 após muitas tentativas inválidas do mesmo IP, mesmo com token correto depois", async () => {
    vi.stubEnv("FAILED_AUTH_PER_MINUTE", "3");
    const { POST } = await loadRoute();
    const bad = () => POST(rpc({}, { authorization: "Bearer x", "x-forwarded-for": "9.9.9.9" }));
    for (let i = 0; i < 3; i += 1) expect((await bad()).status).toBe(401);
    const blocked = await bad();
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBeTruthy();
    expect((await POST(rpc({}, { ...bearer, "x-forwarded-for": "9.9.9.9" }))).status).toBe(429);
    // outro IP não é afetado
    expect((await POST(rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { ...bearer, "x-forwarded-for": "8.8.8.8" }))).status).not.toBe(429);
  });
  it("413 para corpo declarado grande demais", async () => {
    const { POST } = await loadRoute();
    const res = await POST(rpc({}, { ...bearer, "content-length": String(10 * 1024 * 1024) }));
    expect(res.status).toBe(413);
  });
});

describe("ferramenta analyze_video via protocolo MCP", () => {
  it("está registrada em tools/list com o schema esperado", async () => {
    const { POST } = await loadRoute();
    const res = await POST(rpc({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }, bearer));
    expect(res.status).toBe(200);
    const msg = await readRpc(res);
    const tools = msg.result.tools as Array<{
      name: string;
      inputSchema: { required?: string[]; properties?: Record<string, unknown> };
    }>;
    const names = tools.map((tool) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "analyze_video",
        "generate_audio",
        "send_notification",
        "request_approval",
        "check_approval",
        "get_pending_approvals",
        "get_system_status",
      ]),
    );

    const analyze = tools.find((tool) => tool.name === "analyze_video");
    expect(analyze).toBeDefined();
    expect(analyze?.inputSchema.required).toContain("video_url");
    expect(Object.keys(analyze?.inputSchema.properties ?? {})).toEqual(
      expect.arrayContaining(["video_url", "roteiro", "objetivo", "num_perguntas"]),
    );

    const notification = tools.find((tool) => tool.name === "send_notification");
    expect(notification).toBeDefined();
    expect(Object.keys(notification?.inputSchema.properties ?? {})).toEqual(
      expect.arrayContaining(["title", "message", "category", "priority"]),
    );

    const approval = tools.find((tool) => tool.name === "request_approval");
    expect(approval?.inputSchema.required).toEqual(
      expect.arrayContaining(["action_title", "action_description", "risk_level", "expiration_minutes"]),
    );
  });

  it("é executável: tools/call chega ao handler (erro de configuração sem GEMINI_API_KEY)", async () => {
    const { POST } = await loadRoute();
    const res = await POST(rpc({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "analyze_video", arguments: { video_url: "https://c.exemplo.com/v.mp4" } } }, bearer));
    const msg = await readRpc(res);
    expect(msg.result.isError).toBe(true);
    expect(msg.result.content[0].text).toContain("GEMINI_API_KEY");
  });

  it("recusa URL de rede interna (SSRF) sem tentar conectar", async () => {
    vi.stubEnv("GEMINI_API_KEY", "chave-falsa-apenas-para-teste");
    const { POST } = await loadRoute();
    const call = (video_url: string) =>
      POST(rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "analyze_video", arguments: { video_url } } }, bearer)).then(readRpc);
    for (const target of ["https://169.254.169.254/latest/meta-data/", "http://exemplo.com/v.mp4", "https://localhost/v.mp4"]) {
      const msg = await call(target);
      expect(msg.result.isError).toBe(true);
      expect(msg.result.content[0].text).not.toContain("chave-falsa");
    }
  });

  it("valida a entrada: URL inválida e num_perguntas fora do intervalo", async () => {
    const { POST } = await loadRoute();
    const call = (args: unknown) =>
      POST(rpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "analyze_video", arguments: args } }, bearer)).then(readRpc);
    for (const args of [{ video_url: "isto-nao-e-url" }, { video_url: "https://c.exemplo.com/v.mp4", num_perguntas: 0 }, { video_url: "https://c.exemplo.com/v.mp4", num_perguntas: 31 }, {}]) {
      const msg = await call(args);
      expect(msg.error ?? msg.result?.isError).toBeTruthy();
    }
  });
});
describe("Nick Control tool registration", () => {
  it("does not expose proxy tools until the Nick Control bridge is configured", async () => {
    vi.stubEnv("NICK_CONTROL_MCP_URL", "");
    vi.stubEnv("NICK_CONTROL_MCP_BEARER_TOKEN", "");
    const { POST } = await loadRoute();
    const res = await POST(
      rpc(
        { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
        bearer,
      ),
    );
    const msg = await readRpc(res);
    const names = (msg.result.tools as Array<{ name: string }>).map(
      (tool) => tool.name,
    );
    expect(names.sort()).toEqual(["analyze_video", "generate_audio"]);
  });
});

