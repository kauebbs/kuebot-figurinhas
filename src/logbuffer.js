// Guarda as últimas linhas do console na memória para o painel web mostrar.
// Continua imprimindo no terminal normalmente.

const util = require('util');

const MAX_LINES = 400;
const lines = [];
let seq = 0;

function push(level, args) {
    const text = util.format(...args).replace(/\u001b\[[0-9;]*m/g, ''); // tira cores ANSI
    lines.push({ id: ++seq, at: Date.now(), level, text });
    if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES);
}

let installed = false;
function install() {
    if (installed) return;
    installed = true;
    for (const level of ['log', 'info', 'warn', 'error']) {
        const original = console[level].bind(console);
        console[level] = (...args) => {
            original(...args);
            try { push(level === 'info' ? 'log' : level, args); } catch (_) { /* nunca quebra o log */ }
        };
    }
}

// Linhas com id maior que "after" (o painel pede só as novas)
function since(after = 0) {
    return lines.filter((l) => l.id > after);
}

module.exports = { install, since };
