# Gemini Video Questions MCP

Servidor MCP remoto (Next.js + TypeScript, hospedado na Vercel) com duas ferramentas Gemini e cinco ferramentas adicionais do Nick Control quando a ponte remota estiver configurada:

- **`analyze_video`**: recebe um link HTTPS direto para um **vídeo ou áudio**, envia o arquivo ao **Gemini Files API** e devolve **perguntas fundamentadas no conteúdo**, opcionalmente guiadas por um roteiro.
- **`generate_audio`**: gera **narração por IA** com o **Gemini TTS** e entrega um **WAV** por link temporário e criptografado, **sem nenhum armazenamento externo**.

- Endpoint MCP: `POST /api/mcp` (Streamable HTTP, sem estado)
- Autenticação: `Authorization: Bearer <MCP_ACCESS_TOKEN>`
- Biblioteca MCP: [`mcp-handler`](https://www.npmjs.com/package/mcp-handler) 2.x + `@modelcontextprotocol/server` 2.x
- Gemini: `@google/genai` 3.x

## Integração Nick Control

A ponte é opcional e não substitui a geração de áudio nem a análise de vídeo. Para habilitá-la, configure `NICK_CONTROL_MCP_URL`, `NICK_CONTROL_MCP_BEARER_TOKEN` e, se a Deployment Protection do Nick Control exigir, `NICK_CONTROL_VERCEL_BYPASS` nas variáveis de ambiente da Vercel deste projeto.

A ponte encaminha somente as cinco ferramentas conhecidas para o endpoint `/api/mcp` do Nick Control. Os segredos permanecem no servidor. A entrega de WhatsApp do Nick Control continua simulada na Mission 001; solicitações de aprovação seguem o modelo request-and-poll.

Consulte [docs/NICK_CONTROL_BRIDGE.md](docs/NICK_CONTROL_BRIDGE.md) para configurar Preview e Production com segurança.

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
2. O servidor monta um **link sem estado**: `https://SEU-DOMINIO/api/audio?t=<token>`. O token carrega os **parâmetros** da narração (texto, voz, estilo, idioma, velocidade, validade) comprimidos e cifrados com **AES-256-GCM**; a chave é derivada (HKDF) de `MCP_ACCESS_TOKEN`. Quem recebe o link não lê o texto, não consegue alterá-lo (o GCM autentica tudo) e girar o `MCP_ACCESS_TOKEN` invalida todos os links. O link **expira** (padrão 60 min).
3. O WAV fica num **cache em memória** da instância (LRU, TTL, teto de 64 MB). Nenhum arquivo é gravado em disco nem em serviço externo.
4. Ao abrir o link, `/api/audio` serve o WAV por **streaming** (sem o limite de 4,5 MB de resposta da Vercel), como `attachment`, sem cache. Se o link cair em outra instância (ou a instância foi reciclada) e o cache não tiver o áudio, ele é **regenerado** a partir dos parâmetros do link (uma nova chamada ao Gemini, sujeita à mesma cota/concorrência; a voz pode variar levemente).
5. O resultado da ferramenta traz apenas texto com o link. Nada de base64, nada de `resource_link`.

**Segurança do link:** é uma *capability URL*: quem tem o link baixa o áudio até expirar, mas só este servidor consegue criar links válidos, nunca há listagem nem acesso a arquivos arbitrários, tokens inválidos/adulterados/expirados recebem 404 e o IP é limitado (429). O Bearer do MCP **não** é exigido no download, porque o navegador não o envia; por isso o link tem validade curta. Se `*.vercel.app` estiver sob Deployment Protection, o navegador precisa estar logado na Vercel (ou use domínio próprio de produção).

Abra o link no navegador e use "Baixar" para salvar o WAV.

A sintaxe exata depende do cliente. Para clientes que só falam stdio, use `npx mcp-remote https://SEU-DOMINIO/api/mcp --header "Authorization: Bearer ..."`.

## Limites do plano Hobby para `generate_audio`

- Functions: 300 s de duração máxima (a geração tem timeout de 200 s) e 2 GB de memória.
- **Custo zero na Vercel**: sem Blob, sem storage. A resposta do WAV é streaming (isenta do limite de 4,5 MB). Cada abertura de link que caia fora do cache regenera o áudio e conta na cota `AUDIO_PER_HOUR`.
- **Gemini TTS**: segundo a página oficial de preços, `gemini-3.8-flash-tts` e `gemini-3.8-flash-lite-tts` têm camada gratuita (Standard). Isso vale para chaves sem faturamento; se o projeto do Google Cloud da sua chave tiver faturamento ativado, o uso passa a ser cobrado (US$ 9/1M tokens de áudio até 31/12/2026). Use uma chave de projeto **sem** billing para garantir custo zero.

## Usar `generate_audio` no Claude Desktop

1. Adicione o servidor como conector personalizado apontando para `https://SEU-DOMINIO/api/mcp`, com o cabeçalho `Authorization: Bearer <MCP_ACCESS_TOKEN>` (mesmo método que você já usa para `analyze_video`).
2. Peça em linguagem natural, por exemplo: *"Use generate_audio para narrar este texto em português do Brasil, com a voz Charon, em tom documental e pausado: …"*.
3. O Claude responde com o **link do WAV**. Abra-o no navegador, ouça e use "Baixar". O link expira em 60 minutos por padrão; peça outro se vencer.
4. Se a ferramenta não aparecer, atualize/reconecte o conector (o Claude guarda a lista de ferramentas em cache por um tempo).

## Limitações conhecidas

- Nunca foi executada uma chamada real ao Gemini (não há credenciais no ambiente de desenvolvimento). `analyze_video` e `generate_audio` são cobertos por testes com dublês, e o corpo HTTP enviado pelo SDK do Gemini TTS é verificado com `fetch` simulado; a primeira chamada real é o teste final.
- TTS: o campo é enviado como `speechMetadata` (camelCase, como o SDK serializa; a doc o chama de `speech_metadata`). Sotaque regional não é controlado por `style` segundo a doc: o `language` é só uma dica. A voz `Kore` é o padrão da documentação, não uma escolha validada para pt-BR: ouça e ajuste.
- O Claude Desktop (conector por URL) não baixa nem toca arquivos: ele só mostra o link em texto, e o download é feito no navegador. Não foi possível testar o Claude Desktop real neste ambiente.
- Regeneração em cache miss gasta cota extra do Gemini e pode soar um pouco diferente do áudio original.
- O tamanho do texto no link é limitado (~7 KB de token); textos muito longos com muitos caracteres incomuns podem ser recusados com pedido para dividir.
- O nome de modelo padrão (`gemini-3.8-flash`) vem da página oficial de modelos, não de uma chamada real; ajuste `GEMINI_MODEL` se sua chave usar outro.
- Áudio `.m4a` é enviado como `audio/mp4`; se o Gemini rejeitar esse MIME, converta para AAC/MP3.
- O limite de 100 MB e o orçamento de 270 s são conservadores para o Hobby.
