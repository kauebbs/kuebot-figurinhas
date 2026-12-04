# Planejamento por sprints

**Objetivo:** tornar o kuebot o melhor bot de figurinhas para WhatsApp, estável, rápido e fácil de usar, e depois colocá-lo na mão de muita gente.

Cada sprint dura **1 semana**, pensando em duas pessoas com tempo parcial.

**Fluxo de branches:** o trabalho entra na branch `development`. Depois de testado no bot de verdade, vai para a `main`.

| Sprint | Tema | Status |
|---|---|---|
| [S1](#sprint-1--estabilidade) | Estabilidade | 🧪 Código pronto, falta testar no bot de verdade |
| [S2](#sprint-2--painel-web-e-observação) | Painel web e observação | 🚧 Painel e estatísticas prontos; faltam a verificação de saúde e o aviso para o dono |
| [S3](#sprint-3--base-para-crescer) | Base para crescer | ⏳ A fazer |
| [S4](#sprint-4--comandos-de-mídia) | Comandos de mídia | ⏳ A fazer |
| [S5](#sprint-5--lançamento-público) | Lançamento público e divulgação | ⏳ A fazer (o kit de divulgação já está pronto) |
| [S6](#sprint-6--biblioteca-de-figurinhas) | Biblioteca de figurinhas | ⏳ A fazer |
| [S7](#sprint-7--assistente-da-turma) | Assistente da turma | ⏳ A fazer |
| [S8](#sprint-8--extras-e-polimento) | Extras e polimento | ⏳ A fazer |

**Por que esta ordem:**
1. Primeiro o bot precisa aguentar o uso sem travar (S1).
2. Depois, vocês precisam enxergar o que acontece com ele (S2).
3. Em seguida, o código precisa aceitar comandos novos com facilidade (S3), e chegam os comandos novos (S4).
4. **Só depois disso vem o lançamento (S5).** Divulgar antes de o bot ser estável e observável gasta a primeira impressão das pessoas.

---

## Sprint 1 — Estabilidade

**Objetivo:** o bot não trava nem cai no servidor (e2-micro, 1 GB de RAM, `MAX_CONCURRENT=1`).

| Tarefa | Pronto quando | Status |
|---|---|---|
| Tempo limite no FFmpeg e no pedido inteiro | Um vídeo que trava o FFmpeg recebe ⌛ e a fila continua andando | ✅ |
| Limite de tamanho da mídia | Arquivo acima de 30 MB é recusado antes de ser baixado | ✅ |
| Limite de fila por pessoa e aviso de posição na fila | Ninguém acumula mais de 2 pedidos; quem espera vê quantos estão na frente | ✅ |
| Corrigir a reconexão | Depois de uma desconexão, só um Chrome continua rodando | ✅ |
| Mover `bot-estado.json` e `diagnostico.png` para o `BOT_DATA_DIR` | Nenhum arquivo de estado fica na pasta do projeto | ✅ |
| Testar a publicação do calendário no Outlook (link `.ics`) | Sabemos se a S7 pode usar o calendário | ⏳ |
| Pedir à TI do CPS a aprovação de um app com `EduAssignments.ReadBasic` | Pedido enviado | ⏳ |

### Como testar a S1

```bash
git fetch && git checkout development
npm install
npm start
```

> ⚠️ **Não use o mesmo número do bot "oficial" ao mesmo tempo.** Se o mesmo número estiver conectado em dois lugares, os dois bots respondem a cada comando. Pare o outro bot enquanto testa ou use um número de teste.

Para os testes de limite, mande os comandos **de outro número**. Os comandos do próprio número do bot não entram nos limites.

- [ ] `!fig` com uma foto e com um vídeo curto continuam funcionando
- [ ] `!figsom`, `!gif`, `!texto` e `!animado` continuam funcionando
- [ ] Um vídeo com **mais de 30 MB** recebe "📦 Arquivo grande demais…" sem travar o bot
- [ ] Três `!fig` seguidos: os dois primeiros são processados, o terceiro recebe ✋ e **um** aviso só
- [ ] Com um pedido rodando, outro número que manda `!fig` recebe "⏳ Na fila: N pedido(s) na sua frente"
- [ ] Com o tempo limite curto (`set FFMPEG_TIMEOUT_MS=2000&& npm start` no CMD), um vídeo longo recebe "⌛ Essa mídia demorou demais…" e o próximo pedido é processado normalmente
- [ ] Quem já tinha um `bot-estado.json` na pasta do projeto: o log mostra "Estado do bot movido para…" e os chats ligados continuam ligados
- [ ] No servidor, depois de uma desconexão, `ps aux | grep chrome` mostra só um Chrome do bot

---

## Sprint 2 — Painel web e observação

**Objetivo:** enxergar o que o bot está fazendo e controlá-lo sem precisar do terminal.

| Tarefa | Pronto quando | Status |
|---|---|---|
| Painel web com senha (`PANEL_PASSWORD`) | Abre em http://localhost:3000 e pede a senha | ✅ |
| QR Code no painel | Dá para conectar o WhatsApp sem olhar o terminal | ✅ |
| Ligar e desligar chats pelo painel | Botões funcionam e aparecem no `!status` | ✅ |
| Estatísticas de uso (`src/stats.js`), sem conteúdo nem números de telefone | `estatisticas.json` aparece na pasta de dados | ✅ |
| Gráficos no painel: comandos, sucesso, tempo médio, pedidos por hora e por dia | Os números batem com o `!stats` | ✅ |
| Logs no painel | As últimas linhas do terminal aparecem no painel | ✅ |
| `!stats` (só o dono) | Responde com o resumo de uso | ✅ |
| Verificação de saúde periódica: se o WhatsApp Web parar de responder, reinicia sozinho | Um travamento simulado se recupera sem ninguém mexer | ⏳ |
| Aviso para o dono: o bot manda mensagem para o próprio número quando cai e volta | A mensagem chega depois de um reinício | ⏳ |

### Como o painel funciona

- **[src/panel/server.js](../src/panel/server.js):** servidor HTTP do próprio Node, sem dependências novas.
- **[src/panel/public/](../src/panel/public/):** a página, em HTML, CSS e JS puros. Ela tem tema claro e escuro e funciona no celular.
- **[src/panel/qr.js](../src/panel/qr.js):** desenha o QR Code em SVG, usando o gerador que já vem no `qrcode-terminal`.
- **[src/stats.js](../src/stats.js)** e **[src/logbuffer.js](../src/logbuffer.js):** fornecem os dados que o painel mostra.

**Segurança:**
- O painel só liga se houver senha, e por padrão aceita conexões apenas do próprio computador (`127.0.0.1`).
- O login usa um cookie `HttpOnly` com `SameSite=Strict`. Depois de 5 senhas erradas, o acesso fica bloqueado por 15 minutos.
- A página tem CSP, as ações exigem um cabeçalho próprio e a mesma origem (proteção contra CSRF), e o tamanho das requisições é limitado.
- Nomes de grupos e logs são sempre mostrados como texto, nunca como HTML.
- No servidor, o acesso é por túnel SSH (veja o [HOSPEDAGEM.md](../HOSPEDAGEM.md#painel-web-no-servidor-opcional)).

### Como testar a S2

```bash
set PANEL_PASSWORD=uma-senha-de-teste&& npm start
```

- [ ] http://localhost:3000 pede a senha; com a senha errada aparece "Senha errada."
- [ ] Antes de conectar o WhatsApp, o QR Code aparece no painel e funciona quando escaneado pelo celular
- [ ] Depois de conectar, o estado muda para "Conectado"
- [ ] "Carregar conversas" lista os chats; ligar num chat faz o `!status` desse chat mostrar 🟢
- [ ] O botão "Desligar" de cada chat funciona
- [ ] Depois de alguns `!fig`, o painel e o `!stats` mostram os mesmos números
- [ ] Um pedido que falhou aparece em "Últimos pedidos" com o motivo
- [ ] O painel funciona no celular (pelo túnel ou na mesma máquina)

---

## Sprint 3 — Base para crescer

**Objetivo:** adicionar um comando novo vira criar um arquivo.

| Tarefa | Pronto quando |
|---|---|
| Pasta `src/commands/`, com um arquivo por comando (`names`, `category`, `help`, `ownerOnly`, `run`) | O `index.js` só carrega os comandos e trata os eventos |
| `ctx` com `reply`, `getMedia`, `sendSticker` etc. | Nenhum comando acessa o `client` diretamente |
| `!menu` gerado pelos metadados dos comandos | O texto fixo `MENU` deixa de existir |
| Testes com `node:test` (`parseOptions`, `parseDuration`, `wrapText`, `loudestWindowStart`, `oggOpusSeconds`, `stats`, rotas do painel) | `npm test` passa |
| GitHub Action rodando `npm test` em cada push e PR | Aparece um ✅ ou ❌ no PR |
| `.env.example` comentado | Todas as variáveis do `config.js` estão documentadas |
| Trocar os JSONs (estado e estatísticas) por SQLite (`node:sqlite`) | Os dados antigos são migrados sozinhos |
| Corrigir: ao trocar de uma versão fixada do WhatsApp Web para `latest`, a versão fixada continua em `client.options.webVersion` | `latest` carrega mesmo a versão mais recente |

> ⚠️ Esta sprint mexe em quase todo o `index.js`. **Só uma pessoa deve fazer a reorganização**, enquanto a outra cuida dos testes e do CI. Assim vocês evitam conflitos no git.

Formato proposto para cada comando:

```js
// src/commands/reverso.js
module.exports = {
    names: ['reverso', 'rev'],
    category: 'Converter',
    help: 'vídeo de trás pra frente',
    ownerOnly: false,
    async run(ctx, raw) { /* ... */ },
};
```

---

## Sprint 4 — Comandos de mídia

**Objetivo:** mais motivos para usar o bot. Todos estes comandos usam só o FFmpeg e o sharp, que o bot já tem.

| Comando | O que faz |
|---|---|
| `!reverso`, `!acelerar 2x`, `!lento` | Efeitos em vídeo e figurinha animada |
| `!girar`, `!espelhar` | Transformações simples |
| `!meme topo \| base` | Texto em cima e embaixo da imagem (reaproveita o `captionOverlay`) |
| `!audio` | Extrai o áudio de um vídeo para mp3 |
| `!info` | Tempo ligado, fila, memória e versão (como o painel, só que no WhatsApp) |
| Cache de figurinhas | Mídia repetida com as mesmas opções sai na hora (chave = hash do WhatsApp + opções) |

Os comandos são independentes, então dá para dividir entre as duas pessoas sem conflito.

---

## Sprint 5 — Lançamento público

**Objetivo:** abrir o bot para mais gente sem perder o número nem a estabilidade.

**Pré-requisitos:** S1 testada, a verificação de saúde da S2 pronta e, de preferência, a S4 entregue.

| Tarefa | Pronto quando |
|---|---|
| **Número dedicado** para o bot público (um chip só para ele, nunca o número pessoal) | O bot público roda num número separado |
| Decidir o modo público: `!ligar tudo` (todas as conversas) ou ligar grupo a grupo | Decisão registrada aqui |
| Mensagem de boas-vindas curta quando alguém manda a primeira mensagem ou `!menu` | Quem chega sabe usar em 10 segundos |
| Ajustar os limites para o uso público (`MAX_PENDING_PER_USER`, `MAX_QUEUE`, `MAX_MEDIA_MB`) com base no painel | Fila e memória sob controle nos horários de pico |
| Aplicar o [kit de divulgação](DIVULGACAO.md) | Textos publicados nos canais escolhidos |
| Acompanhar as métricas de lançamento pelo painel (ver abaixo) | Revisão depois de 1 semana |

**Métricas para acompanhar nas 2 primeiras semanas:**
- pedidos por dia e o horário de pico;
- taxa de sucesso por comando (meta: acima de 90%);
- tempo médio do `!fig` (meta: abaixo de 5 s);
- quantos pedidos esbarram na fila cheia (✋ e 😵).

> ⚠️ **Risco de banimento.** O whatsapp-web.js não é oficial. Quanto mais conversas, maior o risco. **Nunca** mandem mensagens em massa nem mensagens que ninguém pediu, e tenham um número reserva preparado.

---

## Sprint 6 — Biblioteca de figurinhas

**Objetivo:** cada grupo monta o próprio acervo, o que dá motivo para continuar usando o bot.

| Tarefa | Pronto quando |
|---|---|
| `!salvar gato bravo`: guarda a figurinha respondida, com etiquetas, no acervo do grupo | Aparece no `!buscar` |
| `!buscar gato`: devolve as figurinhas salvas que combinam com a busca | Até 5 resultados, sem spam |
| `!pacote memes`: manda uma coleção inteira | Funciona com limite de quantidade |
| `!apagar`: remove uma figurinha do acervo (quem salvou ou o dono) | — |

---

## Sprint 7 — Assistente da turma

**Objetivo:** o bot ajuda no dia a dia da escola.

| Tarefa | Depende de |
|---|---|
| `!atividades`: lê um calendário `.ics` e lista as atividades agrupadas por turma | Teste de publicação do calendário (S1) |
| `!lembrete 18h estudar BD`: salvo no banco, sobrevive a reinícios | S3 |
| `!enquete Pergunta \| op1 \| op2`: enquete nativa do WhatsApp | S3 |
| `!aula`: aula atual e a próxima, a partir de uma grade horária cadastrada | S3 |
| Resumo semanal automático do que vence na semana, **opcional e ligado por grupo** | S3 |

### Por que não integrar direto com o Teams

A forma oficial de ler as atividades do Teams é a API de Educação do Microsoft Graph. Testamos e o tenant do Centro Paula Souza **exige aprovação de administrador**, até para o Graph Explorer. Por isso o plano é:

1. **Calendário `.ics`:** as atividades são cadastradas num calendário (Outlook ou Google) com o título no formato `Turma: Atividade`. O bot lê o link `.ics` publicado, que fica na variável `CALENDAR_ICS_URL`, nunca no repositório.
2. **Se não der para publicar o calendário:** a lista fica no próprio bot, com `!addatividade Turma | Título | Prazo`, `!atividades` e `!feita N`.
3. **Se a TI aprovar um app:** volta o plano original, com o Graph.

---

## Sprint 8 — Extras e polimento

| Tarefa |
|---|
| `!voz grossa/fina/robô` (filtros de áudio do FFmpeg) |
| `!juntar`: monta várias figurinhas numa grade |
| Configuração por grupo: comandos ligados, pacote e autor padrão |
| Imagem Docker para o deploy |
| README atualizado com todos os comandos |

---

## Backlog (sem data)

- **Recursos com IA** (`!transcrever` áudio, resumir a conversa), chamando uma API externa. Antes, é preciso decidir o custo e avisar o grupo de que as mensagens iriam para um serviço de fora.
- **`!semfundo`:** precisa de um modelo de IA local, que não cabe num servidor de 1 GB.
- **Integração direta com o Teams:** só se a TI do CPS aprovar.
- **Ramo empresarial** (figurinhas de marca e de eventos, assistente para escolas): só com a API oficial do WhatsApp (Cloud API da Meta), CNPJ e cuidados com a LGPD. Antes de construir, validar com 3 a 5 possíveis clientes.

## Cuidados gerais

- **Usem um número secundário para o bot.** O whatsapp-web.js não é oficial, e o WhatsApp pode banir o número.
- **Evitem que o bot mande mensagens sem ser chamado.** Isso aumenta o risco de banimento.
- **Não guardem o conteúdo das mensagens** nem números de telefone nas estatísticas. Hoje o bot guarda só contagens e tempos, e deve continuar assim.
