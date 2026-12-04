# Planejamento por sprints

Plano de evolução do kuebot em sprints de **1 semana**, pensado para duas pessoas com tempo parcial.

**Fluxo de branches:** o trabalho de cada sprint entra na branch `development`. Depois de testado no bot de verdade, vai para a `main`.

| Sprint | Tema | Status |
|---|---|---|
| [S1](#sprint-1--estabilidade) | Estabilidade | 🧪 Código pronto na `development`, falta testar no bot de verdade |
| [S2](#sprint-2--base-para-crescer) | Base para crescer | ⏳ A fazer |
| [S3](#sprint-3--comandos-de-mídia-rápidos) | Comandos de mídia rápidos | ⏳ A fazer |
| [S4](#sprint-4--organização-da-turma) | Organização da turma | ⏳ A fazer |
| [S5](#sprint-5--extras-e-polimento) | Extras e polimento | ⏳ A fazer |

A ordem importa: a **S2** reorganiza os comandos, e é isso que deixa a S3 em diante rápidas de fazer.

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
| Testar a publicação do calendário no Outlook (link `.ics`) | Sabemos se a S4 pode usar o calendário | ⏳ |
| Pedir à TI do CPS a aprovação de um app com `EduAssignments.ReadBasic` | Pedido enviado | ⏳ |

### O que mudou no código

- **[src/converter.js](../src/converter.js):** `runFfmpeg` encerra o processo depois de `FFMPEG_TIMEOUT_MS` e lança `FfmpegTimeoutError`.
- **[index.js](../index.js):**
  - A fila conta os pedidos de cada pessoa (`MAX_PENDING_PER_USER`) e tem um limite total (`MAX_QUEUE`).
  - Cada pedido tem tempo máximo (`JOB_TIMEOUT_MS`).
  - `downloadFrom()` recusa mídias acima de `MAX_MEDIA_MB` antes de baixar.
  - Ao desconectar, o bot fecha o navegador antes de reabrir.
- **[src/access.js](../src/access.js):**
  - O estado agora fica em `BOT_DATA_DIR/bot-estado.json`. O arquivo antigo, da pasta do projeto, é **movido sozinho** na primeira execução.
  - A gravação é atômica.
- **[README.md](../README.md):** documenta as novas variáveis.

O `package-lock.json` também mudou: o `npm install` acertou a versão do pacote no lockfile e incluiu o `node-webpmux`, que estava faltando.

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
- [ ] Com o tempo limite curto (`FFMPEG_TIMEOUT_MS=2000 npm start`, ou `set FFMPEG_TIMEOUT_MS=2000&& npm start` no CMD), um vídeo longo recebe "⌛ Essa mídia demorou demais…" e o próximo pedido é processado normalmente
- [ ] Quem já tinha um `bot-estado.json` na pasta do projeto: o log mostra "Estado do bot movido para…" e os chats ligados continuam ligados
- [ ] No servidor, depois de uma desconexão (ou de desconectar o aparelho pelo celular), `ps aux | grep chrome` mostra só um Chrome do bot

Se algo falhar, anote o comando, a mídia usada e o log do terminal.

### Novas variáveis de ambiente

| Variável | Padrão | O que faz |
|---|---|---|
| `MAX_PENDING_PER_USER` | `2` | Pedidos na fila por pessoa |
| `MAX_QUEUE` | `20` | Pedidos esperando na fila, no total |
| `MAX_MEDIA_MB` | `30` | Tamanho máximo da mídia (MB) |
| `FFMPEG_TIMEOUT_MS` | `90000` | Tempo máximo de cada execução do FFmpeg |
| `JOB_TIMEOUT_MS` | `300000` | Tempo máximo de um pedido inteiro |

---

## Sprint 2 — Base para crescer

**Objetivo:** adicionar um comando novo vira criar um arquivo.

| Tarefa | Pronto quando |
|---|---|
| Pasta `src/commands/`, com um arquivo por comando (`names`, `category`, `help`, `ownerOnly`, `run`) | O `index.js` só carrega os comandos e trata os eventos |
| `ctx` com `reply`, `getMedia`, `sendSticker` etc. | Nenhum comando acessa o `client` diretamente |
| `!menu` gerado pelos metadados dos comandos | O texto fixo `MENU` deixa de existir |
| Testes com `node:test` (`parseOptions`, `parseDuration`, `wrapText`, `loudestWindowStart`, `oggOpusSeconds`) | `npm test` passa |
| GitHub Action rodando `npm test` em cada push e PR | Aparece um ✅ ou ❌ no PR |
| `.env.example` comentado | Todas as variáveis do `config.js` estão documentadas |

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

## Sprint 3 — Comandos de mídia rápidos

**Objetivo:** mostrar a nova estrutura funcionando. Todos esses comandos usam só o FFmpeg e o sharp, que o bot já tem, então não precisam de dependência nova.

| Comando | O que faz |
|---|---|
| `!reverso`, `!acelerar 2x`, `!lento` | Efeitos em vídeo e figurinha animada |
| `!girar`, `!espelhar` | Transformações simples |
| `!meme topo \| base` | Texto em cima e embaixo da imagem (reaproveita o `captionOverlay`) |
| `!audio` | Extrai o áudio de um vídeo para mp3 |
| `!info` | Tempo ligado, tamanho da fila, memória usada e versão do WhatsApp Web |

Os comandos são independentes, então dá para dividir entre as duas pessoas sem conflito.

---

## Sprint 4 — Organização da turma

**Objetivo:** o bot ajuda no dia a dia da escola.

| Tarefa | Depende de |
|---|---|
| `!atividades`: lê um calendário `.ics` e lista as atividades agrupadas por turma | Teste de publicação do calendário (S1) |
| `!lembrete 18h estudar BD`: salvo em arquivo, sobrevive a reinícios | S2 |
| `!enquete Pergunta \| op1 \| op2`: enquete nativa do WhatsApp | S2 |

### Por que não integrar direto com o Teams

A forma oficial de ler as atividades do Teams é a API de Educação do Microsoft Graph. Testamos e o tenant do Centro Paula Souza **exige aprovação de administrador**, até para o Graph Explorer. Por isso o plano é:

1. **Calendário `.ics`:** as atividades são cadastradas num calendário (Outlook ou Google) com o título no formato `Turma: Atividade`. O bot lê o link `.ics` publicado, que fica guardado na variável `CALENDAR_ICS_URL`, nunca no repositório.
2. **Se não der para publicar o calendário:** a lista fica no próprio bot, com `!addatividade Turma | Título | Prazo`, `!atividades` e `!feita N`.
3. **Se a TI aprovar um app:** volta o plano original, com o Graph.

---

## Sprint 5 — Extras e polimento

| Tarefa |
|---|
| `!voz grossa/fina/robô` (filtros de áudio do FFmpeg) |
| `!juntar`: monta várias figurinhas numa grade |
| Configuração por grupo: comandos ligados, pacote e autor padrão |
| README atualizado com todos os comandos |

---

## Backlog (sem data)

- **Recursos com IA** (resumir a conversa, responder perguntas), chamando uma API externa. Antes, é preciso decidir o custo e avisar o grupo de que as mensagens iriam para um serviço de fora.
- **`!semfundo`:** precisa de um modelo de IA local, que não cabe num servidor de 1 GB.
- **Integração direta com o Teams:** só se a TI do CPS aprovar.

## Cuidados gerais

- **Usem um número secundário para o bot.** O whatsapp-web.js não é oficial, e o WhatsApp pode banir o número.
- **Evitem que o bot mande mensagens sem ser chamado em muitos grupos.** Isso também aumenta o risco de banimento.
