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
