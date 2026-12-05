# Gemini Video Questions MCP

Servidor MCP remoto (Next.js + TypeScript, hospedado na Vercel) que recebe um link HTTPS direto para um **vídeo ou áudio**, envia o arquivo ao **Gemini Files API** e devolve **perguntas fundamentadas no conteúdo**, opcionalmente guiadas por um roteiro.

- Endpoint MCP: `POST /api/mcp` (Streamable HTTP, sem estado)
- Autenticação: `Authorization: Bearer <MCP_ACCESS_TOKEN>`
- Biblioteca MCP: [`mcp-handler`](https://www.npmjs.com/package/mcp-handler) 2.x + `@modelcontextprotocol/server` 2.x
- Gemini: `@google/genai` 3.x

## Ferramenta `analyze_video`

| Parâmetro | Tipo | Descrição |
| --- | --- | --- |
| `video_url` | string (obrigatório) | Link **HTTPS** direto para MP4, MOV, WebM, MP3, WAV, AAC, OGG ou FLAC. |
| `roteiro` | string (opcional, até 20 000 caracteres) | Roteiro, texto de referência ou instruções para orientar as perguntas. |
| `objetivo` | string (opcional, até 4 000 caracteres) | O que as perguntas devem avaliar. |
| `num_perguntas` | inteiro 1–30 (padrão 10) | Quantidade de perguntas. |

Retorno: resumo do conteúdo e lista de perguntas, cada uma com tipo, trecho/tempo (`mm:ss`) que a fundamenta e resposta esperada. Se o Gemini responder fora do formato esperado, o texto bruto é devolvido.

O servidor remoto **não** lê arquivos que estão só no celular/PC: o arquivo precisa estar num endereço HTTPS direto acessível publicamente. Links que exigem login não funcionam.

## Variáveis de ambiente

Defina em **Vercel → Project → Settings → Environment Variables** (e em `.env.local` apenas no desenvolvimento). Nunca versione valores reais.

| Variável | Obrigatória | Padrão | Observação |
| --- | --- | --- | --- |
| `GEMINI_API_KEY` | sim | – | Chave do Google AI Studio. Só existe no servidor. |
| `MCP_ACCESS_TOKEN` | sim | – | Mínimo de **32 caracteres**; gere com `openssl rand -hex 32`. Com valor ausente ou fraco o endpoint responde 503 (falha fechada). |
| `GEMINI_MODEL` | não | `gemini-3.8-flash` | Nome do modelo; confirme que sua chave tem acesso. |
| `MAX_MEDIA_MB` | não | `100` | Tamanho máximo do arquivo (1–200). |
| `ANALYSES_PER_HOUR` | não | `20` | Limite de análises por hora, por instância. |
| `MAX_CONCURRENT_ANALYSES` | não | `2` | Análises simultâneas, por instância. |
| `FAILED_AUTH_PER_MINUTE` | não | `10` | Tentativas com token inválido por IP antes de responder 429. |

## Segurança

- **Bearer Token** comparado em tempo constante (hash SHA-256 + `timingSafeEqual`); sem cache (`Cache-Control: no-store`); bloqueio por IP após tentativas inválidas.
- **Proteção contra SSRF**: somente HTTPS e porta 443; sem credenciais na URL; recusa `localhost`, nomes internos e IPs privados/loopback/link-local/metadados de nuvem/CGNAT/multicast (IPv4, IPv6 e IPv4 mapeado em IPv6). O DNS é resolvido **no momento da conexão** e a conexão só ocorre se **todos** os endereços forem públicos (evita DNS rebinding). Redirecionamentos são seguidos manualmente (máx. 3) e **cada destino é revalidado**.
- **Validação do tipo de mídia** pelos primeiros bytes do arquivo, não só pelo `Content-Type` do servidor remoto.
- **Limites**: tamanho (padrão 100 MB, verificado no cabeçalho e durante o streaming), tempo de download (90 s), processamento no Gemini (120 s) e orçamento total (270 s), corpo da requisição (256 KB), análises por hora e concorrência.
- **Privacidade**: o arquivo temporário local e o arquivo no Gemini Files API são apagados ao fim de cada análise (o Google também expira arquivos em 48 h). O vídeo é enviado ao Google; verifique as políticas de retenção antes de usar material sensível.
- Erros devolvidos ao cliente são mensagens controladas; chaves e detalhes internos não são enviados nem registrados em log.

### Limitação do rate limiting

Em serverless cada instância tem memória própria, então `ANALYSES_PER_HOUR`, `MAX_CONCURRENT_ANALYSES` e o bloqueio por IP são **melhor esforço por instância**. Para um teto global, adicione uma regra de **Rate Limiting no Vercel Firewall** para `/api/mcp` (disponibilidade e quantidade de regras dependem do plano) e, no Google AI Studio, defina cotas/orçamento para a chave.

## Desenvolvimento local

```bash
npm install            # requer Node.js 24.x (também funciona no 22)
cp .env.example .env.local   # preencha GEMINI_API_KEY e MCP_ACCESS_TOKEN
npm run dev
```

Verificações:

```bash
npm run lint
npm run typecheck
npm test               # testes unitários e do endpoint MCP
npm run build
npm run check          # tudo acima em sequência
```

Teste ponta a ponta com um cliente MCP real (com o servidor rodando via `npm run build && npm start -- -p 3100`):

```bash
BASE_URL=http://localhost:3100/api/mcp MCP_ACCESS_TOKEN=<seu token> npm run e2e
```

## Deploy na Vercel

1. Importe o repositório. O `package.json` fixa `engines.node = 24.x`.
2. Cadastre as variáveis de ambiente acima (Production e Preview).
3. **Deployment Protection**: por padrão, a *Standard Protection* protege previews **e a URL de produção gerada (`*.vercel.app`)**, e clientes MCP não conseguem passar pelo login da Vercel (recebem 401/HTML). Escolha uma opção:
   - desativar a *Vercel Authentication* para o projeto (o endpoint continua protegido pelo Bearer Token); ou
   - usar um **domínio personalizado** de produção (domínios personalizados de produção não são cobertos pela Standard Protection); ou
   - usar *Protection Bypass for Automation* e colocar o segredo na URL do cliente: `https://SEU-DOMINIO/api/mcp?x-vercel-protection-bypass=SEGREDO` (o segredo fica na configuração do cliente; trate-o como credencial).
4. Plano **Hobby** (com Fluid Compute): memória de 2 GB / 1 vCPU e duração máxima de 300 s, que é o valor configurado em `maxDuration`. Vídeos grandes e longos podem não terminar nesse prazo; nesse caso a ferramenta devolve erro claro.
5. Endpoint final: `https://SEU-DOMINIO/api/mcp`.

## Conectar um cliente MCP

Use transporte **Streamable HTTP** com cabeçalho `Authorization: Bearer SEU_MCP_ACCESS_TOKEN`. Exemplo genérico:

```json
{
  "mcpServers": {
    "gemini-video-questions": {
      "url": "https://SEU-DOMINIO/api/mcp",
      "headers": { "Authorization": "Bearer SEU_MCP_ACCESS_TOKEN" }
    }
  }
}
```

A sintaxe exata depende do cliente. Para clientes que só falam stdio, use `npx mcp-remote https://SEU-DOMINIO/api/mcp --header "Authorization: Bearer ..."`.

## Limitações conhecidas

- Nunca foi executada uma chamada real ao Gemini (não há chave no ambiente de desenvolvimento); o fluxo upload → processamento → geração é coberto por testes com dublês e pelo tipo/API do `@google/genai` 3.7.0.
- O nome de modelo padrão (`gemini-3.8-flash`) vem da página oficial de modelos, não de uma chamada real; ajuste `GEMINI_MODEL` se sua chave usar outro.
- Áudio `.m4a` é enviado como `audio/mp4`; se o Gemini rejeitar esse MIME, converta para AAC/MP3.
- O limite de 100 MB e o orçamento de 270 s são conservadores para o Hobby.
