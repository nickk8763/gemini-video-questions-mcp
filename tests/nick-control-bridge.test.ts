import { describe, expect, it, vi } from "vitest";
import {
  callNickControlTool,
  NickControlBridgeError,
  type NickControlClientOptions,
} from "../lib/nick-control-client";

const env = {
  NICK_CONTROL_MCP_URL: "https://nick-control-preview.example.vercel.app/api/mcp",
  NICK_CONTROL_MCP_BEARER_TOKEN: "n".repeat(48),
  NICK_CONTROL_VERCEL_BYPASS: "vercel-bypass-test-only",
};

function rpcResult(result: Record<string, unknown>) {
  return {
    jsonrpc: "2.0",
    id: "nick-control-bridge",
    result,
  };
}

function options(
  fetchImpl: typeof fetch,
  overrides: Partial<NickControlClientOptions> = {},
): NickControlClientOptions {
  return { env, fetchImpl, ...overrides };
}

describe("Nick Control MCP bridge client", () => {
  it("forwards a tool call with its own Bearer token and optional Vercel bypass header", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify(
          rpcResult({
            content: [{ type: "text", text: '{"delivery_status":"simulated"}' }],
          }),
        ),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const result = await callNickControlTool(
      "send_notification",
      {
        title: "Test",
        message: "Bridge test",
        category: "info",
        priority: "low",
      },
      options(fetchImpl),
    );

    expect(result.content[0]?.text).toContain("simulated");
    const [request, init] = fetchImpl.mock.calls[0] ?? [];
    expect(String(request)).toBe(env.NICK_CONTROL_MCP_URL);
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe(
      `Bearer ${env.NICK_CONTROL_MCP_BEARER_TOKEN}`,
    );
    expect(headers.get("x-vercel-protection-bypass")).toBe(
      env.NICK_CONTROL_VERCEL_BYPASS,
    );
    expect(headers.get("origin")).toBeNull();

    const body = JSON.parse(String(init?.body)) as {
      method: string;
      params: { name: string; arguments: Record<string, unknown> };
    };
    expect(body.method).toBe("tools/call");
    expect(body.params.name).toBe("send_notification");
    expect(body.params.arguments.title).toBe("Test");
  });

  it("parses stateless MCP responses delivered as Server-Sent Events", async () => {
    const response = rpcResult({
      content: [{ type: "text", text: '{"status":"pending"}' }],
    });
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(`event: message\ndata: ${JSON.stringify(response)}\n\n`, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    );

    const result = await callNickControlTool(
      "check_approval",
      { approval_id: "8c8fca20-c812-4c2b-b2cf-a347d69f76b2" },
      options(fetchImpl),
    );
    expect(result.content[0]?.text).toContain("pending");
  });

  it("rejects missing credentials and non-HTTPS or non-MCP endpoints", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    await expect(
      callNickControlTool("get_system_status", {}, {
        env: { NICK_CONTROL_MCP_URL: env.NICK_CONTROL_MCP_URL },
        fetchImpl,
      }),
    ).rejects.toThrow("NICK_CONTROL_MCP_BEARER_TOKEN");

    await expect(
      callNickControlTool("get_system_status", {}, {
        env: {
          ...env,
          NICK_CONTROL_MCP_URL: "http://127.0.0.1:3000/api/mcp",
        },
        fetchImpl,
      }),
    ).rejects.toThrow("HTTPS");

    await expect(
      callNickControlTool("get_system_status", {}, {
        env: {
          ...env,
          NICK_CONTROL_MCP_URL: "https://example.com/unrelated",
        },
        fetchImpl,
      }),
    ).rejects.toThrow("/api/mcp");

    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    [401, "recusou a autenticação"],
    [403, "Vercel bloqueou o acesso"],
    [429, "limite de requisições"],
    [503, "HTTP 503"],
  ])("converts upstream HTTP %s into a safe bridge error", async (status, message) => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("sensitive upstream body must not be exposed", { status }),
    );

    const error = await callNickControlTool(
      "get_system_status",
      {},
      options(fetchImpl),
    ).catch((value: unknown) => value);

    expect(error).toBeInstanceOf(NickControlBridgeError);
    expect((error as Error).message).toContain(message);
    expect((error as Error).message).not.toContain("sensitive upstream body");
  });


  it("identifies a Vercel HTML protection page instead of parsing it as MCP", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("<!doctype html><title>Authentication Required</title>", {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      }),
    );

    await expect(
      callNickControlTool("get_system_status", {}, options(fetchImpl)),
    ).rejects.toThrow("NICK_CONTROL_VERCEL_BYPASS");
  });

  it("rejects a mismatched JSON-RPC response id", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: "unexpected",
          result: { content: [{ type: "text", text: "not trusted" }] },
        }),
        { status: 200 },
      ),
    );

    await expect(
      callNickControlTool(
        "get_system_status",
        {},
        options(fetchImpl),
      ),
    ).rejects.toThrow("JSON-RPC incompatível");
  });

  it("preserves an explicit remote tool error result", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify(
          rpcResult({
            isError: true,
            content: [{ type: "text", text: '{"error":"simulated failure"}' }],
          }),
        ),
        { status: 200 },
      ),
    );

    const result = await callNickControlTool(
      "send_notification",
      {},
      options(fetchImpl),
    );
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("simulated failure");
  });
});
