/**
 * Tests for `showOverlay` — position writing, off-viewport hide, and
 * snap-class behaviour for big position jumps.
 *
 * Why these matter
 * ----------------
 * 1. Off-viewport hide (v3.1.1 regression fix): the clamp math used to
 *    produce non-positive width/height when the focused element was
 *    fully outside the viewport, which CSS renders as 0×0 — the ring
 *    visibly disappeared mid-scroll. We now hide explicitly so scroll-
 *    tracking can re-show it cleanly when the element re-enters viewport.
 *
 * 2. Snap class (v3.1.1): position properties on the overlay no longer
 *    transition at all (v3.1.2 drop) — but the snap class also disables
 *    the remaining `opacity` + `transform` transitions so the overlay
 *    appears instantly when re-entering visibility after off-viewport
 *    or cross-viewport navigation. The earlier-iteration CSS
 *    is great for nudge-moves WITHIN the viewport but produces a
 *    "ring slides through empty space then settles" artifact when the
 *    user navigates to an off-screen target (pass-2 candidate +
 *    `scrollIntoView`). For big position jumps the overlay snaps
 *    (transition: none for one frame), then resumes smooth tracking.
 */

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { ensureOverlay, showOverlay } from '../core/overlay';
import {
    setupDomEnv,
    teardownDomEnv,
    attachElement,
    createElement,
    createTestState,
} from './helpers/dom_env';

interface OverlayElements {
    overlay: HTMLElement;
}

function setupOverlayState() {
    const state = createTestState([]);
    ensureOverlay(state.config, state);

    // ensureOverlay attached host to body; pull out the shadow-root
    // overlay element so tests can inspect its style/classList.
    const host = document.getElementById('spatnav-focus-host');
    if (!host || !host.shadowRoot) {
        throw new Error('overlay host or shadow root missing — ensureOverlay failed');
    }
    const overlay = host.shadowRoot.getElementById('spatnav-focus-overlay') as HTMLElement | null;
    if (!overlay) {
        throw new Error('focus overlay element missing in shadow root');
    }
    // `ensureOverlay` does not populate `state.overlay` — that's done
    // elsewhere in init. Stage it manually for the test.
    state.overlay = overlay;
    return { state, overlay } as { state: typeof state; overlay: HTMLElement };
}

describe('showOverlay — off-viewport behaviour (v3.1.1)', () => {
    beforeEach(() => setupDomEnv({ innerWidth: 1408, innerHeight: 900 }));
    afterEach(() => teardownDomEnv());

    // The contract we want for fully-off-viewport elements:
    //
    //   - The overlay STAYS marked `visible` and STAYS rendered with
    //     positive width/height at the element's actual viewport-space
    //     coordinates (which may be off-screen). The browser clips
    //     off-screen pixels automatically, so the user sees the ring
    //     follow the element as it scrolls out of view — no abrupt
    //     "ring vanishes" mid-scroll.
    //
    //   - A `snap` class is applied so the CSS transition is skipped:
    //     the overlay teleports to the off-viewport coordinates rather
    //     than animating through empty space.
    //
    // The previous (broken) clamp math used `Math.max(-outlineExtent,
    // rect.left)` + `Math.min(viewportW + outlineExtent, rect.right)`
    // and produced NON-POSITIVE width/height when the element was
    // fully outside the viewport. CSS rendered the resulting box as
    // 0×0 (invisible), and an earlier patch made the invisibility
    // explicit via `classList.remove('visible')`. Both behaviours
    // produced the user-reported "focus ring still disappearing after
    // viewport shift" bug.

    test(
        'STAYS visible when focused element is fully BELOW the viewport ' +
            '(repro for "ring disappears after viewport shift")',
        () => {
            const { state, overlay } = setupOverlayState();
            // First render: in-viewport — establishes a non-empty
            // previous-render baseline (matches the real flow where the
            // ring was on the focused element before the page scrolled).
            const inView = attachElement(
                createElement({
                    tagName: 'button',
                    rect: { x: 100, y: 200, width: 80, height: 40 },
                })
            );
            showOverlay(inView as HTMLElement, state);

            // Element now fully below the viewport (innerHeight = 900).
            const offBelow = attachElement(
                createElement({
                    tagName: 'button',
                    rect: { x: 100, y: 5000, width: 80, height: 40 },
                })
            );
            showOverlay(offBelow as HTMLElement, state);

            assert.equal(
                overlay.classList.contains('visible'),
                true,
                'overlay must REMAIN visible — hiding produces the "ring vanishes" ' +
                    'artifact the user reported'
            );
            const w = parseFloat(overlay.style.width);
            const h = parseFloat(overlay.style.height);
            assert.ok(w > 0, `width must be > 0, got ${w}`);
            assert.ok(h > 0, `height must be > 0, got ${h}`);
            // Coordinates should track the actual element rect (off-screen);
            // the browser clips for us.
            assert.equal(parseFloat(overlay.style.top), 5000);
        }
    );

    test('STAYS visible when focused element is fully ABOVE the viewport', () => {
        const { state, overlay } = setupOverlayState();
        const inView = attachElement(
            createElement({
                tagName: 'button',
                rect: { x: 100, y: 200, width: 80, height: 40 },
            })
        );
        showOverlay(inView as HTMLElement, state);

        const offAbove = attachElement(
            createElement({
                tagName: 'button',
                rect: { x: 100, y: -500, width: 80, height: 40 },
            })
        );
        showOverlay(offAbove as HTMLElement, state);

        assert.equal(overlay.classList.contains('visible'), true);
        const w = parseFloat(overlay.style.width);
        const h = parseFloat(overlay.style.height);
        assert.ok(w > 0);
        assert.ok(h > 0);
        assert.equal(parseFloat(overlay.style.top), -500);
    });

    test('STAYS visible when focused element is fully RIGHT of the viewport', () => {
        const { state, overlay } = setupOverlayState();
        const inView = attachElement(
            createElement({
                tagName: 'button',
                rect: { x: 100, y: 200, width: 80, height: 40 },
            })
        );
        showOverlay(inView as HTMLElement, state);

        const offRight = attachElement(
            createElement({
                tagName: 'button',
                rect: { x: 5000, y: 100, width: 80, height: 40 },
            })
        );
        showOverlay(offRight as HTMLElement, state);

        assert.equal(overlay.classList.contains('visible'), true);
        assert.ok(parseFloat(overlay.style.width) > 0);
        assert.ok(parseFloat(overlay.style.height) > 0);
    });

    test('non-finite visual rect hides rather than writing invalid CSS geometry', () => {
        const { state, overlay } = setupOverlayState();
        const bad = attachElement(
            createElement({
                tagName: 'button',
                rect: { x: Number.NaN, y: 100, width: 80, height: 40 },
            })
        );

        showOverlay(bad as HTMLElement, state);

        assert.equal(overlay.classList.contains('visible'), false);
        assert.equal(overlay.style.left, '');
    });

    test('huge fully-off-viewport geometry is clamped without changing visible behavior', () => {
        const { state, overlay } = setupOverlayState();
        const huge = attachElement(
            createElement({
                tagName: 'button',
                rect: { x: 1_000_000_000, y: 1_000_000_000, width: 2_000_000_000, height: 80 },
            })
        );

        showOverlay(huge as HTMLElement, state);

        assert.equal(overlay.classList.contains('visible'), true);
        assert.equal(parseFloat(overlay.style.left), 100_000);
        assert.equal(parseFloat(overlay.style.top), 100_000);
        assert.ok(parseFloat(overlay.style.width) <= 100_000);
    });

    test('showOverlay does not permanently clobber the target inline focus styles', () => {
        const { state } = setupOverlayState();
        const target = attachElement(
            createElement({
                tagName: 'button',
                rect: { x: 100, y: 100, width: 80, height: 40 },
            })
        );
        target.style.outline = '2px solid red';
        target.style.boxShadow = '0 0 4px red';

        showOverlay(target as HTMLElement, state);

        assert.notEqual(target.style.outline, 'none');
        assert.notEqual(target.style.boxShadow, 'none');
    });

    test('ResizeObserver geometry path applies the same bounded off-screen clamp', () => {
        const { state, overlay } = setupOverlayState();
        let resizeCallback: ResizeObserverCallback | null = null;
        const originalResizeObserver = (globalThis as { ResizeObserver?: typeof ResizeObserver })
            .ResizeObserver;

        class CapturingResizeObserver {
            constructor(callback: ResizeObserverCallback) {
                resizeCallback = callback;
            }
            observe(): void {}
            unobserve(): void {}
            disconnect(): void {}
        }
        (globalThis as { ResizeObserver?: unknown }).ResizeObserver = CapturingResizeObserver;

        try {
            const target = attachElement(
                createElement({
                    tagName: 'button',
                    rect: { x: 100, y: 100, width: 80, height: 40 },
                })
            );
            state.lastFocusedElement = target as HTMLElement;
            showOverlay(target as HTMLElement, state);
            assert.ok(resizeCallback, 'showOverlay should install a resize observer when available');

            target.getBoundingClientRect = () =>
                ({
                    x: 1_000_000_000,
                    y: 1_000_000_000,
                    width: 2_000_000_000,
                    height: 80,
                    left: 1_000_000_000,
                    top: 1_000_000_000,
                    right: 3_000_000_000,
                    bottom: 1_000_000_080,
                    toJSON: () => ({}),
                }) as DOMRect;
            (resizeCallback as unknown as ResizeObserverCallback)(
                [] as ResizeObserverEntry[],
                {} as ResizeObserver
            );

            assert.equal(parseFloat(overlay.style.left), 100_000);
            assert.equal(parseFloat(overlay.style.top), 100_000);
            assert.ok(parseFloat(overlay.style.width) <= 100_000);
        } finally {
            (globalThis as { ResizeObserver?: unknown }).ResizeObserver = originalResizeObserver;
        }
    });

    test('snaps (no CSS transition) when transitioning to fully off-viewport', () => {
        const { state, overlay } = setupOverlayState();
        const inView = attachElement(
            createElement({
                tagName: 'button',
                rect: { x: 100, y: 200, width: 80, height: 40 },
            })
        );
        showOverlay(inView as HTMLElement, state);
        overlay.classList.remove('snap'); // simulate rAF removal

        const offBelow = attachElement(
            createElement({
                tagName: 'button',
                rect: { x: 100, y: 5000, width: 80, height: 40 },
            })
        );
        showOverlay(offBelow as HTMLElement, state);

        assert.equal(
            overlay.classList.contains('snap'),
            true,
            'snap class must be applied so the overlay teleports to off-viewport ' +
                'coords instead of animating through empty space'
        );
    });

    test('shows overlay with positive dimensions when element is in viewport', () => {
        const { state, overlay } = setupOverlayState();
        const target = attachElement(
            createElement({
                tagName: 'button',
                rect: { x: 200, y: 300, width: 100, height: 40 },
            })
        );
        showOverlay(target as HTMLElement, state);
        assert.equal(overlay.classList.contains('visible'), true);
        const w = parseFloat(overlay.style.width);
        const h = parseFloat(overlay.style.height);
        assert.ok(w > 0, `width must be > 0, got ${w}`);
        assert.ok(h > 0, `height must be > 0, got ${h}`);
    });

    test('shows overlay clipped when element is PARTIALLY off-viewport at the bottom edge', () => {
        const { state, overlay } = setupOverlayState();
        // viewport height 900. Element top=850, height=200 → bottom=1050.
        // Partially visible (50px visible at the bottom edge).
        const target = attachElement(
            createElement({
                tagName: 'button',
                rect: { x: 100, y: 850, width: 200, height: 200 },
            })
        );
        showOverlay(target as HTMLElement, state);
        assert.equal(
            overlay.classList.contains('visible'),
            true,
            'overlay should still render on partially-visible elements'
        );
        const w = parseFloat(overlay.style.width);
        const h = parseFloat(overlay.style.height);
        assert.ok(w > 0, `width must be > 0, got ${w}`);
        assert.ok(h > 0, `height must be > 0, got ${h}`);
    });
});

describe('showOverlay — snap class for big jumps (v3.1.1)', () => {
    beforeEach(() => setupDomEnv({ innerWidth: 1408, innerHeight: 900 }));
    afterEach(() => teardownDomEnv());

    test('applies `snap` class when transitioning from hidden to visible', () => {
        const { state, overlay } = setupOverlayState();
        // Overlay starts hidden (no `visible` class).
        assert.equal(overlay.classList.contains('visible'), false);

        const target = attachElement(
            createElement({
                tagName: 'button',
                rect: { x: 200, y: 300, width: 100, height: 40 },
            })
        );
        showOverlay(target as HTMLElement, state);
        assert.equal(
            overlay.classList.contains('snap'),
            true,
            'first visible render must snap so the overlay does not animate ' +
                'from its prior (stale) position'
        );
    });

    test('applies `snap` class when overlay position jumps > 200px (cross-viewport ' + 'navigation)', () => {
        const { state, overlay } = setupOverlayState();
        // First render: small element near top.
        const first = attachElement(
            createElement({
                tagName: 'button',
                rect: { x: 100, y: 50, width: 80, height: 40 },
            })
        );
        showOverlay(first as HTMLElement, state);
        overlay.classList.remove('snap'); // simulate the rAF-removal

        // Second render: element far away (delta-y = 750).
        const second = attachElement(
            createElement({
                tagName: 'button',
                rect: { x: 100, y: 800, width: 80, height: 40 },
            })
        );
        showOverlay(second as HTMLElement, state);
        assert.equal(overlay.classList.contains('snap'), true, 'a 750px vertical jump must trigger snap');
    });

    test(
        'does NOT apply `snap` for small in-viewport nudges (≤ 200px) — those ' +
            'should animate smoothly via the CSS transition',
        () => {
            const { state, overlay } = setupOverlayState();
            const first = attachElement(
                createElement({
                    tagName: 'button',
                    rect: { x: 100, y: 100, width: 80, height: 40 },
                })
            );
            showOverlay(first as HTMLElement, state);
            overlay.classList.remove('snap');

            // Second render: 150px lower — within the smooth-tracking band.
            const second = attachElement(
                createElement({
                    tagName: 'button',
                    rect: { x: 100, y: 250, width: 80, height: 40 },
                })
            );
            showOverlay(second as HTMLElement, state);
            assert.equal(
                overlay.classList.contains('snap'),
                false,
                'small position deltas should NOT snap — CSS transition handles them'
            );
        }
    );
});

// ---------------------------------------------------------------------------
// parseColor branches via generateShadowCSS
// ---------------------------------------------------------------------------

import { generateShadowCSS } from '../core/overlay';
import { hideOverlay } from '../core/overlay';

describe('debug overlay affordances', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => {
        delete (window as { SPATIAL_NAV_DEBUG?: boolean }).SPATIAL_NAV_DEBUG;
        teardownDomEnv();
    });

    test('label and HUD remain hidden without runtime opt-in, then render when enabled', () => {
        const { state, overlay } = setupOverlayState();
        const host = document.getElementById('spatnav-focus-host')!;
        const shadow = host.shadowRoot!;
        const label = shadow.getElementById('spatnav-focus-label') as HTMLElement;
        const hud = shadow.getElementById('spatnav-debug-hud') as HTMLElement;
        const el = attachElement(
            createElement({
                tagName: 'button',
                attrs: { 'aria-label': 'Debug target' },
                rect: { x: 100, y: 100, width: 80, height: 40 },
            })
        );

        showOverlay(el, state);
        assert.equal(label.classList.contains('visible'), false);
        assert.notEqual(hud.style.display, 'block');

        (window as { SPATIAL_NAV_DEBUG?: boolean }).SPATIAL_NAV_DEBUG = true;
        showOverlay(el, state);
        assert.equal(label.classList.contains('visible'), true);
        assert.equal(hud.style.display, 'block');
        assert.equal(overlay.getAttribute('data-spatnav-runtime') !== null, true);
    });

    test('debug label extraction never materializes full textContent (round 7)', () => {
        const { state } = setupOverlayState();
        (window as { SPATIAL_NAV_DEBUG?: boolean }).SPATIAL_NAV_DEBUG = true;

        // Huge label container referenced via aria-labelledby — the pre-fix
        // path read labelEl.textContent in full before truncating to 48 chars.
        const bigLabel = attachElement(document.createElement('div'));
        bigLabel.id = 'huge-label';
        bigLabel.appendChild(document.createTextNode('y'.repeat(1024 * 1024)));
        const el = attachElement(
            createElement({
                tagName: 'button',
                attrs: { 'aria-labelledby': 'huge-label' },
                rect: { x: 100, y: 100, width: 80, height: 40 },
            })
        );

        let textContentReads = 0;
        for (const target of [bigLabel, el]) {
            Object.defineProperty(target, 'textContent', {
                configurable: true,
                get() {
                    textContentReads++;
                    return 'y'.repeat(1024 * 1024);
                },
            });
        }

        showOverlay(el, state);
        assert.equal(textContentReads, 0, 'label/element textContent must never be materialized');

        // Element without aria-labelledby: the fallback also used raw textContent.
        const plain = attachElement(
            createElement({ tagName: 'button', rect: { x: 100, y: 200, width: 80, height: 40 } })
        );
        plain.appendChild(document.createTextNode('z'.repeat(500)));
        Object.defineProperty(plain, 'textContent', {
            configurable: true,
            get() {
                textContentReads++;
                return 'z'.repeat(500);
            },
        });
        showOverlay(plain, state);
        assert.equal(textContentReads, 0, 'element fallback textContent must never be materialized');
    });
});

describe('parseColor — exercised through generateShadowCSS', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('hex-3 format yields RGB values', () => {
        const state = createTestState([]);
        state.config = { ...state.config, color: '#f00' };
        const css = generateShadowCSS(state.config);
        // #f00 → r=255 g=0 b=0
        assert.match(css, /--sn-focus-rgb: 255, 0, 0/);
    });

    test('hex-6 format yields RGB values', () => {
        const state = createTestState([]);
        state.config = { ...state.config, color: '#1565C0' };
        const css = generateShadowCSS(state.config);
        // #1565C0 → r=21 g=101 b=192
        assert.match(css, /--sn-focus-rgb: 21, 101, 192/);
    });

    test('rgb(r, g, b) format', () => {
        const state = createTestState([]);
        state.config = { ...state.config, color: 'rgb(10, 20, 30)' };
        const css = generateShadowCSS(state.config);
        assert.match(css, /--sn-focus-rgb: 10, 20, 30/);
    });

    test('rgba(r, g, b, a) format extracts rgb only', () => {
        const state = createTestState([]);
        state.config = { ...state.config, color: 'rgba(50, 100, 150, 0.5)' };
        const css = generateShadowCSS(state.config);
        assert.match(css, /--sn-focus-rgb: 50, 100, 150/);
    });

    test('"r, g, b" comma triple (legacy disabledColor format)', () => {
        const state = createTestState([]);
        state.config = { ...state.config, color: '200, 100, 50' };
        const css = generateShadowCSS(state.config);
        assert.match(css, /--sn-focus-rgb: 200, 100, 50/);
    });

    test('invalid color falls back to default Material-Blue-800', () => {
        const state = createTestState([]);
        state.config = { ...state.config, color: 'invalid-string' };
        const css = generateShadowCSS(state.config);
        // Fallback {r:21, g:101, b:192}
        assert.match(css, /--sn-focus-rgb: 21, 101, 192/);
    });

    test('disabledColor parsed through same validator', () => {
        const state = createTestState([]);
        state.config = { ...state.config, color: '#000', disabledColor: '#888' };
        const css = generateShadowCSS(state.config);
        assert.match(css, /--sn-disabled-rgb: 136, 136, 136/);
    });

    test('dark-mode auto-adjusts dim colors brighter', () => {
        // patch matchMedia to report dark-mode active.
        (window as unknown as { matchMedia: (q: string) => { matches: boolean } }).matchMedia = (
            q: string
        ) => ({ matches: q.includes('dark') });
        const state = createTestState([]);
        // A dim color (luminance < 0.5) should be bumped 1.3x.
        state.config = { ...state.config, color: '#101010' };
        const css = generateShadowCSS(state.config);
        // 16 * 1.3 = 20.8 → rounds to 21
        assert.match(css, /--sn-focus-rgb: 21, 21, 21/);
    });
});

describe('hideOverlay', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('clears activeResizeObserver and label visibility', () => {
        const { state, overlay } = setupOverlayState();
        // Stage a fake resize observer.
        const observerSpy = { disconnected: false };
        state.activeResizeObserver = {
            disconnect: () => {
                observerSpy.disconnected = true;
            },
            observe: () => {},
            unobserve: () => {},
        } as unknown as ResizeObserver;
        overlay.classList.add('visible');
        hideOverlay(state);
        assert.equal(observerSpy.disconnected, true);
        assert.equal(overlay.classList.contains('visible'), false);
        assert.equal(state.activeResizeObserver, null);
    });

    test('is safe to call when state.overlay is null', () => {
        const state = createTestState([]);
        state.overlay = null;
        // Must not throw.
        assert.doesNotThrow(() => hideOverlay(state));
    });
});
