# Gemini Video Questions MCP

Servidor MCP remoto (Next.js + TypeScript, hospedado na Vercel) com duas ferramentas:

- **`analyze_video`**: recebe um link HTTPS direto para um **vídeo ou áudio**, envia o arquivo ao **Gemini Files API** e devolve **perguntas fundamentadas no conteúdo**, opcionalmente guiadas por um roteiro.
- **`generate_audio`**: gera **narração por IA** com o **Gemini TTS** e entrega um **WAV** por link temporário e assinado.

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

## Ferramenta `generate_audio` (Gemini TTS)

Modelo padrão: **`gemini-3.8-flash-tts`** (alternativa mais barata: `gemini-3.8-flash-lite-tts`, via `GEMINI_TTS_MODEL`). O `gemini-3.1-flash-tts-preview` foi **aposentado em 17/11/2026** (página de descontinuações do Gemini API) e não deve ser usado. Usa a **Gemini API** (`@google/genai` + `GEMINI_API_KEY`), não a Vertex AI nem a Cloud Text-to-Speech.

| Parâmetro | Tipo | Descrição |
| --- | --- | --- |
| `text` | string (obrigatório, até 4 000 caracteres) | Texto narrado **palavra por palavra**. Aceita `<short pause>` e `<long pause>`; ênfase com MAIÚSCULAS e pontuação. Não coloque instruções aqui. |
| `style` | string (opcional, até 500) | Interpretação vocal: "narração cinematográfica, grave e pausada", "voz acolhedora e institucional", "tom documental", "emocionada, quase sussurrando"… |
| `voice` | uma das 30 vozes (padrão `Kore`) | Zephyr, Puck, Charon, Kore, Fenrir, Leda, Orus, Aoede, Callirrhoe, Autonoe, Enceladus, Iapetus, Umbriel, Algieba, Despina, Erinome, Algenib, Rasalgethi, Laomedeia, Achernar, Alnilam, Schedar, Gacrux, Pulcherrima, Achird, Zubenelgenubi, Vindemiatrix, Sadachbia, Sadaltager, Sulafat. |
| `language` | string (opcional) | Ex.: `pt-BR`. O modelo detecta o idioma pelo texto; este campo vira uma dica no `style`. |
| `audio_format` | `wav` (padrão) | Por enquanto só WAV (PCM 16-bit, 24 kHz, mono). |
| `speed` | número 0,5–2 (opcional) | Não existe parâmetro numérico no modelo: vira uma instrução de ritmo ("slowly", "rapidly") e é **aproximada**. |

Como o modelo trata `text` como transcrição literal, o estilo, o ritmo e o idioma seguem em `speech_metadata.style` (campo separado), nunca misturados ao texto, senão seriam lidos em voz alta.

### Como o áudio chega ao usuário

Pesquisei o suporte a arquivos no Claude: o download nativo de arquivos por conectores MCP (extensão `io.modelcontextprotocol/files`) só vale para conectores **publicados no Connectors Directory**, com hosts aprovados pela Anthropic e MCP 2026-07-28; para um conector adicionado por URL, o Claude **descarta** os arquivos do resultado. Retornar o WAV em base64 também não serve (estoura o contexto e não vira arquivo baixável). Por isso a entrega é por **link temporário**:

1. O Gemini devolve o WAV (24 kHz, mono, 16-bit). Se vier PCM cru, o servidor monta o cabeçalho WAV e valida o arquivo.
2. O WAV é gravado em um **Vercel Blob privado** (nome aleatório de 128 bits, sem sobrescrita).
3. O servidor gera uma **URL assinada de leitura**, escopada àquele único arquivo, que **expira** (padrão 60 min) e é servida direto pelo CDN do Blob (sem passar pelas Functions, então não há limite de 4,5 MB nem interferência da Deployment Protection).
4. O resultado da ferramenta traz o link em texto e um `resource_link` MCP. Nada de base64.
5. Limpeza: ao expirar o link o arquivo é apagado (limpeza a cada 10 min por instância) e, como garantia, o blob tem `ttlDays: 1`.

O arquivo nunca fica público de forma irrestrita: quem não tem o link assinado não lê, e o link morre sozinho. Quem tiver o link pode abrir/baixar enquanto ele for válido. Abra-o no navegador e use "Baixar" para salvar o WAV.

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
| `BLOB_STORE_ID` / `BLOB_READ_WRITE_TOKEN` | para `generate_audio` | – | Criados ao **conectar um Vercel Blob privado** ao projeto (Storage → Create → Blob → **Private**, ambientes Production e Preview). Na Vercel o SDK autentica por OIDC; sem Blob, `generate_audio` responde com erro claro e `analyze_video` segue normal. |
| `GEMINI_TTS_MODEL` | não | `gemini-3.8-flash-tts` | Modelo de TTS (ex.: `gemini-3.8-flash-lite-tts`). |
| `TTS_MAX_CHARS` | não | `4000` | Tamanho máximo do texto (200–8000). O modelo aceita até 8 192 tokens de entrada e 16 384 de saída. |
| `AUDIO_PER_HOUR` | não | `30` | Limite de áudios por hora, por instância. |
| `MAX_CONCURRENT_AUDIO` | não | `2` | Gerações simultâneas, por instância. |
| `AUDIO_LINK_TTL_MIN` | não | `60` | Validade do link de download (5–720 min). |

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

## Limites do plano Hobby para `generate_audio`

- Functions: 300 s de duração máxima (a geração tem timeout de 200 s e o upload, 40 s) e 2 GB de memória.
- **Vercel Blob (Hobby)**: 1 GB de armazenamento, 2 000 operações avançadas e 10 000 simples por mês, e 10 GB de transferência. Cada áudio usa algumas operações avançadas (upload, TTL e a limpeza periódica), então são centenas de áudios por mês, não milhares. Ao exceder, o Blob fica bloqueado por até 30 dias (sem cobrança). Cada WAV de 1 minuto tem ~2,9 MB, e os arquivos são apagados em até ~1 h.

## Usar `generate_audio` no Claude Desktop

1. Adicione o servidor como conector personalizado apontando para `https://SEU-DOMINIO/api/mcp`, com o cabeçalho `Authorization: Bearer <MCP_ACCESS_TOKEN>` (mesmo método que você já usa para `analyze_video`).
2. Peça em linguagem natural, por exemplo: *"Use generate_audio para narrar este texto em português do Brasil, com a voz Charon, em tom documental e pausado: …"*.
3. O Claude responde com o **link do WAV**. Abra-o no navegador, ouça e use "Baixar". O link expira em 60 minutos por padrão; peça outro se vencer.
4. Se a ferramenta não aparecer, atualize/reconecte o conector (o Claude guarda a lista de ferramentas em cache por um tempo).

## Limitações conhecidas

- Nunca foi executada uma chamada real ao Gemini nem ao Vercel Blob (não há credenciais no ambiente de desenvolvimento). `analyze_video` e `generate_audio` são cobertos por testes com dublês, e o corpo HTTP enviado pelo SDK do Gemini TTS é verificado com `fetch` simulado; a primeira chamada real é o teste final.
- TTS: o campo é enviado como `speechMetadata` (camelCase, como o SDK serializa; a doc o chama de `speech_metadata`). Sotaque regional não é controlado por `style` segundo a doc: o `language` é só uma dica. A voz `Kore` é o padrão da documentação, não uma escolha validada para pt-BR: ouça e ajuste.
- O link assinado abre o WAV no navegador; se o Blob o servir inline em vez de forçar download, use o botão "Baixar" do player.
- O nome de modelo padrão (`gemini-3.8-flash`) vem da página oficial de modelos, não de uma chamada real; ajuste `GEMINI_MODEL` se sua chave usar outro.
- Áudio `.m4a` é enviado como `audio/mp4`; se o Gemini rejeitar esse MIME, converta para AAC/MP3.
- O limite de 100 MB e o orçamento de 270 s são conservadores para o Hobby.
