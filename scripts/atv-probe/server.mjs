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
 * size-capped, shape-validated, and control-character-scrubbed; the file is
 * evidence, so nothing is ever truncated at startup — runs are separated by
 * marker lines, and a failed second bind cannot erase a live collector's data.
 *
 * Usage: node scripts/atv-probe/server.mjs [port]   (default 8799 — the
 * cleartext-permitted hermetic port convention the RN example already allows)
 */
import { createServer } from 'node:http';
import { readFileSync, appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const port = Number(process.argv[2]) || 8799;
const dir = dirname(fileURLToPath(import.meta.url));
const outFile = join(dir, 'observations.jsonl');
const MAX_BODY = 64 * 1024;
const MAX_EVENTS_PER_POST = 500;

/** Scrub CR/LF and control characters so a crafted payload cannot forge or
 * corrupt log lines (structure is preserved; content is flattened). */
function scrub(value) {
    if (typeof value !== 'string') return value;
    // eslint-disable-next-line no-control-regex
    return value.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 300);
}

function sanitizeEvent(e) {
    if (typeof e !== 'object' || e === null) return null;
    const out = {};
    for (const [k, v] of Object.entries(e)) {
        if (typeof v === 'string') out[scrub(k)] = scrub(v);
        else if (typeof v === 'number' || typeof v === 'boolean' || v === null) out[scrub(k)] = v;
        else if (Array.isArray(v))
            out[scrub(k)] = v.slice(0, 20).map((x) => (typeof x === 'string' ? scrub(x) : x));
    }
    return out;
}

function sanitizeReport(parsed) {
    const clean = {};
    for (const field of ['keys', 'longPresses', 'navEvents', 'focusTrail']) {
        const list = parsed[field];
        if (!Array.isArray(list)) continue;
        const sanitized = list.slice(0, MAX_EVENTS_PER_POST).map(sanitizeEvent).filter(Boolean);
        if (sanitized.length) clean[field] = sanitized;
    }
    return clean;
}

const server = createServer((req, res) => {
    if (req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(readFileSync(join(dir, 'probe.html')));
        return;
    }
    if (req.method === 'POST') {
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
            if (typeof parsed !== 'object' || parsed === null) {
                res.writeHead(400);
                res.end();
                return;
            }
            const path = req.url === '/hello' || req.url === '/report' ? req.url : '/unknown';
            const record =
                path === '/report'
                    ? sanitizeReport(parsed)
                    : Object.fromEntries(
                          Object.entries(parsed)
                              .filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v))
                              .map(([k, v]) => [scrub(k), typeof v === 'string' ? scrub(v) : v])
                      );
            const line = JSON.stringify({ at: new Date().toISOString(), path, ...record });
            appendFileSync(outFile, line + '\n');
            if (path === '/hello') console.log('probe connected:', record.ua?.slice(0, 80));
            if (path === '/report') {
                const keys = Array.isArray(record.keys) ? record.keys : [];
                const downs = keys.filter((x) => x.type === 'down');
                const repeats = downs.filter((x) => x.repeat).length;
                if (keys.length)
                    console.log(`keys: ${keys.length} (${repeats}/${downs.length} downs repeat:true)`);
                if (record.longPresses) console.log('LONG-PRESS detail:', JSON.stringify(record.longPresses));
                if (record.navEvents)
                    console.log('nav events:', JSON.stringify(record.navEvents).slice(0, 300));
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

server.listen(port, '127.0.0.1', () => {
    appendFileSync(
        outFile,
        JSON.stringify({ at: new Date().toISOString(), path: '/run-start', port }) + '\n'
    );
    console.log(`probe server on http://127.0.0.1:${port} — emulator reaches it as http://10.0.2.2:${port}`);
    console.log(`observations: ${outFile}`);
});
