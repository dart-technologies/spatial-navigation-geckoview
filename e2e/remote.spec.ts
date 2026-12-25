/**
 * v3.3.0 R1+R2 — remote ergonomics end-to-end.
 *
 * R1: genuine held-key repeats (repeat:true, platform-attested) must survive
 * the rapid-repeat suppression — the central remote-use-case defect this
 * release exists to fix. Repeat injection uses CDP Input.dispatchKeyEvent
 * with autoRepeat:true, which produces trusted keydowns with repeat:true —
 * the same shape Android/GeckoView delivers for a held D-pad key.
 *
 * R2: keyup-migration long-press — activation resolves at keyup, the
 * cancellable spatialNavigationLongPress event fires at threshold, and the
 * preventDefault contract decides whether activation follows.
 */

import { test, expect, type Page } from '@playwright/test';

async function focusedDataId(page: Page): Promise<string | null> {
    return page.evaluate(() => {
        const active = document.activeElement as HTMLElement | null;
        return active?.dataset.id ?? null;
    });
}

/** Dispatch one trusted keydown with the given autoRepeat shape via CDP. */
async function cdpKeydown(
    cdp: { send: (method: string, params: object) => Promise<unknown> },
    autoRepeat: boolean
): Promise<void> {
    await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: 'ArrowRight',
        code: 'ArrowRight',
        windowsVirtualKeyCode: 39,
        nativeVirtualKeyCode: 39,
        autoRepeat,
    });
}

test.describe('R1: held-key repeat discrimination', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto('/remote.html');
        await page.waitForFunction(() => !!(window as { spatialNavState?: object }).spatialNavState);
        await page.focus('[data-id="r1"]');
    });

    test('repeat:true held-key stream advances across >=10 consecutive tiles without loss', async ({
        page,
    }) => {
        const cdp = await page.context().newCDPSession(page);
        // Initial press — repeat:false, the genuine first keydown.
        await cdpKeydown(cdp, false);
        await page.waitForTimeout(20);
        // Hardware-realistic held-key stream: repeat:true at 25ms intervals —
        // the fast end of the Android repeat band, safely inside the 50ms
        // suppression threshold even with timer jitter (40ms proved to
        // straddle it) — exactly the input shape pre-v3.3.0 suppression ate whole.
        for (let i = 0; i < 11; i++) {
            await page.waitForTimeout(25);
            await cdpKeydown(cdp, true);
        }
        await page.waitForTimeout(120);

        const focused = await focusedDataId(page);
        const index = focused ? parseInt(focused.slice(1), 10) : 0;
        expect(
            index,
            `held-key stream must traverse the rail — focus reached r${index} (need >= r11)`
        ).toBeGreaterThanOrEqual(11);
    });

    test('control: repeat:false burst at identical cadence is still suppressed', async ({ page }) => {
        const cdp = await page.context().newCDPSession(page);
        await cdpKeydown(cdp, false);
        await page.waitForTimeout(20);
        for (let i = 0; i < 11; i++) {
            await page.waitForTimeout(25);
            await cdpKeydown(cdp, false);
        }
        await page.waitForTimeout(120);

        // Suppression semantics, verified empirically against the implementation:
        // suppressed duplicates do not rotate the timestamp baseline, so a
        // CONTINUOUS repeat:false stream passes roughly every other event
        // (~half rate — the cost bound is halving, not elimination). The
        // discriminating signal against a neutered-repeat-gate mutation is
        // therefore comparative: repeat:false must advance meaningfully fewer
        // tiles than the lossless repeat:true stream (>=11). At 25ms cadence
        // correct behavior lands around r5-r6; the mutation lands r11+.
        const focused = await focusedDataId(page);
        const index = focused ? parseInt(focused.slice(1), 10) : 0;
        expect(
            index,
            `repeat:false stream must stay rate-limited — focus reached r${index} (mutation shape: r11+)`
        ).toBeLessThanOrEqual(8);
    });
});

test.describe('R2: long-press keyup migration', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto('/remote.html');
        await page.waitForFunction(() => !!(window as { spatialNavState?: object }).spatialNavState);
    });

    test('short press activates at keyup and never fires the gesture', async ({ page }) => {
        await page.focus('[data-id="act-b"]');
        await page.keyboard.down('Enter');
        await page.waitForTimeout(60);
        // Not yet — migration means no keydown activation.
        expect(await page.evaluate(() => window.__clicks['act-b'])).toBe(0);
        await page.keyboard.up('Enter');
        await page.waitForTimeout(100);
        expect(await page.evaluate(() => window.__clicks['act-b'])).toBe(1);
        expect(await page.evaluate(() => window.__longPresses['act-b'])).toBe(0);
    });

    test('held press fires spatialNavigationLongPress once at threshold', async ({ page }) => {
        await page.focus('[data-id="act-b"]');
        await page.keyboard.down('Enter');
        await page.waitForTimeout(400);
        await page.keyboard.up('Enter');
        await page.waitForTimeout(100);
        expect(await page.evaluate(() => window.__longPresses['act-b'])).toBe(1);
    });

    test('preventDefaulted long-press suppresses keyup activation; unhandled degrades to activation', async ({
        page,
    }) => {
        // act-a cancels — no activation may follow.
        await page.focus('[data-id="act-a"]');
        await page.keyboard.down('Enter');
        await page.waitForTimeout(400);
        await page.keyboard.up('Enter');
        await page.waitForTimeout(100);
        expect(await page.evaluate(() => window.__longPresses['act-a'])).toBe(1);
        expect(await page.evaluate(() => window.__clicks['act-a'])).toBe(0);

        // act-b does not cancel — ordinary activation follows at keyup.
        await page.focus('[data-id="act-b"]');
        await page.keyboard.down('Enter');
        await page.waitForTimeout(400);
        await page.keyboard.up('Enter');
        await page.waitForTimeout(100);
        expect(await page.evaluate(() => window.__longPresses['act-b'])).toBe(1);
        expect(await page.evaluate(() => window.__clicks['act-b'])).toBe(1);
    });
});

/* TypeScript surface for the fixture globals. */
declare global {
    interface Window {
        __clicks: Record<string, number>;
        __longPresses: Record<string, number>;
    }
}
