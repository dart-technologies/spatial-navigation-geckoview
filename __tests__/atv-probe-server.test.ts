/**
 * Regression tests for the ATV probe collector's trust boundary. The
 * collector is loopback-only validation infrastructure, but the emulator
 * guest is still remote input: malformed payloads must not rewrite collector
 * clocks, forge log lines, inject object properties, or stop collection.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { Browser, Response as HappyDomResponse } from 'happy-dom';
import { readFileSync } from 'node:fs';

import { sanitizeHello, sanitizeReport } from '../scripts/atv-probe/server.mjs';

test('sanitizeHello namespaces guest clock and drops malformed fields', () => {
    const clean = sanitizeHello({
        ua: 'Gecko\r\nforged-line',
        at: 1234.5,
        wicgNav: 'undefined',
        navEnabled: 'undefined',
        unexpected: 'dropped',
    });

    assert.deepEqual(clean, {
        ua: 'Gecko  forged-line',
        wicgNav: 'undefined',
        navEnabled: 'undefined',
        guestAt: 1234.5,
    });
    assert.equal(
        Object.prototype.hasOwnProperty.call(clean, 'at'),
        false,
        'collector receive time owns the at field'
    );
    assert.deepEqual(sanitizeHello({ ua: { evil: true }, at: 'not-a-number' }), {});
});

test('sanitizeReport preserves valid probe evidence', () => {
    const clean = sanitizeReport({
        keys: [{ type: 'down', key: 'Enter', repeat: false, ts: 10, trusted: true, at: 11 }],
        longPresses: [{ hasDetail: true, key: 'Enter', duration: 253, targetReadable: true }],
        navEvents: [
            { type: 'navbeforefocus', hasDetail: true, dir: 'right', keys: ['dir', 'relatedTarget'] },
        ],
        focusTrail: [{ id: 'p2(poll)', at: 42 }],
        controlEvents: [{ control: 'seek', value: 41, at: 43 }],
        overlayStates: [{ visible: true, at: 44 }],
    });

    assert.deepEqual(clean, {
        keys: [{ type: 'down', key: 'Enter', repeat: false, ts: 10, trusted: true, at: 11 }],
        longPresses: [{ hasDetail: true, key: 'Enter', duration: 253, targetReadable: true }],
        navEvents: [
            { type: 'navbeforefocus', hasDetail: true, dir: 'right', keys: ['dir', 'relatedTarget'] },
        ],
        focusTrail: [{ id: 'p2(poll)', at: 42 }],
        controlEvents: [{ control: 'seek', value: 41, at: 43 }],
        overlayStates: [{ visible: true, at: 44 }],
    });
});

test('sanitizeReport uses fixed output keys and cannot inject object properties', () => {
    const hostile = JSON.parse(
        '{"type":"down","key":"Enter","repeat":false,"ts":10,"trusted":true,"at":11,"__proto__":{"polluted":true},"evil":"dropped"}'
    );
    const clean = sanitizeReport({ keys: [hostile] }) as Record<string, unknown>;
    const keys = clean.keys as Array<Record<string, unknown>>;

    assert.equal((Object.prototype as Record<string, unknown>).polluted, undefined);
    assert.deepEqual(keys, [{ type: 'down', key: 'Enter', repeat: false, ts: 10, trusted: true, at: 11 }]);
    assert.equal(Object.prototype.hasOwnProperty.call(keys[0], 'evil'), false);
});

test('sanitizeReport scrubs control characters and drops malformed events', () => {
    const clean = sanitizeReport({
        keys: [
            null,
            [],
            { type: 'up', key: 'ArrowUp\nforged', repeat: false, ts: 20, trusted: true, at: 21 },
        ],
        navEvents: [{ type: 'navnotarget', hasDetail: true, dir: 'up', keys: ['dir', 'bad\rkey', 42] }],
        unexpected: [{ type: 'dropped' }],
    }) as Record<string, unknown>;
    const keys = clean.keys as Array<Record<string, unknown>>;
    const navEvents = clean.navEvents as Array<Record<string, unknown>>;

    assert.deepEqual(keys, [
        { type: 'up', key: 'ArrowUp forged', repeat: false, ts: 20, trusted: true, at: 21 },
    ]);
    assert.deepEqual(navEvents, [
        { type: 'navnotarget', hasDetail: true, dir: 'up', keys: ['dir', 'bad key'] },
    ]);
    assert.equal(Object.prototype.hasOwnProperty.call(clean, 'unexpected'), false);
});

test('probe focus polling records changes without unchanged-focus noise', async () => {
    const probeHtml = readFileSync(new URL('../scripts/atv-probe/probe.html', import.meta.url), 'utf8');
    const posts: Array<{ url: string; body: string }> = [];
    const browser = new Browser({
        settings: {
            enableJavaScriptEvaluation: true,
            suppressInsecureJavaScriptEnvironmentWarning: true,
            fetch: {
                interceptor: {
                    async beforeAsyncRequest({ request }) {
                        posts.push({ url: request.url, body: await request.clone().text() });
                        return new HappyDomResponse(null, { status: 204 });
                    },
                },
            },
        },
    });
    let page: ReturnType<Browser['newPage']> | undefined;

    async function waitForPosts(count: number): Promise<void> {
        const deadline = Date.now() + 5000;
        while (posts.length < count && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 25));
        }
        assert.equal(posts.length, count, `expected ${count} probe posts, got ${posts.length}`);
    }

    function report(index: number): { focusTrail: Array<{ id: string }> } {
        const post = posts.filter((x) => x.url.endsWith('/report'))[index];
        assert.ok(post, 'expected probe report post');
        return JSON.parse(post.body) as { focusTrail: Array<{ id: string }> };
    }

    try {
        page = browser.newPage();
        page.url = 'http://probe.test/';
        page.content = probeHtml;

        await waitForPosts(2); // hello plus the first non-empty report
        assert.deepEqual(
            report(0).focusTrail.map((x) => x.id),
            ['p1'],
            'positive control: initial focus evidence is captured'
        );

        page.evaluate('document.querySelector("[data-id=p2]").focus()');
        await waitForPosts(3);
        assert.deepEqual(
            report(1).focusTrail.map((x) => x.id),
            ['p2'],
            'focusin owns the transition; the matching poll does not duplicate it'
        );

        await new Promise((resolve) => setTimeout(resolve, 1300));
        assert.equal(posts.length, 3, 'unchanged focus must not keep producing a report every second');
    } finally {
        if (page) await page.close();
        await browser.close();
    }
});
