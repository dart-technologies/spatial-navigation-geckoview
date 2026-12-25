#!/usr/bin/env node
/**
 * ATV probe collection server — serves probe.html and collects observations.
 *
 * The probe page measures input delivery page-side (what web content actually
 * receives through the Android → GeckoView pipeline) and POSTs records here.
 * Output: scripts/atv-probe/observations.jsonl plus a console summary.
 *
 * Usage: node scripts/atv-probe/server.mjs [port]   (default 8799 — the
 * cleartext-permitted hermetic port convention the RN example already allows)
 */
import { createServer } from 'node:http';
import { readFileSync, appendFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const port = Number(process.argv[2]) || 8799;
const dir = dirname(fileURLToPath(import.meta.url));
const outFile = join(dir, 'observations.jsonl');
writeFileSync(outFile, '');

const server = createServer((req, res) => {
    if (req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(readFileSync(join(dir, 'probe.html')));
        return;
    }
    if (req.method === 'POST') {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
            let parsed;
            try {
                parsed = JSON.parse(body);
            } catch {
                parsed = { malformed: body.slice(0, 200) };
            }
            const line = JSON.stringify({ at: new Date().toISOString(), path: req.url, ...parsed });
            appendFileSync(outFile, line + '\n');
            if (req.url === '/hello') console.log('probe connected:', parsed.ua?.slice(0, 80));
            if (req.url === '/report') {
                const k = parsed.keys?.length ?? 0;
                const lp = parsed.longPresses?.length ?? 0;
                const nav = parsed.navEvents?.length ?? 0;
                if (k) {
                    const downs = parsed.keys.filter((x) => x.type === 'down');
                    const repeats = downs.filter((x) => x.repeat).length;
                    console.log(`keys: ${k} (${repeats}/${downs.length} downs repeat:true)`);
                }
                if (lp) console.log('LONG-PRESS detail:', JSON.stringify(parsed.longPresses));
                if (nav) console.log('nav events:', JSON.stringify(parsed.navEvents).slice(0, 300));
            }
            res.writeHead(204);
            res.end();
        });
        return;
    }
    res.writeHead(404);
    res.end();
});
server.listen(port, () => {
    console.log(`probe server on http://localhost:${port} — emulator reaches it as http://10.0.2.2:${port}`);
    console.log(`observations: ${outFile}`);
});
