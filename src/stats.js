// Estatísticas de uso do bot, para o painel web e o !stats.
// Guarda só contagens e tempos: nada do conteúdo das mensagens e nenhum número de telefone.

const fs = require('fs');
const path = require('path');
const config = require('./config');

const FILE = process.env.BOT_STATS_FILE || path.join(config.dataDir, 'estatisticas.json');
const KEEP_DAYS = 60;
const RECENT_MAX = 40;

// Tipos de falha:
//   usuario  -> o pedido estava errado (sem mídia, formato errado...); o bot respondeu explicando
//   tempo    -> passou do tempo limite
//   fila     -> recusado pelos limites da fila
//   interno  -> erro inesperado (bug ou arquivo problemático)
const FAILURES = ['usuario', 'tempo', 'fila', 'interno'];

const empty = () => ({ since: Date.now(), total: 0, ok: 0, failures: {}, commands: {}, days: {}, hours: Array(24).fill(0) });

let data = empty();
const recent = []; // últimos pedidos (só na memória)

function load() {
    try {
        const saved = JSON.parse(fs.readFileSync(FILE, 'utf8'));
        data = { ...empty(), ...saved };
        if (!Array.isArray(data.hours) || data.hours.length !== 24) data.hours = Array(24).fill(0);
    } catch (_) { /* primeiro uso */ }
}

let saveTimer = null;
function saveNow() {
    clearTimeout(saveTimer);
    saveTimer = null;
    try {
        fs.mkdirSync(path.dirname(FILE), { recursive: true });
        const tmp = `${FILE}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(data));
        fs.renameSync(tmp, FILE);
    } catch (err) {
        console.warn('Não consegui salvar as estatísticas:', err.message);
    }
}
function scheduleSave() {
    if (!saveTimer) saveTimer = setTimeout(saveNow, 10000);
}
process.on('exit', () => { if (saveTimer) saveNow(); });

// Data local no formato AAAA-MM-DD
const dayKey = (d = new Date()) => d.toLocaleDateString('sv-SE');

function trimDays() {
    const keys = Object.keys(data.days).sort();
    for (const k of keys.slice(0, Math.max(0, keys.length - KEEP_DAYS))) delete data.days[k];
}

// Registra um pedido. failure = null quando deu certo.
function record({ command, failure = null, ms = 0, waitedMs = 0 }) {
    const now = new Date();
    const ok = !failure;
    data.total++;
    if (ok) data.ok++;
    else data.failures[failure] = (data.failures[failure] || 0) + 1;

    const c = data.commands[command] || (data.commands[command] = { count: 0, ok: 0, totalMs: 0, failures: {} });
    c.count++;
    if (ok) {
        c.ok++;
        c.totalMs += ms;
    } else c.failures[failure] = (c.failures[failure] || 0) + 1;

    const day = dayKey(now);
    const d = data.days[day] || (data.days[day] = { total: 0, ok: 0 });
    d.total++;
    if (ok) d.ok++;
    trimDays();

    data.hours[now.getHours()]++;

    recent.unshift({ at: now.getTime(), command, failure, ms, waitedMs });
    if (recent.length > RECENT_MAX) recent.length = RECENT_MAX;
    scheduleSave();
}

function summary() {
    const commands = Object.entries(data.commands)
        .map(([name, c]) => ({
            name,
            count: c.count,
            ok: c.ok,
            failures: c.failures,
            avgMs: c.ok ? Math.round(c.totalMs / c.ok) : null,
        }))
        .sort((a, b) => b.count - a.count);

    // Últimos 14 dias, incluindo os dias sem uso
    const days = [];
    for (let i = 13; i >= 0; i--) {
        const d = new Date();
        d.setDate(d.getDate() - i);
        const key = dayKey(d);
        days.push({ day: key, ...(data.days[key] || { total: 0, ok: 0 }) });
    }

    return {
        since: data.since,
        total: data.total,
        ok: data.ok,
        failures: data.failures,
        today: data.days[dayKey()] || { total: 0, ok: 0 },
        commands,
        days,
        hours: data.hours,
        recent,
    };
}

function reset() {
    data = empty();
    recent.length = 0;
    saveNow();
}

load();

module.exports = { record, summary, reset, FAILURES, FILE };
