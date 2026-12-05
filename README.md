# Gemini Video Questions MCP

Servidor MCP remoto em Next.js/Vercel que recebe um link HTTPS direto para vídeo/áudio, envia o arquivo ao Gemini Files API e retorna a análise ao cliente MCP.

## Ferramenta disponível

- `analyze_video(video_url, roteiro?, objetivo?)`

## Limitação desta primeira versão

O servidor remoto não consegue ler diretamente um arquivo que está apenas no armazenamento local do celular/PC. O arquivo precisa estar em um endereço HTTPS direto e acessível pelo servidor. Esta versão limita o arquivo a 100 MB e a execução a 60 segundos. Links que exigem autenticação interativa não funcionam.

## Configuração local

1. Instale Node.js 20 ou superior.
2. Execute `npm install`.
3. Copie `.env.example` para `.env.local`.
4. Preencha `GEMINI_API_KEY` e `MCP_ACCESS_TOKEN`.
5. Execute `npm run dev`.

Gere um token aleatório forte para `MCP_ACCESS_TOKEN`. Não reutilize a chave Gemini como token MCP.

## Deploy na Vercel

1. Importe este repositório na Vercel.
2. Em Project Settings > Environment Variables, adicione:
   - `GEMINI_API_KEY`: chave criada e administrada pelo responsável da conta Google.
   - `MCP_ACCESS_TOKEN`: token aleatório forte.
   - `GEMINI_MODEL`: modelo habilitado na conta, por exemplo `gemini-2.5-flash`.
3. Faça o deploy.
4. O endpoint MCP será `https://SEU-DOMINIO/api/mcp`.

## Conexão no cliente MCP

Configure o cliente para usar o endpoint remoto com transporte Streamable HTTP e autenticação HTTP Bearer:

- URL: `https://SEU-DOMINIO/api/mcp`
- Authorization: `Bearer SEU_MCP_ACCESS_TOKEN`

A sintaxe exata da configuração depende da versão do cliente MCP.

## Segurança e privacidade

- Nunca comite `.env.local`, chaves ou tokens.
- Mantenha o repositório privado.
- Restrinja o acesso ao endpoint com um token forte.
- Use somente links de arquivos que você tem autorização para processar.
- O vídeo é enviado ao Google Gemini Files API; verifique as políticas de retenção e privacidade aplicáveis antes de usar material sensível.
- Esta é uma base inicial. Antes de uso contínuo, adicione validação de URL/DNS contra SSRF, limites de taxa, limpeza dos arquivos remotos no Gemini quando apropriado e testes de integração.
