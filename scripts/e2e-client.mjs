// Teste ponta a ponta: conecta um cliente MCP real (SDK v2) ao servidor em execução.
// Uso: BASE_URL=http://localhost:3100/api/mcp MCP_ACCESS_TOKEN=... node scripts/e2e-client.mjs
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const url = new URL(process.env.BASE_URL ?? "http://localhost:3100/api/mcp");
const token = process.env.MCP_ACCESS_TOKEN;
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`); };

// 1) Sem token: precisa ser 401
const anon = await fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{}" });
check("sem token => 401", anon.status === 401, `status ${anon.status}`);

// 2) Cliente MCP real com Bearer
const client = new Client({ name: "e2e", version: "0.0.0" });
const transport = new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
await client.connect(transport);
check("cliente MCP conectou (initialize)", true);

const tools = await client.listTools();
const tool = tools.tools.find((t) => t.name === "analyze_video");
check("tools/list contém analyze_video", Boolean(tool), tools.tools.map((t) => t.name).join(","));
const audioTool = tools.tools.find((t) => t.name === "generate_audio");
check("tools/list contém generate_audio", Boolean(audioTool) && audioTool.inputSchema.required?.includes("text"));

if (process.env.E2E_MODE === "nokey") {
  const noKey = await client.callTool({ name: "analyze_video", arguments: { video_url: "https://example.com/v.mp4" } });
  check("tools/call executa (sem GEMINI_API_KEY => erro de configuração)", noKey.isError === true && /GEMINI_API_KEY/.test(noKey.content?.[0]?.text ?? ""), noKey.content?.[0]?.text);
} else {
  // Servidor iniciado com uma GEMINI_API_KEY falsa: a validação de URL roda antes de qualquer chamada externa.
  for (const target of ["https://169.254.169.254/latest/meta-data/", "https://localhost/v.mp4", "http://example.com/v.mp4", "https://[::1]/v.mp4"]) {
    const r = await client.callTool({ name: "analyze_video", arguments: { video_url: target } });
    const text = r.content?.[0]?.text ?? "";
    check(`bloqueia ${target}`, r.isError === true && /não permitido|HTTPS/.test(text), text);
  }
  const bad = await client.callTool({ name: "analyze_video", arguments: { video_url: "https://example.com/v.mp4", num_perguntas: 99 } }).catch((e) => ({ isError: true, content: [{ text: String(e.message) }] }));
  // generate_audio: servidor sem Blob configurado => erro claro, sem chamar o Gemini
  const noBlob = await client.callTool({ name: "generate_audio", arguments: { text: "Olá, mundo." } });
  check("generate_audio executa (sem Blob => erro de configuração claro)", noBlob.isError === true && /Blob/.test(noBlob.content?.[0]?.text ?? ""), noBlob.content?.[0]?.text?.slice(0, 90));
  for (const args of [{ text: "" }, { text: "oi", voice: "Inexistente" }, { text: "oi", speed: 9 }]) {
    const r = await client.callTool({ name: "generate_audio", arguments: args }).catch((e) => ({ isError: true, content: [{ text: String(e.message) }] }));
    check(`generate_audio rejeita ${JSON.stringify(args)}`, r.isError === true, r.content?.[0]?.text?.slice(0, 80));
  }
  check("rejeita num_perguntas fora do intervalo", bad.isError === true, bad.content?.[0]?.text?.slice(0, 120));
}

await client.close();
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `\n${failed} falha(s)` : "\nTodos os checks passaram");
process.exit(failed ? 1 : 0);
