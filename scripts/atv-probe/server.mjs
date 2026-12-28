#!/usr/bin/env node
/**
 * ATV probe collection server — serves probe.html and collects observations.
 *
 * The probe page measures input delivery page-side (what web content actually
 * receives through the Android → GeckoView pipeline) and POSTs records here.
 * Output: scripts/atv-probe/observations.jsonl plus a console summary.
 *
 * Trust boundary: this is a local validation harness, not a service. It binds
 * to loopback only — the emulator's 10.0.2.2 alias routes to host loopback, so
 * the lane works while LAN clients cannot reach the collector. Writes are
 * size-capped, schema-validated against fixed keys, and control-character-
 * scrubbed; the file is evidence, so nothing is ever truncated at startup —
 * runs are separated by marker lines, and a failed second bind cannot erase a
 * live collector's data.
 *
 * Usage: node scripts/atv-probe/server.mjs [port]   (default 8799 — the
 * cleartext-permitted hermetic port convention the RN example already allows)
 */
import { createServer } from 'node:http';
import { readFileSync, appendFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const port = Number(process.argv[2]) || 8799;
const dir = dirname(fileURLToPath(import.meta.url));
const outFile = join(dir, 'observations.jsonl');
const MAX_BODY = 64 * 1024;
const MAX_EVENTS_PER_POST = 500;
const MAX_ARRAY_ITEMS = 20;

/** Scrub CR/LF and control characters so a crafted payload cannot forge or
 * corrupt log lines (structure is preserved; content is flattened). */
function scrub(value) {
    // eslint-disable-next-line no-control-regex
    return value.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 300);
}

function cleanString(value) {
    return typeof value === 'string' ? scrub(value) : undefined;
}

function cleanNumber(value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function cleanBoolean(value) {
    return typeof value === 'boolean' ? value : undefined;
}

function cleanPrimitive(value) {
    if (typeof value === 'string') return scrub(value);
    if (
        (typeof value === 'number' && Number.isFinite(value)) ||
        typeof value === 'boolean' ||
        value === null
    ) {
        return value;
    }
    return undefined;
}

function cleanStringArray(value) {
    if (!Array.isArray(value)) return undefined;
    const out = [];
    for (const item of value.slice(0, MAX_ARRAY_ITEMS)) {
        const clean = cleanString(item);
        if (clean !== undefined) out.push(clean);
    }
    return out;
}

function cleanTyped(value, kind) {
    if (kind === 'string') return cleanString(value);
    if (kind === 'number') return cleanNumber(value);
    if (kind === 'boolean') return cleanBoolean(value);
    if (kind === 'primitive') return cleanPrimitive(value);
    if (kind === 'stringArray') return cleanStringArray(value);
    return undefined;
}

const REPORT_SCHEMAS = Object.freeze({
    keys: Object.freeze({
        type: 'string',
        key: 'string',
        repeat: 'boolean',
        ts: 'number',
        trusted: 'boolean',
        at: 'number',
    }),
    longPresses: Object.freeze({
        hasDetail: 'boolean',
        key: 'primitive',
        duration: 'primitive',
        targetReadable: 'boolean',
    }),
    navEvents: Object.freeze({
        type: 'string',
        hasDetail: 'boolean',
        dir: 'string',
        keys: 'stringArray',
    }),
    focusTrail: Object.freeze({
        id: 'string',
        at: 'number',
    }),
    controlEvents: Object.freeze({
        control: 'string',
        value: 'number',
        at: 'number',
    }),
    overlayStates: Object.freeze({
        visible: 'boolean',
        modality: 'string',
        ring: 'string',
        at: 'number',
    }),
});

function sanitizeEvent(event, schema) {
    if (typeof event !== 'object' || event === null || Array.isArray(event)) return null;
    const out = {};
    // Writes here use only the fixed schema keys above, never client-provided
    // property names; malformed or surplus input fields are dropped.
    for (const [key, kind] of Object.entries(schema)) {
        const value = cleanTyped(event[key], kind);
        if (value !== undefined) out[key] = value;
    }
    return Object.keys(out).length ? out : null;
}

function sanitizeReport(parsed) {
    const clean = {};
    for (const [field, schema] of Object.entries(REPORT_SCHEMAS)) {
        const list = parsed[field];
        if (!Array.isArray(list)) continue;
        const sanitized = list
            .slice(0, MAX_EVENTS_PER_POST)
            .map((event) => sanitizeEvent(event, schema))
            .filter(Boolean);
        if (sanitized.length) clean[field] = sanitized;
    }
    return clean;
}

function sanitizeHello(parsed) {
    const clean = {};
    for (const field of ['ua', 'wicgNav', 'navEnabled']) {
        const value = cleanString(parsed[field]);
        if (value !== undefined) clean[field] = value;
    }
    const guestAt = cleanNumber(parsed.at);
    if (guestAt !== undefined) clean.guestAt = guestAt;
    return clean;
}

const server = createServer((req, res) => {
    if (req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(readFileSync(join(dir, 'probe.html')));
        return;
    }
    if (req.method === 'POST') {
        const path = req.url === '/hello' || req.url === '/report' ? req.url : null;
        if (path === null) {
            res.writeHead(404);
            res.end();
            return;
        }
        let body = '';
        let oversized = false;
        req.on('data', (c) => {
            body += c;
            if (body.length > MAX_BODY) {
                oversized = true;
                req.destroy();
            }
        });
        req.on('end', () => {
            if (oversized) return;
            let parsed;
            try {
                parsed = JSON.parse(body);
            } catch {
                res.writeHead(400);
                res.end();
                return;
            }
            if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
                res.writeHead(400);
                res.end();
                return;
            }
            const record = path === '/report' ? sanitizeReport(parsed) : sanitizeHello(parsed);
            // `at` is always the collector receive time. Guest clocks are
            // namespaced (guestAt) so evidence ordering cannot be rewritten by
            // a sender with a skewed or hostile clock.
            const line = JSON.stringify({ at: new Date().toISOString(), path, ...record });
            appendFileSync(outFile, line + '\n');
            if (path === '/hello') console.log('probe connected');
            if (path === '/report') {
                const keys = Array.isArray(record.keys) ? record.keys : [];
                if (keys.length) console.log('key reports received');
                if (record.longPresses) console.log('long-press reports received');
                if (record.navEvents) console.log('nav-event reports received');
            }
            res.writeHead(204);
            res.end();
        });
        return;
    }
    res.writeHead(404);
    res.end();
});

server.on('error', (e) => {
    console.error(
        `probe server failed to start: ${e.message} — existing observations in ${outFile} are untouched`
    );
    process.exit(1);
});

const isDirectRun = process.argv[1]
    ? realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))
    : false;

if (isDirectRun) {
    server.listen(port, '127.0.0.1', () => {
        appendFileSync(
            outFile,
            JSON.stringify({ at: new Date().toISOString(), path: '/run-start', port }) + '\n'
        );
        console.log(
            `probe server on http://127.0.0.1:${port} — emulator reaches it as http://10.0.2.2:${port}`
        );
        console.log(`observations: ${outFile}`);
    });
}

export { sanitizeHello, sanitizeReport };
