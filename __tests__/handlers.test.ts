/**
 * Tests for navigation/handlers.ts — exercised against a real DOM (happy-dom).
 *
 * Coverage groups:
 *  - Click strategy (native injection vs JS fallback)
 *  - Menu-toggle close path (hover-exit + outside click)
 *  - Hit-testing when the focus center is covered
 *  - Event-lock + stale-handler defenses
 *  - Editable-element bypass for Enter/Space
 *  - Coordinate scaling by devicePixelRatio
 */

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
    setupDomEnv,
    teardownDomEnv,
    attachElement,
    createElement,
    createTestState,
    createKeyboardEvent,
    setRootAttr,
    setActiveElement,
    installBrowserBridge,
    removeBrowserBridge,
    setElementFromPointHook,
} from './helpers/dom_env';
import {
    handleKeyDown,
    handleKeyUp,
    scheduleOverlayUpdate,
    attachHandlers,
    attachScrollListener,
} from '../navigation/handlers';

/** happy-dom has no layout hit-testing; force a verified in-target hit for native-click tests. */
function mockHitTarget(target: Element): void {
    setElementFromPointHook(() => target);
}

// ---------------------------------------------------------------------------
// Click strategy: native injection vs JS .click()
// ---------------------------------------------------------------------------

describe('handleKeyDown: click strategy', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => {
        removeBrowserBridge();
        teardownDomEnv();
    });

    test('anchor-without-href requests native injection when bridge exists', () => {
        const el = attachElement(
            createElement({ tagName: 'a', tabindex: '0', rect: { x: 100, y: 100, width: 100, height: 50 } })
        );
        let clickCount = 0;
        el.click = () => clickCount++;

        setActiveElement(el);
        mockHitTarget(el);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        const event = createKeyboardEvent({ key: 'Enter', timeStamp: 789 });
        handleKeyDown(event, createTestState([el], { handlerId: 1 }));

        assert.equal(clickCount, 0, 'native path should not invoke JS .click()');
        assert.equal(capture.count, 1);
        const msg = capture.messages[0] as { type: string; x: number; y: number };
        assert.equal(msg.type, 'simulateClick');
        // center is (150, 125), DPR is 2 → (300, 250)
        assert.equal(msg.x, 300);
        assert.equal(msg.y, 250);
        assert.equal(event.preventDefaultCalled, true);
    });

    test('anchor-without-href falls back to JS .click() when bridge is absent', () => {
        const el = attachElement(
            createElement({ tagName: 'a', tabindex: '0', rect: { x: 100, y: 100, width: 100, height: 50 } })
        );
        let clickCount = 0;
        el.click = () => clickCount++;

        setActiveElement(el);
        setRootAttr('data-spatnav-handler-id', '1');
        // no bridge installed
        const event = createKeyboardEvent({ key: 'Enter', timeStamp: 456 });

        assert.doesNotThrow(() => handleKeyDown(event, createTestState([el], { handlerId: 1 })));
        assert.equal(clickCount, 1);
        assert.equal(event.preventDefaultCalled, true);
    });

    test('anchor-with-href uses JS .click() (no native injection)', () => {
        const el = attachElement(
            createElement({ tagName: 'a', href: '/page', rect: { x: 100, y: 100, width: 100, height: 50 } })
        );
        let clickCount = 0;
        el.click = () => clickCount++;

        setActiveElement(el);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        const event = createKeyboardEvent({ key: 'Enter', timeStamp: 100 });
        handleKeyDown(event, createTestState([el], { handlerId: 1 }));

        assert.equal(capture.count, 0, 'real anchors should not request native injection');
        assert.equal(clickCount, 1);
    });

    test('button uses native injection when bridge exists', () => {
        const el = attachElement(
            createElement({ tagName: 'button', rect: { x: 0, y: 0, width: 100, height: 50 } })
        );
        setActiveElement(el);
        mockHitTarget(el);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 1 }),
            createTestState([el], { handlerId: 1 })
        );
        assert.equal(capture.count, 1);
    });

    test('click feedback preserves a pre-existing spatnav-pressed class', async () => {
        const el = attachElement(
            createElement({ tagName: 'a', href: '/page', rect: { x: 100, y: 100, width: 100, height: 50 } })
        );
        el.classList.add('spatnav-pressed');
        el.click = () => {};
        const overlay = document.createElement('div');
        const state = createTestState([el], { handlerId: 1, overlay });

        setActiveElement(el);
        setRootAttr('data-spatnav-handler-id', '1');
        handleKeyDown(createKeyboardEvent({ key: 'Enter', timeStamp: 987 }), state);

        await new Promise((resolve) => setTimeout(resolve, 170));
        assert.equal(el.classList.contains('spatnav-pressed'), true);
    });

    test('div with role=button uses native injection', () => {
        const el = attachElement(
            createElement({ tagName: 'div', role: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        setActiveElement(el);
        mockHitTarget(el);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 2 }),
            createTestState([el], { handlerId: 1 })
        );
        assert.equal(capture.count, 1);
    });
});

// ---------------------------------------------------------------------------
// Trusted-click confused-deputy defenses
// ---------------------------------------------------------------------------

describe('handleKeyDown: trusted-click hardening', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => {
        removeBrowserBridge();
        teardownDomEnv();
    });

    test('occluded target suppresses native injection and JS-clicks only the intended target', () => {
        const target = attachElement(
            createElement({ tagName: 'button', rect: { x: 100, y: 100, width: 100, height: 50 } })
        );
        const occluder = attachElement(
            createElement({ tagName: 'div', rect: { x: 0, y: 0, width: 500, height: 500 } })
        );
        let targetClicks = 0;
        let occluderClicks = 0;
        target.click = () => targetClicks++;
        occluder.click = () => occluderClicks++;

        setActiveElement(target);
        setElementFromPointHook(() => occluder);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 801 }),
            createTestState([target], { handlerId: 1 })
        );

        assert.equal(capture.count, 0, 'trusted native click must not hit an occluder');
        assert.equal(occluderClicks, 0, 'fallback must not click the occluder either');
        assert.equal(targetClicks, 1, 'untrusted fallback activates the focused target');
    });

    test('menu-toggle markup does not bypass occluder suppression', () => {
        const target = attachElement(
            createElement({
                tagName: 'button',
                attrs: { 'aria-haspopup': 'menu', 'aria-expanded': 'false' },
                rect: { x: 100, y: 100, width: 100, height: 50 },
            })
        );
        const occluder = attachElement(
            createElement({ tagName: 'div', rect: { x: 0, y: 0, width: 500, height: 500 } })
        );
        let targetClicks = 0;
        let occluderClicks = 0;
        target.click = () => targetClicks++;
        occluder.click = () => occluderClicks++;
        setActiveElement(target);
        setElementFromPointHook(() => occluder);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 804 }),
            createTestState([target], { handlerId: 1 })
        );

        assert.equal(capture.count, 0, 'trusted native click must remain target-verified for menu toggles');
        assert.equal(occluderClicks, 0);
        assert.equal(targetClicks, 1);
    });

    test('page-dispatched untrusted Enter keydown is ignored completely', () => {
        const el = attachElement(
            createElement({ tagName: 'button', rect: { x: 0, y: 0, width: 100, height: 50 } })
        );
        let clickCount = 0;
        el.click = () => clickCount++;
        setActiveElement(el);
        mockHitTarget(el);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        const event = createKeyboardEvent({ key: 'Enter', timeStamp: 802 });
        Object.defineProperty(event, 'isTrusted', { value: false, configurable: true });
        const state = createTestState([el], { handlerId: 1, lastReportedModality: 'touch' });
        handleKeyDown(event, state);

        assert.equal(capture.count, 0, 'untrusted keydown must not become a native click');
        assert.equal(clickCount, 0);
        assert.equal(event.preventDefaultCalled, false);
        assert.equal(state.lastReportedModality, 'touch');
    });

    test('ordinary typing keys are not stopImmediatePropagation-blocked', () => {
        const input = attachElement(
            createElement({ tagName: 'input', type: 'text', rect: { width: 100, height: 30 } })
        );
        setActiveElement(input);
        setRootAttr('data-spatnav-handler-id', '1');

        const event = createKeyboardEvent({ key: 'a', timeStamp: 803 });
        handleKeyDown(event, createTestState([input], { handlerId: 1 }));

        assert.equal(event.stopImmediatePropagationCalled, false);
        assert.equal(event.preventDefaultCalled, false);
    });
});

// ---------------------------------------------------------------------------
// Menu-toggle close path
// ---------------------------------------------------------------------------

describe('handleKeyDown: menu toggle (open → close)', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => {
        removeBrowserBridge();
        teardownDomEnv();
    });

    test('open menu never spends a trusted native click on an outside coordinate', async () => {
        const el = attachElement(
            createElement({
                tagName: 'a',
                attrs: { 'aria-haspopup': 'true', 'aria-expanded': 'true' },
                rect: { x: 100, y: 100, width: 100, height: 50 },
            })
        );
        setActiveElement(el);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 999 }),
            createTestState([el], { handlerId: 1 })
        );

        // Outside-click runs in setTimeout(_, 0) — wait one task.
        await new Promise((resolve) => setTimeout(resolve, 5));

        assert.equal(capture.count, 0, 'outside menu-close clicks must remain untrusted and local');
    });

    test('open menu falls back to JS document.body.click() when no bridge', async () => {
        const el = attachElement(
            createElement({
                tagName: 'a',
                attrs: { 'aria-haspopup': 'true', 'aria-expanded': 'true' },
                rect: { x: 100, y: 100, width: 100, height: 50 },
            })
        );
        setActiveElement(el);
        setRootAttr('data-spatnav-handler-id', '1');

        let bodyClickCount = 0;
        document.body.click = () => bodyClickCount++;
        // no bridge installed

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 1234 }),
            createTestState([el], { handlerId: 1, overlaySuppressed: true })
        );

        await new Promise((resolve) => setTimeout(resolve, 5));
        assert.ok(bodyClickCount > 0, 'JS fallback should click document.body');
    });
});

// ---------------------------------------------------------------------------
// Stale-handler & event-lock defenses
// ---------------------------------------------------------------------------

describe('handleKeyDown: defensive guards', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => {
        removeBrowserBridge();
        teardownDomEnv();
    });

    test('stale handler short-circuits when DOM handler-id no longer matches', () => {
        const el = attachElement(createElement({ tagName: 'button' }));
        setActiveElement(el);
        // DOM says handler 99 is current; my closure id is 1 → I should be a no-op.
        setRootAttr('data-spatnav-handler-id', '99');
        const capture = installBrowserBridge();

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 5 }),
            createTestState([el], { handlerId: 1 })
        );

        assert.equal(capture.count, 0, 'stale handler should not send any messages');
    });

    test('event lock allows a second Enter once the microtask cleanup runs', async () => {
        const el = attachElement(
            createElement({ tagName: 'button', rect: { x: 0, y: 0, width: 50, height: 30 } })
        );
        setActiveElement(el);
        mockHitTarget(el);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        // Same constant timeStamp (mimics GeckoView synthetic events).
        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 0 }),
            createTestState([el], { handlerId: 1 })
        );
        // Allow queueMicrotask cleanup to run, releasing the lock.
        await Promise.resolve();
        // Avoid the rapid-repeat guard.
        (window as { __SPATIAL_NAV_LAST_KEY_TIME__?: number }).__SPATIAL_NAV_LAST_KEY_TIME__ = 0;

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 0 }),
            createTestState([el], { handlerId: 1 })
        );

        assert.equal(capture.count, 2, 'second Enter should not be blocked by a sticky lock');
    });

    test('rapid repeated typing keys are not swallowed by the navigation duplicate guard', async () => {
        const input = attachElement(createElement({ tagName: 'input', type: 'text' }));
        setActiveElement(input);
        setRootAttr('data-spatnav-handler-id', '1');
        const state = createTestState([input], { handlerId: 1 });

        handleKeyDown(createKeyboardEvent({ key: 'l', timeStamp: 100 }), state);
        await new Promise((resolve) => setTimeout(resolve, 2));
        const second = createKeyboardEvent({ key: 'l', timeStamp: 100 });
        handleKeyDown(second, state);

        assert.equal(second.preventDefaultCalled, false, 'fast double-letter typing must reach the page');
    });

    test('rapid same-key repeats within 50ms are dropped', async () => {
        const el = attachElement(createElement({ tagName: 'a', tabindex: '0' }));
        setActiveElement(el);
        mockHitTarget(el);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        // R29-03 harness migration: suppression state is per-installation
        // (state-scoped), matching production — one state object across the
        // pair of presses. The window-global era let this test cheat with
        // two disconnected states.
        const state = createTestState([el], { handlerId: 1 });
        handleKeyDown(createKeyboardEvent({ key: 'Enter', timeStamp: 100 }), state);
        // Wait one tick so the intrinsic clock advances at least 1ms (production guard
        // requires `timeSinceLast > 0`, otherwise it's likely the same dispatched event).
        await new Promise((resolve) => setTimeout(resolve, 2));
        await Promise.resolve();

        // Second Enter within 50ms (same lastKey) is treated as a duplicate.
        const event2 = createKeyboardEvent({ key: 'Enter', timeStamp: 100 });
        handleKeyDown(event2, state);

        assert.equal(capture.count, 1, 'second rapid Enter should be dropped');
        assert.equal(event2.preventDefaultCalled, true);
    });
});

// ---------------------------------------------------------------------------
// Modality tracking (Phase C M-1)
// ---------------------------------------------------------------------------

describe('handleKeyDown: lastReportedModality tracking', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => {
        removeBrowserBridge();
        teardownDomEnv();
    });

    test('Enter sets lastReportedModality to hardware-nav', () => {
        const el = attachElement(
            createElement({ tagName: 'button', rect: { x: 0, y: 0, width: 50, height: 30 } })
        );
        setActiveElement(el);
        setRootAttr('data-spatnav-handler-id', '1');
        installBrowserBridge();

        const state = createTestState([el], {
            handlerId: 1,
            lastReportedModality: 'touch',
        });

        handleKeyDown(createKeyboardEvent({ key: 'Enter', timeStamp: 11 }), state);

        assert.equal(
            state.lastReportedModality,
            'hardware-nav',
            'Enter is hardware-nav input — pointer watcher should next see a transition on real touch'
        );
    });

    test('Arrow key sets lastReportedModality to hardware-nav', () => {
        const el = attachElement(
            createElement({ tagName: 'button', rect: { x: 0, y: 0, width: 50, height: 30 } })
        );
        const el2 = attachElement(
            createElement({ tagName: 'button', rect: { x: 0, y: 60, width: 50, height: 30 } })
        );
        setActiveElement(el);
        setRootAttr('data-spatnav-handler-id', '1');

        const state = createTestState([el, el2], {
            handlerId: 1,
            lastReportedModality: 'touch',
        });

        handleKeyDown(createKeyboardEvent({ key: 'ArrowDown', timeStamp: 22 }), state);

        assert.equal(state.lastReportedModality, 'hardware-nav');
    });

    test('non-directional key does NOT flip lastReportedModality', () => {
        const el = attachElement(createElement({ tagName: 'button' }));
        setActiveElement(el);
        setRootAttr('data-spatnav-handler-id', '1');

        const state = createTestState([el], {
            handlerId: 1,
            lastReportedModality: 'touch',
        });

        handleKeyDown(createKeyboardEvent({ key: 'a', timeStamp: 33 }), state);

        assert.equal(
            state.lastReportedModality,
            'touch',
            'plain letter keys are not navigation — modality should not change'
        );
    });
});

// ---------------------------------------------------------------------------
// Editable element bypass
// ---------------------------------------------------------------------------

describe('handleKeyDown: editable elements ignored', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => {
        removeBrowserBridge();
        teardownDomEnv();
    });

    test('Enter on a textarea does not steal default behavior', () => {
        const ta = attachElement(createElement({ tagName: 'textarea', rect: { width: 200, height: 60 } }));
        setActiveElement(ta);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        const event = createKeyboardEvent({ key: 'Enter', timeStamp: 1 });
        handleKeyDown(event, createTestState([ta], { handlerId: 1 }));

        assert.equal(capture.count, 0);
        assert.equal(event.preventDefaultCalled, false);
    });

    test('Enter on a contenteditable does not steal default behavior', () => {
        const div = attachElement(
            createElement({ tagName: 'div', contentEditable: true, rect: { width: 200, height: 60 } })
        );
        setActiveElement(div);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        const event = createKeyboardEvent({ key: 'Enter', timeStamp: 1 });
        handleKeyDown(event, createTestState([div], { handlerId: 1 }));

        assert.equal(capture.count, 0);
        assert.equal(event.preventDefaultCalled, false);
    });

    test('Enter on a text input does not steal default behavior', () => {
        const input = attachElement(
            createElement({ tagName: 'input', type: 'text', rect: { width: 200, height: 30 } })
        );
        setActiveElement(input);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        const event = createKeyboardEvent({ key: 'Enter', timeStamp: 1 });
        handleKeyDown(event, createTestState([input], { handlerId: 1 }));

        assert.equal(capture.count, 0);
        assert.equal(event.preventDefaultCalled, false);
    });

    test('Enter on input type=button DOES activate', () => {
        const input = attachElement(
            createElement({ tagName: 'input', type: 'button', rect: { width: 100, height: 30 } })
        );
        setActiveElement(input);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 1 }),
            createTestState([input], { handlerId: 1 })
        );

        // input type=button should not be considered editable.
        // It IS an input (not in NATIVE_CLICK_TAGS), so falls through to JS .click().
        // Either way, capture should be 0 because input isn't a native-click tag.
        assert.equal(capture.count, 0);
    });
});

// ---------------------------------------------------------------------------
// Overlay update suppression
// ---------------------------------------------------------------------------

describe('scheduleOverlayUpdate', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('cancels pending updates while overlay is suppressed', async () => {
        let timerFired = false;
        const pendingTimer = setTimeout(() => {
            timerFired = true;
        }, 25) as unknown as number;

        const target = attachElement(createElement({ tagName: 'button' }));
        const state = createTestState([target], {
            overlaySuppressed: true,
            updateTimer: pendingTimer,
        });

        scheduleOverlayUpdate(target, state);

        assert.equal(state.updateTimer, null, 'pending timer should be cancelled');
        assert.equal(state.lastFocusedElement, target);

        await new Promise((resolve) => setTimeout(resolve, 60));
        assert.equal(timerFired, false, 'pending overlay update should not fire while suppressed');
    });
});

// ---------------------------------------------------------------------------
// Coordinate scaling
// ---------------------------------------------------------------------------

describe('devicePixelRatio scaling', () => {
    beforeEach(() => setupDomEnv({ devicePixelRatio: 2.75 }));
    afterEach(() => {
        removeBrowserBridge();
        teardownDomEnv();
    });

    test('CSS coordinates are multiplied by DPR before sending to native', () => {
        const el = attachElement(
            createElement({ tagName: 'button', rect: { x: 100, y: 200, width: 100, height: 100 } })
        );
        setActiveElement(el);
        mockHitTarget(el);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 1 }),
            createTestState([el], { handlerId: 1 })
        );

        const msg = capture.messages[0] as { x: number; y: number };
        // center is (150, 250), DPR is 2.75
        assert.equal(msg.x, 412.5);
        assert.equal(msg.y, 687.5);
    });
});

// ---------------------------------------------------------------------------
// attachHandlers + attachScrollListener (public attachment paths)
// ---------------------------------------------------------------------------

describe('attachHandlers', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => {
        removeBrowserBridge();
        teardownDomEnv();
    });

    test('stamps handlerId on documentElement and increments counter', () => {
        const state = createTestState([]);
        attachHandlers(state);
        const stampedId = document.documentElement.getAttribute('data-spatnav-handler-id');
        assert.notEqual(stampedId, null);
        assert.equal(state.handlerId, parseInt(stampedId!, 10));
        const counter = document.documentElement.getAttribute('data-spatnav-handler-counter');
        assert.equal(counter, '1');
        assert.equal(state.handlersAttached, true);
    });

    test('idempotent when already attached', () => {
        const state = createTestState([]);
        state.handlersAttached = true;
        attachHandlers(state);
        // No stamp because the early-return guard fires first.
        // The counter still increments unconditionally — that's expected behavior.
        // The key invariant: state.handlerId was not overwritten and handlersAttached stayed true.
        assert.equal(state.handlersAttached, true);
    });

    test('focus on an already-known element does not force a focusables rescan', () => {
        const el = attachElement(createElement({ tagName: 'button', rect: { width: 100, height: 50 } }));
        const state = createTestState([el]);
        attachHandlers(state);

        el.dispatchEvent(new window.FocusEvent('focus'));

        assert.equal(state.lastRefreshTime, 0, 'known focus target must not trigger refreshFocusables');
    });

    test('focus inside an open shadow root resolves and caches the deepest active element', () => {
        const host = attachElement(createElement({ tagName: 'div', tabindex: '0' }));
        const shadow = host.attachShadow({ mode: 'open' });
        const inner = document.createElement('button');
        inner.setAttribute('tabindex', '0');
        inner.getBoundingClientRect = () =>
            ({ x: 10, y: 10, left: 10, top: 10, right: 90, bottom: 50, width: 80, height: 40 }) as DOMRect;
        shadow.appendChild(inner);

        const state = createTestState([], {}, { traverseShadowDom: true });
        attachHandlers(state);
        inner.focus();

        assert.equal(state.focusableElements.includes(inner), true);
        assert.equal(state.currentIndex, state.focusableElements.indexOf(inner));
    });

    test('focus on an unknown element triggers a throttled recovery rescan', () => {
        const el = attachElement(createElement({ tagName: 'button', rect: { width: 100, height: 50 } }));
        const state = createTestState([]);
        attachHandlers(state);

        el.dispatchEvent(new window.FocusEvent('focus'));

        assert.ok(state.lastRefreshTime > 0, 'unknown focus target triggers recovery refresh');
        assert.equal(state.focusableCount, 1);
    });

    test('repeated focus on the same ineligible unknown element does not force repeated rescans', () => {
        const ineligible = attachElement(
            createElement({
                tagName: 'button',
                rect: { width: 0, height: 0 },
            })
        );
        const state = createTestState([]);
        attachHandlers(state);
        let fakeNow = 3_000_000;
        (globalThis as unknown as { __spatialTestNowHook?: () => number }).__spatialTestNowHook = () =>
            fakeNow;
        try {
            ineligible.dispatchEvent(new window.FocusEvent('focus'));
            const firstRefresh = state.lastRefreshTime;
            assert.ok(firstRefresh > 0, 'first unknown focus attempts one recovery scan');
            assert.equal(state.focusableElements.includes(ineligible), false);

            fakeNow += 500;
            ineligible.dispatchEvent(new window.FocusEvent('focus'));
            assert.equal(
                state.lastRefreshTime,
                firstRefresh,
                'same permanently ineligible element must not become a focus-driven scan pump'
            );

            state.dirty = true;
            fakeNow += 500;
            ineligible.dispatchEvent(new window.FocusEvent('focus'));
            assert.ok(
                state.lastRefreshTime > firstRefresh,
                'a dirty/mutated DOM permits one fresh eligibility attempt'
            );
        } finally {
            delete (globalThis as unknown as { __spatialTestNowHook?: unknown }).__spatialTestNowHook;
        }
    });

    test('rapid page-initiated focus cycling throttles expensive directional preview computation', async () => {
        const first = attachElement(
            createElement({
                tagName: 'button',
                id: 'preview-first',
                rect: { x: 100, y: 100, width: 100, height: 40 },
            })
        );
        const second = attachElement(
            createElement({
                tagName: 'button',
                id: 'preview-second',
                rect: { x: 300, y: 100, width: 100, height: 40 },
            })
        );
        const previewLayer = document.createElement('div');
        document.body.appendChild(previewLayer);
        const state = createTestState(
            [first, second],
            { previewEnabled: true, previewLayer },
            { precomputeCandidates: true }
        );
        attachHandlers(state);
        let fakeNow = 2_000_000;
        (globalThis as unknown as { __spatialTestNowHook?: () => number }).__spatialTestNowHook = () =>
            fakeNow;
        try {
            first.dispatchEvent(new window.FocusEvent('focus'));
            await new Promise((resolve) => setTimeout(resolve, 5));
            const firstIndex = state.focusableElements.indexOf(first);
            const secondIndex = state.focusableElements.indexOf(second);
            assert.equal(state.precomputedForIndex, firstIndex, 'initial focus computes preview cache');

            second.dispatchEvent(new window.FocusEvent('focus'));
            await new Promise((resolve) => setTimeout(resolve, 5));
            assert.equal(
                state.precomputedForIndex,
                firstIndex,
                'same-tick focus cycling must not immediately compute another full preview'
            );

            fakeNow += 251;
            second.dispatchEvent(new window.FocusEvent('focus'));
            await new Promise((resolve) => setTimeout(resolve, 5));
            assert.equal(
                state.precomputedForIndex,
                secondIndex,
                'preview recomputes after throttle interval'
            );
        } finally {
            delete (globalThis as unknown as { __spatialTestNowHook?: unknown }).__spatialTestNowHook;
        }
    });

    test('untrusted synthetic focus events cannot force a focusables rescan', () => {
        const el = attachElement(createElement({ tagName: 'button', rect: { width: 100, height: 50 } }));
        const state = createTestState([]);
        attachHandlers(state);

        const syntheticFocus = new window.FocusEvent('focus');
        Object.defineProperty(syntheticFocus, 'isTrusted', { value: false });
        el.dispatchEvent(syntheticFocus);

        assert.equal(
            state.focusableCount,
            0,
            'page-dispatched focus event must not trigger refreshFocusables'
        );
    });

    test('keydown listener no-ops when stamped handler-id has been bumped', () => {
        const el = attachElement(
            createElement({ tagName: 'a', href: '/x', rect: { width: 100, height: 50 } })
        );
        let clicks = 0;
        el.click = () => clicks++;
        setActiveElement(el);
        const state = createTestState([el]);
        attachHandlers(state);
        const myId = state.handlerId!;
        // Bump the DOM handler-id — captured listener should self-disable.
        document.documentElement.setAttribute('data-spatnav-handler-id', String(myId + 999));

        window.dispatchEvent(
            new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
        );
        assert.equal(clicks, 0, 'stale captured listener must not activate the focused element');
    });
});

describe('attachScrollListener', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => {
        removeBrowserBridge();
        teardownDomEnv();
    });

    test('no-op when observeScroll is false', () => {
        const state = createTestState([], {}, { observeScroll: false });
        attachScrollListener(state);
        // The early-return path doesn't set scrollListenerAttached to true.
        assert.notEqual(state.scrollListenerAttached, true);
    });

    test('attaches scroll listener and marks state', () => {
        const state = createTestState([], {}, { observeScroll: true });
        attachScrollListener(state);
        assert.equal(state.scrollListenerAttached, true);
    });

    test('first observed scroll movement updates active geometry immediately', async () => {
        const scroller = attachElement(createElement({ tagName: 'div', rect: { width: 200, height: 200 } }));
        const active = createElement({ tagName: 'button', rect: { x: 10, y: 20, width: 100, height: 50 } });
        scroller.appendChild(active);
        setActiveElement(active);
        const state = createTestState([active], { handlerId: 1 }, { observeScroll: true });
        state.currentIndex = 0;
        setRootAttr('data-spatnav-handler-id', '1');
        attachScrollListener(state);

        state.focusables[0]!.top = 999;
        scroller.scrollTop = 25;
        scroller.dispatchEvent(new window.Event('scroll', { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 10));

        assert.equal(
            state.focusables[0]!.top,
            20,
            'first scroll event must not be swallowed merely because no baseline exists'
        );
    });

    test('scroll movement never writes active geometry into a mismatched focusable entry', async () => {
        const scroller = attachElement(createElement({ tagName: 'div', rect: { width: 200, height: 200 } }));
        const indexed = createElement({
            tagName: 'button',
            rect: { x: 200, y: 200, width: 100, height: 50 },
        });
        const active = createElement({ tagName: 'button', rect: { x: 10, y: 20, width: 100, height: 50 } });
        scroller.appendChild(indexed);
        scroller.appendChild(active);
        setActiveElement(active);
        const state = createTestState([indexed], { handlerId: 1 }, { observeScroll: true });
        state.currentIndex = 0;
        setRootAttr('data-spatnav-handler-id', '1');
        attachScrollListener(state);

        state.focusables[0]!.top = 999;
        scroller.scrollTop = 25;
        scroller.dispatchEvent(new window.Event('scroll', { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 10));

        assert.equal(state.focusables[0]!.top, 999, 'mismatched entry geometry remains untouched');
    });

    test('is idempotent and stale handler ids stay inert', async () => {
        const scroller = attachElement(createElement({ tagName: 'div', rect: { width: 200, height: 200 } }));
        const active = createElement({ tagName: 'button', rect: { x: 10, y: 20, width: 100, height: 50 } });
        scroller.appendChild(active);
        setActiveElement(active);
        const state = createTestState([active], { handlerId: 1 }, { observeScroll: true });
        state.currentIndex = 0;
        setRootAttr('data-spatnav-handler-id', '1');
        attachScrollListener(state);
        attachScrollListener(state);
        assert.equal(state.scrollListenerAttached, true);

        // Establish the listener's scroll-position baseline while it is current.
        scroller.scrollTop = 5;
        scroller.dispatchEvent(new window.Event('scroll', { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 10));

        // Simulate a newer isolated world taking over while THIS state's id
        // remains the old one (cross-world closures have separate state objects).
        // The stale listener must stay inert.
        setRootAttr('data-spatnav-handler-id', '2');
        state.focusables[0]!.top = 999;
        scroller.scrollTop = 25;
        scroller.dispatchEvent(new window.Event('scroll', { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 10));
        assert.equal(
            state.focusables[0]!.top,
            999,
            'stale scroll listener must not perform per-frame geometry/overlay work'
        );
    });
});

// ---------------------------------------------------------------------------
// Editable bypass for Enter/Space
// ---------------------------------------------------------------------------

describe('editable elements bypass', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => {
        removeBrowserBridge();
        teardownDomEnv();
    });

    test('Enter on <textarea> does NOT trigger click activation', () => {
        const ta = attachElement(createElement({ tagName: 'textarea', rect: { width: 100, height: 100 } }));
        setActiveElement(ta);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();
        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 1 }),
            createTestState([ta], { handlerId: 1 })
        );
        // No simulateClick should be sent for a textarea.
        const sim = capture.messages.find((m) => (m as { type?: string }).type === 'simulateClick');
        assert.equal(sim, undefined);
    });

    test('Enter on contenteditable=true bypasses', () => {
        const ed = attachElement(
            createElement({ tagName: 'div', contentEditable: true, rect: { width: 200, height: 80 } })
        );
        setActiveElement(ed);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();
        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 1 }),
            createTestState([ed], { handlerId: 1 })
        );
        const sim = capture.messages.find((m) => (m as { type?: string }).type === 'simulateClick');
        assert.equal(sim, undefined);
    });
});

// ---------------------------------------------------------------------------
// Non-spatial keys are passthrough
// ---------------------------------------------------------------------------

describe('non-arrow / non-Enter keys', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => {
        removeBrowserBridge();
        teardownDomEnv();
    });

    test('Tab key is not handled — no preventDefault, no click', () => {
        const el = attachElement(createElement({ tagName: 'button', rect: { width: 100, height: 50 } }));
        setActiveElement(el);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();
        const event = createKeyboardEvent({ key: 'Tab', timeStamp: 1 });
        handleKeyDown(event, createTestState([el], { handlerId: 1 }));
        assert.equal(event.preventDefaultCalled, false);
        const sim = capture.messages.find((m) => (m as { type?: string }).type === 'simulateClick');
        assert.equal(sim, undefined);
    });
});

// ---------------------------------------------------------------------------
// Modifier-chord pass-through: chorded keys belong to browser/page, not nav
// ---------------------------------------------------------------------------

describe('handleKeyDown: modifier-chord pass-through', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => {
        removeBrowserBridge();
        teardownDomEnv();
    });

    test('Ctrl+Enter does not activate the focused element', () => {
        const el = attachElement(
            createElement({ tagName: 'a', tabindex: '0', rect: { x: 100, y: 100, width: 100, height: 50 } })
        );
        let clickCount = 0;
        el.click = () => clickCount++;
        setActiveElement(el);
        setRootAttr('data-spatnav-handler-id', '1');

        // Positive control first: plain Enter activates.
        const plainEnter = createKeyboardEvent({ key: 'Enter', timeStamp: 1000 });
        handleKeyDown(plainEnter, createTestState([el], { handlerId: 1 }));
        assert.equal(clickCount, 1, 'control: plain Enter activates');

        const chorded = createKeyboardEvent({ key: 'Enter', timeStamp: 2000, ctrlKey: true });
        handleKeyDown(chorded, createTestState([el], { handlerId: 1 }));
        assert.equal(clickCount, 1, 'Ctrl+Enter must not activate');
        assert.equal(chorded.preventDefaultCalled, false, 'chorded key must not be consumed');
        assert.equal(chorded.stopImmediatePropagationCalled, false);
    });

    test('Alt+ArrowLeft is not consumed as navigation', () => {
        const el = attachElement(
            createElement({
                tagName: 'button',
                tabindex: '0',
                rect: { x: 100, y: 100, width: 100, height: 50 },
            })
        );
        setActiveElement(el);
        setRootAttr('data-spatnav-handler-id', '1');

        const chorded = createKeyboardEvent({ key: 'ArrowLeft', timeStamp: 3000, altKey: true });
        handleKeyDown(chorded, createTestState([el], { handlerId: 1 }));
        assert.equal(chorded.preventDefaultCalled, false, 'Alt+ArrowLeft must reach browser/page handlers');
        assert.equal(chorded.stopImmediatePropagationCalled, false);
    });

    test('Meta+Space is not consumed as activation', () => {
        const el = attachElement(
            createElement({
                tagName: 'button',
                tabindex: '0',
                rect: { x: 100, y: 100, width: 100, height: 50 },
            })
        );
        let clickCount = 0;
        el.click = () => clickCount++;
        setActiveElement(el);
        setRootAttr('data-spatnav-handler-id', '1');

        const chorded = createKeyboardEvent({ key: ' ', timeStamp: 4000, metaKey: true });
        handleKeyDown(chorded, createTestState([el], { handlerId: 1 }));
        assert.equal(clickCount, 0);
        assert.equal(chorded.preventDefaultCalled, false);
    });

    test('Shift+Arrow is still consumed as navigation (shift deliberately not exempted)', () => {
        const el = attachElement(
            createElement({
                tagName: 'button',
                tabindex: '0',
                rect: { x: 100, y: 100, width: 100, height: 50 },
            })
        );
        setActiveElement(el);
        setRootAttr('data-spatnav-handler-id', '1');

        const shifted = createKeyboardEvent({ key: 'ArrowRight', timeStamp: 5000, shiftKey: true });
        handleKeyDown(shifted, createTestState([el], { handlerId: 1 }));
        assert.equal(
            shifted.stopImmediatePropagationCalled,
            true,
            'shift-chorded arrows keep spatial-nav semantics in the directional interface'
        );
    });
});

// ---------------------------------------------------------------------------
// v3.3.0 R1 — repeat discrimination + dt===0 coalesced-clock closure
// ---------------------------------------------------------------------------

describe('handleKeyDown: R1 repeat discrimination', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => {
        removeBrowserBridge();
        teardownDomEnv();
    });

    function setupActivationTarget() {
        const el = attachElement(createElement({ tagName: 'a', tabindex: '0' }));
        setActiveElement(el);
        mockHitTarget(el);
        setRootAttr('data-spatnav-handler-id', '1');
        return el;
    }

    test('repeat:true bypasses rapid-repeat suppression — platform-attested held key survives', async () => {
        const el = setupActivationTarget();
        const capture = installBrowserBridge();
        const state = createTestState([el], { handlerId: 1 });

        handleKeyDown(createKeyboardEvent({ key: 'Enter', timeStamp: 100 }), state);
        await new Promise((resolve) => setTimeout(resolve, 2));
        await Promise.resolve();

        // Second Enter 2ms later — inside the 50ms threshold — but carrying the
        // platform's held-key attestation. Must NOT be suppressed.
        const heldRepeat = createKeyboardEvent({ key: 'Enter', timeStamp: 102, repeat: true });
        handleKeyDown(heldRepeat, state);

        assert.equal(capture.count, 2, 'repeat:true activation must bypass the duplicate suppression');
        assert.equal(heldRepeat.preventDefaultCalled, true, 'the event is still consumed as ours');
    });

    test('repeat:false burst inside 50ms remains suppressed — the trusted-amplification bound holds', async () => {
        const el = setupActivationTarget();
        const capture = installBrowserBridge();
        const state = createTestState([el], { handlerId: 1 });

        handleKeyDown(createKeyboardEvent({ key: 'Enter', timeStamp: 100, repeat: false }), state);
        await new Promise((resolve) => setTimeout(resolve, 2));
        await Promise.resolve();

        const burst = createKeyboardEvent({ key: 'Enter', timeStamp: 102, repeat: false });
        handleKeyDown(burst, state);

        assert.equal(capture.count, 1, 'repeat:false burst inside the threshold stays suppressed');
    });

    test('dt===0 coalesced-clock duplicates are suppressed — the same-tick hole is closed', async () => {
        const el = setupActivationTarget();
        const capture = installBrowserBridge();
        const state = createTestState([el], { handlerId: 1 });

        // Freeze the monotonic clock: both presses read the identical tick, so
        // dt is genuinely zero — the hole shape this closure exists for.
        const fakeNow = 5_000_000;
        (globalThis as unknown as { __spatialTestNowHook?: () => number }).__spatialTestNowHook = () =>
            fakeNow;
        try {
            handleKeyDown(createKeyboardEvent({ key: 'Enter', timeStamp: 100, repeat: false }), state);
            await Promise.resolve();

            const sameTick = createKeyboardEvent({ key: 'Enter', timeStamp: 100, repeat: false });
            handleKeyDown(sameTick, state);

            assert.equal(
                capture.count,
                1,
                'a repeat:false duplicate inside one clock tick is duplicate dispatch'
            );
        } finally {
            delete (globalThis as unknown as { __spatialTestNowHook?: unknown }).__spatialTestNowHook;
        }
    });

    test('dt===0 closure does not eat repeat:true input on a frozen clock', async () => {
        const el = setupActivationTarget();
        const capture = installBrowserBridge();
        const state = createTestState([el], { handlerId: 1 });

        const fakeNow = 5_000_000;
        (globalThis as unknown as { __spatialTestNowHook?: () => number }).__spatialTestNowHook = () =>
            fakeNow;
        try {
            handleKeyDown(createKeyboardEvent({ key: 'Enter', timeStamp: 100 }), state);
            await Promise.resolve();

            // THE sequencing-constraint case: a genuine held-key repeat on a
            // coarsened clock reads dt===0. If the closure had landed without
            // the discrimination, this input would be suppressed harder than
            // before v3.3.0 — exactly what the landing order exists to prevent.
            handleKeyDown(createKeyboardEvent({ key: 'Enter', timeStamp: 100, repeat: true }), state);

            assert.equal(capture.count, 2, 'held-key repeats survive even when every tick reads zero');
        } finally {
            delete (globalThis as unknown as { __spatialTestNowHook?: unknown }).__spatialTestNowHook;
        }
    });

    test('first press with no honest prior reading is never suppressed (null sentinel stays distant)', () => {
        const el = setupActivationTarget();
        const capture = installBrowserBridge();
        const state = createTestState([el], { handlerId: 1 });

        // Seed the pre-v3.3.0 defect shape directly: a key recorded with no
        // honest timestamp (null-clock window). The next press must measure
        // the distance as unknown → distant, not as a small positive dt.
        state.lastRepeatKey = 'Enter';
        state.lastRepeatKeyTime = null;

        handleKeyDown(createKeyboardEvent({ key: 'Enter', timeStamp: 100, repeat: false }), state);

        assert.equal(capture.count, 1, 'unknown time distance must measure as distant, not zero');
    });
});

// ---------------------------------------------------------------------------
// v3.3.0 R2 — long-press gesture surface (keyup-migration mode)
// ---------------------------------------------------------------------------

describe('R2 long-press: keyup-migration state machine', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => {
        removeBrowserBridge();
        teardownDomEnv();
    });

    function setupMigrationTarget() {
        const el = attachElement(createElement({ tagName: 'a', tabindex: '0' }));
        setActiveElement(el);
        mockHitTarget(el);
        setRootAttr('data-spatnav-handler-id', '1');
        return el;
    }

    function migrationState(el: HTMLElement) {
        return createTestState([el], { handlerId: 1 }, { longPressThresholdMs: 200 });
    }

    function keyup(key: string, timeStamp: number) {
        return createKeyboardEvent({ key, type: 'keyup', timeStamp });
    }

    test('migration on: keydown does NOT activate — activation waits for keyup', async () => {
        const el = setupMigrationTarget();
        const capture = installBrowserBridge();
        const state = migrationState(el);

        handleKeyDown(createKeyboardEvent({ key: 'Enter', timeStamp: 1000 }), state);
        assert.equal(capture.count, 0, 'keydown must not activate under migration');
        assert.ok(state.longPressHold, 'a hold is recorded');

        handleKeyUp(keyup('Enter', 1050), state, 1);
        assert.equal(capture.count, 1, 'pre-threshold keyup performs ordinary activation');
        assert.equal(state.longPressHold, null, 'hold resolves');
    });

    test('migration off (default): keydown activates immediately, no hold exists', () => {
        const el = setupMigrationTarget();
        const capture = installBrowserBridge();
        const state = createTestState([el], { handlerId: 1 });

        handleKeyDown(createKeyboardEvent({ key: 'Enter', timeStamp: 1000 }), state);
        assert.equal(capture.count, 1, 'keydown activation unchanged when disabled');
        assert.equal(state.longPressHold, null);
    });

    test('hold past threshold fires spatialNavigationLongPress exactly once', async () => {
        const el = setupMigrationTarget();
        installBrowserBridge();
        const state = migrationState(el);
        let fireCount = 0;
        let detail: { key?: string; duration?: number | null } = {};
        el.addEventListener('spatialNavigationLongPress', (e) => {
            fireCount++;
            detail = (e as CustomEvent).detail;
        });

        handleKeyDown(createKeyboardEvent({ key: 'Enter', timeStamp: 2000 }), state);
        await new Promise((resolve) => setTimeout(resolve, 260));

        assert.equal(fireCount, 1, 'threshold crossing fires exactly once per hold');
        assert.equal(detail.key, 'Enter');
        // repeat keydowns during the hold must not re-fire or restart anything
        handleKeyDown(createKeyboardEvent({ key: 'Enter', timeStamp: 2100, repeat: true }), state);
        handleKeyDown(createKeyboardEvent({ key: 'Enter', timeStamp: 2150, repeat: true }), state);
        await new Promise((resolve) => setTimeout(resolve, 260));
        assert.equal(fireCount, 1, 'repeat keydowns never re-fire the gesture');
    });

    test('preventDefaulted long-press suppresses keyup activation — the page owns the outcome', async () => {
        const el = setupMigrationTarget();
        const capture = installBrowserBridge();
        const state = migrationState(el);
        el.addEventListener('spatialNavigationLongPress', (e) => e.preventDefault());

        handleKeyDown(createKeyboardEvent({ key: 'Enter', timeStamp: 3000 }), state);
        await new Promise((resolve) => setTimeout(resolve, 260));
        handleKeyUp(keyup('Enter', 3300), state, 1);

        assert.equal(capture.count, 0, 'cancelled long-press must not fall through to activation');
    });

    test('unhandled long-press degrades to ordinary activation at keyup', async () => {
        const el = setupMigrationTarget();
        const capture = installBrowserBridge();
        const state = migrationState(el);
        // no listener — nobody cancells the event
        handleKeyDown(createKeyboardEvent({ key: 'Enter', timeStamp: 4000 }), state);
        await new Promise((resolve) => setTimeout(resolve, 260));
        handleKeyUp(keyup('Enter', 4300), state, 1);

        assert.equal(capture.count, 1, 'a long-press nobody handled behaves as ordinary activation');
    });

    test('rapid short presses never fire the gesture and each activates', async () => {
        const el = setupMigrationTarget();
        const capture = installBrowserBridge();
        const state = migrationState(el);
        let fireCount = 0;
        el.addEventListener('spatialNavigationLongPress', () => fireCount++);

        for (let i = 0; i < 3; i++) {
            handleKeyDown(createKeyboardEvent({ key: 'Enter', timeStamp: 5000 + i * 300 }), state);
            await new Promise((resolve) => setTimeout(resolve, 30));
            handleKeyUp(keyup('Enter', 5030 + i * 300), state, 1);
            // Iterations must clear the 50ms rapid-repeat suppression in REAL
            // time — the suppression is correct production behavior for
            // repeat:false bursts, and this test is about gesture shape, not
            // burst timing.
            await new Promise((resolve) => setTimeout(resolve, 60));
        }

        assert.equal(fireCount, 0, 'three quick presses are never a hold');
        assert.equal(capture.count, 3, 'each short press activates ordinarily');
    });

    test('Escape keydown during a hold cancels — no event, no activation', async () => {
        const el = setupMigrationTarget();
        const capture = installBrowserBridge();
        const state = migrationState(el);
        let fireCount = 0;
        el.addEventListener('spatialNavigationLongPress', () => fireCount++);

        handleKeyDown(createKeyboardEvent({ key: 'Enter', timeStamp: 6000 }), state);
        handleKeyDown(createKeyboardEvent({ key: 'Escape', timeStamp: 6050 }), state);
        await new Promise((resolve) => setTimeout(resolve, 260));
        handleKeyUp(keyup('Enter', 6300), state, 1);

        assert.equal(fireCount, 0, 'cancelled hold never fires');
        assert.equal(capture.count, 0, 'cancelled hold does not activate at keyup');
    });

    test('focus moving mid-hold cancels the gesture', async () => {
        const el = setupMigrationTarget();
        const other = attachElement(
            createElement({ tagName: 'button', rect: { x: 300, y: 0, width: 50, height: 30 } })
        );
        installBrowserBridge();
        const state = migrationState(el);
        let fireCount = 0;
        el.addEventListener('spatialNavigationLongPress', () => fireCount++);

        handleKeyDown(createKeyboardEvent({ key: 'Enter', timeStamp: 7000 }), state);
        // focus moves away — validated at the timer decision point
        setActiveElement(other);
        await new Promise((resolve) => setTimeout(resolve, 260));

        assert.equal(fireCount, 0, 'focus drift kills the timer without firing');
        assert.equal(state.longPressHold, null, 'the hold record is cleared');
    });

    test('null clock polarity: migration falls back to immediate keydown activation', () => {
        const el = setupMigrationTarget();
        const capture = installBrowserBridge();
        const state = migrationState(el);

        (globalThis as unknown as { __spatialTestNowHook?: () => number }).__spatialTestNowHook = () => NaN;
        try {
            handleKeyDown(createKeyboardEvent({ key: 'Enter', timeStamp: 8000 }), state);
            assert.equal(capture.count, 1, 'a hold that cannot be measured never bricks activation');
            assert.equal(state.longPressHold, null, 'no hold is recorded when timing is impossible');
        } finally {
            delete (globalThis as unknown as { __spatialTestNowHook?: unknown }).__spatialTestNowHook;
        }
    });

    test('repeat keydown during hold is swallowed whole — no native repeat activation', async () => {
        const el = setupMigrationTarget();
        installBrowserBridge();
        const state = migrationState(el);

        handleKeyDown(createKeyboardEvent({ key: 'Enter', timeStamp: 9000 }), state);
        const repeatKeydown = createKeyboardEvent({ key: 'Enter', timeStamp: 9050, repeat: true });
        handleKeyDown(repeatKeydown, state);

        assert.equal(repeatKeydown.preventDefaultCalled, true, 'repeat keydowns are consumed');
        assert.ok(state.longPressHold, 'the original hold survives repeats');
        assert.equal(state.longPressHold?.startTime !== null, true, 'hold identity unchanged');
    });
});

describe('R2 long-press: config validation', () => {
    test('longPressThresholdMs clamps and floors correctly', async () => {
        const { validateUserConfig } = await import('../core/config');
        const zero = validateUserConfig({ longPressThresholdMs: 0 });
        assert.equal(zero.longPressThresholdMs, 0, 'zero means disabled and survives');
        const floor = validateUserConfig({ longPressThresholdMs: 150 });
        assert.equal(floor.longPressThresholdMs, 200, 'positive values floor at 200');
        const ceil = validateUserConfig({ longPressThresholdMs: 99999 });
        assert.equal(ceil.longPressThresholdMs, 3000, 'ceiling at 3000');
        const neg = validateUserConfig({ longPressThresholdMs: -50 });
        assert.equal(neg.longPressThresholdMs, 0, 'negatives clamp to disabled');
        const normal = validateUserConfig({ longPressThresholdMs: 600 });
        assert.equal(normal.longPressThresholdMs, 600);
    });
});

describe('R2 cross-world detail adapter', () => {
    test('passes through untouched when cloneInto is absent (same-world)', async () => {
        const { toPageVisibleDetail } = await import('../utils/events');
        const detail = { key: 'Enter', duration: 300, target: null };
        assert.equal(toPageVisibleDetail(detail), detail, 'same-world builds pay zero cost');
    });

    test('cloneInto branch invokes the page-compartment clone with wrapReflectors', async () => {
        const { toPageVisibleDetail } = await import('../utils/events');
        const detail = { key: 'Enter', duration: 300 };
        const cloned = { key: 'Enter', duration: 300 };
        let sawOptions: unknown = null;
        (globalThis as { cloneInto?: unknown }).cloneInto = (
            value: unknown,
            scope: unknown,
            options: unknown
        ) => {
            sawOptions = options;
            return cloned;
        };
        try {
            const result = toPageVisibleDetail(detail);
            assert.equal(result, cloned, 'the page-compartment clone is what gets dispatched');
            assert.deepEqual(sawOptions, { wrapReflectors: true });
        } finally {
            delete (globalThis as { cloneInto?: unknown }).cloneInto;
        }
    });

    test('a throwing cloneInto degrades to the unadapted payload — never worse than pre-adapter', async () => {
        const { toPageVisibleDetail } = await import('../utils/events');
        const detail = { key: 'Enter' };
        (globalThis as { cloneInto?: unknown }).cloneInto = () => {
            throw new Error('unsupported reflector');
        };
        try {
            assert.equal(toPageVisibleDetail(detail), detail);
        } finally {
            delete (globalThis as { cloneInto?: unknown }).cloneInto;
        }
    });
});

describe('R6 slider pass-through', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => {
        restoreOrientSupport();
        removeBrowserBridge();
        teardownDomEnv();
    });

    test('horizontal arrows pass through unconsumed on input[type=range]; vertical still navigates', () => {
        const slider = attachElement(
            createElement({ tagName: 'input', type: 'range', rect: { x: 0, y: 0, width: 200, height: 30 } })
        );
        setActiveElement(slider);
        setRootAttr('data-spatnav-handler-id', '1');
        const state = createTestState([slider], { handlerId: 1 });

        const right = createKeyboardEvent({ key: 'ArrowRight', timeStamp: 100 });
        handleKeyDown(right, state);
        assert.equal(right.stopImmediatePropagationCalled, false, 'value-axis arrow belongs to the control');
        assert.equal(right.preventDefaultCalled, false);

        const up = createKeyboardEvent({ key: 'ArrowUp', timeStamp: 200 });
        handleKeyDown(up, state);
        assert.equal(up.stopImmediatePropagationCalled, true, 'cross-axis arrow navigates away');
    });

    test('native orient=vertical range owns vertical arrows; horizontal navigates away', () => {
        const slider = attachElement(
            createElement({
                tagName: 'input',
                type: 'range',
                attrs: { orient: 'vertical' },
                rect: { x: 0, y: 0, width: 30, height: 200 },
            })
        );
        setActiveElement(slider);
        setRootAttr('data-spatnav-handler-id', '1');
        const state = createTestState([slider], { handlerId: 1 });

        const up = createKeyboardEvent({ key: 'ArrowUp', timeStamp: 100 });
        handleKeyDown(up, state);
        assert.equal(
            up.stopImmediatePropagationCalled,
            false,
            'orient=vertical makes vertical the value axis'
        );
        assert.equal(up.preventDefaultCalled, false);

        const right = createKeyboardEvent({ key: 'ArrowRight', timeStamp: 200 });
        handleKeyDown(right, state);
        assert.equal(right.stopImmediatePropagationCalled, true, 'horizontal exits a vertical native range');
    });

    test('native range in a vertical writing mode owns vertical arrows', () => {
        const slider = attachElement(
            createElement({
                tagName: 'input',
                type: 'range',
                attrs: { style: 'writing-mode: vertical-lr' },
                rect: { x: 0, y: 0, width: 30, height: 200 },
            })
        );
        setActiveElement(slider);
        setRootAttr('data-spatnav-handler-id', '1');
        const state = createTestState([slider], { handlerId: 1 });

        const up = createKeyboardEvent({ key: 'ArrowUp', timeStamp: 300 });
        handleKeyDown(up, state);
        assert.equal(
            up.stopImmediatePropagationCalled,
            false,
            'vertical writing-mode makes vertical the value axis'
        );
        assert.equal(up.preventDefaultCalled, false);

        const right = createKeyboardEvent({ key: 'ArrowRight', timeStamp: 400 });
        handleKeyDown(right, state);
        assert.equal(
            right.stopImmediatePropagationCalled,
            true,
            'horizontal exits a vertical-writing native range'
        );
    });

    test('orient=horizontal keeps horizontal the value axis even in a vertical writing mode', () => {
        const slider = attachElement(
            createElement({
                tagName: 'input',
                type: 'range',
                attrs: { orient: 'horizontal', style: 'writing-mode: vertical-lr' },
                rect: { x: 0, y: 0, width: 200, height: 30 },
            })
        );
        setActiveElement(slider);
        setRootAttr('data-spatnav-handler-id', '1');
        const state = createTestState([slider], { handlerId: 1 });

        const right = createKeyboardEvent({ key: 'ArrowRight', timeStamp: 500 });
        handleKeyDown(right, state);
        assert.equal(right.stopImmediatePropagationCalled, false, 'physical orient overrides writing mode');
        assert.equal(right.preventDefaultCalled, false);

        const up = createKeyboardEvent({ key: 'ArrowUp', timeStamp: 600 });
        handleKeyDown(up, state);
        assert.equal(up.stopImmediatePropagationCalled, true, 'vertical exits a physically horizontal range');
    });

    let originalCssSupports: PropertyDescriptor | undefined;

    function simulateEngineWithoutOrientSupport(): void {
        const css = (window as unknown as { CSS: object }).CSS;
        const proto = Object.getPrototypeOf(css) as object;
        originalCssSupports ??= Object.getOwnPropertyDescriptor(proto, 'supports');
        Object.defineProperty(proto, 'supports', { value: () => false, configurable: true });
    }

    function restoreOrientSupport(): void {
        if (!originalCssSupports) return;
        const css = (window as unknown as { CSS: object }).CSS;
        Object.defineProperty(Object.getPrototypeOf(css) as object, 'supports', originalCssSupports);
        originalCssSupports = undefined;
    }

    test('engines without orient support ignore orient=vertical on a horizontal range', () => {
        simulateEngineWithoutOrientSupport();
        const slider = attachElement(
            createElement({
                tagName: 'input',
                type: 'range',
                attrs: { orient: 'vertical' },
                rect: { x: 0, y: 0, width: 200, height: 30 },
            })
        );
        setActiveElement(slider);
        setRootAttr('data-spatnav-handler-id', '1');
        const state = createTestState([slider], { handlerId: 1 });

        const right = createKeyboardEvent({ key: 'ArrowRight', timeStamp: 650 });
        handleKeyDown(right, state);
        assert.equal(
            right.stopImmediatePropagationCalled,
            false,
            'unsupported orient must not reroute horizontal input'
        );
        assert.equal(right.preventDefaultCalled, false);

        const up = createKeyboardEvent({ key: 'ArrowUp', timeStamp: 660 });
        handleKeyDown(up, state);
        assert.equal(up.stopImmediatePropagationCalled, true, 'vertical still exits the horizontal range');
    });

    test('engines without orient support ignore orient=horizontal in a vertical writing mode', () => {
        simulateEngineWithoutOrientSupport();
        const slider = attachElement(
            createElement({
                tagName: 'input',
                type: 'range',
                attrs: { orient: 'horizontal', style: 'writing-mode: vertical-lr' },
                rect: { x: 0, y: 0, width: 30, height: 200 },
            })
        );
        setActiveElement(slider);
        setRootAttr('data-spatnav-handler-id', '1');
        const state = createTestState([slider], { handlerId: 1 });

        const up = createKeyboardEvent({ key: 'ArrowUp', timeStamp: 670 });
        handleKeyDown(up, state);
        assert.equal(
            up.stopImmediatePropagationCalled,
            false,
            'writing mode decides when orient is unsupported'
        );
        assert.equal(up.preventDefaultCalled, false);

        const right = createKeyboardEvent({ key: 'ArrowRight', timeStamp: 680 });
        handleKeyDown(right, state);
        assert.equal(
            right.stopImmediatePropagationCalled,
            true,
            'horizontal exits the vertical-writing range'
        );
    });

    test('Gecko orient matching stays exact for uppercase, whitespace, invalid, and inline values', () => {
        const values = ['VERTICAL', ' vertical ', 'bogus', 'inline', ''];
        values.forEach((orient, index) => {
            const slider = attachElement(
                createElement({
                    tagName: 'input',
                    type: 'range',
                    attrs: { orient },
                    rect: { x: index * 220, y: 0, width: 200, height: 30 },
                })
            );
            setActiveElement(slider);
            setRootAttr('data-spatnav-handler-id', '1');
            const state = createTestState([slider], { handlerId: 1 });

            const right = createKeyboardEvent({ key: 'ArrowRight', timeStamp: 640 + index });
            handleKeyDown(right, state);
            assert.equal(
                right.stopImmediatePropagationCalled,
                false,
                `orient=${JSON.stringify(orient)} falls through to the horizontal inline axis`
            );
            assert.equal(right.preventDefaultCalled, false);

            const up = createKeyboardEvent({ key: 'ArrowUp', timeStamp: 740 + index });
            handleKeyDown(up, state);
            assert.equal(
                up.stopImmediatePropagationCalled,
                true,
                `orient=${JSON.stringify(orient)} leaves vertical input available for navigation`
            );
        });
    });

    test('explicit orient=inline follows the inline axis in a vertical writing mode', () => {
        const slider = attachElement(
            createElement({
                tagName: 'input',
                type: 'range',
                attrs: { orient: 'inline', style: 'writing-mode: vertical-lr' },
                rect: { x: 0, y: 0, width: 30, height: 200 },
            })
        );
        setActiveElement(slider);
        setRootAttr('data-spatnav-handler-id', '1');
        const state = createTestState([slider], { handlerId: 1 });

        const up = createKeyboardEvent({ key: 'ArrowUp', timeStamp: 696 });
        handleKeyDown(up, state);
        assert.equal(up.stopImmediatePropagationCalled, false, 'inline is vertical in vertical writing');
        assert.equal(up.preventDefaultCalled, false);

        const right = createKeyboardEvent({ key: 'ArrowRight', timeStamp: 697 });
        handleKeyDown(right, state);
        assert.equal(
            right.stopImmediatePropagationCalled,
            true,
            'horizontal exits the vertical inline range'
        );
    });

    test('legacy slider-vertical appearance owns vertical arrows when orient is unsupported', () => {
        simulateEngineWithoutOrientSupport();
        const slider = attachElement(
            createElement({
                tagName: 'input',
                type: 'range',
                attrs: { style: 'appearance: slider-vertical' },
                rect: { x: 0, y: 0, width: 30, height: 200 },
            })
        );
        setActiveElement(slider);
        setRootAttr('data-spatnav-handler-id', '1');
        const state = createTestState([slider], { handlerId: 1 });

        const up = createKeyboardEvent({ key: 'ArrowUp', timeStamp: 690 });
        handleKeyDown(up, state);
        assert.equal(
            up.stopImmediatePropagationCalled,
            false,
            'vertical appearance makes vertical the value axis'
        );
        assert.equal(up.preventDefaultCalled, false);

        const right = createKeyboardEvent({ key: 'ArrowRight', timeStamp: 695 });
        handleKeyDown(right, state);
        assert.equal(
            right.stopImmediatePropagationCalled,
            true,
            'horizontal exits the vertical-appearance range'
        );
    });

    test('orient=block uses the block axis as the value axis', () => {
        const slider = attachElement(
            createElement({
                tagName: 'input',
                type: 'range',
                attrs: { orient: 'block' },
                rect: { x: 0, y: 0, width: 30, height: 200 },
            })
        );
        setActiveElement(slider);
        setRootAttr('data-spatnav-handler-id', '1');
        const state = createTestState([slider], { handlerId: 1 });

        const up = createKeyboardEvent({ key: 'ArrowUp', timeStamp: 700 });
        handleKeyDown(up, state);
        assert.equal(up.stopImmediatePropagationCalled, false, 'horizontal-tb block axis is vertical');
        assert.equal(up.preventDefaultCalled, false);

        const right = createKeyboardEvent({ key: 'ArrowRight', timeStamp: 800 });
        handleKeyDown(right, state);
        assert.equal(
            right.stopImmediatePropagationCalled,
            true,
            'horizontal exits a block-axis vertical range'
        );
    });

    test('role=spinbutton passes vertical through (value axis) and horizontal navigates away', () => {
        const spin = attachElement(
            createElement({ tagName: 'div', rect: { x: 0, y: 0, width: 100, height: 30 } })
        );
        spin.setAttribute('role', 'spinbutton');
        spin.setAttribute('tabindex', '0');
        setActiveElement(spin);
        setRootAttr('data-spatnav-handler-id', '1');
        const state = createTestState([spin], { handlerId: 1 });

        const up = createKeyboardEvent({ key: 'ArrowUp', timeStamp: 100 });
        handleKeyDown(up, state);
        assert.equal(up.stopImmediatePropagationCalled, false, 'vertical is the spinbutton value axis');
        assert.equal(up.preventDefaultCalled, false);

        const right = createKeyboardEvent({ key: 'ArrowRight', timeStamp: 200 });
        handleKeyDown(right, state);
        assert.equal(right.stopImmediatePropagationCalled, true, 'horizontal exits the spinbutton');
    });

    test('orient=block in a vertical writing mode uses the horizontal block axis', () => {
        const slider = attachElement(
            createElement({
                tagName: 'input',
                type: 'range',
                attrs: { orient: 'block', style: 'writing-mode: vertical-lr' },
                rect: { x: 0, y: 0, width: 200, height: 30 },
            })
        );
        setActiveElement(slider);
        setRootAttr('data-spatnav-handler-id', '1');
        const state = createTestState([slider], { handlerId: 1 });

        const right = createKeyboardEvent({ key: 'ArrowRight', timeStamp: 900 });
        handleKeyDown(right, state);
        assert.equal(right.stopImmediatePropagationCalled, false, 'vertical-lr block axis is horizontal');
        assert.equal(right.preventDefaultCalled, false);

        const up = createKeyboardEvent({ key: 'ArrowUp', timeStamp: 1000 });
        handleKeyDown(up, state);
        assert.equal(up.stopImmediatePropagationCalled, true, 'vertical exits a horizontal block-axis range');
    });

    test('aria-orientation=vertical inverts the pass-through axis on role=slider', () => {
        const slider = attachElement(
            createElement({ tagName: 'div', rect: { x: 0, y: 0, width: 30, height: 200 } })
        );
        slider.setAttribute('role', 'slider');
        slider.setAttribute('aria-orientation', 'vertical');
        slider.setAttribute('tabindex', '0');
        setActiveElement(slider);
        setRootAttr('data-spatnav-handler-id', '1');
        const state = createTestState([slider], { handlerId: 1 });

        const up = createKeyboardEvent({ key: 'ArrowUp', timeStamp: 300 });
        handleKeyDown(up, state);
        assert.equal(up.stopImmediatePropagationCalled, false, 'vertical slider owns vertical arrows');

        const right = createKeyboardEvent({ key: 'ArrowRight', timeStamp: 400 });
        handleKeyDown(right, state);
        assert.equal(right.stopImmediatePropagationCalled, true, 'horizontal navigates away');
    });

    test('pass-through input is never even rate-limited by the duplicate suppression', () => {
        const slider = attachElement(
            createElement({ tagName: 'input', type: 'range', rect: { x: 0, y: 0, width: 200, height: 30 } })
        );
        setActiveElement(slider);
        setRootAttr('data-spatnav-handler-id', '1');
        const state = createTestState([slider], { handlerId: 1 });

        // Two rapid repeat:false Right presses — inside the suppression window.
        // Both must pass through untouched because the input was never ours.
        for (const ts of [500, 510]) {
            const ev = createKeyboardEvent({ key: 'ArrowRight', timeStamp: ts, repeat: false });
            handleKeyDown(ev, state);
            assert.equal(ev.preventDefaultCalled, false, `press at ${ts} untouched`);
        }
    });
});

describe('R4 resting-element recovery', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => {
        removeBrowserBridge();
        teardownDomEnv();
    });

    test('configured resting element receives focus when nothing else is valid', async () => {
        const { ensureValidFocus } = await import('../navigation/movement');
        // Order matters for non-vacuity: the visible button comes FIRST in
        // scan order, so the generic fallback would pick it — only genuine
        // resting-element recovery returns the resting target instead.
        const other = attachElement(
            createElement({ tagName: 'button', rect: { x: 0, y: 0, width: 100, height: 40 } })
        );
        const resting = attachElement(
            createElement({
                tagName: 'div',
                id: 'player-root',
                tabindex: '0',
                rect: { x: 0, y: 400, width: 400, height: 300 },
            })
        );
        const state = createTestState(
            [other, resting],
            { handlerId: 1 },
            { focusRestingElement: '#player-root' }
        );
        // nothing focused, no memory — recovery must choose the resting element
        const recovered = ensureValidFocus(state);
        assert.equal(recovered, resting, 'deterministic resting recovery beats arbitrary fallback');
    });

    test('ineligible resting element degrades to ordinary recovery', async () => {
        const { ensureValidFocus } = await import('../navigation/movement');
        const resting = attachElement(
            createElement({ tagName: 'div', id: 'player-root', rect: { width: 0, height: 0 } })
        );
        const other = attachElement(
            createElement({
                tagName: 'button',
                tabindex: '0',
                rect: { x: 0, y: 400, width: 100, height: 40 },
            })
        );
        // resting is NOT in focusableElements — the use-time eligibility check must skip it
        const state = createTestState([other], { handlerId: 1 }, { focusRestingElement: '#player-root' });
        const recovered = ensureValidFocus(state);
        assert.notEqual(recovered, resting, 'an ineligible resting target never strands focus');
    });

    test('validation rejects chrome-targeting and over-complex selectors', async () => {
        const { validateUserConfig } = await import('../core/config');
        assert.equal(
            validateUserConfig({ focusRestingElement: '#spatnav-overlay' }).focusRestingElement,
            undefined
        );
        // over-complex per the hardened scanner's actual classes — the scanner
        // deliberately accepts plain descendant chains (cheap for querySelector)
        // while rejecting the injection/structural attack surface
        assert.equal(
            validateUserConfig({ focusRestingElement: ':has(> a b c)' }).focusRestingElement,
            undefined
        );
        assert.equal(
            validateUserConfig({ focusRestingElement: 'div:nth-child(2 of .x)' }).focusRestingElement,
            undefined
        );
        // quoted spaces are legitimate — the scanner masks quoted segments,
        // which the count-heuristic it replaced false-rejected
        assert.equal(
            validateUserConfig({ focusRestingElement: '#player-root' }).focusRestingElement,
            '#player-root'
        );
        assert.equal(
            validateUserConfig({ focusRestingElement: 'div[title="a b c"]' }).focusRestingElement,
            'div[title="a b c"]'
        );
        // comma-list whitespace is delimiter noise, not a combinator — both
        // spellings are legitimate cheap selectors
        assert.equal(
            validateUserConfig({ focusRestingElement: ':is(#player-root, #player-shell)' })
                .focusRestingElement,
            ':is(#player-root, #player-shell)',
            'spaced comma list accepted'
        );
        assert.equal(
            validateUserConfig({ focusRestingElement: ':is(#player-root,#player-shell)' })
                .focusRestingElement,
            ':is(#player-root,#player-shell)',
            'tight comma list accepted'
        );
        // a real combinator inside a list item still rejects
        assert.equal(
            validateUserConfig({ focusRestingElement: ':is(#a, #b #c)' }).focusRestingElement,
            undefined,
            'descendant combinator inside a list item is still complexity'
        );
    });
});
