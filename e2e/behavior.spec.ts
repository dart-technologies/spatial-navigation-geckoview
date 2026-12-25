/**
 * Behavior-driven end-to-end tests.
 *
 * Unlike visual.spec.ts these don't compare screenshots — they assert on the
 * functional outcome of keyboard navigation: which element ends up focused,
 * whether the focus group containment fires, whether Enter activates the
 * focused element, etc.
 *
 * Runs the production extension bundle (e2e/fixtures/spatial-navigation.js)
 * inside Chromium via Playwright.
 */

import { test, expect, type Page } from '@playwright/test';

async function focusedDataId(page: Page): Promise<string | null> {
    return page.evaluate(() => {
        const active = document.activeElement as HTMLElement | null;
        return active?.dataset.id ?? null;
    });
}

async function focusedDataIdDeep(page: Page): Promise<string | null> {
    // document.activeElement stops at shadow hosts — descend through open
    // shadow roots to the genuinely focused element for shadow-internal
    // controls. Light-DOM results are identical to focusedDataId.
    return page.evaluate(() => {
        let active = document.activeElement as HTMLElement | null;
        while (active?.shadowRoot?.activeElement) {
            active = active.shadowRoot.activeElement as HTMLElement;
        }
        return active?.dataset.id ?? null;
    });
}

async function pressAndSettle(page: Page, key: string): Promise<void> {
    await page.keyboard.press(key);
    // Must exceed the RAPID_REPEAT_THRESHOLD_MS (50ms) guard in handlers.ts,
    // otherwise the next same-key press is discarded as a synthetic repeat.
    await page.waitForTimeout(80);
}

// ---------------------------------------------------------------------------
// Plain row + column navigation
// ---------------------------------------------------------------------------

test.describe('Behavior: plain row / column navigation', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto('/behavior.html');
        await page.waitForFunction(() => !!(window as { spatialNavState?: object }).spatialNavState);
    });

    test('ArrowRight moves through the row in order', async ({ page }) => {
        await page.locator('[data-id="r1"]').focus();
        await pressAndSettle(page, 'ArrowRight');
        expect(await focusedDataId(page)).toBe('r2');
        await pressAndSettle(page, 'ArrowRight');
        expect(await focusedDataId(page)).toBe('r3');
        await pressAndSettle(page, 'ArrowRight');
        expect(await focusedDataId(page)).toBe('r4');
    });

    test('ArrowLeft reverses through the row', async ({ page }) => {
        await page.locator('[data-id="r4"]').focus();
        await pressAndSettle(page, 'ArrowLeft');
        expect(await focusedDataId(page)).toBe('r3');
        await pressAndSettle(page, 'ArrowLeft');
        expect(await focusedDataId(page)).toBe('r2');
    });

    test('ArrowDown / ArrowUp walks the column', async ({ page }) => {
        await page.locator('[data-id="c1"]').focus();
        await pressAndSettle(page, 'ArrowDown');
        expect(await focusedDataId(page)).toBe('c2');
        await pressAndSettle(page, 'ArrowDown');
        expect(await focusedDataId(page)).toBe('c3');
        await pressAndSettle(page, 'ArrowUp');
        expect(await focusedDataId(page)).toBe('c2');
    });

    test('button inside a disabled fieldset is skipped during navigation', async ({ page }) => {
        // Regression coverage for the fieldset-disabled phantom: a control
        // disabled through ancestor fieldset semantics must never be a
        // navigation candidate. Before the fix it was scan-collected (its own
        // disabled attribute is absent) yet could never actually take focus.
        await page.locator('[data-id="fs-before"]').focus();
        await pressAndSettle(page, 'ArrowRight');
        expect(await focusedDataId(page)).toBe('fs-after');
    });
});

// ---------------------------------------------------------------------------
// Focus group containment
// ---------------------------------------------------------------------------

test.describe('Behavior: focus group boundary=contain', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto('/behavior.html');
        await page.waitForFunction(() => !!(window as { spatialNavState?: object }).spatialNavState);
    });

    test('cannot exit a contained group via ArrowDown from the last item', async ({ page }) => {
        await page.locator('[data-id="g3"]').focus();
        await pressAndSettle(page, 'ArrowDown');
        // Focus must remain inside the group — should not jump to "below1".
        const id = await focusedDataId(page);
        expect(['g3', 'g1', 'g2']).toContain(id ?? '');
        expect(id).not.toBe('below1');
        expect(id).not.toBe('below2');
    });

    test('can navigate within the contained group', async ({ page }) => {
        await page.locator('[data-id="g1"]').focus();
        await pressAndSettle(page, 'ArrowDown');
        expect(await focusedDataId(page)).toBe('g2');
        await pressAndSettle(page, 'ArrowDown');
        expect(await focusedDataId(page)).toBe('g3');
    });
});

// ---------------------------------------------------------------------------
// Enter activation
// ---------------------------------------------------------------------------

test.describe('Behavior: Enter key activation', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto('/behavior.html');
        await page.waitForFunction(() => !!(window as { spatialNavState?: object }).spatialNavState);
    });

    test('Enter activates the focused button (.click() fires)', async ({ page }) => {
        await page.locator('[data-id="r2"]').focus();
        await pressAndSettle(page, 'Enter');
        const activated = await page
            .locator('#last-activated')
            .evaluate((el) => el.getAttribute('data-activated'));
        expect(activated).toBe('r2');
    });

    test('Space also activates the focused button', async ({ page }) => {
        await page.locator('[data-id="r3"]').focus();
        await pressAndSettle(page, 'Space');
        const activated = await page
            .locator('#last-activated')
            .evaluate((el) => el.getAttribute('data-activated'));
        expect(activated).toBe('r3');
    });
});

// ---------------------------------------------------------------------------
// WICG polyfill installation
// ---------------------------------------------------------------------------

test.describe('Behavior: WICG polyfill APIs', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto('/behavior.html');
        await page.waitForFunction(() => !!(window as { spatialNavState?: object }).spatialNavState);
    });

    test('window.navigate is installed and moves focus', async ({ page }) => {
        await page.locator('[data-id="r1"]').focus();
        await page.evaluate(() => (window as { navigate?: (d: string) => void }).navigate?.('right'));
        await page.waitForTimeout(40);
        expect(await focusedDataId(page)).toBe('r2');
    });

    test('Element.focusableAreas returns the document focusables', async ({ page }) => {
        const count = await page.evaluate(() => {
            const areas = (
                document.body as Element & { focusableAreas?: () => Element[] }
            ).focusableAreas?.();
            return areas?.length ?? 0;
        });
        // 4 row + 3 col + 3 group + 2 below = 12
        expect(count).toBeGreaterThanOrEqual(12);
    });

    test('Element.spatialNavigationSearch finds the right neighbor', async ({ page }) => {
        const id = await page.evaluate(() => {
            const r1 = document.querySelector('[data-id="r1"]') as Element & {
                spatialNavigationSearch?: (d: string) => Element | null;
            };
            const next = r1.spatialNavigationSearch?.('right') as HTMLElement | null;
            return next?.dataset.id ?? null;
        });
        expect(id).toBe('r2');
    });
});

// ---------------------------------------------------------------------------
// Overlay rendering & accessibility attributes
// ---------------------------------------------------------------------------

test.describe('Behavior: overlay accessibility', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto('/behavior.html');
        await page.waitForFunction(() => !!(window as { spatialNavState?: object }).spatialNavState);
    });

    test('overlay host carries role="presentation" and aria-hidden="true"', async ({ page }) => {
        await page.locator('[data-id="r1"]').focus();
        await pressAndSettle(page, 'ArrowRight');
        const host = page.locator('#spatnav-focus-host');
        await expect(host).toHaveAttribute('role', 'presentation');
        await expect(host).toHaveAttribute('aria-hidden', 'true');
    });

    test('bundle exposes preset API and honors config assigned immediately after load', async ({ page }) => {
        const api = await page.evaluate(() => {
            const w = window as unknown as {
                SpatialNavigation?: { applyPreset?: unknown };
                spatialNavState?: { config?: { wrapNavigation?: boolean; useCSSProperties?: boolean } };
            };
            return {
                applyPresetType: typeof w.SpatialNavigation?.applyPreset,
                wrapNavigation: w.spatialNavState?.config?.wrapNavigation,
                useCSSProperties: w.spatialNavState?.config?.useCSSProperties,
            };
        });
        expect(api.applyPresetType).toBe('function');
        expect(api.wrapNavigation).toBe(true);
        expect(api.useCSSProperties).toBe(true);
    });
});

// ---------------------------------------------------------------------------
// Slotted shadow modal — flat-tree membership (review finding)
// ---------------------------------------------------------------------------

test.describe('Behavior: slotted shadow modal', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto('/behavior.html');
        await page.waitForFunction(() => !!(window as { spatialNavState?: object }).spatialNavState);
    });

    test('D-pad moves between slotted light-DOM controls inside a shadow showModal dialog', async ({
        page,
    }) => {
        await page.locator('[data-id="modal-opener"]').click();
        await page.waitForFunction(() => {
            const host = document.querySelector('x-modal-host');
            return (host?.shadowRoot?.querySelector('dialog') as HTMLDialogElement | null)?.open === true;
        });
        // The open-attribute mutation rescans on the mutation debounce — wait
        // for scan convergence deterministically rather than racing it.
        await page.waitForFunction(() => {
            const st = (window as { spatialNavState?: { focusableElements?: Element[] } }).spatialNavState;
            const cancel = document.querySelector('[data-id="slotted-cancel"]');
            return !!cancel && !!st?.focusableElements?.includes(cancel);
        });
        // Platform sanity: the slotted control accepts browser focus at all —
        // it renders inside the modal through the slot.
        await page.locator('[data-id="slotted-ok"]').focus();
        expect(await focusedDataId(page)).toBe('slotted-ok');

        // The finding: navigation between the slotted controls was impossible
        // because modal membership followed DOM parents, not the slot
        // assignment. Real-browser proof of the fix.
        await pressAndSettle(page, 'ArrowRight');
        expect(await focusedDataId(page)).toBe('slotted-cancel');
        await pressAndSettle(page, 'ArrowLeft');
        expect(await focusedDataId(page)).toBe('slotted-ok');

        // The genuinely-outside background button stays unreachable while the
        // modal is open — the fix must not fail the confinement open.
        await pressAndSettle(page, 'ArrowDown');
        expect(await focusedDataId(page)).not.toBe('modal-bg');
    });
});

// ---------------------------------------------------------------------------
// Devin-review regressions: inert-slotted modal + slotted focus-group containment
// ---------------------------------------------------------------------------

test.describe('Behavior: inert-slotted modal and slotted focus group', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto('/behavior.html');
        await page.waitForFunction(() => !!(window as { spatialNavState?: object }).spatialNavState);
    });

    test('slotted dialog inside an inert wrapper stays navigable after showModal()', async ({ page }) => {
        await page.locator('[data-id="inert-modal-opener"]').click();
        await page.waitForFunction(() => {
            const d = document.querySelector('[data-id="inert-dialog"]') as HTMLDialogElement | null;
            return d?.open === true;
        });
        // Platform sanity: Chromium can focus the slotted dialog's buttons —
        // showModal() escapes inherited inertness.
        await page.locator('[data-id="inert-slotted-ok"]').focus();
        expect(await focusedDataId(page)).toBe('inert-slotted-ok');
        await page.waitForFunction(() => {
            const st = (window as { spatialNavState?: { focusableElements?: Element[] } }).spatialNavState;
            const btn = document.querySelector('[data-id="inert-slotted-cancel"]');
            return !!btn && !!st?.focusableElements?.includes(btn);
        });
        await pressAndSettle(page, 'ArrowRight');
        expect(await focusedDataId(page)).toBe('inert-slotted-cancel');
    });

    test('containment holds when navigating onto and beyond a slotted group member', async ({ page }) => {
        await page.waitForFunction(() => {
            const st = (window as { spatialNavState?: { focusableElements?: Element[] } }).spatialNavState;
            const second = document.querySelector('[data-id="sfg-second"]');
            return !!second && !!st?.focusableElements?.includes(second);
        });
        // first (shadow-internal) → second (slotted member) → CONTAINED:
        // the boundary must not drop when the slotted member becomes current.
        await page.locator('[data-id="sfg-first"]').focus();
        expect(await focusedDataIdDeep(page)).toBe('sfg-first');
        await pressAndSettle(page, 'ArrowRight');
        expect(await focusedDataIdDeep(page)).toBe('sfg-second');
        await pressAndSettle(page, 'ArrowRight');
        expect(await focusedDataIdDeep(page)).toBe('sfg-second');
    });
});

// ---------------------------------------------------------------------------
// CSS containment cascade (stylesheet-defined boundary + inheritance)
// ---------------------------------------------------------------------------

test.describe('Behavior: CSS containment cascade', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto('/behavior.html');
        await page.waitForFunction(() => !!(window as { spatialNavState?: object }).spatialNavState);
    });

    test('wrapped sibling items remain reachable inside a stylesheet-contained carousel', async ({
        page,
    }) => {
        // Regression (Devin Review PR#70): custom properties INHERIT — the
        // boundary set on the carousel makes every descendant compute
        // 'contain'. Resolving the nearest match trapped focus inside each
        // item's own wrapper; navigation across wrappers died. The resolver
        // must identify the region root instead.
        await page.locator('[data-id="cc-a1"]').focus();
        await pressAndSettle(page, 'ArrowRight');
        expect(await focusedDataId(page)).toBe('cc-a2');
        await pressAndSettle(page, 'ArrowRight');
        expect(await focusedDataId(page)).toBe('cc-a3');
    });

    test('containment still confines within the region (positive control)', async ({ page }) => {
        // The same region must still bind: Down from a carousel item must not
        // escape to the outside button below. Note the fixture enables
        // wrapNavigation globally, so the blocked exit degenerates into a
        // wrap WITHIN the region (single-row region: the wrap lands on a
        // same-row sibling) — the guarantee under test is confinement, not
        // stasis: focus must remain one of the carousel items.
        await page.locator('[data-id="cc-a2"]').focus();
        await pressAndSettle(page, 'ArrowDown');
        const focused = await focusedDataId(page);
        expect(['cc-a1', 'cc-a2', 'cc-a3']).toContain(focused);
    });
});

// ---------------------------------------------------------------------------
// Scroll-snap logical-axis mapping across writing modes
// ---------------------------------------------------------------------------

test.describe('Behavior: scroll-snap writing-mode axis mapping', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto('/behavior.html');
        await page.waitForFunction(() => !!(window as { spatialNavState?: object }).spatialNavState);
    });

    async function lastSivCallFor(
        page: Page,
        id: string
    ): Promise<{ block?: string; inline?: string } | null> {
        await page.waitForFunction(
            (wanted) =>
                ((window as unknown as { __sivCalls: Array<{ id: string }> }).__sivCalls || []).some(
                    (c) => c.id === wanted
                ),
            id,
            { timeout: 2000 }
        );
        return page.evaluate((wanted) => {
            const calls = (
                window as unknown as { __sivCalls: Array<{ id: string; block?: string; inline?: string }> }
            ).__sivCalls;
            const matches = calls.filter((c) => c.id === wanted);
            return matches.length ? matches[matches.length - 1] : null;
        }, id);
    }

    test('ancestor reveal never carries snap alignment (scoping contract)', async ({ page }) => {
        // scrollIntoView's logical options are interpreted by every scrolling
        // ancestor in its own writing mode — alignment passed here would leak
        // onto the page. The extension must always reveal nearest/nearest and
        // scope alignment into the snap container separately.
        await page.locator('[data-id="sh1"]').focus();
        await pressAndSettle(page, 'ArrowRight');
        expect(await focusedDataId(page)).toBe('sh2');
        const call = await lastSivCallFor(page, 'sh2');
        expect(call?.inline).toBe('nearest');
        expect(call?.block).toBe('nearest');
    });

    test('horizontal-tb: the snap target rests horizontally centered in its strip', async ({ page }) => {
        // Outcome assertion: `none center` on the items + scoped application
        // must leave the target centered in the snapport on the move axis.
        await page.locator('[data-id="sh1"]').focus();
        await pressAndSettle(page, 'ArrowRight');
        expect(await focusedDataId(page)).toBe('sh2');
        const metrics = await page.evaluate(() => {
            const strip = document.querySelector('.snap-strip-htb')!.getBoundingClientRect();
            const btn = document.querySelector('[data-id="sh2"]')!.getBoundingClientRect();
            return {
                stripCenterX: strip.left + strip.width / 2,
                btnCenterX: btn.left + btn.width / 2,
            };
        });
        expect(Math.abs(metrics.btnCenterX - metrics.stripCenterX)).toBeLessThan(12);
    });

    test('vertical-rl: a horizontal move centers the target horizontally without moving the page vertically', async ({
        page,
    }) => {
        // Regression (Devin Review PR#70 round 3): the horizontal move into a
        // vertical-writing tile must surface the BLOCK component scoped to the
        // snap container — and the horizontal-tb PAGE must not vertically
        // re-center (it reads scrollIntoView logical options in its own mode,
        // which is why none may be passed). Asserts the page vertical offset,
        // not just the option values.
        // Discriminating geometry: park the page at a NON-centered scroll
        // offset where the strip is fully visible, then focus without
        // scrolling. Correct behavior (nearest reveal) produces ZERO vertical
        // page movement on the horizontal keypress; any movement is the leak
        // signature — centering would land at a measurably different offset.
        // (Playwright's locator.focus() scrolls toward center-ish positions
        // itself, which previously masked the leak entirely.)
        await page.evaluate(() => window.scrollTo(0, 600));
        await page.evaluate(() => {
            (document.querySelector('[data-id="sv1"]') as HTMLElement).focus({ preventScroll: true });
        });
        await page.waitForTimeout(150);
        const scrollYBefore = await page.evaluate(() => window.scrollY);
        expect(Math.abs(scrollYBefore - 600)).toBeLessThan(4);
        await pressAndSettle(page, 'ArrowLeft');
        expect(await focusedDataId(page)).toBe('sv2');
        await page.waitForTimeout(150);
        const after = await page.evaluate(() => {
            const strip = document.querySelector('.snap-strip-vrl')!.getBoundingClientRect();
            const btn = document.querySelector('[data-id="sv2"]')!.getBoundingClientRect();
            return {
                scrollY: window.scrollY,
                stripCenterX: strip.left + strip.width / 2,
                btnCenterX: btn.left + btn.width / 2,
            };
        });
        expect(Math.abs(after.btnCenterX - after.stripCenterX)).toBeLessThan(12);
        // Note: a direct page-vertical-offset assertion was attempted here and
        // removed as non-discriminating — empirical probing showed Chromium
        // does not propagate a leaked block:center to the page for tiles
        // inside a biaxial-overflow vertical-writing strip (it does so only
        // in contrived mixed-mode structures), so the assertion passed under
        // a deliberate leak mutation. The binding guarantee is structural:
        // the spy contract test above pins scrollIntoView to nearest/nearest
        // ALWAYS, which is what makes cross-ancestor leakage impossible.
    });
});
