// Painel web do kuebot: status, QR Code, onde o bot está ligado, estatísticas e logs.
//
// Segurança:
//  - Só liga com PANEL_PASSWORD definida.
//  - Por padrão escuta só em 127.0.0.1 (no servidor, acesse por túnel SSH; veja HOSPEDAGEM.md).
//  - Sessão por cookie HttpOnly + SameSite=Strict, expira em 12h.
//  - Depois de 5 senhas erradas, o IP fica bloqueado por 15 minutos.
//  - Ações (POST) exigem o cabeçalho X-Kuebot e a mesma origem (proteção contra CSRF).

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { qrSvg } = require('./qr');

const PUBLIC_DIR = path.join(__dirname, 'public');
const STATIC = {
    '/': ['index.html', 'text/html; charset=utf-8'],
    '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
    '/app.css': ['app.css', 'text/css; charset=utf-8'],
};

const COOKIE = 'kuebot_sessao';
const SESSION_MS = 12 * 60 * 60 * 1000;
const MAX_FAILS = 5;
const BLOCK_MS = 15 * 60 * 1000;
const MAX_BODY = 10 * 1024;
const CHAT_ID_RE = /^[\w.:-]+@[\w.]+$/;

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest();

function securityHeaders(res) {
    res.setHeader('Content-Security-Policy',
        "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
}

function sendJson(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
}

function readCookies(req) {
    const out = {};
    for (const part of (req.headers.cookie || '').split(';')) {
        const i = part.indexOf('=');
        if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    }
    return out;
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        let tooBig = false;
        req.on('data', (c) => {
            if (tooBig) return; // descarta o resto sem guardar
            size += c.length;
            if (size > MAX_BODY) {
                tooBig = true;
                chunks.length = 0;
                reject(Object.assign(new Error('corpo grande demais'), { status: 413 }));
            } else chunks.push(c);
        });
        req.on('end', () => {
            if (tooBig) return;
            if (!chunks.length) return resolve({});
            try {
                resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
            } catch (_) {
                reject(Object.assign(new Error('JSON inválido'), { status: 400 }));
            }
        });
        req.on('error', reject);
    });
}

// bot: { status(), qr(), listChats(), access, stats, logs }
function start(bot) {
    const { port, host, password } = config.panel;
    if (!password) {
        console.log('Painel web desligado (defina PANEL_PASSWORD para ligar).');
        return null;
    }
    if (password.length < 8) console.warn('⚠️  PANEL_PASSWORD tem menos de 8 caracteres. Use uma senha mais forte.');

    const passHash = sha256(password);
    const sessions = new Map(); // token -> expira em
    const fails = new Map();    // ip -> { count, until }

    const isAuthed = (req) => {
        const token = readCookies(req)[COOKIE];
        const exp = token && sessions.get(token);
        if (!exp) return false;
        if (exp < Date.now()) {
            sessions.delete(token);
            return false;
        }
        return true;
    };

    // Mesma origem: se o navegador mandar Origin, ele tem que ser este próprio painel
    const sameOrigin = (req) => {
        const origin = req.headers.origin;
        if (!origin) return true;
        try {
            return new URL(origin).host === req.headers.host;
        } catch (_) {
            return false;
        }
    };

    async function handle(req, res) {
        securityHeaders(res);
        const url = new URL(req.url, 'http://painel');
        const route = `${req.method} ${url.pathname}`;

        // Arquivos da página (sem login: a própria página mostra a tela de senha)
        if (req.method === 'GET' && STATIC[url.pathname]) {
            const [file, type] = STATIC[url.pathname];
            res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
            res.end(fs.readFileSync(path.join(PUBLIC_DIR, file)));
            return;
        }

        if (!url.pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'não encontrado' });

        if (req.method === 'POST' && (req.headers['x-kuebot'] !== '1' || !sameOrigin(req))) {
            return sendJson(res, 403, { error: 'requisição recusada' });
        }

        if (route === 'POST /api/login') {
            const ip = req.socket.remoteAddress || '?';
            const f = fails.get(ip);
            if (f && f.until > Date.now()) {
                return sendJson(res, 429, { error: 'Muitas tentativas. Espere alguns minutos.' });
            }
            const body = await readBody(req);
            const ok = crypto.timingSafeEqual(sha256(body.password || ''), passHash);
            if (!ok) {
                // Se um bloqueio antigo já venceu, a contagem recomeça
                const expired = f && f.until && f.until <= Date.now();
                const count = (f && !expired ? f.count : 0) + 1;
                fails.set(ip, { count, until: count >= MAX_FAILS ? Date.now() + BLOCK_MS : 0 });
                console.warn(`Painel: senha errada (${ip})`);
                return sendJson(res, 401, { error: 'Senha errada.' });
            }
            fails.delete(ip);
            const token = crypto.randomBytes(32).toString('hex');
            sessions.set(token, Date.now() + SESSION_MS);
            res.setHeader('Set-Cookie', `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}`);
            return sendJson(res, 200, { ok: true });
        }

        if (route === 'POST /api/logout') {
            const token = readCookies(req)[COOKIE];
            if (token) sessions.delete(token);
            res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
            return sendJson(res, 200, { ok: true });
        }

        if (!isAuthed(req)) return sendJson(res, 401, { error: 'login necessário' });

        switch (route) {
            case 'GET /api/status':
                return sendJson(res, 200, bot.status());

            case 'GET /api/qr.svg': {
                const qr = bot.qr();
                if (!qr) return sendJson(res, 404, { error: 'sem QR Code agora' });
                res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' });
                res.end(qrSvg(qr));
                return;
            }

            case 'GET /api/stats':
                return sendJson(res, 200, bot.stats.summary());

            case 'GET /api/logs':
                return sendJson(res, 200, bot.logs.since(Number(url.searchParams.get('after')) || 0));

            case 'GET /api/chats':
                return sendJson(res, 200, await bot.listChats());

            case 'POST /api/access': {
                const body = await readBody(req);
                const chatId = String(body.chatId || '');
                if (chatId !== '*' && !CHAT_ID_RE.test(chatId)) return sendJson(res, 400, { error: 'chat inválido' });
                if (body.action === 'ligar') {
                    const minutes = body.minutes == null ? null : Number(body.minutes);
                    if (minutes !== null && !(Number.isInteger(minutes) && minutes > 0 && minutes <= 60 * 24 * 365)) {
                        return sendJson(res, 400, { error: 'tempo inválido' });
                    }
                    const name = chatId === '*' ? 'todos os chats' : String(body.name || 'chat').slice(0, 80);
                    const entry = bot.access.activate(chatId, { name, minutes });
                    console.log(`🟢 Ligado em ${name} pelo painel (${bot.access.formatRemaining(entry)})`);
                } else if (body.action === 'desligar') {
                    bot.access.deactivate(chatId);
                    console.log(`🔴 Desligado em ${chatId === '*' ? 'todos os chats' : String(body.name || chatId).slice(0, 80)} pelo painel`);
                } else {
                    return sendJson(res, 400, { error: 'ação inválida' });
                }
                return sendJson(res, 200, bot.status());
            }

            default:
                return sendJson(res, 404, { error: 'não encontrado' });
        }
    }

    const server = http.createServer((req, res) => {
        handle(req, res).catch((err) => {
            if (err.status === 413) res.setHeader('Connection', 'close');
            if (!res.headersSent) sendJson(res, err.status || 500, { error: err.status ? err.message : 'erro interno' });
            if (!err.status) console.error('Erro no painel:', err);
        });
    });
    server.on('error', (err) => console.error(`Não consegui abrir o painel web na porta ${port}: ${err.message}`));
    server.listen(port, host, () => {
        const shown = host === '0.0.0.0' || host === '::' ? 'localhost' : host;
        console.log(`🖥️  Painel web: http://${shown}:${port}`);
        if (host === '0.0.0.0' || host === '::') {
            console.warn('⚠️  O painel está aberto para a rede (PANEL_HOST). Prefira 127.0.0.1 + túnel SSH, ou HTTPS na frente.');
        }
    });

    // Limpa sessões e bloqueios vencidos de hora em hora
    setInterval(() => {
        const now = Date.now();
        for (const [t, exp] of sessions) if (exp < now) sessions.delete(t);
        for (const [ip, f] of fails) if (f.until && f.until < now) fails.delete(ip);
    }, 60 * 60 * 1000).unref();

    return server;
}

module.exports = { start };
