export default function Home() {
  return (
    <main style={{ fontFamily: "system-ui", maxWidth: 720, margin: "64px auto", padding: 24 }}>
      <h1>Gemini Video Questions MCP</h1>
      <p>Servidor MCP remoto. Conecte um cliente MCP autenticado ao endpoint <code>/api/mcp</code>.</p>
      <p>As credenciais são mantidas no ambiente do servidor e nunca devem ser publicadas no GitHub.</p>
    </main>
  );
}