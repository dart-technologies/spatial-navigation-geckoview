/**
 * v3.3.0 R5 — media-launcher reference fixture e2e.
 *
 * The sprint's regression-proof artifact: all R1–R4 and R6 acceptance tests
 * live here, against launcher.html — a realistic launcher using only the
 * public API (the integrator-effort acceptance criterion).
 *
 * Input injection is CDP Input.dispatchKeyEvent throughout — trusted events
 * with correct repeat/modifier shape, the closest Chromium lane to what
 * Android/GeckoView delivers.
 */

import { test, expect, type Page } from '@playwright/test';

async function focusedDataId(page: Page): Promise<string | null> {
    return page.evaluate(() => {
        const active = document.activeElement as HTMLElement | null;
        return active?.dataset?.id ?? active?.id ?? null;
    });
}

interface CdpLike {
    send: (method: string, params: object) => Promise<unknown>;
}

async function cdpKey(
    cdp: CdpLike,
    key: string,
    code: string,
    vk: number,
    opts: { autoRepeat?: boolean; alt?: boolean; type?: 'keyDown' | 'keyUp' } = {}
): Promise<void> {
    await cdp.send('Input.dispatchKeyEvent', {
        type: opts.type ?? 'keyDown',
        key,
        code,
        windowsVirtualKeyCode: vk,
        nativeVirtualKeyCode: vk,
        autoRepeat: opts.autoRepeat ?? false,
        ...(opts.alt ? { modifiers: 1 } : {}), // 1 = Alt in the CDP modifier bitfield
    });
}

const ARROW = {
    ArrowRight: { code: 'ArrowRight', vk: 39 },
    ArrowLeft: { code: 'ArrowLeft', vk: 37 },
    ArrowUp: { code: 'ArrowUp', vk: 38 },
    ArrowDown: { code: 'ArrowDown', vk: 40 },
} as const;

type ArrowKey = keyof typeof ARROW;

async function pressArrow(page: Page, cdp: CdpLike, key: ArrowKey, autoRepeat = false): Promise<void> {
    const spec = ARROW[key];
    await cdpKey(cdp, key, spec.code, spec.vk, { autoRepeat });
    // 60ms settle: consecutive same-key discrete presses must clear the 50ms
    // rapid-repeat suppression window (repeat:false input) — 30ms cadence
    // silently eats every other press, which is suppression working as designed.
    await page.waitForTimeout(60);
}

test.beforeEach(async ({ page }) => {
    await page.goto('/launcher.html');
    await page.waitForFunction(() => !!(window as { spatialNavState?: object }).spatialNavState);
});

test.describe('visibility gate: modality-aware overlay', () => {
    interface HostGateState {
        modality: string | null;
        ring: string | null;
        hostOpacity: string;
        overlayVisible: boolean;
    }

    async function hostGateState(page: Page): Promise<HostGateState> {
        return page.evaluate(() => {
            const host = document.getElementById('spatnav-focus-host');
            const overlay = host?.shadowRoot?.getElementById('spatnav-focus-overlay');
            return {
                modality: host?.getAttribute('data-modality') ?? null,
                ring: host?.getAttribute('data-ring') ?? null,
                hostOpacity: host ? getComputedStyle(host).opacity : 'missing',
                overlayVisible: overlay?.classList.contains('visible') ?? false,
            };
        });
    }

    test('default hardware-nav-only mode hides touch focus, reveals on trusted arrows, hides on trusted pointer', async ({
        page,
    }) => {
        const cdp = await page.context().newCDPSession(page);

        await page.focus('[data-id="a1"]');
        await page.waitForTimeout(120);
        let gate = await hostGateState(page);
        expect(gate.modality).toBe('touch');
        expect(gate.ring).toBe('hidden');
        expect(gate.overlayVisible).toBe(false);
        expect(gate.hostOpacity).toBe('0');

        await pressArrow(page, cdp, 'ArrowDown');
        await expect
            .poll(async () => (await hostGateState(page)).hostOpacity, {
                message: 'trusted hardware input must reveal the extension-gated overlay',
                timeout: 2000,
            })
            .toBe('1');
        gate = await hostGateState(page);
        expect(gate.modality).toBe('hardware-nav');
        expect(gate.ring).toBe('visible');
        expect(gate.overlayVisible).toBe(true);

        // Empty viewport chrome, not another focusable: the trusted pointerdown
        // itself must synchronously drive touch/hidden even before focus settles.
        const viewport = page.viewportSize() ?? { width: 1280, height: 720 };
        await page.mouse.click(viewport.width - 20, viewport.height - 20);
        await expect
            .poll(async () => (await hostGateState(page)).hostOpacity, {
                message: 'trusted pointer input must hide the extension-gated overlay',
                timeout: 2000,
            })
            .toBe('0');
        gate = await hostGateState(page);
        expect(gate.modality).toBe('touch');
        expect(gate.ring).toBe('hidden');
        expect(gate.overlayVisible).toBe(false);
    });

    test('real Tab input enters hardware modality and supplies sequential-focus indication', async ({
        page,
    }) => {
        await page.keyboard.press('Tab');
        await expect
            .poll(async () => (await hostGateState(page)).hostOpacity, {
                message: 'trusted sequential keyboard navigation must reveal the replacement focus ring',
                timeout: 2000,
            })
            .toBe('1');

        const gate = await hostGateState(page);
        expect(gate.modality).toBe('hardware-nav');
        expect(gate.ring).toBe('visible');
        expect(gate.overlayVisible).toBe(true);
        expect(await focusedDataId(page)).toBe('a1');
    });

    test('touch-focused rail edge reveals its ring when a trusted arrow is contained', async ({ page }) => {
        const cdp = await page.context().newCDPSession(page);

        await page.locator('[data-id="a1"]').click();
        await expect
            .poll(async () => (await hostGateState(page)).hostOpacity, {
                message: 'positive control: pointer focus starts hidden under the default modality gate',
                timeout: 2000,
            })
            .toBe('0');
        expect(await focusedDataId(page)).toBe('a1');

        await pressArrow(page, cdp, 'ArrowLeft');

        expect(await focusedDataId(page)).toBe('a1', 'contain-x must retain focus at the rail edge');
        await expect
            .poll(async () => (await hostGateState(page)).hostOpacity, {
                message: 'hardware input at an intentional containment boundary must reveal retained focus',
                timeout: 2000,
            })
            .toBe('1');
        const gate = await hostGateState(page);
        expect(gate.modality).toBe('hardware-nav');
        expect(gate.overlayVisible).toBe(true);
    });
});

test.describe('R3: axis-scoped containment + rail memory', () => {
    test('horizontal containment: arrows at rail ends do not escape; vertical exit is free', async ({
        page,
    }) => {
        const cdp = await page.context().newCDPSession(page);
        await page.focus('[data-id="a8"]');
        // right at the right end — confined, focus must stay inside rail A
        await pressArrow(page, cdp, 'ArrowRight');
        await pressArrow(page, cdp, 'ArrowRight');
        const afterRight = await focusedDataId(page);
        expect(afterRight?.startsWith('a'), `right-escape confined, got ${afterRight}`).toBe(true);

        await page.focus('[data-id="a1"]');
        await pressArrow(page, cdp, 'ArrowLeft');
        const afterLeft = await focusedDataId(page);
        expect(afterLeft?.startsWith('a'), `left-escape confined, got ${afterLeft}`).toBe(true);

        // vertical exit from the middle is free
        await page.focus('[data-id="a4"]');
        await pressArrow(page, cdp, 'ArrowDown');
        const afterDown = await focusedDataId(page);
        expect(afterDown?.startsWith('a'), `vertical exit must be free, still on ${afterDown}`).toBe(false);
    });

    test('enterMode=last memory: re-entering the rail lands on the remembered tile', async ({ page }) => {
        const cdp = await page.context().newCDPSession(page);
        await page.focus('[data-id="a1"]');
        // move to a5 (right x4)
        for (let i = 0; i < 4; i++) await pressArrow(page, cdp, 'ArrowRight');
        expect(await focusedDataId(page)).toBe('a5');
        // leave vertically down into rail B, then re-enter upward
        await pressArrow(page, cdp, 'ArrowDown');
        const inB = await focusedDataId(page);
        expect(inB?.startsWith('a')).toBe(false);
        await pressArrow(page, cdp, 'ArrowUp');
        expect(await focusedDataId(page)).toBe('a5');
    });

    test('RTL rail: arrows follow physical geometry, not document order', async ({ page }) => {
        const cdp = await page.context().newCDPSession(page);
        // b1 is first in DOM but geometrically rightmost under dir=rtl
        await page.focus('[data-id="b1"]');
        await pressArrow(page, cdp, 'ArrowRight');
        expect(
            (await focusedDataId(page))?.startsWith('b'),
            'nothing geometrically right of b1 — right is confined'
        ).toBe(true);
        expect(await focusedDataId(page)).toBe('b1');
        // ArrowLeft moves geometrically left — forward in RTL document order
        await pressArrow(page, cdp, 'ArrowLeft');
        expect(await focusedDataId(page)).toBe('b2');
    });

    test('virtualization swap lane: memory + navigation survive recycled element identities', async ({
        page,
    }) => {
        const cdp = await page.context().newCDPSession(page);
        await page.focus('[data-id="c3"]');
        await pressArrow(page, cdp, 'ArrowRight');
        expect(await focusedDataId(page)).toBe('c4');
        // re-render: same element objects, reversed positions, new labels
        await page.evaluate(() => (window as { __swapRailC: () => void }).__swapRailC());
        await page.waitForTimeout(400); // mutation debounce + rescan
        // focus c4 again (it moved position but the element persists), leave and re-enter
        await page.focus('[data-id="c4"]');
        await pressArrow(page, cdp, 'ArrowDown');
        const outside = await focusedDataId(page);
        expect(outside?.startsWith('c')).toBe(false);
        await pressArrow(page, cdp, 'ArrowUp');
        const reentered = await focusedDataId(page);
        // memory-under-recreation: the remembered element is recycled-but-connected,
        // so enterMode=last may return it — position-identity is 5.0 scope. The hard
        // requirement: focus lands on a valid rail-C tile, never strands.
        expect(reentered?.startsWith('c'), `re-entry must land in rail C, got ${reentered}`).toBe(true);
    });
});

test.describe('R4: playback overlay lifecycle — the lazy recovery contract', () => {
    // Adjudicated contract (PRD amendment): recovery is LAZY — focus sits
    // invalid between invalidation and the next input, and the first keypress
    // recovers AND navigates in the same dispatch (probed: ArrowUp after
    // invalidation reaches the rails, not just the resting element — no dead
    // press). Proactive recovery is opt-in scope. "Zero strand" therefore means:
    // focus is never PERMANENTLY lost — one keypress always recovers.
    test('fast CSS-hidden: one keypress recovers to valid focus (never body)', async ({ page }) => {
        await page.focus('[data-id="btn-play"]');
        await page.evaluate(() => (window as { __overlayHide: () => void }).__overlayHide());
        await page.waitForTimeout(400);
        // interim state per the lazy contract: focus may sit on body — documented
        const cdp = await page.context().newCDPSession(page);
        await pressArrow(page, cdp, 'ArrowDown');
        const recovered = await focusedDataId(page);
        // NON-VACUOUS assertion: body has no data-id — an earlier draft asserted
        // only not-null and passed vacuously on body-stranded focus
        expect(recovered, 'one keypress must recover to a real element, not body').toBeTruthy();
    });

    test('slow CSS-hidden (hint expired): recovery composes through the resting path', async ({ page }) => {
        test.setTimeout(15000);
        await page.focus('[data-id="btn-play"]');
        // wait out the 2s position-hint expiry — recovery must go through the
        // resting-element step, not geometric proximity
        await page.waitForTimeout(2300);
        await page.evaluate(() => (window as { __overlayHide: () => void }).__overlayHide());
        await page.waitForTimeout(400);
        const cdp = await page.context().newCDPSession(page);
        // ArrowDown: recovery to resting player-root, then onward navigation —
        // nothing below the player, so focus stays. Without the resting step the
        // generic fallback lands on a top-rail tile and ArrowDown moves into the
        // rails — player-root is discriminating for the resting path.
        await pressArrow(page, cdp, 'ArrowDown');
        expect(await focusedDataId(page)).toBe('player-root');
    });

    test('rapid show/hide cycling: recovery survives the benign-invalidating stress shape', async ({
        page,
    }) => {
        test.setTimeout(15000);
        await page.focus('[data-id="btn-play"]');
        await page.evaluate(() =>
            (window as { __overlayCycle: (n: number, ms: number) => void }).__overlayCycle(10, 60)
        );
        await page.waitForTimeout(1400);
        const cdp = await page.context().newCDPSession(page);
        await pressArrow(page, cdp, 'ArrowDown');
        const recovered = await focusedDataId(page);
        expect(recovered, 'one keypress must recover to a real element after rapid cycling').toBeTruthy();
        // and navigation remains functional afterwards — zero permanent strand
        await pressArrow(page, cdp, 'ArrowUp');
        await pressArrow(page, cdp, 'ArrowDown');
        expect(await focusedDataId(page)).toBeTruthy();
    });
});

test.describe('R6: slider pass-through + media-key contract', () => {
    test('arrows on the range seek bar move the value (input events); cross-axis navigates away', async ({
        page,
    }) => {
        const cdp = await page.context().newCDPSession(page);
        await page.focus('[data-id="seek-bar"]');
        const before = await page.evaluate(
            () => (document.getElementById('seek-bar') as HTMLInputElement).value
        );
        await pressArrow(page, cdp, 'ArrowRight');
        await pressArrow(page, cdp, 'ArrowRight');
        const after = await page.evaluate(
            () => (document.getElementById('seek-bar') as HTMLInputElement).value
        );
        expect(Number(after)).toBeGreaterThan(Number(before));
        const inputEvents = await page.evaluate(
            () => (window as { __seekInputEvents: number }).__seekInputEvents
        );
        expect(inputEvents).toBeGreaterThanOrEqual(2);
        // focus must NOT have moved — the value axis belongs to the control
        expect(await focusedDataId(page)).toBe('seek-bar');
        // cross-axis navigates away
        await pressArrow(page, cdp, 'ArrowUp');
        expect(await focusedDataId(page)).not.toBe('seek-bar');
    });

    test('vertical-writing native range owns vertical arrows in a real browser', async ({ page }) => {
        const cdp = await page.context().newCDPSession(page);
        await page.evaluate(() => {
            const input = document.createElement('input');
            input.type = 'range';
            input.id = 'vertical-seek';
            input.dataset.id = 'vertical-seek';
            input.min = '0';
            input.max = '100';
            input.value = '50';
            input.style.writingMode = 'vertical-lr';
            input.style.position = 'fixed';
            input.style.right = '8px';
            input.style.bottom = '8px';
            input.style.width = '24px';
            input.style.height = '160px';
            input.style.zIndex = '9999';
            input.addEventListener('input', () => {
                const w = window as { __verticalSeekInputEvents?: number };
                w.__verticalSeekInputEvents = (w.__verticalSeekInputEvents ?? 0) + 1;
            });
            document.body.appendChild(input);
        });
        // Let the mutation observer rescan so the control is genuinely part of
        // the spatial graph before cross-axis assertions depend on moving away.
        await page.waitForTimeout(150);
        await page.focus('#vertical-seek');
        expect(await focusedDataId(page)).toBe('vertical-seek');

        await pressArrow(page, cdp, 'ArrowUp');
        await pressArrow(page, cdp, 'ArrowDown');
        const inputEvents = await page.evaluate(
            () => (window as { __verticalSeekInputEvents?: number }).__verticalSeekInputEvents ?? 0
        );
        expect(inputEvents, 'vertical arrows must reach the native range control').toBeGreaterThanOrEqual(1);
        expect(await focusedDataId(page)).toBe('vertical-seek');

        await pressArrow(page, cdp, 'ArrowLeft');
        expect(await focusedDataId(page), 'cross-axis input must remain spatial navigation').not.toBe(
            'vertical-seek'
        );
    });

    test('Chromium ignores Gecko-only orient on a horizontal native range', async ({ page }) => {
        const cdp = await page.context().newCDPSession(page);
        await page.evaluate(() => {
            const input = document.createElement('input');
            input.type = 'range';
            input.id = 'orient-horizontal-seek';
            input.dataset.id = 'orient-horizontal-seek';
            input.setAttribute('orient', 'vertical');
            input.min = '0';
            input.max = '100';
            input.value = '50';
            input.style.position = 'fixed';
            input.style.left = '8px';
            input.style.bottom = '8px';
            input.style.width = '160px';
            input.style.height = '24px';
            input.style.zIndex = '9999';
            input.addEventListener('input', () => {
                const w = window as { __orientHorizontalInputEvents?: number };
                w.__orientHorizontalInputEvents = (w.__orientHorizontalInputEvents ?? 0) + 1;
            });
            const neighbor = document.createElement('button');
            neighbor.dataset.id = 'orient-horizontal-neighbor';
            neighbor.textContent = 'neighbor';
            neighbor.style.position = 'fixed';
            neighbor.style.left = '220px';
            neighbor.style.bottom = '8px';
            neighbor.style.width = '90px';
            neighbor.style.height = '24px';
            document.body.append(input, neighbor);
        });
        await page.waitForTimeout(150);
        await page.focus('#orient-horizontal-seek');
        expect(await focusedDataId(page)).toBe('orient-horizontal-seek');

        await pressArrow(page, cdp, 'ArrowRight');
        const inputEvents = await page.evaluate(
            () => (window as { __orientHorizontalInputEvents?: number }).__orientHorizontalInputEvents ?? 0
        );
        expect(inputEvents, 'Chromium renders this range horizontally, so Right belongs to the control').toBe(
            1
        );
        expect(await focusedDataId(page)).toBe('orient-horizontal-seek');
    });

    test('legacy slider-vertical appearance owns vertical arrows in a real browser', async ({ page }) => {
        const cdp = await page.context().newCDPSession(page);
        await page.evaluate(() => {
            const input = document.createElement('input');
            input.type = 'range';
            input.id = 'appearance-vertical-seek';
            input.dataset.id = 'appearance-vertical-seek';
            input.min = '0';
            input.max = '100';
            input.value = '50';
            input.style.appearance = 'slider-vertical';
            input.style.position = 'fixed';
            input.style.right = '8px';
            input.style.top = '8px';
            input.style.width = '24px';
            input.style.height = '160px';
            input.style.zIndex = '9999';
            input.addEventListener('input', () => {
                const w = window as { __appearanceVerticalInputEvents?: number };
                w.__appearanceVerticalInputEvents = (w.__appearanceVerticalInputEvents ?? 0) + 1;
            });
            document.body.appendChild(input);
        });
        await page.waitForTimeout(150);
        await page.focus('#appearance-vertical-seek');
        expect(await focusedDataId(page)).toBe('appearance-vertical-seek');

        await pressArrow(page, cdp, 'ArrowUp');
        const inputEvents = await page.evaluate(
            () =>
                (window as { __appearanceVerticalInputEvents?: number }).__appearanceVerticalInputEvents ?? 0
        );
        expect(inputEvents, 'vertical appearance makes Up control input in Chromium').toBe(1);
        expect(await focusedDataId(page)).toBe('appearance-vertical-seek');

        await pressArrow(page, cdp, 'ArrowLeft');
        expect(await focusedDataId(page), 'cross-axis input must remain spatial navigation').not.toBe(
            'appearance-vertical-seek'
        );
    });

    test('media keys arrive at page listeners unconsumed in every focus state', async ({ page }) => {
        const cdp = await page.context().newCDPSession(page);
        const mediaKeys = [
            { key: 'MediaPlayPause', code: 'MediaPlayPause', vk: 179 },
            { key: 'MediaFastForward', code: 'MediaFastForward', vk: 176 },
            { key: 'MediaRewind', code: 'MediaRewind', vk: 177 },
            { key: 'MediaStop', code: 'MediaStop', vk: 178 },
        ];
        for (const focusTarget of ['a3', 'btn-play', 'seek-bar']) {
            await page.focus(`[data-id="${focusTarget}"]`);
            for (const mk of mediaKeys) {
                await cdpKey(cdp, mk.key, mk.code, mk.vk);
            }
        }
        await page.waitForTimeout(100);
        const counts = await page.evaluate(
            () => (window as { __mediaKeys: Record<string, number> }).__mediaKeys
        );
        for (const mk of mediaKeys) {
            expect(counts[mk.key] ?? 0, `${mk.key} must arrive unconsumed in all focus states`).toBe(3);
        }
    });

    test('Alt+ArrowLeft reaches the page unconsumed and does not navigate', async ({ page }) => {
        const cdp = await page.context().newCDPSession(page);
        await page.focus('[data-id="a4"]');
        await cdpKey(cdp, 'ArrowLeft', 'ArrowLeft', 37, { alt: true });
        await page.waitForTimeout(80);
        expect(await focusedDataId(page)).toBe('a4');
        const altCount = await page.evaluate(() => (window as { __altArrows: number }).__altArrows);
        expect(altCount).toBe(1);
    });
});

test.describe('R1+R2 in the launcher fixture', () => {
    test('held-key stream traverses rail A without loss at hardware-realistic cadence', async ({ page }) => {
        const cdp = await page.context().newCDPSession(page);
        await page.focus('[data-id="a1"]');
        await pressArrow(page, cdp, 'ArrowRight', false); // initial press
        // held-key stream: repeat:true at 25ms — inside the 50ms threshold with jitter margin
        for (let i = 0; i < 7; i++) {
            await page.waitForTimeout(25);
            await cdpKey(cdp, 'ArrowRight', 'ArrowRight', 39, { autoRepeat: true });
        }
        await page.waitForTimeout(80);
        // initial + 7 repeats = 8 moves potential, rail caps at a8 — must reach the end
        expect(await focusedDataId(page)).toBe('a8');
    });

    test('long-press on a tile fires the gesture surface and suppresses click activation', async ({
        page,
    }) => {
        const cdp = await page.context().newCDPSession(page);
        await page.focus('[data-id="a1"]');
        await cdp.send('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: 'Enter',
            code: 'Enter',
            windowsVirtualKeyCode: 13,
            nativeVirtualKeyCode: 13,
        });
        await page.waitForTimeout(320); // past the 200ms threshold
        await cdp.send('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key: 'Enter',
            code: 'Enter',
            windowsVirtualKeyCode: 13,
            nativeVirtualKeyCode: 13,
        });
        await page.waitForTimeout(80);
        const lp = await page.evaluate(
            () => (window as { __longPresses: Record<string, number> }).__longPresses
        );
        expect(lp['a1'] ?? 0).toBe(1);
        // preventDefault in the fixture listener suppresses activation
        const clicks = await page.evaluate(() => (window as { __clicks: Record<string, number> }).__clicks);
        expect(clicks['a1'] ?? 0).toBe(0);
    });
});

test.describe('R5: latency measurement harness', () => {
    test('keypress-to-focus-paint pipeline latency across percentiles', async ({ page }) => {
        test.setTimeout(20000);
        const cdp = await page.context().newCDPSession(page);
        await page.evaluate(() => {
            (window as { __latencyArmed: boolean }).__latencyArmed = true;
        });
        await page.focus('[data-id="a1"]');
        // 14 vertical-free horizontal moves across the rails, moderate cadence
        for (let i = 0; i < 14; i++) {
            await cdpKey(
                cdp,
                i % 2 === 0 ? 'ArrowRight' : 'ArrowLeft',
                i % 2 === 0 ? 'ArrowRight' : 'ArrowLeft',
                i % 2 === 0 ? 39 : 37
            );
            await page.waitForTimeout(90);
        }
        await page.waitForTimeout(400);
        const latencies = await page.evaluate(
            () =>
                (window as { __latencies: { keydownToFocus: number; keydownToPaint: number }[] }).__latencies
        );
        expect(latencies.length).toBeGreaterThanOrEqual(10);
        const paints = latencies.map((l) => l.keydownToPaint).sort((a, b) => a - b);
        const p50 = paints[Math.floor(paints.length * 0.5)];
        const p95 = paints[Math.floor(paints.length * 0.95)];
        const p100 = paints[paints.length - 1];
        console.log(
            `latency harness: n=${paints.length} p50=${p50.toFixed(1)}ms p95=${p95.toFixed(1)}ms p100=${p100.toFixed(1)}ms`
        );
        // Sanity guard only — catalog-density targets are 5.0 scope per the PRD.
        // This harness is the measurement infrastructure, not the gate.
        expect(p100).toBeLessThan(500);
    });
});
