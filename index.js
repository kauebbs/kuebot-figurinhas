// Primeiro de tudo: guarda as linhas do console para o painel web mostrar
const logs = require('./src/logbuffer');
logs.install();

const { Client, LocalAuth, MessageMedia } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const fs = require('fs');
const path = require('path');
const config = require('./src/config');
const conv = require('./src/converter');
const { parseOptions, parseCommand, normalize } = require('./src/parse');
const access = require('./src/access');
const { downloadMyInstants, findMyInstantsUrl, MyInstantsError } = require('./src/myinstants');
const { sendSoundSticker: sendRealSoundSticker, SoundStickerError, oggOpusSeconds } = require('./src/soundsticker');
const stats = require('./src/stats');
const panel = require('./src/panel/server');
const { version: BOT_VERSION } = require('./package.json');

const P = config.prefix;

// Estado da conexão, para o painel web
const bot = {
    state: 'iniciando', // iniciando | qr | autenticado | pronto | desconectado
    stateAt: Date.now(),
    qr: null,
    qrAt: 0,
    waVersion: null,
};
function setState(state) {
    bot.state = state;
    bot.stateAt = Date.now();
    if (state !== 'qr') bot.qr = null;
}

// ---------------------------------------------------------------------------
// Navegador: o Chromium que vem com o puppeteer não envia vídeos (sem H.264).
// Se o Google Chrome (ou Edge) estiver instalado, usamos ele para poder mandar GIFs.
// ---------------------------------------------------------------------------

function findChrome() {
    if (config.chromePath) return config.chromePath.toLowerCase() === 'none' ? null : config.chromePath;
    const local = process.env.LOCALAPPDATA || '';
    const candidates = [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        path.join(local, 'Google\\Chrome\\Application\\chrome.exe'),
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/usr/bin/google-chrome',
        '/usr/bin/google-chrome-stable',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
    ];
    return candidates.find((p) => p && fs.existsSync(p)) || null;
}

let chromePath = findChrome();

// Sessão e cache ficam FORA da pasta do projeto (que está no OneDrive):
// o OneDrive sincronizando os arquivos do navegador deixa o WhatsApp Web lentíssimo.
fs.mkdirSync(config.dataDir, { recursive: true });

// Opções extras do navegador para servidores pequenos (ex.: Google Cloud e2-micro, 1 GB)
function browserArgs() {
    const args = [];
    if (process.platform === 'linux') {
        args.push('--disable-dev-shm-usage', '--disable-gpu');
        // O Chrome não abre como root sem isto (em servidor, prefira um usuário comum)
        if (typeof process.getuid === 'function' && process.getuid() === 0) args.push('--no-sandbox');
    }
    if (config.lowMemory) {
        args.push(
            '--no-first-run', '--no-default-browser-check', '--disable-extensions',
            '--disable-background-networking', '--disable-component-update',
            '--disable-sync', '--mute-audio', '--renderer-process-limit=2',
        );
    }
    return args;
}

// Qual versão do WhatsApp Web carregar (ver waWebVersions em src/config.js)
function applyWebVersion(version) {
    if (!version || version === 'latest') {
        client.options.webVersionCache = { type: 'local', path: path.join(config.dataDir, 'cache') };
        bot.waVersion = 'mais recente';
        return 'mais recente';
    }
    bot.waVersion = version;
    client.options.webVersion = version;
    client.options.webVersionCache = { type: 'remote', remotePath: config.waWebVersionUrl, strict: true };
    return version;
}

const client = new Client({
    authStrategy: new LocalAuth({ dataPath: path.join(config.dataDir, 'sessao') }),
    webVersionCache: { type: 'local', path: path.join(config.dataDir, 'cache') },
    authTimeoutMs: config.loadTimeoutMs,
    puppeteer: {
        headless: config.headless,
        args: browserArgs(),
        ...(chromePath ? { executablePath: chromePath } : {}),
    },
});

// ---------------------------------------------------------------------------
// Fila: evita travar o PC se chegarem muitos vídeos de uma vez.
// Cada pessoa pode ter poucos pedidos pendentes, e cada pedido tem tempo máximo.
// ---------------------------------------------------------------------------

class JobTimeoutError extends Error {}

let running = 0;
const queue = [];
const pendingBy = new Map(); // quem pediu -> pedidos esperando ou rodando
const warned = new Set();    // quem já foi avisado de que passou do limite

const pendingOf = (key) => pendingBy.get(key) || 0;

function release(key) {
    const n = pendingOf(key) - 1;
    if (n > 0) pendingBy.set(key, n);
    else {
        pendingBy.delete(key);
        warned.delete(key);
    }
}

// Se o pedido passar do tempo, a fila anda mesmo assim (o trabalho preso é abandonado)
function withTimeout(promise, ms) {
    if (!(ms > 0)) return promise;
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new JobTimeoutError(`pedido passou de ${Math.round(ms / 1000)}s`)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function enqueue(fn, key) {
    pendingBy.set(key, pendingOf(key) + 1);
    return new Promise((resolve, reject) => {
        queue.push({ fn, key, resolve, reject });
        pump();
    });
}

function pump() {
    while (running < config.maxConcurrent && queue.length) {
        const job = queue.shift();
        running++;
        withTimeout(Promise.resolve().then(job.fn), config.jobTimeoutMs)
            .then(job.resolve, job.reject)
            .finally(() => { running--; release(job.key); pump(); });
    }
}

// Quem mandou a mensagem (num grupo, "from" é o grupo e "author" é a pessoa)
function senderOf(message) {
    return message.fromMe ? 'dono' : (message.author || message.from);
}

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

const MAX_MEDIA_BYTES = config.maxMediaMB * 1024 * 1024;
const tooBig = () => new UserError(`📦 Arquivo grande demais (máx. ${config.maxMediaMB} MB). Mande um vídeo mais curto ou corte um trecho antes.`);

// Baixa a mídia de uma mensagem, recusando arquivos grandes ANTES de baixar
// (o tamanho vem do WhatsApp em _data.size; se não vier, confere depois de baixar)
async function downloadFrom(source) {
    const declared = Number(source._data && source._data.size) || 0;
    if (declared > MAX_MEDIA_BYTES) throw tooBig();
    const media = await source.downloadMedia();
    if (!media || !media.data) throw new UserError('Não consegui baixar essa mídia. Tente enviar de novo.');
    const buffer = Buffer.from(media.data, 'base64');
    if (buffer.length > MAX_MEDIA_BYTES) throw tooBig();
    // Não guarda o base64: só o buffer (economiza memória em vídeos)
    return { buffer, mimetype: media.mimetype || '' };
}

// Pega a mídia da própria mensagem ou da mensagem respondida
async function getMedia(message) {
    let source = null;
    if (message.hasMedia) source = message;
    else if (message.hasQuotedMsg) {
        const quoted = await message.getQuotedMessage();
        if (quoted && quoted.hasMedia) source = quoted;
    }
    if (!source) return null;
    return downloadFrom(source);
}

// Baixa a mídia da própria mensagem E a da mensagem respondida (para combinar foto + áudio)
async function getAllMedia(message) {
    const sources = [];
    if (message.hasMedia) sources.push(message);
    if (message.hasQuotedMsg) {
        const quoted = await message.getQuotedMessage();
        if (quoted && quoted.hasMedia) sources.push(quoted);
    }
    const out = [];
    for (const src of sources) {
        const input = await downloadFrom(src);
        input.kind = await mediaKind(input);
        out.push(input);
    }
    return out;
}

async function mediaKind({ mimetype, buffer }) {
    if (mimetype.startsWith('audio')) return 'audio';
    if (mimetype.includes('webp')) return (await conv.isAnimatedWebp(buffer)) ? 'animated-sticker' : 'sticker';
    if (mimetype.includes('gif') || mimetype.startsWith('video')) return 'video';
    if (mimetype.startsWith('image')) return 'image';
    return null;
}

class UserError extends Error {}

async function react(message, emoji) {
    try { await message.react(emoji); } catch (_) { /* reações podem falhar em chats antigos */ }
}

function chatOf(message) {
    return message.fromMe ? message.to : message.from;
}

async function reply(message, content, options = {}) {
    return client.sendMessage(chatOf(message), content, { quotedMessageId: message.id._serialized, ...options });
}

async function sendSticker(message, webp, { name, author } = {}) {
    const media = new MessageMedia('image/webp', webp.toString('base64'), 'figurinha.webp');
    return reply(message, media, {
        sendMediaAsSticker: true,
        stickerName: name ?? config.stickerName,
        stickerAuthor: author ?? config.stickerAuthor,
    });
}

// ---------------------------------------------------------------------------
// Comandos
// ---------------------------------------------------------------------------

const MENU = `🤖 *kuebot*

🖼️ *Figurinhas*
*${P}fig* — foto, vídeo ou GIF
*${P}texto* frase — só texto
*${P}animado* frase — texto animado

🔊 *Com som*
*${P}figsom* — com o som do vídeo, de um áudio ou do MyInstants
*${P}figlonga* — com mais tempo de som

🔁 *Converter*
*${P}gif* — vídeo ou figurinha → GIF
*${P}img* — figurinha → imagem
*${P}renomear* Pacote | Autor

✏️ *Opções* _(no começo, depois do comando)_
redondo · cortar · ajustar · _3-8_ (trecho) · _amarelo_ (cor)
O resto vira legenda. Ex.: _${P}fig redondo 2-6 bom dia_

_Responda a uma mídia com o comando, não precisa reenviar._`;

const OWNER_MENU = `

🔐 *Só você*
*${P}ligar* · *${P}ligar 2h* · *${P}ligar tudo*
*${P}desligar* · *${P}status* · *${P}stats*`;

const commands = {};
const canonical = {}; // apelido -> nome principal (para as estatísticas)
function command(names, handler) {
    for (const n of names) {
        commands[n] = handler;
        canonical[n] = names[0];
    }
}

command(['menu', 'ajuda', 'help', 'comandos'], async (message) => {
    await reply(message, message.fromMe ? MENU + OWNER_MENU : MENU);
});

// Comandos que só o dono do número pode usar
const ownerCommands = {};
function ownerCommand(names, handler) {
    for (const n of names) ownerCommands[n] = handler;
}

const ALL_WORDS = ['tudo', 'todos', 'geral', 'global', 'all'];

async function chatName(message) {
    try {
        const chat = await message.getChat();
        return chat.name || 'chat';
    } catch (_) {
        return 'chat';
    }
}

ownerCommand(['ligar', 'on', 'ativar'], async (message, raw) => {
    const tokens = raw.split(/\s+/).filter(Boolean).map(normalize);
    const all = tokens.some((t) => ALL_WORDS.includes(t));
    const durTok = tokens.find((t) => !ALL_WORDS.includes(t));
    const minutes = durTok ? access.parseDuration(durTok) : null;
    if (durTok && !minutes) throw new UserError(`Não entendi o tempo "${durTok}". Use por exemplo: *${P}ligar 30m*, *${P}ligar 2h*, *${P}ligar 1d*.`);

    const name = all ? 'todos os chats' : await chatName(message);
    const entry = access.activate(all ? '*' : chatOf(message), { name, minutes });
    console.log(`🟢 Ligado em ${name} (${access.formatRemaining(entry)})`);
    await reply(message, `🟢 Bot *ligado* ${all ? 'em *todos os chats*' : 'neste chat'} ${access.formatRemaining(entry)}.\nMande *${P}menu* para ver os comandos.`);
});

ownerCommand(['desligar', 'off', 'desativar'], async (message, raw) => {
    const all = raw.split(/\s+/).map(normalize).some((t) => ALL_WORDS.includes(t));
    if (all) {
        access.deactivate('*');
        console.log('🔴 Desligado em todos os chats');
        await reply(message, '🔴 Bot *desligado em todos os chats*.');
        return;
    }
    const wasGlobal = !!access.status().global;
    access.deactivate(chatOf(message));
    console.log(`🔴 Desligado em ${await chatName(message)}`);
    await reply(message, wasGlobal
        ? `🔴 Desliguei neste chat, mas o bot continua ligado em *todos os chats*. Use *${P}desligar tudo* para desligar geral.`
        : '🔴 Bot *desligado* neste chat.');
});

ownerCommand(['status', 'onde'], async (message) => {
    const st = access.status();
    const lines = [];
    if (st.global) lines.push(`🌐 *Todos os chats* — ${access.formatRemaining(st.global)}`);
    for (const entry of Object.values(st.chats)) lines.push(`💬 ${entry.name || 'chat'} — ${access.formatRemaining(entry)}`);
    const here = access.isActive(chatOf(message)) ? '🟢 ligado' : '🔴 desligado';
    await reply(message, `📋 *Status do bot*\nNeste chat: ${here}\n\n${lines.length ? lines.join('\n') : 'Desligado em todos os chats.'}`);
});

const pct = (part, total) => (total ? `${Math.round((part / total) * 100)}%` : '–');

ownerCommand(['stats', 'estatisticas', 'uso'], async (message) => {
    const st = stats.summary();
    const top = st.commands.slice(0, 6).map((c) => `• *${P}${c.name}* — ${c.count} (${pct(c.ok, c.count)} ok${c.avgMs ? `, ${(c.avgMs / 1000).toFixed(1)}s` : ''})`);
    const fails = Object.entries(st.failures).map(([k, n]) => `${k}: ${n}`).join(' · ');
    const peak = st.hours.indexOf(Math.max(...st.hours));
    await reply(message, [
        '📊 *Estatísticas do bot*',
        `Hoje: *${st.today.total}* pedidos (${pct(st.today.ok, st.today.total)} ok)`,
        `Desde ${new Date(st.since).toLocaleDateString('pt-BR')}: *${st.total}* pedidos (${pct(st.ok, st.total)} ok)`,
        st.total ? `Horário de pico: ${peak}h` : null,
        top.length ? `\n*Mais usados*\n${top.join('\n')}` : null,
        fails ? `\n*Falhas* — ${fails}` : null,
    ].filter(Boolean).join('\n'));
});

// Monta a figurinha (estática ou animada) de acordo com o tipo da mídia
async function makeSticker(input, kind, opts) {
    const common = { mode: opts.mode, caption: opts.text, color: opts.color };
    if (kind === 'image' || kind === 'sticker') return conv.imageToSticker(input.buffer, common);
    if (kind === 'video' || kind === 'animated-sticker') {
        return conv.videoToSticker(input.buffer, input.mimetype, {
            ...common, start: opts.start, duration: opts.duration, keepDuration: !!opts.keepDuration,
        });
    }
    throw new UserError('Formato não suportado. Mande foto, vídeo curto ou GIF!');
}

command(['fig', 'figurinha', 's', 'sticker', 'f'], async (message, raw) => {
    const input = await getMedia(message);
    if (!input) throw new UserError(`Envie uma foto/vídeo/GIF com a legenda *${P}fig* ou responda a uma mídia com *${P}fig*.`);
    const opts = parseOptions(raw, { modes: true, time: true });
    await sendSticker(message, await makeSticker(input, await mediaKind(input), opts));
});

// Figurinha com som.
// O WhatsApp liberou figurinhas com som no Brasil em 24/11/2026. O bot envia a figurinha com
// som DE VERDADE pelos módulos internos do WhatsApp Web (ver src/soundsticker.js, baseado na
// extensão https://github.com/KaraBala10/whatsapp-audio-stickers). Se o WhatsApp Web recusar,
// manda a figurinha e o som separados (mensagem de voz respondendo à figurinha).
async function sendStickerPlusVoice(message, webp, voiceNote) {
    const sticker = await sendSticker(message, webp);
    const audio = new MessageMedia('audio/ogg; codecs=opus', voiceNote.toString('base64'), 'som.ogg');
    await client.sendMessage(chatOf(message), audio, {
        sendAudioAsVoice: true,
        ...(sticker && sticker.id ? { quotedMessageId: sticker.id._serialized } : {}),
    });
}

const SOUND_HELP = `🔊 *Figurinha com som*\n`
    + `↩️ Responda a um *vídeo* com *${P}figsom*\n`
    + `🖼️ Ou mande uma *foto* com *${P}figsom* respondendo a um *áudio*\n`
    + `🔗 Ou cole um link do *MyInstants* junto\n`
    + `⏱️ *${P}figlonga* para mais tempo de som`;

command(['figsom', 'figaudio', 'somfig', 'fs', 'som'], async (message, rawText) => {
    // Link do MyInstants pode vir em qualquer lugar do texto
    const { url: instantsUrl, rest: raw } = findMyInstantsUrl(rawText);
    const opts = parseOptions(raw, {
        modes: true, time: true,
        flags: {
            separado: 'separate', separados: 'separate', parada: 'still', parado: 'still', estatica: 'still',
            longo: 'long', longa: 'long', estendido: 'long', estendida: 'long',
        },
    });

    const inputs = await getAllMedia(message);
    const visual = inputs.find((i) => ['image', 'video', 'sticker', 'animated-sticker'].includes(i.kind));
    if (!visual) throw new UserError(SOUND_HELP);

    // De onde vem o som: link do MyInstants > áudio enviado/respondido > o próprio vídeo
    let audio = inputs.find((i) => i.kind === 'audio') || null;
    if (instantsUrl) {
        try {
            const dl = await downloadMyInstants(instantsUrl);
            audio = { buffer: dl.buffer, mimetype: dl.mimetype, kind: 'audio' };
            if (dl.title) console.log(`Som do MyInstants: ${dl.title}`);
        } catch (err) {
            if (err instanceof MyInstantsError) throw new UserError(`Não consegui baixar o som do MyInstants: ${err.message}`);
            throw err;
        }
    }
    const isVideo = visual.kind === 'video';
    const sameFile = !audio;
    if (sameFile && !isVideo) {
        throw new UserError(`Essa mídia não tem som. Responda a um áudio ou cole um link do MyInstants.\n\n${SOUND_HELP}`);
    }
    const audioSource = audio || visual;

    // Regras do WhatsApp: figurinha animada com até 5s de som; parada com até 10s.
    // Com a opção "parada", um vídeo vira figurinha parada (primeiro quadro) e aceita até 10s.
    let kind = visual.kind;
    if (opts.still && kind === 'video') kind = 'image-from-video';
    const animated = kind === 'video' || kind === 'animated-sticker';
    // "longo" (experimental): passa dos limites do WhatsApp; sem trecho, usa o máximo
    const long = !!opts.long;
    const normalMax = animated ? config.sound.animatedMaxDuration : config.sound.maxDuration;
    const maxDuration = long
        ? (animated ? config.sound.longAnimatedMaxDuration : config.sound.longMaxDuration)
        : normalMax;
    const wanted = opts.duration || (long || !sameFile ? maxDuration : config.sound.videoDuration);
    const duration = Math.min(wanted, maxDuration);

    //  • som do próprio vídeo: o trecho vale para os dois
    //  • som separado: o trecho escolhe o pedaço do som; sem trecho, o bot pega o mais alto
    let audioStart = opts.start || 0;
    if (!sameFile && opts.start === undefined) {
        try {
            audioStart = await conv.findLoudestStart(audioSource.buffer, audioSource.mimetype, duration);
        } catch (err) {
            if (!(err instanceof conv.NoAudioError)) throw err;
        }
    }
    const videoStart = sameFile ? audioStart : 0;

    let voiceNote;
    let webp;
    let side = 512;
    try {
        voiceNote = await conv.extractVoiceNote(audioSource.buffer, audioSource.mimetype, { start: audioStart, duration, maxDuration });
        if (kind === 'image-from-video') {
            webp = await conv.videoFrameToSticker(visual.buffer, visual.mimetype, { ...opts, start: videoStart });
        } else {
            webp = await makeSticker(visual, kind, { ...opts, start: videoStart, duration, keepDuration: true });
        }
        // O som não pode ser mais longo que a animação (vídeo mais curto que o trecho, por ex.)
        if (animated) {
            const info = await conv.animatedInfo(webp);
            side = info.side;
            const soundSeconds = oggOpusSeconds(voiceNote);
            if (info.seconds > 0.2 && soundSeconds > info.seconds + 0.05) {
                voiceNote = await conv.extractVoiceNote(audioSource.buffer, audioSource.mimetype, { start: audioStart, duration: info.seconds, maxDuration });
            }
        }
    } catch (err) {
        if (err instanceof conv.NoAudioError) {
            throw new UserError(`Esse ${sameFile ? 'vídeo' : 'áudio'} não tem som 🔇 (GIFs do WhatsApp nunca têm).\n\n${SOUND_HELP}`);
        }
        throw err;
    }

    if (!opts.separate) {
        try {
            const sent = await sendRealSoundSticker(client, chatOf(message), webp, voiceNote, {
                isAnimated: animated, side, name: config.stickerName, author: config.stickerAuthor,
            });
            console.log(`Figurinha com som enviada${sent && sent.hasAudio ? '' : ' (sem confirmação do áudio)'}`);
            if (!long && wanted > maxDuration) {
                await reply(message, `✂️ Usei ${maxDuration}s de som. Para mais tempo, use *${P}figlonga*.`);
            }
            return;
        } catch (err) {
            if (!(err instanceof SoundStickerError)) throw err;
            console.warn('Figurinha com som falhou, mandando separado:', err.message);
            const why = err.message.startsWith('SEM_SUPORTE')
                ? 'esta versão do WhatsApp Web ainda não tem figurinha com som. Reinicie o bot: com a sessão salva ele abre a versão mais nova'
                : err.message.slice(0, 120);
            await reply(message, `⚠️ Não deu para mandar como figurinha com som (${why}). Mandei a figurinha e o som separados.`);
        }
    }
    await sendStickerPlusVoice(message, webp, voiceNote);
});

// Atalho: figurinha com som longa (= !figsom longo)
command(['figlonga', 'figlongo', 'fl', 'somlongo', 'figsomlonga', 'figsomlongo'], async (message, raw) => {
    await commands.figsom(message, `longo ${raw}`.trim());
});

command(['texto', 'ttp', 'txt'], async (message, raw) => {
    const opts = parseOptions(raw);
    if (!opts.text) throw new UserError(`Escreva a frase: *${P}texto sua frase aqui*`);
    if (opts.text.length > 120) throw new UserError('Frase muito grande (máx. 120 caracteres).');
    await sendSticker(message, await conv.textToSticker(opts.text, { color: opts.color }));
});

command(['animado', 'attp', 'textogif', 'txtgif'], async (message, raw) => {
    const opts = parseOptions(raw, { effects: true });
    if (!opts.text) throw new UserError(`Escreva a frase: *${P}animado [efeito] sua frase*\nEfeitos: ${conv.EFFECTS.join(', ')}`);
    if (opts.text.length > 80) throw new UserError('Frase muito grande (máx. 80 caracteres).');
    const webp = await conv.textToAnimatedSticker(opts.text, { effect: opts.effect || 'arcoiris', color: opts.color });
    await sendSticker(message, webp);
});

command(['gif', 'paragif', 'togif'], async (message, raw) => {
    const input = await getMedia(message);
    if (!input) throw new UserError(`Responda a um vídeo ou figurinha animada com *${P}gif*.\nPara texto animado use *${P}animado sua frase*.`);
    const opts = parseOptions(raw, { time: true, colors: false, file: true });
    const kind = await mediaKind(input);
    if (kind !== 'video' && kind !== 'animated-sticker') {
        throw new UserError('Isso não é animado 😅 Responda a um vídeo, GIF ou figurinha animada.');
    }
    const range = { start: opts.start, duration: opts.duration };

    if (!opts.file && chromePath) {
        try {
            const mp4 = await conv.toGifVideo(input.buffer, input.mimetype, range);
            await reply(message, new MessageMedia('video/mp4', mp4.toString('base64'), 'gif.mp4'), { sendVideoAsGif: true });
            return;
        } catch (err) {
            console.warn('Não deu para enviar como GIF do WhatsApp, mandando arquivo .gif:', err.message);
        }
    }

    const gif = await conv.toGifFile(input.buffer, input.mimetype, range);
    await reply(message, new MessageMedia('image/gif', gif.toString('base64'), 'kuebot.gif'), { sendMediaAsDocument: true });
});

command(['img', 'toimg', 'imagem', 'foto'], async (message) => {
    const input = await getMedia(message);
    if (!input || !input.mimetype.includes('webp')) throw new UserError(`Responda a uma figurinha com *${P}img*.`);
    const png = await conv.stickerToImage(input.buffer);
    await reply(message, new MessageMedia('image/png', png.toString('base64'), 'figurinha.png'));
});

command(['renomear', 'rename', 'roubar', 'nome'], async (message, raw) => {
    const input = await getMedia(message);
    if (!input || !input.mimetype.includes('webp')) throw new UserError(`Responda a uma figurinha com *${P}renomear Pacote | Autor*.`);
    const [name, author] = raw.split('|').map((s) => s.trim());
    await sendSticker(message, input.buffer, {
        name: name || config.stickerName,
        author: author || config.stickerAuthor,
    });
});

// ---------------------------------------------------------------------------
// Eventos
// ---------------------------------------------------------------------------

client.on('qr', (qr) => {
    stopWatchdog();
    setState('qr');
    bot.qr = qr;
    bot.qrAt = Date.now();
    qrcode.generate(qr, { small: true });
    console.log(config.panel.password
        ? `Escaneie o QR Code acima (ou pelo painel web, na porta ${config.panel.port}).`
        : 'Escaneie o QR Code acima.');
});

client.on('loading_screen', (percent, msg) => console.log(`Carregando conversas: ${percent}% ${msg || ''}`));
client.on('authenticated', () => { setState('autenticado'); console.log('QR Code aceito, carregando...'); startWatchdog(); });
client.on('auth_failure', (msg) => console.error('Falha na autenticação:', msg));

// ---------------------------------------------------------------------------
// Diagnóstico: enquanto o WhatsApp Web carrega, mostra o progresso e salva
// uma captura da tela escondida do navegador em diagnostico.png
// ---------------------------------------------------------------------------

const DIAG_FILE = path.join(config.dataDir, 'diagnostico.png');
let watchdog = null;

let isReady = false;
let syncKicked = false;

function startWatchdog() {
    stopWatchdog();
    syncKicked = false;
    const t0 = Date.now();
    watchdog = setInterval(async () => {
        const secs = Math.round((Date.now() - t0) / 1000);
        const page = client.pupPage;
        if (!page || page.isClosed()) {
            console.log(`  ... abrindo o navegador (${secs}s)`);
            return;
        }
        try {
            const info = await page.evaluate(() => {
                let state = null;
                try { state = window.require('WAWebSocketModel').Socket.state; } catch (_) { /* ainda não carregou */ }
                const text = (document.body && document.body.innerText || '').replace(/\s+/g, ' ').trim();
                return { state, title: document.title, url: location.href, text: text.slice(0, 120) };
            });
            console.log(`  ... ${secs}s | estado: ${info.state || 'carregando página'} | ${info.url}${info.text ? ` | "${info.text}"` : ''}`);
            if (!info.state && /\/login/.test(info.url)) {
                console.log('      (WhatsApp Web na página /login/ nova: esta versão não funciona com a biblioteca, vou tentar outra)');
            }
            // Versões novas do WhatsApp Web às vezes não avisam "sincronizado" (hasSynced) e a
            // biblioteca nunca fica pronta. Conectado há 15s sem ficar pronto: dá o aviso que faltou.
            if (info.state === 'CONNECTED' && !isReady && !syncKicked && secs >= 15) {
                syncKicked = true;
                console.log('      (conectado mas não ficou pronto; avisando a biblioteca que já sincronizou)');
                await page.evaluate(() => window.onAppStateHasSyncedEvent && window.onAppStateHasSyncedEvent());
            }
            await page.screenshot({ path: DIAG_FILE });
        } catch (err) {
            console.log(`  ... ${secs}s | página ocupada (${String(err.message).slice(0, 80)})`);
        }
    }, 10000);
}

function stopWatchdog() {
    if (watchdog) clearInterval(watchdog);
    watchdog = null;
}

client.on('ready', () => {
    isReady = true;
    setState('pronto');
    stopWatchdog();
    console.log('Bot conectado!');
    const st = access.status();
    const active = [st.global && 'todos os chats', ...Object.values(st.chats).map((c) => c.name)].filter(Boolean);
    console.log(active.length
        ? `Ligado em: ${active.join(', ')}`
        : `O bot está DESLIGADO. Mande ${P}ligar no chat onde quer usar (só funciona vindo do seu número).`);
    console.log(`FFmpeg: ${conv.FFMPEG}`);
    console.log(chromePath
        ? `Navegador: ${chromePath} (envio de GIF ativado)`
        : 'Navegador: Chromium padrão — GIFs serão enviados como arquivo .gif (instale o Google Chrome para mandar GIF nativo).');
});

client.on('message_create', async (message) => {
    if (message.from === 'status@broadcast') return;
    const cmd = parseCommand(message.body, P);
    if (!cmd) return;

    // Comandos do dono (ligar/desligar/status): só mensagens enviadas por você
    if (ownerCommands[cmd.name]) {
        if (!message.fromMe) return;
        try {
            await ownerCommands[cmd.name](message, cmd.raw);
        } catch (err) {
            await reply(message, err instanceof UserError ? err.message : '❌ Erro ao executar o comando.').catch(() => {});
            if (!(err instanceof UserError)) console.error(err);
        }
        return;
    }

    if (!commands[cmd.name]) return;

    // Bot desligado neste chat: ignora em silêncio (a não ser que seja você)
    const allowed = access.isActive(chatOf(message)) || (message.fromMe && config.ownerAlwaysAllowed);
    if (!allowed) return;

    // Limites da fila (não valem para você)
    const who = senderOf(message);
    const statName = canonical[cmd.name] || cmd.name;
    if (!message.fromMe) {
        if (pendingOf(who) >= config.maxPendingPerUser) {
            stats.record({ command: statName, failure: 'fila' });
            await react(message, '✋');
            // Avisa uma vez só, para o aviso não virar spam também
            if (!warned.has(who)) {
                warned.add(who);
                await reply(message, `✋ Calma! Você já tem ${pendingOf(who)} pedido(s) na fila. Espere ficarem prontos para mandar mais.`).catch(() => {});
            }
            return;
        }
        if (queue.length >= config.maxQueue) {
            stats.record({ command: statName, failure: 'fila' });
            await react(message, '😵');
            await reply(message, '😵 Estou com muitos pedidos agora. Tente de novo daqui a pouco.').catch(() => {});
            return;
        }
    }

    console.log(`\n--- ${P}${cmd.name} ${cmd.raw ? `(${cmd.raw}) ` : ''}---`);
    await react(message, '⏳');
    const started = Date.now();

    // Se vai ter que esperar, diz quantos pedidos estão na frente
    if (running >= config.maxConcurrent) {
        const ahead = running + queue.length;
        await reply(message, `⏳ Na fila: ${ahead} pedido${ahead > 1 ? 's' : ''} na sua frente.`).catch(() => {});
    }

    // Tempos para as estatísticas: quanto esperou na fila e quanto levou para processar
    let startedWork = 0;
    const timing = () => {
        const end = Date.now();
        const begin = startedWork || started;
        return { ms: end - begin, waitedMs: begin - started };
    };

    try {
        await enqueue(() => {
            startedWork = Date.now();
            return commands[cmd.name](message, cmd.raw);
        }, who);
        stats.record({ command: statName, ...timing() });
        await react(message, '✅');
        console.log(`Pronto em ${((Date.now() - started) / 1000).toFixed(1)}s`);
    } catch (err) {
        const failure = err instanceof UserError ? 'usuario'
            : (err instanceof conv.FfmpegTimeoutError || err instanceof JobTimeoutError) ? 'tempo'
                : 'interno';
        stats.record({ command: statName, failure, ...timing() });
        await react(message, '❌');
        if (err instanceof UserError) {
            await reply(message, err.message).catch(() => {});
        } else if (err instanceof conv.FfmpegTimeoutError || err instanceof JobTimeoutError) {
            console.warn('Tempo esgotado:', err.message);
            await reply(message, '⌛ Essa mídia demorou demais para processar. Tente um trecho menor ou outro arquivo.').catch(() => {});
        } else {
            console.error('Erro ao processar:', err);
            await reply(message, '❌ Deu erro ao processar essa mídia. Tente outro arquivo ou um trecho menor.').catch(() => {});
        }
    }
});

// Ao desconectar, a biblioteca às vezes fecha o navegador sozinha (sem esperar terminar) e às
// vezes não fecha (ex.: LOGOUT). Abrir outro direto deixava um Chrome "órfão" ocupando memória,
// então fecha o atual (destroy não faz nada se já estiver fechado) e só depois reabre.
let reconnecting = false;
client.on('disconnected', async (reason) => {
    isReady = false;
    setState('desconectado');
    if (reconnecting) return;
    reconnecting = true;
    stopWatchdog();
    console.log(`WhatsApp desconectado (${reason}). Reiniciando...`);
    await new Promise((r) => setTimeout(r, 3000));
    try { await client.destroy(); } catch (_) { /* navegador já fechado */ }
    reconnecting = false;
    start();
});

// ---------------------------------------------------------------------------
// Painel web (só liga com PANEL_PASSWORD; veja src/panel/server.js)
// ---------------------------------------------------------------------------

const toEntry = (e) => e && { name: e.name, until: e.until, remaining: access.formatRemaining(e) };

panel.start({
    status: () => {
        const st = access.status();
        return {
            state: bot.state,
            stateAt: bot.stateAt,
            qrAt: bot.qr ? bot.qrAt : 0,
            version: BOT_VERSION,
            waVersion: bot.waVersion,
            browser: chromePath,
            uptimeMs: Math.round(process.uptime() * 1000),
            memoryMB: Math.round(process.memoryUsage().rss / 1048576),
            queue: { running, waiting: queue.length, maxConcurrent: config.maxConcurrent, maxQueue: config.maxQueue },
            access: {
                global: toEntry(st.global),
                chats: Object.entries(st.chats).map(([id, e]) => ({ id, ...toEntry(e) })),
            },
        };
    },
    qr: () => bot.qr,
    // Conversas mais recentes, para escolher onde ligar o bot
    listChats: async () => {
        if (!isReady) throw Object.assign(new Error('o WhatsApp ainda não está conectado'), { status: 409 });
        const chats = await client.getChats();
        return chats
            .filter((c) => c.id && c.id._serialized !== 'status@broadcast')
            .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
            .slice(0, 60)
            .map((c) => ({ id: c.id._serialized, name: c.name || c.id.user, isGroup: !!c.isGroup }));
    },
    access,
    stats,
    logs,
});

// ---------------------------------------------------------------------------
// Inicialização com novas tentativas (o WhatsApp Web às vezes demora a abrir)
// ---------------------------------------------------------------------------

const MAX_TRIES = Math.max(4, config.waWebVersions.length + 1);

// As versões fixadas do WhatsApp Web servem para o QR Code aparecer, mas são anteriores à
// figurinha com som. Com a sessão já salva (QR já escaneado), a versão mais recente funciona,
// então ela vem primeiro. Ver https://github.com/wwebjs/whatsapp-web.js/issues/201988
function hasSavedSession() {
    try {
        const dir = path.join(config.dataDir, 'sessao', 'session');
        return fs.existsSync(dir) && fs.readdirSync(dir).length > 0;
    } catch (_) {
        return false;
    }
}

function webVersionOrder() {
    const list = config.waWebVersions;
    if (process.env.WA_WEB_VERSION || !hasSavedSession() || list[0] === 'latest') return list;
    return ['latest', ...list.filter((v) => v !== 'latest')];
}
let starting = false;

// O initialize() termina antes do "ready"; se o WhatsApp Web conectar mas nunca ficar pronto,
// falha esta tentativa para o start() tentar a próxima versão
function waitReadyOrQr(ms) {
    return new Promise((resolve, reject) => {
        if (isReady) return resolve();
        const done = () => { clearTimeout(timer); client.off('ready', done); client.off('qr', done); resolve(); };
        const timer = setTimeout(() => {
            client.off('ready', done);
            client.off('qr', done);
            reject(new Error('o WhatsApp Web conectou, mas o bot não ficou pronto'));
        }, ms);
        client.once('ready', done);
        client.once('qr', done);
    });
}

async function start(attempt = 1) {
    if (starting) return;
    starting = true;
    console.log(attempt === 1
        ? `Abrindo o WhatsApp Web... (sessão em ${config.dataDir})`
        : `Tentativa ${attempt} de ${MAX_TRIES}...`);
    const versions = webVersionOrder();
    const version = applyWebVersion(versions[Math.min(attempt - 1, versions.length - 1)]);
    console.log(`Navegador: ${chromePath || 'Chromium do puppeteer'} | WhatsApp Web: ${version}`);
    isReady = false;
    setState('iniciando');
    startWatchdog();
    try {
        await client.initialize();
        await waitReadyOrQr(config.loadTimeoutMs + 30000);
        starting = false;
    } catch (err) {
        starting = false;
        stopWatchdog();
        console.error(`\n⚠️  Não conseguiu abrir o WhatsApp Web: ${err && err.message ? err.message : err}`);
        try { await client.destroy(); } catch (_) { /* navegador já fechado */ }

        if (attempt >= MAX_TRIES) {
            console.error('\nDesisti depois de várias tentativas. Verifique sua internet e rode "npm start" de novo.');
            console.error(`Dica: veja a captura em ${DIAG_FILE} ou rode com HEADLESS=false para ver a janela do navegador.`);
            process.exit(1);
        }

        // Se já tentou todas as versões com Chrome/Edge, tenta o navegador do puppeteer
        if (attempt >= config.waWebVersions.length && chromePath && !config.chromePath) {
            console.log('Trocando para o navegador padrão do puppeteer (GIFs irão como arquivo .gif).');
            chromePath = null;
            delete client.options.puppeteer.executablePath;
        }

        await new Promise((r) => setTimeout(r, 5000));
        start(attempt + 1);
    }
}

start();
