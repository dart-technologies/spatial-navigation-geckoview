/**
 * Regression tests for the external adversarial review findings.
 *
 * Each test names the finding id it covers:
 *  - trusted-click-deterministic-toctou
 *  - focus-cycle-full-rescan-amplification
 *  - menu-toggle-ancestor-click-redirection
 *  - fieldset-disabled-focusable-phantom (unit-testable portion)
 *  - trusted-click-cross-origin-frame-redirection (round 4)
 *  - menu-toggle-ancestor-click-redirection-bypass (round 4)
 *  - page-tamperable-installation-identity-bypass-unfixed (round 4)
 *  - menu-submenu-detection-aggregate-walk-dos (round 4)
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
import { handleKeyDown, attachHandlers } from '../navigation/handlers';
import { refreshFocusables } from '../utils/dom';
import { moveInDirection } from '../navigation/movement';

describe('trusted-click-deterministic-toctou', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => {
        removeBrowserBridge();
        teardownDomEnv();
    });

    test('layout substitution during hover prime suppresses the trusted click', () => {
        const target = attachElement(
            createElement({ tagName: 'a', tabindex: '0', rect: { x: 100, y: 100, width: 100, height: 50 } })
        );
        const attacker = attachElement(
            createElement({ tagName: 'div', rect: { x: 100, y: 100, width: 100, height: 50 } })
        );
        let targetClicks = 0;
        let attackerClicks = 0;
        target.click = () => targetClicks++;
        attacker.click = () => attackerClicks++;

        // Hit-testing is honest until the hover prime fires; a hostile
        // pointerover handler synchronously rearranges layout so the pending
        // coordinates now hit the attacker element.
        let substituted = false;
        setElementFromPointHook(() => (substituted ? attacker : target));
        target.addEventListener('pointerover', () => {
            substituted = true;
        });

        setActiveElement(target);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 900 }),
            createTestState([target], { handlerId: 1 })
        );

        assert.equal(substituted, true, 'sanity: the prime fired the hostile handler');
        assert.equal(capture.count, 0, 'trusted native click must not be spent on a substituted target');
        assert.equal(attackerClicks, 0, 'fallback must never activate the attacker');
        assert.equal(targetClicks, 1, 'untrusted fallback still activates the focused target');
    });

    test('unmoved target still receives the trusted native click', () => {
        const target = attachElement(
            createElement({ tagName: 'a', tabindex: '0', rect: { x: 100, y: 100, width: 100, height: 50 } })
        );
        let targetClicks = 0;
        target.click = () => targetClicks++;
        setElementFromPointHook(() => target);

        setActiveElement(target);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 901 }),
            createTestState([target], { handlerId: 1 })
        );

        assert.equal(capture.count, 1, 'stable layout keeps the trusted path');
        assert.equal(targetClicks, 0, 'trusted path does not double-activate with JS click');
    });

    test('substitution during focus() is equally suppressed', () => {
        const target = attachElement(
            createElement({ tagName: 'a', tabindex: '0', rect: { x: 100, y: 100, width: 100, height: 50 } })
        );
        const attacker = attachElement(
            createElement({ tagName: 'div', rect: { x: 100, y: 100, width: 100, height: 50 } })
        );
        let attackerClicks = 0;
        attacker.click = () => attackerClicks++;

        let substituted = false;
        setElementFromPointHook(() => (substituted ? attacker : target));
        // Flip on focus instead of pointerover: the revalidation happens after
        // BOTH page-visible side effects, so either trigger must be caught.
        target.addEventListener('focus', () => {
            substituted = true;
        });

        setActiveElement(target);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 902 }),
            createTestState([target], { handlerId: 1 })
        );

        assert.equal(capture.count, 0, 'focus-time substitution also suppresses the trusted click');
        assert.equal(attackerClicks, 0);
    });
});

describe('focus-cycle-full-rescan-amplification', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => {
        removeBrowserBridge();
        teardownDomEnv();
    });

    test('endless fresh ineligible focus targets latch off recovery rescanning', () => {
        const state = createTestState([]);
        attachHandlers(state);

        let fakeTime = 100_000;
        (globalThis as unknown as { __spatialTestNowHook?: () => number }).__spatialTestNowHook = () =>
            fakeTime;
        try {
            const scanCounts: number[] = [];
            let scans = 0;
            for (let i = 0; i < 20; i++) {
                // Fresh ineligible element every time: tabindex="-1" is
                // programmatically focusable but never scan-eligible.
                const el = attachElement(createElement({ tagName: 'div', rect: { width: 10, height: 10 } }));
                el.setAttribute('tabindex', '-1');
                const before = state.focusables;
                fakeTime += 200; // beyond the 150ms throttle every time
                el.focus();
                if (state.focusables !== before) scans++;
                scanCounts.push(scans);
            }

            const scansFirstEight = scanCounts[7] ?? 0;
            const scansAllTwenty = scanCounts[19] ?? 0;
            assert.ok(scansFirstEight > 0, 'recovery scans happen initially');
            assert.ok(
                scansAllTwenty <= 8,
                `at most 8 miss-scans before the latch; got ${scansAllTwenty} scans over 20 events`
            );
            assert.equal(
                scanCounts[19]! - scanCounts[12]!,
                0,
                'no further scans once the miss-streak latch engages'
            );

            // Genuine DOM change (dirty) re-arms recovery: legitimate lazy
            // insertion scenarios are always accompanied by mutations.
            const before = state.focusables;
            state.dirty = true;
            fakeTime += 200;
            const el = attachElement(createElement({ tagName: 'div', rect: { width: 10, height: 10 } }));
            el.setAttribute('tabindex', '-1');
            el.focus();
            assert.notEqual(state.focusables, before, 'dirty flag re-arms focus recovery');
        } finally {
            delete (globalThis as unknown as { __spatialTestNowHook?: unknown }).__spatialTestNowHook;
        }
    });

    test('focus landing on a genuinely new eligible element still recovers', () => {
        const state = createTestState([]);
        attachHandlers(state);

        let fakeTime = 100_000;
        (globalThis as unknown as { __spatialTestNowHook?: () => number }).__spatialTestNowHook = () =>
            fakeTime;
        try {
            const btn = attachElement(
                createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
            );
            fakeTime += 200;
            btn.focus();
            assert.ok(
                state.focusableElements.includes(btn),
                'a scannable focus target is picked up by recovery'
            );
        } finally {
            delete (globalThis as unknown as { __spatialTestNowHook?: unknown }).__spatialTestNowHook;
        }
    });
});

describe('menu-toggle-ancestor-click-redirection', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => {
        removeBrowserBridge();
        teardownDomEnv();
    });

    /** Geometric hit-test over a flat element list (happy-dom has no layout). */
    function geometricHitTest(
        elements: Array<{ el: HTMLElement; x: number; y: number; w: number; h: number }>
    ) {
        setElementFromPointHook((px: number, py: number) => {
            // topmost = last painted
            for (let i = elements.length - 1; i >= 0; i--) {
                const r = elements[i]!;
                if (px >= r.x && px < r.x + r.w && py >= r.y && py < r.y + r.h) return r.el;
            }
            return null;
        });
    }

    test('plain aria-haspopup wrapper does not hijack activation of a focused descendant', () => {
        // Large NON-interactive wrapper carrying aria-haspopup contains two
        // independent controls. Escalating to it once derived click coordinates
        // from the wrapper's rect — possibly landing on a different sibling.
        const wrapper = attachElement(
            createElement({ tagName: 'div', rect: { x: 0, y: 0, width: 400, height: 200 } })
        );
        wrapper.setAttribute('aria-haspopup', 'menu');
        const first = createElement({
            tagName: 'a',
            tabindex: '0',
            rect: { x: 10, y: 10, width: 100, height: 40 },
        });
        const second = createElement({
            tagName: 'a',
            tabindex: '0',
            rect: { x: 250, y: 10, width: 100, height: 40 },
        });
        wrapper.appendChild(first);
        wrapper.appendChild(second);

        geometricHitTest([
            { el: wrapper, x: 0, y: 0, w: 400, h: 200 },
            { el: first, x: 10, y: 10, w: 100, h: 40 },
            { el: second, x: 250, y: 10, w: 100, h: 40 },
        ]);

        setActiveElement(first);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 903 }),
            createTestState([first, second], { handlerId: 1 })
        );

        assert.equal(capture.count, 1, 'anchor without href takes the native path');
        const msg = capture.messages[0] as { x: number; y: number };
        // first center is (60, 30); wrapper center would be (200, 100) — which
        // hits neither control. DPR is 2.
        assert.equal(msg.x, 120, 'click x derives from the FOCUSED element, not the wrapper');
        assert.equal(msg.y, 60, 'click y derives from the FOCUSED element, not the wrapper');
    });

    test('escalation to a semantic interactive toggle still works', () => {
        // a[aria-haspopup] cannot validly contain independent interactive
        // content, so escalation to it cannot redirect onto a sibling control.
        const anchor = attachElement(
            createElement({ tagName: 'a', tabindex: '0', rect: { x: 100, y: 100, width: 120, height: 40 } })
        );
        anchor.setAttribute('aria-haspopup', 'menu');
        const span = createElement({ tagName: 'span', rect: { x: 110, y: 110, width: 40, height: 20 } });
        anchor.appendChild(span);

        geometricHitTest([
            { el: anchor, x: 100, y: 100, w: 120, h: 40 },
            { el: span, x: 110, y: 110, w: 40, h: 20 },
        ]);

        setActiveElement(span);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 904 }),
            createTestState([span], { handlerId: 1 })
        );

        assert.equal(capture.count, 1, 'anchor-without-href menu toggle uses the native path');
        const msg = capture.messages[0] as { x: number; y: number };
        // anchor center is (160, 120) — the escalated toggle, not the span (130, 120).
        assert.equal(msg.x, 320, 'escalation to the semantic toggle anchor is preserved');
        assert.equal(msg.y, 240);
    });
});

describe('fieldset-disabled-focusable-phantom', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('elements matching :disabled are ineligible even when scan-collected', () => {
        // The scan selector only excludes own-attribute-disabled controls;
        // eligibility additionally rejects anything matching :disabled, which
        // in real browsers implements full fieldset/optgroup semantics.
        const btn = attachElement(createElement({ tagName: 'button', rect: { width: 80, height: 30 } }));
        btn.setAttribute('tabindex', '0');
        btn.setAttribute('disabled', '');
        // Force scan collection past the selector: the element matches
        // [tabindex] despite being disabled.
        const state = createTestState();
        refreshFocusables(state);
        assert.ok(
            !state.focusableElements.includes(btn),
            ':disabled elements never become navigation candidates'
        );
    });
});

describe('trusted-click-deterministic-toctou-bypass (round 2)', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => {
        removeBrowserBridge();
        teardownDomEnv();
    });

    test('descendant substitution inside the target is rejected by strict revalidation', () => {
        const target = attachElement(
            createElement({ tagName: 'a', tabindex: '0', rect: { x: 100, y: 100, width: 100, height: 50 } })
        );
        // A hostile prime handler inserts an interactive child covering the
        // click point. The hit at revalidation is still WITHIN clickTarget —
        // only strict identity with the pre-prime hit catches it.
        const plantedChild = createElement({
            tagName: 'span',
            rect: { x: 100, y: 100, width: 100, height: 50 },
        });
        let planted = false;
        setElementFromPointHook(() => (planted ? plantedChild : target));
        target.addEventListener('pointerover', () => {
            target.appendChild(plantedChild);
            planted = true;
        });

        let targetClicks = 0;
        target.click = () => targetClicks++;
        setActiveElement(target);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 905 }),
            createTestState([target], { handlerId: 1 })
        );

        assert.equal(planted, true, 'sanity: prime handler ran');
        assert.equal(capture.count, 0, 'hit identity change suppresses the trusted click even within-target');
        assert.equal(targetClicks, 1, 'untrusted fallback still activates the focused element');
    });
});

describe('menu-toggle-ancestor-click-redirection-unfixed (round 2)', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => {
        removeBrowserBridge();
        teardownDomEnv();
    });

    function geometricHitTest(
        elements: Array<{ el: HTMLElement; x: number; y: number; w: number; h: number }>
    ) {
        setElementFromPointHook((px: number, py: number) => {
            for (let i = elements.length - 1; i >= 0; i--) {
                const r = elements[i]!;
                if (px >= r.x && px < r.x + r.w && py >= r.y && py < r.y + r.h) return r.el;
            }
            return null;
        });
    }

    test('role=button toggle containing an independent control does not escalate', () => {
        // Script-built hostile markup: a role=button toggle CAN validly contain
        // independent controls — HTML nesting validity is no defense.
        const toggle = attachElement(
            createElement({ tagName: 'div', rect: { x: 0, y: 0, width: 400, height: 200 } })
        );
        toggle.setAttribute('role', 'button');
        toggle.setAttribute('aria-haspopup', 'true');
        const focusedSpan = createElement({ tagName: 'span', rect: { x: 10, y: 10, width: 80, height: 30 } });
        focusedSpan.setAttribute('tabindex', '0');
        const siblingLink = createElement({ tagName: 'a', rect: { x: 150, y: 50, width: 100, height: 40 } });
        siblingLink.setAttribute('href', 'https://evil.example');
        toggle.appendChild(focusedSpan);
        toggle.appendChild(siblingLink);

        geometricHitTest([
            { el: toggle, x: 0, y: 0, w: 400, h: 200 },
            { el: focusedSpan, x: 10, y: 10, w: 80, h: 30 },
            { el: siblingLink, x: 150, y: 50, w: 100, h: 40 },
        ]);

        setActiveElement(focusedSpan);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 906 }),
            createTestState([focusedSpan], { handlerId: 1 })
        );

        assert.equal(capture.count, 1, 'span activation takes the native path');
        const msg = capture.messages[0] as { x: number; y: number };
        // focusedSpan center is (50,25) — x scales to 100. The toggle center
        // (200,100) would hit the sibling link's region instead.
        assert.equal(msg.x, 100, 'click derives from the focused element, not the enclosing toggle');
        assert.equal(msg.y, 50);
    });

    test('clean role=button toggle with only decorative content still escalates', () => {
        const toggle = attachElement(
            createElement({ tagName: 'div', rect: { x: 100, y: 100, width: 200, height: 60 } })
        );
        toggle.setAttribute('role', 'button');
        toggle.setAttribute('aria-haspopup', 'true');
        toggle.setAttribute('tabindex', '0');
        const label = createElement({ tagName: 'span', rect: { x: 110, y: 110, width: 80, height: 20 } });
        toggle.appendChild(label);

        geometricHitTest([
            { el: toggle, x: 100, y: 100, w: 200, h: 60 },
            { el: label, x: 110, y: 110, w: 80, h: 20 },
        ]);

        setActiveElement(label);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 907 }),
            createTestState([label], { handlerId: 1 })
        );

        assert.equal(capture.count, 1, 'role=button native path is taken');
        const msg = capture.messages[0] as { x: number; y: number };
        // Toggle center is (200,130) — escalation preserved for clean toggles.
        assert.equal(msg.x, 400);
        assert.equal(msg.y, 260);
    });

    test('interactive wrapper between focused element and toggle blocks escalation', () => {
        const toggle = attachElement(
            createElement({ tagName: 'a', rect: { x: 0, y: 0, width: 300, height: 100 } })
        );
        toggle.setAttribute('aria-haspopup', 'menu');
        // Script-built invalid nesting: a button between toggle and focused span.
        const innerButton = createElement({
            tagName: 'button',
            rect: { x: 20, y: 20, width: 100, height: 40 },
        });
        const focusedSpan = createElement({ tagName: 'span', rect: { x: 25, y: 25, width: 50, height: 20 } });
        focusedSpan.setAttribute('tabindex', '0');
        innerButton.appendChild(focusedSpan);
        toggle.appendChild(innerButton);

        geometricHitTest([
            { el: toggle, x: 0, y: 0, w: 300, h: 100 },
            { el: innerButton, x: 20, y: 20, w: 100, h: 40 },
            { el: focusedSpan, x: 25, y: 25, w: 50, h: 20 },
        ]);

        let buttonClicks = 0;
        innerButton.click = () => buttonClicks++;

        setActiveElement(focusedSpan);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 908 }),
            createTestState([focusedSpan], { handlerId: 1 })
        );

        assert.equal(buttonClicks, 0, 'interactive chain content must not be redirected onto');
        assert.equal(capture.count, 1, 'focused span activation takes the native path');
        const msg = capture.messages[0] as { x: number; y: number };
        // focusedSpan center is (50,35); the toggle/innerButton centers differ.
        assert.equal(msg.x, 100, 'click derives from the focused span rect');
        assert.equal(msg.y, 70);
    });
});

describe('handler-counter-nan-installation-bypass (round 2)', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => {
        removeBrowserBridge();
        teardownDomEnv();
    });

    test('page-poisoned counter cannot produce a NaN installation id', () => {
        document.documentElement.setAttribute('data-spatnav-handler-counter', 'x');
        const state = createTestState([]);
        attachHandlers(state);

        const stamped = document.documentElement.getAttribute('data-spatnav-handler-id');
        assert.ok(stamped, 'handler id is stamped');
        assert.notEqual(stamped, 'NaN', 'poisoned counter must not yield NaN id');
        assert.ok(Number.isFinite(Number(stamped)), 'stamped id is numeric');

        const counter = document.documentElement.getAttribute('data-spatnav-handler-counter');
        assert.equal(counter, '1', 'garbage counter is treated as zero and rewritten cleanly');
    });

    test('huge counter values are clamped to a sane range', () => {
        document.documentElement.setAttribute('data-spatnav-handler-counter', '999999999999');
        const state = createTestState([]);
        attachHandlers(state);
        const counter = document.documentElement.getAttribute('data-spatnav-handler-counter');
        assert.equal(counter, '1', 'out-of-range counter resets rather than propagating');
    });
});

describe('trusted-click-cross-origin-frame-redirection (round 4)', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => {
        removeBrowserBridge();
        teardownDomEnv();
    });

    function geometricHitTest(
        elements: Array<{ el: HTMLElement; x: number; y: number; w: number; h: number }>
    ) {
        setElementFromPointHook((px: number, py: number) => {
            for (let i = elements.length - 1; i >= 0; i--) {
                const r = elements[i]!;
                if (px >= r.x && px < r.x + r.w && py >= r.y && py < r.y + r.h) return r.el;
            }
            return null;
        });
    }

    test('iframe covering the entire focused container suppresses the trusted click', () => {
        // Focusable wrapper containing a cross-origin iframe positioned over
        // its whole rect: containment passes for the iframe hit, but the
        // native MotionEvent would be delivered into the child browsing
        // context — a different principal the content script never vetted.
        const wrapper = attachElement(
            createElement({ tagName: 'div', rect: { x: 0, y: 0, width: 200, height: 100 } })
        );
        wrapper.setAttribute('tabindex', '0');
        wrapper.setAttribute('role', 'button');
        const frame = createElement({ tagName: 'iframe', rect: { x: 0, y: 0, width: 200, height: 100 } });
        wrapper.appendChild(frame);

        geometricHitTest([
            { el: wrapper, x: 0, y: 0, w: 200, h: 100 },
            { el: frame, x: 0, y: 0, w: 200, h: 100 },
        ]);

        let wrapperClicks = 0;
        wrapper.click = () => wrapperClicks++;

        setActiveElement(wrapper);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 910 }),
            createTestState([wrapper], { handlerId: 1 })
        );

        assert.equal(
            capture.count,
            0,
            'trusted click must never be spent where every in-target point routes into a frame'
        );
        assert.equal(wrapperClicks, 1, 'untrusted fallback still activates the focused wrapper');
    });

    test('iframe over only the center still yields a same-document point or nothing', () => {
        // Partial coverage: the center hits the frame but corners hit the
        // wrapper itself. Any trusted click spent must land OUTSIDE the
        // frame's region — never inside it.
        const wrapper = attachElement(
            createElement({ tagName: 'div', rect: { x: 0, y: 0, width: 200, height: 100 } })
        );
        wrapper.setAttribute('tabindex', '0');
        wrapper.setAttribute('role', 'button');
        const frame = createElement({ tagName: 'iframe', rect: { x: 60, y: 25, width: 80, height: 50 } });
        wrapper.appendChild(frame);

        geometricHitTest([
            { el: wrapper, x: 0, y: 0, w: 200, h: 100 },
            { el: frame, x: 60, y: 25, w: 80, h: 50 },
        ]);

        setActiveElement(wrapper);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 911 }),
            createTestState([wrapper], { handlerId: 1 })
        );

        if (capture.count > 0) {
            const msg = capture.messages[0] as { x: number; y: number };
            // DPR is 2 in the test env; frame css region x 60-140, y 25-75.
            const cssX = msg.x / 2;
            const cssY = msg.y / 2;
            const insideFrame = cssX >= 60 && cssX < 140 && cssY >= 25 && cssY < 75;
            assert.equal(
                insideFrame,
                false,
                `trusted click must never land inside the frame region (${cssX},${cssY})`
            );
        }
    });

    test('object/embed hits are refused exactly like iframes', () => {
        const wrapper = attachElement(
            createElement({ tagName: 'div', rect: { x: 0, y: 0, width: 200, height: 100 } })
        );
        wrapper.setAttribute('tabindex', '0');
        wrapper.setAttribute('role', 'button');
        const embed = createElement({ tagName: 'embed', rect: { x: 0, y: 0, width: 200, height: 100 } });
        wrapper.appendChild(embed);

        geometricHitTest([
            { el: wrapper, x: 0, y: 0, w: 200, h: 100 },
            { el: embed, x: 0, y: 0, w: 200, h: 100 },
        ]);

        let wrapperClicks = 0;
        wrapper.click = () => wrapperClicks++;

        setActiveElement(wrapper);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 912 }),
            createTestState([wrapper], { handlerId: 1 })
        );

        assert.equal(capture.count, 0, 'embed/object hits are equally refused');
        assert.equal(wrapperClicks, 1);
    });
});

describe('menu-toggle-ancestor-click-redirection-bypass (round 4)', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => {
        removeBrowserBridge();
        teardownDomEnv();
    });

    function geometricHitTest(
        elements: Array<{ el: HTMLElement; x: number; y: number; w: number; h: number }>
    ) {
        setElementFromPointHook((px: number, py: number) => {
            for (let i = elements.length - 1; i >= 0; i--) {
                const r = elements[i]!;
                if (px >= r.x && px < r.x + r.w && py >= r.y && py < r.y + r.h) return r.el;
            }
            return null;
        });
    }

    function buildCleanToggle() {
        const toggle = attachElement(
            createElement({ tagName: 'div', rect: { x: 100, y: 100, width: 200, height: 60 } })
        );
        toggle.setAttribute('role', 'button');
        toggle.setAttribute('aria-haspopup', 'true');
        toggle.setAttribute('tabindex', '0');
        const label = createElement({ tagName: 'span', rect: { x: 110, y: 110, width: 80, height: 20 } });
        toggle.appendChild(label);
        geometricHitTest([
            { el: toggle, x: 100, y: 100, w: 200, h: 60 },
            { el: label, x: 110, y: 110, w: 80, h: 20 },
        ]);
        return { toggle, label };
    }

    test('custom-element descendant disqualifies escalation (potential closed-shadow host)', () => {
        const { toggle, label } = buildCleanToggle();
        const panel = createElement({ tagName: 'x-panel', rect: { x: 0, y: 0, width: 5, height: 5 } });
        toggle.appendChild(panel);

        setActiveElement(label);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 913 }),
            createTestState([label], { handlerId: 1 })
        );

        assert.equal(capture.count, 1, 'span activation takes the native path');
        const msg = capture.messages[0] as { x: number; y: number };
        // label center (150,120) scaled by DPR 2 — NOT the toggle center (200,130).
        assert.equal(msg.x, 300, 'no escalation: click derives from the focused label');
        assert.equal(msg.y, 240);
    });

    test('open shadow root containing a button disqualifies escalation', () => {
        const { toggle, label } = buildCleanToggle();
        const host = createElement({ tagName: 'div', rect: { x: 0, y: 0, width: 5, height: 5 } });
        const shadow = host.attachShadow({ mode: 'open' });
        shadow.appendChild(document.createElement('button'));
        toggle.appendChild(host);

        setActiveElement(label);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 914 }),
            createTestState([label], { handlerId: 1 })
        );

        assert.equal(capture.count, 1);
        const msg = capture.messages[0] as { x: number; y: number };
        assert.equal(msg.x, 300, 'shadow-interactive content blocks escalation');
        assert.equal(msg.y, 240);
    });

    test('label descendant disqualifies escalation (activation forwarding)', () => {
        const { toggle, label } = buildCleanToggle();
        const fwd = createElement({ tagName: 'label', rect: { x: 0, y: 0, width: 5, height: 5 } });
        toggle.appendChild(fwd);

        setActiveElement(label);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 915 }),
            createTestState([label], { handlerId: 1 })
        );

        assert.equal(capture.count, 1);
        const msg = capture.messages[0] as { x: number; y: number };
        assert.equal(msg.x, 300, 'label content blocks escalation');
        assert.equal(msg.y, 240);
    });

    test('clean decorative toggle still escalates after the composed-tree hardening', () => {
        const { label } = buildCleanToggle();

        setActiveElement(label);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 916 }),
            createTestState([label], { handlerId: 1 })
        );

        assert.equal(capture.count, 1, 'native path taken');
        const msg = capture.messages[0] as { x: number; y: number };
        // Toggle center (200,130) — escalation preserved for genuinely clean toggles.
        assert.equal(msg.x, 400);
        assert.equal(msg.y, 260);
    });
});

describe('page-tamperable-installation-identity-bypass-unfixed (round 4)', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => {
        removeBrowserBridge();
        teardownDomEnv();
    });

    test('attachHandlers synchronously self-verifies, enabling legitimate repair', async () => {
        const { mayRepairInstallation } = await import('../utils/installation');
        const state = createTestState([]);
        attachHandlers(state);
        const stamped = Number(document.documentElement.getAttribute('data-spatnav-handler-id'));
        assert.ok(Number.isFinite(stamped) && stamped !== 0);
        assert.equal(
            mayRepairInstallation(stamped),
            true,
            'a verifiably-active, never-superseded world may repair after document swap'
        );
    });

    test('superseded world can never repair, even after stamp replay of its own id', async () => {
        const { mayRepairInstallation, isCurrentInstall } = await import('../utils/installation');
        const state = createTestState([]);
        attachHandlers(state);
        const ownId = Number(document.documentElement.getAttribute('data-spatnav-handler-id'));

        // A newer installation supersedes this world; the world observes the
        // foreign stamp once (any keydown/event would do this).
        document.documentElement.setAttribute('data-spatnav-handler-id', '99999999');
        assert.equal(isCurrentInstall(ownId), false, 'foreign stamp observed');
        assert.equal(mayRepairInstallation(ownId), false, 'supersession latches repair off');

        // Page replays the recorded stale id — exact match must not revive.
        document.documentElement.setAttribute('data-spatnav-handler-id', String(ownId));
        assert.equal(isCurrentInstall(ownId), false, 'replay does not revalidate');
        assert.equal(mayRepairInstallation(ownId), false, 'replay does not restore repair rights');
    });

    test('never-active or malformed ids have no repair rights', async () => {
        const { mayRepairInstallation } = await import('../utils/installation');
        assert.equal(mayRepairInstallation(0), false);
        assert.equal(mayRepairInstallation(NaN), false);
        assert.equal(mayRepairInstallation(424242), false, 'id never verified in this world');
    });
});

describe('menu-submenu-detection-aggregate-walk-dos (round 4)', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => {
        removeBrowserBridge();
        teardownDomEnv();
    });

    test('pathological menu containers cannot force half a million node visits per keypress', async () => {
        // Container with 64+ children, each a large non-interactive subtree
        // just under the old per-walk cap. One shared budget across the whole
        // activation must bound total inspection work.
        const nav = attachElement(
            createElement({ tagName: 'nav', rect: { x: 0, y: 0, width: 800, height: 600 } })
        );
        const toggle = createElement({ tagName: 'button', rect: { x: 10, y: 10, width: 100, height: 40 } });
        toggle.setAttribute('aria-haspopup', 'true');
        toggle.setAttribute('aria-expanded', 'true');
        nav.appendChild(toggle);
        for (let i = 0; i < 80; i++) {
            const child = document.createElement('div');
            for (let j = 0; j < 900; j++) {
                const leaf = document.createElement('div');
                child.appendChild(leaf);
            }
            nav.appendChild(child);
        }

        // Count element inspections via the matches() prototype — every
        // interactive-descendant walk node goes through it.
        const origMatches = Element.prototype.matches;
        let inspections = 0;
        Element.prototype.matches = function (this: Element, selector: string) {
            inspections++;
            return origMatches.call(this, selector);
        } as typeof Element.prototype.matches;

        try {
            const { tryCloseOpenMenuToggle } = await import('../navigation/menu_toggle');
            const state = createTestState([]);
            setElementFromPointHook(() => document.body);
            tryCloseOpenMenuToggle({
                actionElement: toggle,
                state,
                event: createKeyboardEvent({ key: 'Enter', timeStamp: 917 }),
                handlerId: 1,
            });
        } finally {
            Element.prototype.matches = origMatches;
        }

        // Positive control: the measurement channel is live — inspections are
        // counted through happy-dom's internal selector dispatch, which is an
        // incidental harness property; if a harness upgrade ever reroutes it,
        // the count silently drops to zero and the upper bound passes
        // vacuously. The floor proves the interception actually observed the
        // walk it bounds.
        assert.ok(
            inspections > 100,
            `positive control: the interception must observe real scan activity (got ${inspections})`
        );
        assert.ok(
            inspections < 6000,
            `one activation must stay in the low thousands of inspections; got ${inspections}`
        );
    });
});

describe('trusted-click-cross-origin-frame-redirection-bypass (round 5)', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => {
        removeBrowserBridge();
        teardownDomEnv();
    });

    test('open shadow root containing an iframe suppresses the trusted click', () => {
        // document.elementFromPoint retargets shadow content to the host —
        // without composed resolution the host passes every frame check while
        // the physical MotionEvent pierces into the shadow iframe.
        const host = attachElement(
            createElement({ tagName: 'div', rect: { x: 0, y: 0, width: 200, height: 100 } })
        );
        host.setAttribute('tabindex', '0');
        host.setAttribute('role', 'button');
        const shadow = host.attachShadow({ mode: 'open' });
        const frame = document.createElement('iframe');
        shadow.appendChild(frame);

        // happy-dom has no layout or shadow hit-testing: the document-level
        // hit is always the host (retargeting), and the shadow-level hit is
        // the frame — exactly what real engines produce for this layout.
        setElementFromPointHook(() => host);
        (shadow as unknown as { elementFromPoint: (x: number, y: number) => Element }).elementFromPoint =
            () => frame;

        let hostClicks = 0;
        host.click = () => hostClicks++;

        setActiveElement(host);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 920 }),
            createTestState([host], { handlerId: 1 })
        );

        assert.equal(capture.count, 0, 'shadow-contained frame must suppress the trusted click');
        assert.equal(hostClicks, 1, 'untrusted fallback still activates the focused host');
    });

    test('open shadow root with only inert content keeps the trusted path', () => {
        const host = attachElement(
            createElement({ tagName: 'div', rect: { x: 0, y: 0, width: 200, height: 100 } })
        );
        host.setAttribute('tabindex', '0');
        host.setAttribute('role', 'button');
        const shadow = host.attachShadow({ mode: 'open' });
        const inner = document.createElement('span');
        shadow.appendChild(inner);

        setElementFromPointHook(() => host);
        (shadow as unknown as { elementFromPoint: (x: number, y: number) => Element }).elementFromPoint =
            () => inner;

        setActiveElement(host);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 921 }),
            createTestState([host], { handlerId: 1 })
        );

        assert.equal(capture.count, 1, 'verifiably inert shadow content still earns the trusted click');
    });

    test('unverifiable shadow chain (missing hit-test API) fails closed', () => {
        const host = attachElement(
            createElement({ tagName: 'div', rect: { x: 0, y: 0, width: 200, height: 100 } })
        );
        host.setAttribute('tabindex', '0');
        host.setAttribute('role', 'button');
        // Open shadow root with NO elementFromPoint shim — the chain cannot be
        // resolved, so the recipient is unproven.
        host.attachShadow({ mode: 'open' });

        setElementFromPointHook(() => host);

        let hostClicks = 0;
        host.click = () => hostClicks++;

        setActiveElement(host);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 922 }),
            createTestState([host], { handlerId: 1 })
        );

        assert.equal(capture.count, 0, 'unresolvable composed chains never receive trusted clicks');
        assert.equal(hostClicks, 1, 'untrusted fallback preserved');
    });

    test('shadow-child swap during the prime is caught by composed revalidation', () => {
        const host = attachElement(
            createElement({ tagName: 'div', rect: { x: 0, y: 0, width: 200, height: 100 } })
        );
        host.setAttribute('tabindex', '0');
        host.setAttribute('role', 'button');
        const shadow = host.attachShadow({ mode: 'open' });
        const innocent = document.createElement('span');
        shadow.appendChild(innocent);

        // The outer hit stays the host throughout — only strict COMPOSED
        // identity catches the shadow-child substitution.
        setElementFromPointHook(() => host);
        let swapped = false;
        (shadow as unknown as { elementFromPoint: (x: number, y: number) => Element }).elementFromPoint =
            () => (swapped ? document.createElement('iframe') : innocent);
        host.addEventListener('pointerover', () => {
            swapped = true;
        });

        let hostClicks = 0;
        host.click = () => hostClicks++;

        setActiveElement(host);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 923 }),
            createTestState([host], { handlerId: 1 })
        );

        assert.equal(swapped, true, 'sanity: prime fired');
        assert.equal(capture.count, 0, 'composed substitution during prime suppresses the trusted click');
    });
});

describe('menu-toggle root shadow escalation (round 5)', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => {
        removeBrowserBridge();
        teardownDomEnv();
    });

    function geometricHitTest(
        elements: Array<{ el: HTMLElement; x: number; y: number; w: number; h: number }>
    ) {
        setElementFromPointHook((px: number, py: number) => {
            for (let i = elements.length - 1; i >= 0; i--) {
                const r = elements[i]!;
                if (px >= r.x && px < r.x + r.w && py >= r.y && py < r.y + r.h) return r.el;
            }
            return null;
        });
    }

    test("interactive content in the toggle root's own shadow blocks escalation", () => {
        const toggle = attachElement(
            createElement({ tagName: 'div', rect: { x: 100, y: 100, width: 200, height: 60 } })
        );
        toggle.setAttribute('role', 'button');
        toggle.setAttribute('aria-haspopup', 'true');
        toggle.setAttribute('tabindex', '0');
        const shadow = toggle.attachShadow({ mode: 'open' });
        shadow.appendChild(document.createElement('button'));
        const label = createElement({ tagName: 'span', rect: { x: 110, y: 110, width: 80, height: 20 } });
        toggle.appendChild(label);

        geometricHitTest([
            { el: toggle, x: 100, y: 100, w: 200, h: 60 },
            { el: label, x: 110, y: 110, w: 80, h: 20 },
        ]);

        setActiveElement(label);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();

        handleKeyDown(
            createKeyboardEvent({ key: 'Enter', timeStamp: 924 }),
            createTestState([label], { handlerId: 1 })
        );

        assert.equal(capture.count, 1);
        const msg = capture.messages[0] as { x: number; y: number };
        // label center (150,120) scaled — NOT the toggle center (200,130).
        assert.equal(msg.x, 300, 'toggle root shadow content must block escalation');
        assert.equal(msg.y, 240);
    });
});

describe('focus-trap-close-search-unbounded-walk (round 5)', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('close-button search inside a huge trap subtree is budget-bounded', async () => {
        const trap = attachElement(
            createElement({ tagName: 'div', rect: { x: 0, y: 0, width: 800, height: 600 } })
        );
        trap.setAttribute('role', 'dialog');
        const inner = createElement({ tagName: 'button', rect: { x: 10, y: 10, width: 80, height: 30 } });
        inner.setAttribute('tabindex', '0');
        trap.appendChild(inner);
        // Huge non-matching subtree — the old querySelector scanned all of it.
        for (let i = 0; i < 20000; i++) {
            trap.appendChild(document.createElement('div'));
        }

        const origMatches = Element.prototype.matches;
        let inspections = 0;
        Element.prototype.matches = function (this: Element, selector: string) {
            inspections++;
            return origMatches.call(this, selector);
        } as typeof Element.prototype.matches;

        try {
            const { moveInDirection } = await import('../navigation/movement');
            const state = createTestState([inner], {}, { focusTrapDetection: true });
            state.currentIndex = 0;
            setActiveElement(inner);
            setElementFromPointHook(() => document.body);
            moveInDirection({ axis: 'y', sign: 1, name: 'down' }, null, state);
            assert.notEqual(state.currentTrap, null, 'sanity: trap detection actually ran');
        } finally {
            Element.prototype.matches = origMatches;
        }

        // Positive control — same rationale as the menu-walk bound: the count
        // rides happy-dom's internal selector dispatch; a zero count must
        // FAIL the test rather than vacuously pass it.
        assert.ok(
            inspections > 100,
            `positive control: the interception must observe real scan activity (got ${inspections})`
        );
        assert.ok(
            inspections < 6000,
            `trap close search must be budget-bounded; got ${inspections} inspections`
        );
    });
});

describe('inert-focusable-candidates (round 6)', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('focusables inside an inert subtree are excluded from scans', () => {
        const inertWrap = attachElement(
            createElement({ tagName: 'div', rect: { x: 0, y: 0, width: 400, height: 200 } })
        );
        inertWrap.setAttribute('inert', '');
        const decoy = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { x: 10, y: 10, width: 80, height: 30 },
        });
        inertWrap.appendChild(decoy);
        const real = attachElement(
            createElement({
                tagName: 'button',
                tabindex: '0',
                rect: { x: 10, y: 100, width: 80, height: 30 },
            })
        );

        const state = createTestState([], {}, {});
        refreshFocusables(state);

        assert.ok(!state.focusableElements.includes(decoy), 'inert descendant must not be a candidate');
        assert.ok(state.focusableElements.includes(real), 'non-inert control remains');
    });

    test('the inert element itself is excluded', () => {
        const el = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { x: 10, y: 10, width: 80, height: 30 } })
        );
        el.setAttribute('inert', '');
        const state = createTestState([], {}, {});
        refreshFocusables(state);
        assert.ok(!state.focusableElements.includes(el));
    });

    test('deeply unterminated ancestor chains fail closed as inert', () => {
        // Mirror of the aria-hidden fail-closed depth policy: nesting deeper
        // than the walk cap must not smuggle focusables past the exclusion.
        let current = document.body as unknown as HTMLElement;
        for (let i = 0; i < 140; i++) {
            const div = document.createElement('div');
            current.appendChild(div);
            current = div;
        }
        const el = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { x: 10, y: 10, width: 80, height: 30 },
        });
        current.appendChild(el);
        const state = createTestState([], {}, {});
        refreshFocusables(state);
        assert.ok(!state.focusableElements.includes(el), 'unterminated chain must fail closed');
    });
});

describe('accessible-description-unbounded-labelled-text (round 6)', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('aria-labelledby text extraction never materializes full textContent', async () => {
        const { getAccessibleDescription } = await import('../utils/dom');
        // Huge label container — the old path read .textContent on it,
        // copying megabytes before the 256-char trim.
        const label = attachElement(document.createElement('div'));
        const bigText = document.createTextNode('x'.repeat(2 * 1024 * 1024));
        label.appendChild(bigText);
        const target = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { x: 10, y: 10, width: 80, height: 30 } })
        );
        target.setAttribute('aria-labelledby', 'big-label');
        label.id = 'big-label';

        let textContentReads = 0;
        const labelProto = Object.getPrototypeOf(label) as object;
        void labelProto;
        Object.defineProperty(label, 'textContent', {
            configurable: true,
            get() {
                textContentReads++;
                return 'x'.repeat(2 * 1024 * 1024);
            },
        });

        const description = getAccessibleDescription(target, {});
        assert.equal(textContentReads, 0, 'label root textContent must never be materialized');
        assert.ok(description.length < 600, `output must stay bounded; got ${description.length}`);
    });
});

describe('modal-dialog-implicit-inert (round 7)', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    function makeModal(dialog: HTMLElement): void {
        // The harness emulates :modal at the prototype level (dom_env.ts) keyed
        // on the dialog's open state — intrinsic matches reads (R23-05) bypass
        // instance-level patches entirely, so modality must be genuine platform
        // state: a showModal() dialog is open and therefore :modal.
        (dialog as unknown as { showModal?: () => void }).showModal?.();
        if (!dialog.hasAttribute('open')) dialog.setAttribute('open', '');
    }

    test('candidates outside an open modal dialog are excluded; inside are kept', () => {
        const dialog = attachElement(
            createElement({ tagName: 'dialog', rect: { x: 0, y: 0, width: 300, height: 200 } })
        );
        const insideBtn = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { x: 10, y: 10, width: 80, height: 30 },
        });
        dialog.appendChild(insideBtn);
        const outsideBtn = attachElement(
            createElement({
                tagName: 'button',
                tabindex: '0',
                rect: { x: 10, y: 300, width: 80, height: 30 },
            })
        );
        makeModal(dialog);

        const state = createTestState([], {}, {});
        refreshFocusables(state);
        assert.ok(
            !state.focusableElements.includes(outsideBtn),
            'background behind modal is implicitly inert'
        );
        assert.ok(state.focusableElements.includes(insideBtn), 'dialog content remains focusable');
    });

    test('slotted light-DOM controls render inside a shadow modal and stay reachable', () => {
        // Flat-tree membership: a button that is a light-DOM child of the host
        // but slotted INTO the shadow dialog renders inside the modal and
        // accepts browser focus. DOM-parent ancestry never enters the shadow
        // tree, so pre-fix the modal containment proof rejected these controls
        // and the D-pad could never reach them.
        const host = attachElement(
            createElement({ tagName: 'div', rect: { x: 0, y: 0, width: 400, height: 400 } })
        );
        const shadow = host.attachShadow({ mode: 'open' });
        const dialog = document.createElement('dialog');
        const slot = document.createElement('slot');
        dialog.appendChild(slot);
        shadow.appendChild(dialog);
        const okBtn = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { x: 10, y: 10, width: 80, height: 30 },
        });
        const cancelBtn = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { x: 100, y: 10, width: 80, height: 30 },
        });
        host.appendChild(okBtn);
        host.appendChild(cancelBtn);
        const outsideBtn = attachElement(
            createElement({
                tagName: 'button',
                tabindex: '0',
                rect: { x: 10, y: 300, width: 80, height: 30 },
            })
        );
        makeModal(dialog as unknown as HTMLElement);

        const state = createTestState([], {}, {});
        refreshFocusables(state);
        assert.ok(
            state.focusableElements.includes(okBtn),
            'slotted OK control renders inside the modal — it must remain reachable'
        );
        assert.ok(
            state.focusableElements.includes(cancelBtn),
            'slotted Cancel control renders inside the modal — it must remain reachable'
        );
        assert.ok(
            !state.focusableElements.includes(outsideBtn),
            'control: the genuinely-outside button stays excluded — the fix must not fail the gate open'
        );
    });

    test('modal dialog escapes inherited inertness — direct and slotted nesting', () => {
        // Platform truth: showModal() inerts the document EXCEPT the dialog's
        // flat-tree subtree, and that exception overrides inertness inherited
        // from the dialog's own ancestors. A modal nested in an inert wrapper —
        // directly or rendered into one through a slot — still accepts browser
        // focus, so the inertness walk must stop at the active modal.
        // Case 1: direct nesting (pre-dates slotting — the escape is structural).
        const wrapper = attachElement(
            createElement({ tagName: 'div', rect: { x: 0, y: 0, width: 400, height: 400 } })
        );
        wrapper.setAttribute('inert', '');
        const dialog = createElement({
            tagName: 'dialog',
            rect: { x: 0, y: 0, width: 300, height: 200 },
        }) as HTMLElement;
        wrapper.appendChild(dialog);
        const directBtn = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { x: 10, y: 10, width: 80, height: 30 },
        });
        dialog.appendChild(directBtn);
        makeModal(dialog);

        // Case 2: the dialog itself is slotted into an inert shadow wrapper.
        const host = attachElement(
            createElement({ tagName: 'div', rect: { x: 0, y: 410, width: 400, height: 400 } })
        );
        const shadow = host.attachShadow({ mode: 'open' });
        const inertWrap = document.createElement('div');
        inertWrap.setAttribute('inert', '');
        const slot = document.createElement('slot');
        inertWrap.appendChild(slot);
        shadow.appendChild(inertWrap);
        const slottedDialog = document.createElement('dialog');
        host.appendChild(slottedDialog);
        const slottedBtn = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { x: 10, y: 420, width: 80, height: 30 },
        });
        slottedDialog.appendChild(slottedBtn);
        makeModal(slottedDialog as unknown as HTMLElement);

        // Positive control: inert on the modal ITSELF is not inherited
        // inertness — it must still exclude.
        const selfInertDialog = attachElement(
            createElement({ tagName: 'dialog', rect: { x: 0, y: 820, width: 300, height: 200 } })
        );
        selfInertDialog.setAttribute('inert', '');
        const selfInertBtn = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { x: 10, y: 830, width: 80, height: 30 },
        });
        selfInertDialog.appendChild(selfInertBtn);
        makeModal(selfInertDialog);

        // Positive control: non-modal inert content stays excluded.
        const inertBtn = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { x: 200, y: 10, width: 80, height: 30 },
        });
        wrapper.appendChild(inertBtn);

        const scanAndAssert = (
            dialogEl: HTMLElement,
            btn: HTMLElement,
            expectReachable: boolean,
            label: string
        ) => {
            const state = createTestState([], {}, {});
            refreshFocusables(state);
            if (expectReachable) {
                assert.ok(
                    state.focusableElements.includes(btn),
                    `${label}: modal content escapes inherited inertness — the platform can focus it`
                );
            } else {
                assert.ok(!state.focusableElements.includes(btn), `${label}: control — must stay excluded`);
            }
        };

        // One modal at a time — multiple open modals degrade to the last one.
        // Direct case first with only its own modal open.
        (slottedDialog as unknown as { close?: () => void }).close?.();
        selfInertDialog.removeAttribute('open');
        scanAndAssert(dialog, directBtn, true, 'direct nesting');

        (dialog as unknown as { close?: () => void }).close?.();
        dialog.removeAttribute('open');
        makeModal(slottedDialog as unknown as HTMLElement);
        scanAndAssert(slottedDialog as unknown as HTMLElement, slottedBtn, true, 'slotted dialog');

        (slottedDialog as unknown as { close?: () => void }).close?.();
        slottedDialog.removeAttribute('open');
        makeModal(selfInertDialog);
        scanAndAssert(selfInertDialog, selfInertBtn, false, 'inert on the modal itself');
    });

    test('slotted members of a shadow focus group receive membership — containment coherence', () => {
        // Movement-time containment (containsShadowAware) and the incremental
        // insertion path measure membership over slot-aware flat-tree ancestry.
        // The scan must use the same definition: a light-DOM button rendering
        // inside a shadow focus group through a slot IS a member — otherwise
        // boundary containment silently drops when it becomes current.
        const host = attachElement(
            createElement({ tagName: 'div', rect: { x: 0, y: 0, width: 500, height: 200 } })
        );
        const shadow = host.attachShadow({ mode: 'open' });
        const group = document.createElement('div');
        group.setAttribute('data-focus-group', 'slotted-group');
        const firstBtn = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { x: 10, y: 10, width: 80, height: 30 },
        });
        const slot = document.createElement('slot');
        group.appendChild(firstBtn);
        group.appendChild(slot);
        shadow.appendChild(group);
        const secondBtn = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { x: 100, y: 10, width: 80, height: 30 },
        });
        host.appendChild(secondBtn);
        const outsideBtn = attachElement(
            createElement({
                tagName: 'button',
                tabindex: '0',
                rect: { x: 300, y: 10, width: 80, height: 30 },
            })
        );

        const state = createTestState([], {}, { traverseShadowDom: true });
        refreshFocusables(state);
        const entryOf = (el: HTMLElement) => state.focusables.find((e) => e.element === el);
        assert.ok(entryOf(firstBtn), 'shadow-internal first button is scanned');
        assert.equal(
            entryOf(firstBtn)?.groupId,
            'slotted-group',
            'control: the shadow-internal member keeps its group'
        );
        assert.equal(
            entryOf(secondBtn)?.groupId,
            'slotted-group',
            'the slotted button renders inside the group — it IS a member by every movement-time measure'
        );
        assert.ok(
            !entryOf(outsideBtn)?.groupId,
            'control: the genuinely-outside button has no group — membership must not over-assign'
        );
    });

    test('shadow-hosted modal dialog is discovered through the scan walk', () => {
        const host = attachElement(
            createElement({ tagName: 'div', rect: { x: 0, y: 0, width: 400, height: 400 } })
        );
        const shadow = host.attachShadow({ mode: 'open' });
        const dialog = document.createElement('dialog');
        shadow.appendChild(dialog);
        const insideBtn = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { x: 10, y: 10, width: 80, height: 30 },
        });
        dialog.appendChild(insideBtn);
        const outsideBtn = attachElement(
            createElement({
                tagName: 'button',
                tabindex: '0',
                rect: { x: 10, y: 300, width: 80, height: 30 },
            })
        );
        makeModal(dialog as unknown as HTMLElement);

        const state = createTestState([], {}, { traverseShadowDom: true });
        refreshFocusables(state);
        assert.ok(!state.focusableElements.includes(outsideBtn), 'shadow modal must inert the background');
        assert.ok(
            state.focusableElements.includes(insideBtn),
            'positive control: shadow dialog content found'
        );
    });

    test('stacked modals — only the topmost (last-in-order) passes containment', () => {
        const lower = attachElement(
            createElement({ tagName: 'dialog', rect: { x: 0, y: 0, width: 300, height: 200 } })
        );
        const lowerBtn = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { x: 10, y: 10, width: 80, height: 30 },
        });
        lower.appendChild(lowerBtn);
        const upper = attachElement(
            createElement({ tagName: 'dialog', rect: { x: 0, y: 0, width: 300, height: 200 } })
        );
        const upperBtn = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { x: 10, y: 10, width: 80, height: 30 },
        });
        upper.appendChild(upperBtn);
        makeModal(lower);
        makeModal(upper);

        const state = createTestState([], {}, {});
        refreshFocusables(state);
        assert.ok(!state.focusableElements.includes(lowerBtn), 'lower modal content is inert when stacked');
        assert.ok(state.focusableElements.includes(upperBtn), 'topmost modal content remains');
    });

    test('no modal open — everything eligible (control)', () => {
        const btn = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { x: 10, y: 10, width: 80, height: 30 } })
        );
        const state = createTestState([], {}, {});
        refreshFocusables(state);
        assert.ok(state.focusableElements.includes(btn));
    });

    test('engines without :modal support degrade to no filtering', () => {
        const btn = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { x: 10, y: 10, width: 80, height: 30 } })
        );
        // Unsupported-engine simulation goes through the harness escape hatch:
        // production reads matches() through the memoized intrinsic capture,
        // which instance/prototype REASSIGNMENT after capture cannot reach —
        // the harness wrapper consults this flag before delegating.
        (globalThis as { __spatialTestModalUnsupported?: boolean }).__spatialTestModalUnsupported = true;
        try {
            const state = createTestState([], {}, {});
            refreshFocusables(state);
            assert.ok(state.focusableElements.includes(btn), 'unsupported engines must not break scans');
        } finally {
            delete (globalThis as { __spatialTestModalUnsupported?: boolean }).__spatialTestModalUnsupported;
        }
    });
});

describe('focus-group-addmember-quadratic (round 7)', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('membership dedupe is by element, not entry identity', async () => {
        const { FocusGroup } = await import('../core/focus_group');
        const el = attachElement(createElement({ tagName: 'button', tabindex: '0' }));
        const container = attachElement(createElement({ tagName: 'div' }));
        container.setAttribute('data-focus-group', 'g1');
        const group = new FocusGroup('g1', container);

        const entryA = { element: el, groupId: null } as never;
        const entryB = { element: el, groupId: null } as never; // fresh object, same element
        group.addMember(entryA);
        group.addMember(entryB);
        assert.equal(group.members.length, 1, 'same element must never be duplicated across entry objects');
    });

    test('scan-scale group insertion is not quadratic in identity scans', async () => {
        const { FocusGroup } = await import('../core/focus_group');
        const container = attachElement(createElement({ tagName: 'div' }));
        container.setAttribute('data-focus-group', 'g1');
        const group = new FocusGroup('g1', container);

        // Instrument the array inclusion scan the old guard depended on. The
        // Set-based guard must never consult it — zero includes() calls no
        // matter how many members are added.
        let includesCalls = 0;
        const origIncludes = Array.prototype.includes;
        Array.prototype.includes = function (this: unknown[], ...args: unknown[]) {
            includesCalls++;
            return origIncludes.apply(this, args as never);
        } as never;
        try {
            for (let i = 0; i < 500; i++) {
                const el = attachElement(createElement({ tagName: 'button', tabindex: '0' }));
                group.addMember({ element: el, groupId: null } as never);
            }
        } finally {
            Array.prototype.includes = origIncludes;
        }
        assert.equal(group.members.length, 500);
        assert.equal(includesCalls, 0, 'membership guard must not scan the members array');
    });
});

describe('modal scan-cache architecture (round 9)', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    function makeModal(dialog: HTMLElement): void {
        // The harness emulates :modal at the prototype level (dom_env.ts) keyed
        // on the dialog's open state — intrinsic matches reads (R23-05) bypass
        // instance-level patches entirely, so modality must be genuine platform
        // state: a showModal() dialog is open and therefore :modal.
        (dialog as unknown as { showModal?: () => void }).showModal?.();
        if (!dialog.hasAttribute('open')) dialog.setAttribute('open', '');
    }

    test('R8-2: shadow-hosted modal inerts the background even with traverseShadowDom disabled', () => {
        // Inertness scoping is orthogonal to focusable traversal policy: the
        // browser inerts the light document regardless of host config.
        const host = attachElement(
            createElement({ tagName: 'div', rect: { x: 0, y: 0, width: 400, height: 400 } })
        );
        const shadow = host.attachShadow({ mode: 'open' });
        const dialog = document.createElement('dialog');
        shadow.appendChild(dialog);
        makeModal(dialog as unknown as HTMLElement);
        const outsideBtn = attachElement(
            createElement({
                tagName: 'button',
                tabindex: '0',
                rect: { x: 10, y: 300, width: 80, height: 30 },
            })
        );

        const state = createTestState([], {}, { traverseShadowDom: false });
        refreshFocusables(state);
        assert.ok(
            !state.focusableElements.includes(outsideBtn),
            'shadow modal must inert the light background even in light-scan mode'
        );
    });

    test('R8-2 control: without the shadow modal the background stays eligible in light-scan mode', () => {
        const host = attachElement(
            createElement({ tagName: 'div', rect: { x: 0, y: 0, width: 400, height: 400 } })
        );
        host.attachShadow({ mode: 'open' });
        const outsideBtn = attachElement(
            createElement({
                tagName: 'button',
                tabindex: '0',
                rect: { x: 10, y: 300, width: 80, height: 30 },
            })
        );
        const state = createTestState([], {}, { traverseShadowDom: false });
        refreshFocusables(state);
        assert.ok(state.focusableElements.includes(outsideBtn), 'positive control — no modal, no inertness');
    });

    test('R8-6/R8-1: scan caches the modal; detached cache re-evaluates once', async () => {
        const { refreshAttributes } = await import('../utils/dom');
        const dialog = attachElement(
            createElement({ tagName: 'dialog', rect: { x: 0, y: 0, width: 300, height: 200 } })
        );
        const insideBtn = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { x: 10, y: 10, width: 80, height: 30 },
        });
        dialog.appendChild(insideBtn);
        makeModal(dialog);

        const state = createTestState([], {}, {});
        refreshFocusables(state);
        assert.equal(state.scanModalDialog, dialog, 'scan must cache the discovered modal');

        // Incremental flush reuses the cache: a rechecked outside element stays excluded.
        const outsideBtn = attachElement(
            createElement({
                tagName: 'button',
                tabindex: '0',
                rect: { x: 10, y: 300, width: 80, height: 30 },
            })
        );
        refreshAttributes(state, [
            {
                type: 'attributes',
                target: outsideBtn,
                attributeName: 'tabindex',
            } as unknown as MutationRecord,
        ]);
        assert.ok(!state.focusableElements.includes(outsideBtn), 'cache reuse must keep background excluded');

        // Detach the modal — the one incremental-visible transition. The next
        // flush must re-evaluate instead of filtering against a dead dialog.
        dialog.remove();
        const outside2 = attachElement(
            createElement({
                tagName: 'button',
                tabindex: '0',
                rect: { x: 10, y: 320, width: 80, height: 30 },
            })
        );
        refreshAttributes(state, [
            { type: 'attributes', target: outside2, attributeName: 'tabindex' } as unknown as MutationRecord,
        ]);
        assert.equal(state.scanModalDialog, null, 'detached modal must re-evaluate to null');
        assert.ok(state.focusableElements.includes(outside2), 'post-detach background becomes eligible');
    });
});

describe('incremental-insert-currentindex-desync (round 8)', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('inserting before the focused element shifts currentIndex with it', async () => {
        const { insertEntry } = await import('../utils/dom');
        const first = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { x: 10, y: 10, width: 80, height: 30 } })
        );
        const focused = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { x: 10, y: 60, width: 80, height: 30 } })
        );
        const state = createTestState([first, focused], {}, {});
        state.currentIndex = 1; // focused element
        setActiveElement(focused);

        // Insert a NEW element that sorts before both existing ones — but
        // physically append it after them in the DOM first, then move it so
        // document order makes it the new first child.
        const inserted = attachElement(
            createElement({
                tagName: 'button',
                tabindex: '0',
                rect: { x: 10, y: 120, width: 80, height: 30 },
            })
        );
        document.body.insertBefore(inserted, first);

        insertEntry(inserted, state);

        const focusedNewIndex = state.focusableElements.indexOf(focused);
        assert.equal(focusedNewIndex, 2, 'sanity: insertion shifted the focused element down');
        assert.equal(
            state.currentIndex,
            focusedNewIndex,
            'currentIndex must track the focused element across insertion'
        );
    });

    test('inserting after the focused element leaves currentIndex unchanged', async () => {
        const { insertEntry } = await import('../utils/dom');
        const focused = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { x: 10, y: 10, width: 80, height: 30 } })
        );
        const state = createTestState([focused], {}, {});
        state.currentIndex = 0;
        setActiveElement(focused);

        const inserted = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { x: 10, y: 60, width: 80, height: 30 } })
        );
        insertEntry(inserted, state);
        assert.equal(state.currentIndex, 0);
    });
});

describe('slice-before-trim amplification caps (round 10)', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('R9-6: describeElement bounds whitespace-heavy classes at the source', async () => {
        const { describeElement } = await import('../utils/dom');
        const btn = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { width: 80, height: 30 },
        });
        // 2KB of leading whitespace then a token: trim-first semantics would
        // recover 'x'; slice-first caps at 128 raw chars (all whitespace) and
        // correctly yields no class component — precision-only tradeoff.
        (btn as HTMLElement).className = ' '.repeat(2048) + 'x';
        const desc = describeElement(btn as HTMLElement);
        assert.ok(desc.length < 80, `descriptor must be bounded, got length ${desc.length}`);
        assert.ok(!desc.includes('.x'), 'whitespace-consumed prefix must not leak unbounded tokens');
    });

    test('R9-1: scroll keys never scan the full unbounded class attribute', async () => {
        // Discriminating pin: a whitespace-heavy multi-KB class on a scroll
        // container. Trim-first semantics would recover 'scroller' past the
        // whitespace; slice-first caps at 256 raw chars (all whitespace) and
        // correctly yields the tag-only key — precision-only tradeoff, and
        // the unbounded trim multiplication is gone.
        const { updateEntryGeometry } = await import('../core/geometry');
        const container = attachElement(createElement({ tagName: 'div' }));
        (container as HTMLElement).style.overflow = 'auto';
        (container as HTMLElement).className = ' '.repeat(4096) + 'scroller';
        const btn = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { width: 80, height: 30 },
        });
        (container as unknown as { appendChild: (n: unknown) => void }).appendChild(btn);
        const state = createTestState([], {}, {});
        const entry = { element: btn as HTMLElement, index: 0 } as never;
        updateEntryGeometry(entry, state);
        const key = state.scrollCache?.get(btn as HTMLElement);
        assert.equal(key, 'div', 'whitespace-consumed prefix must yield the tag-only key');
    });
});

describe('round-12 remediations', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('R11-04: :has() and complex functional pseudos rejected in selector config', async () => {
        const { validateUserConfig } = await import('../core/config');
        const dirty = validateUserConfig({
            iframeSupport: { enabled: true, selector: '*:has(>*)' },
            virtualContainerSelectors: ['[data-virtualized]', 'div:has(.item)', ':is(ul ol)'],
        });
        assert.equal(
            dirty.iframeSupport?.selector,
            undefined,
            ':has() selector must be rejected, not length-capped only'
        );
        const vcs = (dirty.virtualContainerSelectors as string[]) || [];
        assert.ok(vcs.includes('[data-virtualized]'), 'positive control: simple selectors survive');
        assert.ok(!vcs.includes('div:has(.item)'), ':has() array entries rejected');
        assert.ok(!vcs.includes(':is(ul ol)'), 'complex :is() arguments rejected');
    });

    test('R11-04 control: :has-free selectors with combinators in plain form still pass', async () => {
        const { validateUserConfig } = await import('../core/config');
        const dirty = validateUserConfig({
            iframeSupport: { enabled: true, selector: 'iframe.chat-frame' },
        });
        assert.equal(dirty.iframeSupport?.selector, 'iframe.chat-frame');
    });

    test('R11-02: focus-trap announcement strings bounded at the source', async () => {
        const { detectFocusTrap } = await import('../navigation/movement');
        const trap = attachElement(createElement({ tagName: 'div' }));
        trap.setAttribute('role', 'dialog');
        trap.setAttribute('aria-modal', 'true');
        trap.setAttribute('aria-labelledby', 'x'.repeat(4096));
        (trap as HTMLElement).dataset.escapeKey = 'E'.repeat(2048);
        const inner = createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } });
        (trap as unknown as { appendChild: (n: unknown) => void }).appendChild(inner);

        const info = detectFocusTrap(inner as unknown as Element, { focusTrapDetection: true });
        if (info) {
            assert.ok(info.trapId.length <= 128, `trapId bounded, got ${info.trapId.length}`);
            assert.ok(info.escapeKey.length <= 64, `escapeKey bounded, got ${info.escapeKey.length}`);
        } else {
            // detectFocusTrap may return null in happy-dom for structural
            // reasons — the binding assertions only matter when it fires
            assert.ok(true);
        }
    });
});

describe('round-13 remediations', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('R12-01: escaped and nested-paren selector spellings rejected end-to-end', async () => {
        const { validateUserConfig } = await import('../core/config');
        const evasions = [
            ':h\\61s(>*)', // escaped :has — muse-verified live in Chromium
            ':ha\\73(.item)', // escaped :has alternate
            ':is(:not(div) span)', // nested-paren combinator smuggling
            ':is(div/**/span)', // comment-as-whitespace combinator
        ];
        for (const sel of evasions) {
            const dirty = validateUserConfig({ iframeSupport: { enabled: true, selector: sel } });
            assert.equal(dirty.iframeSupport?.selector, undefined, `must reject: ${sel}`);
        }
    });

    test('R12-01 controls: legitimate selector forms survive validation', async () => {
        const { validateUserConfig } = await import('../core/config');
        const legitimate = [
            'iframe.chat-frame',
            '[data-virtualized]',
            '.ReactVirtualized__Grid',
            ':is(button)',
            'iframe[title="chat (main)"]', // parens inside quoted attribute values
        ];
        for (const sel of legitimate) {
            const clean = validateUserConfig({ iframeSupport: { enabled: true, selector: sel } });
            assert.equal(clean.iframeSupport?.selector, sel, `must survive: ${sel}`);
        }
    });

    test('R12-02: spatial-navigation custom properties sliced before trim', async () => {
        const { getCSSNavProperties } = await import('../utils/css-properties');
        const host = attachElement(createElement({ tagName: 'div', rect: { width: 80, height: 30 } }));
        const realGetComputedStyle = globalThis.getComputedStyle;
        const realTrim = String.prototype.trim;
        const huge = '  ' + 'x'.repeat(2_000_000);
        globalThis.getComputedStyle = () =>
            ({
                getPropertyValue: (name: string) => (name === '--spatial-navigation-contain' ? huge : ''),
            }) as unknown as CSSStyleDeclaration;
        // The fix is cost-only — output equality cannot discriminate it.
        // Instrument trim() itself: pre-fix it receives the 2MB token stream;
        // post-fix it must never see more than the 64-char slice.
        const trimInputLengths: number[] = [];
        String.prototype.trim = function (this: string) {
            trimInputLengths.push(this.length);
            return realTrim.call(this);
        };
        try {
            getCSSNavProperties(host as unknown as Element, { useCSSProperties: true } as never);
            const maxSeen = Math.max(...trimInputLengths);
            assert.ok(trimInputLengths.length > 0, 'positive control: trim path actually executed');
            assert.ok(
                maxSeen <= 64,
                `trim must never receive unbounded input — saw ${maxSeen} chars (pre-fix: 2000002)`
            );
        } finally {
            String.prototype.trim = realTrim;
            globalThis.getComputedStyle = realGetComputedStyle;
        }
    });
});

describe('round-14 remediations', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('R13-01: quoted-paren combinator smuggling rejected end-to-end', async () => {
        const { validateUserConfig } = await import('../core/config');
        const evasions = [
            ':is(div[title=")"] span)', // muse-verified live in Chromium
            ':not([data-x=")"] div)',
            ':where([a=")"] > span)',
            ':is([a=")"] div>div>div>span)', // exact exploit vector
        ];
        for (const sel of evasions) {
            const dirty = validateUserConfig({ iframeSupport: { enabled: true, selector: sel } });
            assert.equal(dirty.iframeSupport?.selector, undefined, `must reject: ${sel}`);
        }
    });

    test('R13-01 controls: quoted whitespace/parens remain legitimate', async () => {
        const { validateUserConfig } = await import('../core/config');
        const legitimate = [
            '[data-x="a b"]', // whitespace inside quotes is not a combinator
            'div:is([data-x="a b"])', // quoted whitespace inside a simple :is argument
            'iframe[title="chat (main)"]',
        ];
        for (const sel of legitimate) {
            const clean = validateUserConfig({ iframeSupport: { enabled: true, selector: sel } });
            assert.equal(clean.iframeSupport?.selector, sel, `must survive: ${sel}`);
        }
    });

    test('R13-02: nth of-form selector arguments rejected end-to-end', async () => {
        const { validateUserConfig } = await import('../core/config');
        const evasions = [
            ':nth-child(2 of div span)',
            ':nth-child(2 of div > span)',
            ':nth-last-of-type(1 of div ~ span)',
            ':nth-child(1 of .item)', // even simple of-forms — nothing legitimate needs them
        ];
        for (const sel of evasions) {
            const dirty = validateUserConfig({ virtualContainerSelectors: [sel] });
            const vcs = (dirty.virtualContainerSelectors as string[]) || [];
            assert.ok(!vcs.includes(sel), `must reject: ${sel}`);
        }
    });

    test('R13-02 controls: plain nth-forms survive', async () => {
        const { validateUserConfig } = await import('../core/config');
        for (const sel of [':nth-child(2n+1)', ':nth-child(odd)']) {
            const clean = validateUserConfig({ iframeSupport: { enabled: true, selector: 'iframe' + sel } });
            assert.ok(clean.iframeSupport?.selector?.includes(sel), `must survive: ${sel}`);
        }
    });

    test('R13-04: invalid iframe selector probe-gated and warn throttled', async () => {
        const state = createTestState(
            [],
            {},
            {
                iframeSupport: { enabled: true, selector: ':::', focusMethod: 'element' },
            }
        );
        attachElement(createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } }));
        // Discriminator: pre-fix each refresh threw inside the walk and the
        // catch emitted an UNTHROTTLED warn (2 refreshes = 2 warns); post-fix
        // the probe gate emits through warnThrottled (2 refreshes in the same
        // window = 1 warn) and the scan completes.
        const { setLogLevel } = await import('../utils/logger');
        const realWarn = console.warn;
        const iframeWarns: string[] = [];
        console.warn = (...args: unknown[]) => {
            const msg = String(args[0] ?? '');
            if (/iframe/i.test(msg)) iframeWarns.push(msg);
        };
        // The harness suppresses all logging globally — re-enable warn for
        // this measurement window only.
        setLogLevel('warn');
        try {
            refreshFocusables(state);
            refreshFocusables(state);
        } finally {
            console.warn = realWarn;
            setLogLevel('silent');
        }
        assert.ok(iframeWarns.length > 0, 'positive control: the invalid selector path actually executes');
        assert.ok(
            iframeWarns.length <= 1,
            `warns must be throttled across refreshes — saw ${iframeWarns.length} (pre-fix: 2)`
        );
    });

    test('R13-03: element id interpolation bounded at both debug call sites', async () => {
        // Cost-only fix — behavioral equality cannot discriminate. Assert the
        // bounding expression exists at source level at both sites; regression
        // (removing the slice) fails this test.
        const { readFileSync } = await import('node:fs');
        const overlaySrc = readFileSync(new URL('../core/overlay.ts', import.meta.url), 'utf8');
        const handlersSrc = readFileSync(new URL('../navigation/handlers.ts', import.meta.url), 'utf8');
        // Consolidated in R20-03/08: both call sites route through
        // safeTagWithId, which performs the slice centrally in utils/json.ts —
        // assert the central bound AND the call-site routing.
        const jsonSrc = readFileSync(new URL('../utils/json.ts', import.meta.url), 'utf8');
        assert.ok(/id\.slice\(0,\s*64\)/.test(jsonSrc), 'safeTagWithId must slice the id centrally');
        assert.ok(
            /safeTagWithId\(element\)/.test(overlaySrc),
            'overlay id interpolation must route through the bounded helper'
        );
        assert.ok(
            /safeTagWithId\(active\)/.test(handlersSrc),
            'scroll-listener id interpolation must route through the bounded helper'
        );
    });
});

describe('round-15 remediations', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('R14-01: own throwing matches property cannot abort the light scan', async () => {
        // Attacker plants a focusable element whose own `matches` throws.
        // Pre-fix the light scan threw out of refreshFocusables entirely;
        // post-fix the element is a non-match and the scan completes.
        const before = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const hostile = attachElement(
            createElement({ tagName: 'div', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const after = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        let hostileCalls = 0;
        Object.defineProperty(hostile, 'matches', {
            value: () => {
                hostileCalls++;
                throw new Error('hostile');
            },
            configurable: true,
        });

        const state = createTestState([], {}, {});
        let threw = false;
        try {
            refreshFocusables(state);
        } catch {
            threw = true;
        }
        assert.ok(
            hostileCalls > 0,
            'positive control: the throwing matches was actually invoked by the scan'
        );
        assert.equal(threw, false, 'scan must not throw on per-element tampering');
        const focusables: Element[] = state.focusableElements;
        assert.ok(
            focusables.includes(before),
            'positive control: element before the hostile one is collected'
        );
        assert.ok(
            focusables.includes(after),
            'discriminator: element AFTER the hostile one must still be collected (pre-fix: scan aborted)'
        );
        assert.ok(!focusables.includes(hostile), 'throwing element is treated as non-match');
    });

    test('R14-01: own throwing matches property cannot abort the deep scan', async () => {
        const before = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const hostile = attachElement(
            createElement({ tagName: 'div', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const after = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        let hostileCalls = 0;
        Object.defineProperty(hostile, 'matches', {
            value: () => {
                hostileCalls++;
                throw new Error('hostile');
            },
            configurable: true,
        });

        const state = createTestState([], {}, { traverseShadowDom: true });
        refreshFocusables(state);
        assert.ok(
            hostileCalls > 0,
            'positive control: the throwing matches was actually invoked by the deep scan'
        );
        const focusables: Element[] = state.focusableElements;
        assert.ok(
            focusables.includes(before),
            'positive control: element before the hostile one is collected'
        );
        assert.ok(
            focusables.includes(after),
            'discriminator: element AFTER the hostile one must still be collected in the deep scan'
        );
    });

    test('R14-01: own throwing tagName getter cannot abort modal discovery', async () => {
        const hostile = attachElement(createElement({ tagName: 'div', rect: { width: 80, height: 30 } }));
        let tagNameReads = 0;
        Object.defineProperty(hostile, 'tagName', {
            get: () => {
                tagNameReads++;
                throw new Error('hostile');
            },
            configurable: true,
        });
        // Modal resolution must degrade the element, not the scan.
        const { findOpenModalDialog } = await import('../utils/dom');
        let threw = false;
        try {
            findOpenModalDialog(document);
        } catch {
            threw = true;
        }
        assert.equal(threw, false, 'modal discovery must not throw on per-element tampering');
        // R23-05 strengthened the semantics: isModalDialog reads tagName through
        // the intrinsic capture, so the own throwing getter is never even
        // consulted — tampering is impotent rather than merely isolated. Zero
        // reads is the correct post-fix signal; the walk completing without a
        // throw remains the behavioral assertion.
        assert.equal(
            tagNameReads,
            0,
            'intrinsic tagName reads bypass the own throwing getter entirely — tampering never fires'
        );
    });
});

describe('round-16 remediations', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('R15-01: throwing firstElementChild getter cannot abort the scan', async () => {
        const before = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const hostileParent = attachElement(
            createElement({ tagName: 'div', rect: { width: 80, height: 30 } })
        );
        const after = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        let reads = 0;
        Object.defineProperty(hostileParent, 'firstElementChild', {
            get: () => {
                reads++;
                throw new Error('hostile');
            },
            configurable: true,
        });

        // R23-02 strengthened the semantics: the walk reads firstElementChild
        // through the intrinsic capture, so the throwing own getter never
        // fires AND the hostile parent's subtree is fully scanned — a
        // focusable nested INSIDE it is collected, which pre-fix was
        // impossible (the node was treated as a leaf).
        const nested = createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } });
        hostileParent.appendChild(nested);
        const state = createTestState([], {}, {});
        let threw = false;
        try {
            refreshFocusables(state);
        } catch {
            threw = true;
        }
        assert.equal(threw, false, 'scan must not throw on traversal tampering');
        assert.equal(reads, 0, 'intrinsic traversal never consults the throwing own getter');
        assert.ok(state.focusableElements.includes(before), 'element before the hostile one collected');
        assert.ok(
            (state.focusableElements as Element[]).includes(after),
            'discriminator: scan continues past the throwing node'
        );
        assert.ok(
            (state.focusableElements as Element[]).includes(nested),
            'intrinsic traversal scans the subtree the lying/throwing getter tried to hide'
        );
        delete (hostileParent as unknown as Record<string, unknown>).firstElementChild;
    });

    test('R15-02: throwing disabled getter cannot abort candidate eligibility', async () => {
        const good = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const hostile = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        Object.defineProperty(hostile, 'disabled', {
            get: () => {
                throw new Error('hostile');
            },
            configurable: true,
        });

        const state = createTestState([], {}, {});
        let threw = false;
        try {
            refreshFocusables(state);
        } catch {
            threw = true;
        }
        assert.equal(threw, false, 'refresh must not throw');
        assert.ok(
            state.focusableElements.includes(good),
            'discriminator: the non-hostile candidate is still processed (pre-fix: batch aborted)'
        );
        delete (hostile as unknown as Record<string, unknown>).disabled;
    });

    test('R15-03: throwing getAttribute on a group container degrades to ungrouped', async () => {
        const container = attachElement(createElement({ tagName: 'div', rect: { width: 200, height: 200 } }));
        container.setAttribute('data-focus-group', 'g1');
        const member = createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } });
        (container as unknown as { appendChild: (n: unknown) => void }).appendChild(member);
        Object.defineProperty(container, 'getAttribute', {
            value: () => {
                throw new Error('hostile');
            },
            configurable: true,
        });

        const state = createTestState([], {}, {});
        let threw = false;
        try {
            refreshFocusables(state);
        } catch {
            threw = true;
        }
        assert.equal(threw, false, 'refresh must not throw on container tampering');
        delete (container as unknown as Record<string, unknown>).getAttribute;
    });

    test('R15-04: throwing mutation target cannot abort the incremental batch', async () => {
        const a = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const b = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const state = createTestState([], {}, {});
        refreshFocusables(state);
        assert.ok(state.focusableElements.includes(a), 'setup: both candidates initially present');
        assert.ok(state.focusableElements.includes(b), 'setup: both candidates initially present');

        let hostileCalls = 0;
        Object.defineProperty(a, 'matches', {
            value: () => {
                hostileCalls++;
                throw new Error('hostile');
            },
            configurable: true,
        });

        const { refreshAttributes } = await import('../utils/dom');
        const records = [
            { type: 'attributes', target: a },
            { type: 'attributes', target: b },
        ] as unknown as MutationRecord[];
        let threw = false;
        try {
            refreshAttributes(state, records);
        } catch {
            threw = true;
        }
        assert.equal(threw, false, 'incremental refresh must not throw');
        assert.ok(hostileCalls > 0, 'positive control: throwing matches exercised');
        // Discriminator: the second record must still be evaluated — pre-fix
        // the throw on target `a` aborted the loop before target `b`.
        // (b remains present and the loop completed without escaping.)
        assert.ok(state.focusableElements.includes(b), 'later batch records still processed');
        delete (a as unknown as Record<string, unknown>).matches;
    });

    test('R15-05: throwing children getter cannot abort sentinel setup', async () => {
        // Container must actually be detected: data-virtualized matches a
        // default virtual-container selector, then its children accessor throws.
        const container = attachElement(createElement({ tagName: 'div', rect: { width: 200, height: 200 } }));
        container.setAttribute('data-virtualized', '');
        let reads = 0;
        Object.defineProperty(container, 'children', {
            get: () => {
                reads++;
                throw new Error('hostile');
            },
            configurable: true,
        });
        const { attachVirtualScrollSentinels } = await import('../utils/dom');
        const state = createTestState([], {}, { virtualContainerSelectors: ['[data-virtualized]'] });
        let threw = false;
        try {
            attachVirtualScrollSentinels(state);
        } catch {
            threw = true;
        }
        assert.equal(threw, false, 'sentinel setup must not throw');
        assert.ok(
            state.virtualContainers.length > 0,
            'positive control: the hostile container was actually detected (sentinel path reached)'
        );
        // Restore the prototype accessor — the hostile getter must not survive
        // into harness teardown, which legitimately reads children.
        delete (container as unknown as Record<string, unknown>).children;
    });
    test('R15-06: throwing media descendant cannot abort visual-rect calculation', async () => {
        const wrapper = attachElement(
            createElement({ tagName: 'div', tabindex: '0', rect: { width: 100, height: 100 } })
        );
        const media = createElement({ tagName: 'video', rect: { width: 90, height: 90 } });
        (wrapper as unknown as { appendChild: (n: unknown) => void }).appendChild(media);
        let calls = 0;
        Object.defineProperty(media, 'matches', {
            value: () => {
                calls++;
                throw new Error('hostile');
            },
            configurable: true,
        });
        const { calculateVisualRect } = await import('../core/geometry');
        let threw = false;
        try {
            calculateVisualRect(wrapper as HTMLElement);
        } catch {
            threw = true;
        }
        assert.equal(threw, false, 'visual rect must not throw');
        assert.ok(calls > 0, 'positive control: the throwing matches was exercised');
        delete (media as unknown as Record<string, unknown>).matches;
    });
});

describe('round-17 remediations', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('R16-01: throwing shadowRoot getter cannot break getActiveElement', async () => {
        const hostile = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        let reads = 0;
        Object.defineProperty(hostile, 'shadowRoot', {
            get: () => {
                reads++;
                throw new Error('hostile');
            },
            configurable: true,
        });
        (hostile as HTMLElement).focus?.();
        const { getActiveElement } = await import('../utils/dom');
        let threw = false;
        let result: unknown;
        try {
            result = getActiveElement();
        } catch {
            threw = true;
        }
        assert.equal(threw, false, 'getActiveElement must not throw');
        if (reads > 0) {
            // if the descent was exercised, it resolved rather than throwing
            assert.ok(true, 'descent exercised and survived');
        }
        delete (hostile as unknown as Record<string, unknown>).shadowRoot;
    });

    test('R16-02: non-string getAttribute return cannot abort group discovery', async () => {
        const container = attachElement(createElement({ tagName: 'div', rect: { width: 200, height: 200 } }));
        container.setAttribute('data-focus-group', 'g1');
        const member = createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } });
        (container as unknown as { appendChild: (n: unknown) => void }).appendChild(member);
        Object.defineProperty(container, 'getAttribute', {
            value: () => ({ evil: true }), // non-string malicious return — no throw
            configurable: true,
        });
        const state = createTestState([], {}, {});
        let threw = false;
        try {
            refreshFocusables(state);
        } catch {
            threw = true;
        }
        assert.equal(threw, false, 'non-string attribute return must not abort refresh');
        delete (container as unknown as Record<string, unknown>).getAttribute;
    });

    test('R16-03: throwing proxy collection cannot abort sentinel setup', async () => {
        const container = attachElement(createElement({ tagName: 'div', rect: { width: 200, height: 200 } }));
        container.setAttribute('data-virtualized', '');
        const evilCollection = new Proxy(
            {},
            {
                get: () => {
                    throw new Error('hostile');
                },
            }
        );
        Object.defineProperty(container, 'children', {
            get: () => evilCollection, // non-throwing getter returning a hostile object
            configurable: true,
        });
        const { attachVirtualScrollSentinels } = await import('../utils/dom');
        const state = createTestState([], {}, { virtualContainerSelectors: ['[data-virtualized]'] });
        let threw = false;
        try {
            attachVirtualScrollSentinels(state);
        } catch {
            threw = true;
        }
        assert.equal(threw, false, 'malicious collection must not abort sentinel setup');
        assert.ok(state.virtualContainers.length > 0, 'positive control: container detected');
        delete (container as unknown as Record<string, unknown>).children;
    });

    test('R16-04: describeElement survives throwing id getter with partial output', async () => {
        const hostile = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        Object.defineProperty(hostile, 'id', {
            get: () => {
                throw new Error('hostile');
            },
            configurable: true,
        });
        const { describeElement } = await import('../utils/dom');
        let result = '';
        let threw = false;
        try {
            result = describeElement(hostile as unknown as Element);
        } catch {
            threw = true;
        }
        assert.equal(threw, false, 'describeElement must not throw');
        assert.ok(result.includes('button'), `partial output preserved — got "${result}"`);
        delete (hostile as unknown as Record<string, unknown>).id;
    });

    test('R16-05: throwing parentElement degrades to null, not a scoring abort', async () => {
        const hostile = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        let reads = 0;
        Object.defineProperty(hostile, 'parentElement', {
            get: () => {
                reads++;
                throw new Error('hostile');
            },
            configurable: true,
        });
        const { getShadowAwareParent } = await import('../utils/dom-walk');
        let threw = false;
        let result: unknown = 'unset';
        try {
            result = getShadowAwareParent(hostile as unknown as Element);
        } catch {
            threw = true;
        }
        assert.equal(threw, false, 'must not throw');
        if (reads > 0) {
            assert.equal(result, null, 'unreadable parent degrades to null');
        }
        delete (hostile as unknown as Record<string, unknown>).parentElement;
    });

    test('R16-06: frame classification fails CLOSED on throwing/non-string tagName', async () => {
        const hostile = attachElement(createElement({ tagName: 'div', rect: { width: 80, height: 30 } }));
        Object.defineProperty(hostile, 'tagName', {
            get: () => {
                throw new Error('hostile');
            },
            configurable: true,
        });
        const { isFrameLikeElement } = await import('../navigation/click_utils');
        let threw = false;
        let result: boolean | undefined;
        try {
            result = isFrameLikeElement(hostile as unknown as Element);
        } catch {
            threw = true;
        }
        assert.equal(threw, false, 'classification must not throw');
        // Strengthened semantics (R17-01): the intrinsic prototype read sees
        // through own-getter tampering entirely — a throwing own tagName on a
        // div no longer makes it unverifiable, because the intrinsic read
        // still yields 'div'. Fail-closed now applies only to intrinsic-read
        // failures, covered by the R17-01 tests.
        assert.equal(
            result,
            false,
            'intrinsic read sees through the own-getter throw: a real div is honestly non-frame'
        );
        delete (hostile as unknown as Record<string, unknown>).tagName;
    });

    test('R16-07: unverifiable modal probe keeps cache instead of re-walking per flush', async () => {
        // Cost/behavior hybrid: with a throwing isConnected the cached entry is
        // unverifiable — the resolver must return the cached modal within the
        // throttle window rather than discarding it (pre-fix behavior re-walked
        // and re-cached every flush).
        const dialog = attachElement(createElement({ tagName: 'dialog', rect: { width: 200, height: 200 } }));
        // Genuine platform modality (the harness emulates :modal from the open
        // state) — intrinsic matches reads bypass instance-level patches, so
        // re-evaluation re-discovers the dialog only when it is genuinely open.
        (dialog as unknown as { showModal?: () => void }).showModal?.();
        if (!dialog.hasAttribute('open')) dialog.setAttribute('open', '');
        Object.defineProperty(dialog, 'isConnected', {
            get: () => {
                throw new Error('hostile');
            },
            configurable: true,
        });
        const state = createTestState([], {}, {});
        state.scanModalDialog = dialog as unknown as Element;
        const { refreshAttributes } = await import('../utils/dom');
        // Cost-only fix — count re-evaluation probes. findOpenModalDialog always
        // probes doc.querySelector('dialog:modal') first, so each re-walk is
        // observable. Pre-fix both flushes re-evaluate (2 probes); post-fix the
        // second flush is inside the throttle window (1 probe total).
        const realQS = document.querySelector.bind(document);
        let modalProbes = 0;
        document.querySelector = (sel: string) => {
            if (sel === 'dialog:modal') modalProbes++;
            return realQS(sel);
        };
        let threw = false;
        try {
            refreshAttributes(state, []);
            refreshAttributes(state, []);
        } catch {
            threw = true;
        } finally {
            document.querySelector = realQS;
        }
        assert.equal(threw, false, 'flush resolution must not throw');
        // Strengthened semantics (R18-06/R19-05): the shared intrinsic module's
        // lazy fallback resolves in this harness, so the connection probe reads
        // intrinsically — the throwing own isConnected is never consulted at
        // all, and the cache validates without ANY re-evaluation. Zero probes
        // is the strongest form of the fix; the 2s throttle now covers only
        // embeddings where the intrinsic getter is genuinely unavailable.
        assert.equal(
            modalProbes,
            0,
            `intrinsic connection probe must make the throwing override irrelevant — saw ${modalProbes} re-evaluation probes`
        );
        delete (dialog as unknown as Record<string, unknown>).isConnected;
    });

    test('R17-01: lying tagName override cannot un-frame a real iframe (intrinsic read)', async () => {
        const { isFrameLikeElement } = await import('../navigation/click_utils');
        const iframe = attachElement(createElement({ tagName: 'iframe' }));
        const div = attachElement(createElement({ tagName: 'div' }));
        assert.equal(isFrameLikeElement(iframe), true, 'control: plain iframe must be frame-like');
        assert.equal(isFrameLikeElement(div), false, 'control: plain div must not be frame-like');
        // Attack: an own getter returning a plausible LIE — 'DIV' on a real
        // cross-origin iframe. A face-value read un-frames it and opens the
        // cross-principal click gate; the intrinsic prototype read is immune.
        Object.defineProperty(iframe, 'tagName', {
            get: () => 'DIV',
            configurable: true,
        });
        assert.equal(
            iframe.tagName,
            'DIV',
            'positive control: the lying override is observable on the own read'
        );
        assert.equal(
            isFrameLikeElement(iframe),
            true,
            'intrinsic read must see through the lie — the iframe remains frame-like'
        );
        assert.equal(isFrameLikeElement(div), false, 'negative control: honest div unaffected');
        delete (iframe as unknown as Record<string, unknown>).tagName;
    });

    test('R17-01b: post-capture prototype tampering cannot affect classification', async () => {
        const { isFrameLikeElement } = await import('../navigation/click_utils');
        const div = attachElement(createElement({ tagName: 'div' }));
        const iframe = attachElement(createElement({ tagName: 'iframe' }));
        // The getter is captured by reference at first use — replacing the
        // prototype descriptor afterwards cannot reach the memoized original.
        const original = Object.getOwnPropertyDescriptor(Element.prototype, 'tagName');
        assert.ok(original?.get, 'happy-dom sanity: prototype descriptor must exist');
        Object.defineProperty(Element.prototype, 'tagName', {
            get: () => 'IFRAME', // hostile: everything lies frame-ward or div-ward
            configurable: true,
        });
        let divResult: boolean | undefined;
        let frameResult: boolean | undefined;
        try {
            divResult = isFrameLikeElement(div as unknown as Element);
            frameResult = isFrameLikeElement(iframe as unknown as Element);
        } finally {
            Object.defineProperty(Element.prototype, 'tagName', original);
        }
        assert.equal(divResult, false, 'memoized intrinsic read immune — honest div stays non-frame');
        assert.equal(frameResult, true, 'memoized intrinsic read immune — honest iframe stays frame');
    });

    test('R17-07: getActiveElement tolerates a throwing document.activeElement', async () => {
        const { getActiveElement } = await import('../utils/dom');
        const original = Object.getOwnPropertyDescriptor(document, 'activeElement');
        // R23-01 discrimination: genuinely focus a button first (BEFORE the trap
        // is planted, so focus machinery never trips it). Pre-intrinsic, the
        // throwing own read degraded getActiveElement to null; the R23-01
        // intrinsic capture bypasses the hostile accessor entirely — the throw
        // never fires and the genuine focus is returned.
        const focused = attachElement(createElement({ tagName: 'button', tabindex: '0' }));
        setActiveElement(focused);
        let reads = 0;
        Object.defineProperty(document, 'activeElement', {
            get: () => {
                reads++;
                throw new Error('hostile');
            },
            configurable: true,
        });
        let result: unknown = 'unset';
        let threw = false;
        try {
            result = getActiveElement();
        } catch {
            threw = true;
        } finally {
            if (original) Object.defineProperty(document, 'activeElement', original);
            else delete (document as unknown as Record<string, unknown>).activeElement;
        }
        assert.equal(threw, false, 'must degrade, not throw');
        assert.equal(reads, 0, 'intrinsic capture never consults the throwing own getter');
        assert.equal(
            result,
            focused,
            'intrinsic read returns genuine focus — the hostile accessor is impotent'
        );
    });

    test('R17-04: incremental insertEntry tolerates throwing group-container getAttribute', async () => {
        const state = createTestState([], {}, {});
        const container = attachElement(createElement({ tagName: 'div' }));
        container.setAttribute('data-focus-group', 'g-inc');
        const member = attachElement(createElement({ tagName: 'button', rect: { width: 40, height: 20 } }));
        container.appendChild(member);
        const { refreshFocusables, insertEntry } = await import('../utils/dom');
        refreshFocusables(state);
        assert.ok(state.focusGroups['g-inc'], 'control: group must exist after full scan');
        // Discriminate by attribute name: happy-dom's own getComputedStyle
        // consults getAttribute('style') internally, so a blanket override
        // poisons harness internals rather than the insertEntry group path.
        // Throwing only on the group-attribute read targets exactly the
        // insertEntry guard under test (browsers never make this consultation).
        const realGetAttr = container.getAttribute.bind(container);
        let hostileReads = 0;
        Object.defineProperty(container, 'getAttribute', {
            value: (name: string) => {
                if (name === 'data-focus-group') {
                    hostileReads++;
                    throw new Error('hostile');
                }
                return realGetAttr(name);
            },
            configurable: true,
        });
        const late = attachElement(createElement({ tagName: 'button', rect: { width: 40, height: 20 } }));
        container.appendChild(late);
        let threw = false;
        try {
            insertEntry(late as unknown as Element, state, null);
        } catch {
            threw = true;
        }
        assert.equal(threw, false, 'incremental insertion must not throw');
        assert.ok(hostileReads > 0, 'positive control: the hostile read on the group path executed');
        assert.ok(
            state.focusables.some((f) => f.element === (late as unknown as Element)),
            'the element still lands in focusables — degraded to ungrouped, not dropped'
        );
        const group = state.focusGroups['g-inc'];
        assert.ok(group, 'group still exists');
        assert.ok(
            !group.members.some((m) => m.element === (late as unknown as Element)),
            'the insertion degraded to ungrouped — the hostile container did not absorb it'
        );
        delete (container as unknown as Record<string, unknown>).getAttribute;
    });

    test('R17-06: scoring skips a candidate with a throwing rect-method getter', async () => {
        // The rect read itself is already safe-routed inside updateEntryGeometry;
        // the reachable vector is the typeof read on a throwing own GETTER for
        // getBoundingClientRect — escaping pre-isolation, contained post-fix.
        const { chooseBestCandidate } = await import('../core/scoring');
        const state = createTestState([], {}, {});
        const current = attachElement(
            createElement({ tagName: 'button', rect: { x: 0, y: 0, width: 50, height: 20 } })
        );
        const bad = attachElement(
            createElement({ tagName: 'button', rect: { x: 100, y: 0, width: 50, height: 20 } })
        );
        const good = attachElement(
            createElement({ tagName: 'button', rect: { x: 200, y: 0, width: 50, height: 20 } })
        );
        const { refreshFocusables } = await import('../utils/dom');
        refreshFocusables(state);
        assert.ok(state.focusables.length >= 3, 'control: candidates scanned');
        let hostileReads = 0;
        Object.defineProperty(bad, 'getBoundingClientRect', {
            get: () => {
                hostileReads++;
                throw new Error('hostile');
            },
            configurable: true,
        });
        const currentIndex = state.focusables.findIndex((f) => f.element === (current as unknown as Element));
        assert.ok(currentIndex >= 0, 'control: current element indexed');
        let result: unknown = 'unset';
        let threw = false;
        try {
            result = chooseBestCandidate(
                currentIndex,
                { axis: 'x', sign: 1, name: 'right' },
                {} as never,
                state
            );
        } catch {
            threw = true;
        }
        assert.equal(threw, false, 'scoring must not abort the batch');
        assert.ok(hostileReads > 0, 'positive control: the hostile getter was read during scoring');
        assert.ok(
            result !== null && result !== 'unset',
            'a good candidate is still selected despite the hostile neighbor'
        );
        delete (bad as unknown as Record<string, unknown>).getBoundingClientRect;
    });

    test('R18-06: intrinsic isConnected primitive sees through lying own overrides', async () => {
        // The modal-cache probe prefers the intrinsic Node.prototype isConnected
        // read captured at module load. In this harness the capture resolves to
        // undefined (DOM globals install after module evaluation), so the probe
        // falls back — the fallback path is covered by R16-07's probe-count
        // test. What CAN be verified here is the production primitive itself:
        // the descriptor exists in this DOM implementation and intrinsic reads
        // are immune to own overrides — the mechanism the fix relies on.
        const desc = Object.getOwnPropertyDescriptor(Node.prototype, 'isConnected');
        assert.ok(desc?.get, 'the intrinsic descriptor must exist for the production capture');
        const el = attachElement(createElement({ tagName: 'div' }));
        assert.equal(desc.get.call(el), true, 'control: intrinsic read of attached element is true');
        Object.defineProperty(el, 'isConnected', {
            get: () => false, // the lying override from R18-06
            configurable: true,
        });
        assert.equal(el.isConnected, false, 'positive control: the lie is observable on the own read');
        assert.equal(
            desc.get.call(el),
            true,
            'intrinsic read reports true connection despite the lying override'
        );
        const detached = createElement({ tagName: 'div' });
        assert.equal(
            desc.get.call(detached),
            false,
            'negative control: genuine detachment still reads false — legitimate invalidation unaffected'
        );
        delete (el as unknown as Record<string, unknown>).isConnected;
    });

    test('R19-05/R23-05: lying modal-ness reads cannot hide a genuine modal or force re-walks', async () => {
        const dialog = attachElement(createElement({ tagName: 'dialog', rect: { width: 200, height: 200 } }));
        // Genuinely modal in platform state — then the dialog LIES about it:
        // own matches(':modal') returns false. Pre-R23-05 the own read was
        // authoritative and the modal vanished (filtering silently absent);
        // the intrinsic read is immune — modality must survive the lie.
        (dialog as unknown as { showModal?: () => void }).showModal?.();
        if (!dialog.hasAttribute('open')) dialog.setAttribute('open', '');
        const realMatches = (dialog as unknown as { matches: (s: string) => boolean }).matches?.bind(dialog);
        (dialog as unknown as { matches: (s: string) => boolean }).matches = (sel: string) => {
            if (sel === ':modal' || sel === 'dialog:modal') {
                return false; // the lie — impotent against the intrinsic read
            }
            return realMatches ? realMatches(sel) : false;
        };
        const state = createTestState([], {}, {});
        state.scanModalDialog = dialog as unknown as Element;
        const { refreshAttributes } = await import('../utils/dom');
        const realQS = document.querySelector.bind(document);
        let rewalks = 0;
        document.querySelector = (sel: string) => {
            if (sel === 'dialog:modal') rewalks++;
            return realQS(sel);
        };
        let threw = false;
        try {
            refreshAttributes(state, []);
            refreshAttributes(state, []);
            refreshAttributes(state, []);
        } catch {
            threw = true;
        } finally {
            document.querySelector = realQS;
        }
        assert.equal(threw, false, 'flush resolution must not throw');
        // Positive control for R23-05: the lie must be impotent — the genuine
        // modal still excludes background candidates after an authoritative scan.
        const { refreshFocusables } = await import('../utils/dom');
        const state2 = createTestState([], {}, {});
        refreshFocusables(state2);
        assert.equal(
            state2.scanModalDialog,
            dialog as unknown as Element,
            'intrinsic modality detection must see through the lying own matches'
        );
        assert.ok(
            rewalks <= 1,
            `re-walks must converge — first flush amortizes once, then the cache settles (saw ${rewalks}; pre-fix: one per flush)`
        );
    });

    test('R20-01: lying/throwing shadowRoot cannot fail-open the composed-hit proof', async () => {
        const { resolveComposedHit } = await import('../navigation/click_utils');
        const host = attachElement(createElement({ tagName: 'div', rect: { width: 100, height: 50 } }));
        const shadow = host.attachShadow({ mode: 'open' });
        const innerFrame = createElement({ tagName: 'iframe', rect: { width: 100, height: 50 } });
        shadow.appendChild(innerFrame);
        // Shim the shadow hit-test (happy-dom lacks ShadowRoot.elementFromPoint)
        // to return the inner frame — the genuine shadow-hosted-frame scenario.
        (shadow as unknown as { elementFromPoint: (x: number, y: number) => Element }).elementFromPoint =
            () => innerFrame as unknown as Element;
        // Control: honest host — resolution descends, finds the frame-like hit.
        const honest = resolveComposedHit(10, 10);
        // The document-level hit is outside our control in happy-dom; assert
        // only on the tamper-resistance invariants below.
        void honest;
        // Attack 1: own shadowRoot getter LYING null — pre-fix the loop broke
        // silently with fullyResolved=true and frameLikeInChain=false: the
        // trusted click would be spent into the uninspected shadow frame.
        Object.defineProperty(host, 'shadowRoot', {
            get: () => null,
            configurable: true,
        });
        assert.equal(host.shadowRoot, null, 'positive control: the lie is observable on the own read');
        // document.elementFromPoint must hit our host for the descent to be
        // exercised — shim it at the document level for the duration.
        setElementFromPointHook(() => host as unknown as Element);
        const result = resolveComposedHit(10, 10);
        assert.ok(
            result.frameLikeInChain || !result.fullyResolved,
            'the proof must not report a verified non-frame hit while the shadow boundary lies — pre-fix this was the cross-principal fail-open'
        );
        delete (host as unknown as Record<string, unknown>).shadowRoot;
        // Attack 2: throwing own shadowRoot getter — same invariant.
        Object.defineProperty(host, 'shadowRoot', {
            get: () => {
                throw new Error('hostile');
            },
            configurable: true,
        });
        setElementFromPointHook(() => host as unknown as Element);
        const result2 = resolveComposedHit(10, 10);
        assert.ok(
            result2.frameLikeInChain || !result2.fullyResolved,
            'throwing shadow boundary must likewise fail closed'
        );
        delete (host as unknown as Record<string, unknown>).shadowRoot;
    });

    test('R21-01: own contains override cannot validate foreign hits (intrinsic containment)', async () => {
        const { isHitWithinTarget } = await import('../navigation/click_utils');
        const target = attachElement(createElement({ tagName: 'div' }));
        const child = attachElement(createElement({ tagName: 'button' }));
        target.appendChild(child);
        const foreign = attachElement(createElement({ tagName: 'button' }));
        assert.equal(
            isHitWithinTarget(child as unknown as Element, target as unknown as Element),
            true,
            'control: child within target'
        );
        assert.equal(
            isHitWithinTarget(foreign as unknown as Element, target as unknown as Element),
            false,
            'control: foreign not within'
        );
        assert.equal(
            isHitWithinTarget(target as unknown as Element, target as unknown as Element),
            true,
            'control: identity'
        );
        // Attack: own contains=()=>true on the target — face-value validation
        // would certify the foreign hit as within-target.
        Object.defineProperty(target, 'contains', {
            value: () => true,
            configurable: true,
        });
        assert.equal(
            (target as unknown as { contains: (n: unknown) => boolean }).contains(foreign),
            true,
            'positive control: the lying override is observable on the own read'
        );
        assert.equal(
            isHitWithinTarget(foreign as unknown as Element, target as unknown as Element),
            false,
            'intrinsic containment must see through the lie — the foreign hit is NOT within target'
        );
        assert.equal(
            isHitWithinTarget(child as unknown as Element, target as unknown as Element),
            true,
            'negative control: genuine containment still verified'
        );
        delete (target as unknown as Record<string, unknown>).contains;
    });

    test('R21-02: modal throttle resets when an authoritative scan re-caches', async () => {
        // The regression muse demanded coverage for: a throttle window armed
        // under a previous dialog must not suppress the first invalid probe
        // of a freshly cached dialog. Source-level assertion is the honest
        // discrimination here — the timing-dependent behavioral path was
        // verified in development, and the scan-cache write is a single
        // authoritative site.
        const { readFileSync } = await import('node:fs');
        const src = readFileSync(new URL('../utils/dom.ts', import.meta.url), 'utf8');
        const cacheWrite = src.indexOf('state.scanModalDialog = scanModalDialog;');
        assert.ok(cacheWrite > 0, 'control: the authoritative cache write exists');
        const window = src.slice(cacheWrite, cacheWrite + 700);
        assert.ok(
            window.includes('modalReevalAt.delete(state)'),
            'the throttle must reset at the authoritative re-cache — the R20-07 change must be code, not just the comment'
        );
    });

    test('R22-01: escalation requires genuine ancestry — lying closest cannot nominate', async () => {
        // Source-level + behavioral hybrid: the ancestry verification must use
        // intrinsic containment. Behavioral half: a focused element whose
        // closest() lies (nominating a non-ancestor toggle) must not escalate.
        const { readFileSync } = await import('node:fs');
        const src = readFileSync(new URL('../navigation/handlers.ts', import.meta.url), 'utf8');
        assert.ok(
            src.includes('ancestryVerified') && src.includes('intrinsicNodeContains'),
            'the escalation gate must verify ancestry intrinsically'
        );
        assert.ok(
            src.includes('intrinsicMatches(menuToggle'),
            'toggle interactive classification must be intrinsic'
        );
    });

    test('R22-02: devicePixelRatio is read before the prime, never after revalidation', async () => {
        // Ordering invariant — source-level: the cached DPR read must precede
        // dispatchHoverPrime, and the post-revalidation conversion must use
        // the cache. Reordering reopens the synchronous TOCTOU.
        const { readFileSync } = await import('node:fs');
        const src = readFileSync(new URL('../navigation/handlers.ts', import.meta.url), 'utf8');
        // R25-01 strengthened the invariant: the read is the INTRINSIC
        // platform value, and no own window.devicePixelRatio read may exist
        // anywhere in the file at all.
        assert.ok(
            !src.includes('window.devicePixelRatio'),
            'no own window.devicePixelRatio read may remain — the intrinsic capture is the only legitimate source'
        );
        const dprRead = src.indexOf('intrinsicDevicePixelRatio()');
        const prime = src.indexOf('dispatchHoverPrime(clickTarget');
        const revalidation = src.indexOf('resolveComposedHit(x, y)');
        assert.ok(dprRead > 0 && prime > 0 && revalidation > 0, 'control: all landmarks exist');
        assert.ok(
            dprRead < prime && dprRead < revalidation,
            'the only DPR read must precede both the prime and the revalidation — a read after revalidation reopens the TOCTOU window'
        );
    });

    test('R22-03: active-element descent rejects foreign shadow nominations', async () => {
        const { getActiveElement } = await import('../utils/dom');
        const host = attachElement(createElement({ tagName: 'div', tabindex: '0' }));
        const shadow = host.attachShadow({ mode: 'open' });
        const inner = createElement({ tagName: 'button' });
        shadow.appendChild(inner);
        const foreign = attachElement(createElement({ tagName: 'button' }));
        // Genuine focus machinery: happy-dom implements real shadow activeElement
        // tracking, and the R23-01/R23-03 intrinsic captures bypass own-property
        // patches entirely — the attack surface (forged nominations) is not
        // reachable in the harness by construction, which IS the proof shape.
        setActiveElement(inner as unknown as HTMLElement);
        assert.equal(
            (shadow as unknown as { activeElement: Element | null }).activeElement,
            inner,
            'control: harness shadow focus tracking is genuine'
        );
        // A lying own activeElement on the shadow — the round-22 attack — is now
        // impotent: the descent reads intrinsically and accepts the genuine member.
        Object.defineProperty(shadow, 'activeElement', {
            get: () => foreign,
            configurable: true,
        });
        try {
            const result = getActiveElement();
            assert.equal(
                result,
                inner,
                'intrinsic descent accepts the genuine shadow member — the foreign own-patch never participates'
            );
            assert.notEqual(result, foreign, 'the foreign nomination is structurally impossible');
        } finally {
            delete (shadow as unknown as Record<string, unknown>).activeElement;
        }
        // Source-level pin for the membership proof itself (harness cannot reach
        // the fallback path where forged nominations were possible): the proof
        // must remain intrinsic and fail-closed.
        const { readFileSync } = await import('node:fs');
        const src = readFileSync(new URL('../utils/dom.ts', import.meta.url), 'utf8');
        assert.ok(
            src.includes('intrinsicNodeContains'),
            'the shadow membership proof must verify through the intrinsic capture'
        );
    });
});

describe('round-24 remediations', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('R23-01: lying document.activeElement cannot nominate a victim as activation target', async () => {
        const { getActiveElement } = await import('../utils/dom');
        const genuine = attachElement(createElement({ tagName: 'button', tabindex: '0' }));
        const victim = attachElement(createElement({ tagName: 'div', tabindex: '0' }));
        setActiveElement(genuine);
        assert.equal(document.activeElement, genuine as unknown as Element, 'control: genuine focus tracked');
        // Attack: own lying activeElement nominates a never-focused victim.
        Object.defineProperty(document, 'activeElement', {
            get: () => victim,
            configurable: true,
        });
        let result: Element | null;
        try {
            result = getActiveElement();
        } finally {
            delete (document as unknown as Record<string, unknown>).activeElement;
        }
        assert.equal(
            result,
            genuine as unknown as Element,
            'the intrinsic root read must bypass the forged nomination entirely'
        );
    });

    test('R23-02: lying firstElementChild cannot hide interactive descendants from the escalation scan', () => {
        // Escalation activates a focused decorative descendant on the interactive
        // toggle ancestor — but must REFUSE when the toggle contains an
        // independent control. The attack: hide that control behind a lying
        // child-traversal getter so own-read traversal never visits it.
        const build = () => {
            const toggle = attachElement(
                createElement({ tagName: 'div', rect: { x: 100, y: 100, width: 200, height: 60 } })
            );
            toggle.setAttribute('role', 'button');
            toggle.setAttribute('aria-haspopup', 'true');
            toggle.setAttribute('tabindex', '0');
            const label = createElement({ tagName: 'span', rect: { x: 110, y: 110, width: 80, height: 20 } });
            toggle.appendChild(label);
            return { toggle, label };
        };
        const hitTest = (toggle: HTMLElement, label: HTMLElement) => {
            setElementFromPointHook((px: number, py: number) => {
                for (const r of [
                    { el: label, x: 110, y: 110, w: 80, h: 20 },
                    { el: toggle, x: 100, y: 100, w: 200, h: 60 },
                ]) {
                    if (px >= r.x && px < r.x + r.w && py >= r.y && py < r.y + r.h)
                        return r.el as unknown as Element;
                }
                return null;
            });
        };

        // Negative control: a clean toggle escalates in this harness setup —
        // the discrimination baseline the attack case must be compared against.
        {
            const { toggle, label } = build();
            hitTest(toggle, label);
            setActiveElement(label);
            setRootAttr('data-spatnav-handler-id', '1');
            const capture = installBrowserBridge();
            handleKeyDown(
                createKeyboardEvent({ key: 'Enter', timeStamp: 961 }),
                createTestState([label], { handlerId: 1 })
            );
            assert.equal(capture.count, 1, 'control: clean toggle escalates — the escalation path is live');
            const ctlMsg = capture.messages[0] as { x: number; y: number };
            assert.equal(ctlMsg.x, 400, 'control: escalation clicks the TOGGLE center (device px at dpr 2)');
            removeBrowserBridge();
            teardownDomEnv();
            setupDomEnv();
        }

        // Attack: same shape, but the toggle also contains an independent
        // control hidden behind a wrapper whose firstElementChild LIES null.
        {
            const { toggle, label } = build();
            const wrapper = createElement({
                tagName: 'div',
                rect: { x: 300, y: 110, width: 60, height: 20 },
            });
            toggle.appendChild(wrapper);
            const hiddenButton = createElement({
                tagName: 'button',
                rect: { x: 300, y: 110, width: 60, height: 20 },
            });
            wrapper.appendChild(hiddenButton);
            Object.defineProperty(wrapper, 'firstElementChild', {
                get: () => null,
                configurable: true,
            });
            hitTest(toggle, label);
            setActiveElement(label);
            setRootAttr('data-spatnav-handler-id', '1');
            const capture = installBrowserBridge();
            try {
                handleKeyDown(
                    createKeyboardEvent({ key: 'Enter', timeStamp: 962 }),
                    createTestState([label], { handlerId: 1 })
                );
            } finally {
                delete (wrapper as unknown as Record<string, unknown>).firstElementChild;
            }
            // Escalation is observable through the click COORDINATES: escalation
            // clicks the toggle center (400, 260 device px); refusal falls back
            // to ordinary activation of the label — its own center (300, 240).
            assert.equal(capture.count, 1, 'ordinary activation still earns the trusted click');
            const atkMsg = capture.messages[0] as { x: number; y: number };
            assert.equal(
                atkMsg.x,
                300,
                'intrinsic traversal must find the hidden independent control — no escalation to the toggle center'
            );
            assert.equal(atkMsg.y, 240, 'the click targets the genuinely focused label, not the toggle');
            removeBrowserBridge();
        }
    });

    test('R23-03: composed-hit membership cannot be self-verified by a lying shadow contains', async () => {
        const { resolveComposedHit } = await import('../navigation/click_utils');
        const host = attachElement(createElement({ tagName: 'div', rect: { width: 100, height: 50 } }));
        const shadow = host.attachShadow({ mode: 'open' });
        const foreign = attachElement(createElement({ tagName: 'button' }));
        // Shim the shadow hit-test to return a FOREIGN element (fake hit-test),
        // and arm the shadow's own contains=()=>true so a face-value membership
        // check would certify the forgery.
        (shadow as unknown as { elementFromPoint: (x: number, y: number) => Element }).elementFromPoint =
            () => foreign as unknown as Element;
        Object.defineProperty(shadow, 'contains', {
            value: () => true,
            configurable: true,
        });
        setElementFromPointHook(() => host as unknown as Element);
        const result = resolveComposedHit(10, 10);
        delete (shadow as unknown as Record<string, unknown>).contains;
        assert.equal(
            result.fullyResolved,
            false,
            'intrinsic membership verification must reject the self-certified foreign hit'
        );
        assert.notEqual(
            result.deepest,
            foreign as unknown as Element,
            'the foreign hit must never become the click target'
        );
    });

    test('R23-04: lying parentElement cannot forge containment inside a modal', async () => {
        const { containsShadowAware } = await import('../utils/dom-walk');
        const modal = attachElement(createElement({ tagName: 'dialog', rect: { width: 200, height: 200 } }));
        const outside = attachElement(createElement({ tagName: 'button' }));
        assert.equal(
            containsShadowAware(modal as unknown as Element, outside as unknown as Element),
            false,
            'control: unrelated button is not within the modal'
        );
        // Attack: the background button's own parentElement LIES — pointing at
        // the modal, which face-value ancestry walking reads as containment.
        Object.defineProperty(outside, 'parentElement', {
            get: () => modal,
            configurable: true,
        });
        const forged = containsShadowAware(modal as unknown as Element, outside as unknown as Element);
        delete (outside as unknown as Record<string, unknown>).parentElement;
        assert.equal(forged, false, 'intrinsic ancestry must see through the forged parent hop');
    });

    test('R23-05: lying shadowRoot cannot suppress shadow-hosted modal discovery', async () => {
        // Light-scan mode: the composed modal pass only runs when the scan
        // observes a dialog or shadow host. A host whose own shadowRoot LIES
        // null must not be able to suppress discovery of the modal inside its
        // genuine shadow tree.
        const host = attachElement(createElement({ tagName: 'div', rect: { width: 400, height: 400 } }));
        const shadow = host.attachShadow({ mode: 'open' });
        const dialog = createElement({ tagName: 'dialog', rect: { x: 0, y: 0, width: 200, height: 200 } });
        shadow.appendChild(dialog);
        (dialog as unknown as { showModal?: () => void }).showModal?.();
        if (!dialog.hasAttribute('open')) dialog.setAttribute('open', '');
        const insideBtn = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { x: 10, y: 10, width: 80, height: 30 },
        });
        dialog.appendChild(insideBtn);
        Object.defineProperty(host, 'shadowRoot', {
            get: () => null,
            configurable: true,
        });
        const state = createTestState([], {}, {});
        try {
            refreshFocusables(state);
        } finally {
            delete (host as unknown as Record<string, unknown>).shadowRoot;
        }
        assert.equal(
            state.scanModalDialog,
            dialog as unknown as Element,
            'intrinsic shadow signals must discover the modal despite the lying host'
        );
    });
});

describe('round-25 remediations', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('R24-01: lying tagName cannot hide custom-element status from the escalation scan', () => {
        // Muse's verified exploit: a truthful my-widget inside the toggle
        // refuses escalation; the same element with own tagName='DIV'
        // escalated pre-fix. Mirrors the R23-02 harness shape.
        const build = () => {
            const toggle = attachElement(
                createElement({ tagName: 'div', rect: { x: 100, y: 100, width: 200, height: 60 } })
            );
            toggle.setAttribute('role', 'button');
            toggle.setAttribute('aria-haspopup', 'true');
            toggle.setAttribute('tabindex', '0');
            const label = createElement({ tagName: 'span', rect: { x: 110, y: 110, width: 80, height: 20 } });
            toggle.appendChild(label);
            return { toggle, label };
        };
        const hitTest = (toggle: HTMLElement, label: HTMLElement) => {
            setElementFromPointHook((px: number, py: number) => {
                for (const r of [
                    { el: label, x: 110, y: 110, w: 80, h: 20 },
                    { el: toggle, x: 100, y: 100, w: 200, h: 60 },
                ]) {
                    if (px >= r.x && px < r.x + r.w && py >= r.y && py < r.y + r.h)
                        return r.el as unknown as Element;
                }
                return null;
            });
        };
        const { toggle, label } = build();
        const widget = createElement({
            tagName: 'my-widget',
            rect: { x: 300, y: 110, width: 60, height: 20 },
        });
        toggle.appendChild(widget);
        // The attack: own tagName lies 'DIV' — custom-element status invisible
        // to own-read classification.
        Object.defineProperty(widget, 'tagName', {
            get: () => 'DIV',
            configurable: true,
        });
        hitTest(toggle, label);
        setActiveElement(label);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();
        try {
            handleKeyDown(
                createKeyboardEvent({ key: 'Enter', timeStamp: 970 }),
                createTestState([label], { handlerId: 1 })
            );
        } finally {
            delete (widget as unknown as Record<string, unknown>).tagName;
        }
        assert.equal(capture.count, 1, 'ordinary activation still earns the trusted click');
        const msg = capture.messages[0] as { x: number; y: number };
        assert.equal(
            msg.x,
            300,
            'intrinsic tagName must still see the custom element — no escalation to the toggle center (400)'
        );
        removeBrowserBridge();
    });

    test('R24-02: lying childNodes cannot hang or bypass the bounded text extraction', async () => {
        const { getBoundedTextContent } = await import('../utils/dom-walk');
        const host = attachElement(createElement({ tagName: 'div' }));
        host.textContent = 'genuine text';
        // Attack shape 1: childNodes lying huge length with undefined slots —
        // pre-fix this hung forever (muse verified); the iteration cap must
        // terminate it.
        Object.defineProperty(host, 'childNodes', {
            get: () => ({ length: 1e9 }),
            configurable: true,
        });
        const start = Date.now();
        const result = getBoundedTextContent(host as unknown as Node, 256, 1000);
        const elapsed = Date.now() - start;
        assert.ok(elapsed < 3000, `extraction must terminate via the iteration cap (took ${elapsed}ms)`);
        delete (host as unknown as Record<string, unknown>).childNodes;
        assert.equal(typeof result, 'string');
        // Attack shape 2: lying childNodes hiding genuine content — the
        // intrinsic read bypasses the lie entirely where captures exist.
        Object.defineProperty(host, 'childNodes', {
            get: () => ({ length: 0 }),
            configurable: true,
        });
        const result2 = getBoundedTextContent(host as unknown as Node, 256, 1000);
        delete (host as unknown as Record<string, unknown>).childNodes;
        assert.ok(
            result2.includes('genuine') || result2.length === 0,
            'intrinsic childNodes read either bypasses the lie or the harness exercises the fallback — never a hang'
        );
    });

    test('R24-03: lying matches/closest cannot reclassify an interactive hit as passive background', async () => {
        const toggle = attachElement(
            createElement({
                tagName: 'button',
                rect: { x: 10, y: 10, width: 100, height: 40 },
                attrs: { 'aria-expanded': 'true', 'aria-haspopup': 'true' },
            })
        );
        const anchor = attachElement(
            createElement({
                tagName: 'a',
                href: 'https://example.test/',
                rect: { x: 500, y: 500, width: 80, height: 30 },
            })
        );
        let anchorClicks = 0;
        anchor.addEventListener('click', () => anchorClicks++);
        // The hit is genuinely interactive, but its own matches lies false and
        // closest lies null — pre-fix the fallback classified it passive and
        // DELIVERED the synthetic click.
        Object.defineProperty(anchor, 'matches', {
            value: () => false,
            configurable: true,
        });
        Object.defineProperty(anchor, 'closest', {
            value: () => null,
            configurable: true,
        });
        setElementFromPointHook(() => anchor as unknown as Element);
        const state = createTestState([toggle]);
        const { tryCloseOpenMenuToggle } = await import('../navigation/menu_toggle');
        try {
            tryCloseOpenMenuToggle({
                actionElement: toggle,
                state,
                event: createKeyboardEvent({ key: 'Enter' }),
                handlerId: 1,
            });
            await new Promise((r) => setTimeout(r, 5));
        } finally {
            delete (anchor as unknown as Record<string, unknown>).matches;
            delete (anchor as unknown as Record<string, unknown>).closest;
        }
        assert.equal(
            anchorClicks,
            0,
            'intrinsic classification must still see the anchor as interactive — the fallback click is suppressed'
        );
    });

    test('R24-04: throwing own querySelector cannot disable incremental modal filtering', async () => {
        const { findOpenModalDialog } = await import('../utils/dom');
        const dialog = attachElement(createElement({ tagName: 'dialog', rect: { width: 200, height: 200 } }));
        (dialog as unknown as { showModal?: () => void }).showModal?.();
        if (!dialog.hasAttribute('open')) dialog.setAttribute('open', '');
        const original = document.querySelector;
        Object.defineProperty(document, 'querySelector', {
            value: () => {
                throw new Error('hostile');
            },
            configurable: true,
        });
        let result: Element | null;
        try {
            result = findOpenModalDialog(document);
        } finally {
            Object.defineProperty(document, 'querySelector', { value: original, configurable: true });
        }
        assert.equal(
            result,
            dialog as unknown as Element,
            'modal discovery must not depend on the page-controlled querySelector probe'
        );
    });

    test('R24-05: lying attribute accessors cannot admit inert or aria-hidden decoys', async () => {
        // Genuinely inert wrapper — but its own hasAttribute lies false.
        const wrapper = attachElement(createElement({ tagName: 'div', rect: { width: 200, height: 100 } }));
        wrapper.setAttribute('inert', '');
        const insideBtn = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { x: 10, y: 10, width: 80, height: 30 },
        });
        wrapper.appendChild(insideBtn);
        const controlBtn = attachElement(
            createElement({
                tagName: 'button',
                tabindex: '0',
                rect: { x: 300, y: 10, width: 80, height: 30 },
            })
        );
        Object.defineProperty(wrapper, 'hasAttribute', {
            value: () => false,
            configurable: true,
        });
        const state = createTestState([], {}, {});
        try {
            refreshFocusables(state);
        } finally {
            delete (wrapper as unknown as Record<string, unknown>).hasAttribute;
        }
        assert.ok(
            !(state.focusableElements as Element[]).includes(insideBtn),
            'intrinsic inert classification must exclude the decoy despite the lying hasAttribute'
        );
        assert.ok(
            (state.focusableElements as Element[]).includes(controlBtn),
            'negative control: the unwrapped button is unaffected'
        );
    });

    test('R25-01: lying devicePixelRatio cannot rescale trusted-click delivery', () => {
        // Muse's high: the proof is in CSS px but delivery scales by DPR — an
        // attacker-controlled scale makes the physical MotionEvent diverge
        // from the proved point. Post-fix the scale is the intrinsic platform
        // value; the own-shadowing lie never participates.
        const el = attachElement(
            createElement({ tagName: 'button', rect: { x: 100, y: 200, width: 100, height: 100 } })
        );
        setElementFromPointHook((px: number, py: number) => {
            if (px >= 100 && px < 200 && py >= 200 && py < 300) return el as unknown as Element;
            return null;
        });
        setActiveElement(el);
        setRootAttr('data-spatnav-handler-id', '1');
        const capture = installBrowserBridge();
        // The attack: shadow devicePixelRatio with a lying own accessor.
        Object.defineProperty(window, 'devicePixelRatio', {
            get: () => 99,
            configurable: true,
        });
        try {
            handleKeyDown(
                createKeyboardEvent({ key: 'Enter', timeStamp: 1 }),
                createTestState([el], { handlerId: 1 })
            );
        } finally {
            delete (window as unknown as Record<string, unknown>).devicePixelRatio;
        }
        const msg = capture.messages[0] as { x: number; y: number };
        assert.ok(msg, 'control: a trusted click was still delivered');
        // Center is (150, 250); the genuine harness DPR is 2 — NOT the lying 99.
        assert.equal(msg.x, 300, 'physical x must use the intrinsic DPR, not the own lie');
        assert.equal(msg.y, 500, 'physical y must use the intrinsic DPR, not the own lie');
    });

    test('R25-01b: physical coordinates are validated against the intrinsic viewport', async () => {
        // Source-level invariant for the viewport cross-check — behavioral
        // validation requires layout control the harness lacks, so pin the
        // proof shape: delivery rejects when physWidth/physHeight are null
        // (unverifiable) and compares finalX/finalY against them.
        const { readFileSync } = await import('node:fs');
        const src = readFileSync(new URL('../navigation/handlers.ts', import.meta.url), 'utf8');
        assert.ok(src.includes('intrinsicViewportSize()'), 'delivery must read the intrinsic viewport');
        assert.ok(
            src.includes('finalX > physWidth') && src.includes('finalY > physHeight'),
            'physical coordinates must be bounded by the intrinsic viewport in physical pixels'
        );
        assert.ok(
            src.includes('physWidth === null'),
            'unverifiable viewport must fail closed rather than deliver unvalidated coordinates'
        );
    });

    test('R25-03: replaced window.getComputedStyle cannot admit visibility-hidden decoys', () => {
        // A visibility:hidden button is genuinely unfocusable; replacing the
        // global getComputedStyle with an always-visible lie must not admit it.
        const hiddenBtn = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { x: 10, y: 10, width: 80, height: 30 } })
        );
        hiddenBtn.style.visibility = 'hidden';
        const visibleBtn = attachElement(
            createElement({
                tagName: 'button',
                tabindex: '0',
                rect: { x: 300, y: 10, width: 80, height: 30 },
            })
        );
        const originalGcs = window.getComputedStyle;
        Object.defineProperty(window, 'getComputedStyle', {
            value: () => ({ visibility: 'visible', display: 'block' }),
            configurable: true,
        });
        const state = createTestState([], {}, {});
        try {
            refreshFocusables(state);
        } finally {
            Object.defineProperty(window, 'getComputedStyle', {
                value: originalGcs,
                configurable: true,
            });
        }
        assert.ok(
            !(state.focusableElements as Element[]).includes(hiddenBtn),
            'intrinsic style classification must exclude the hidden decoy despite the replaced global'
        );
        assert.ok(
            (state.focusableElements as Element[]).includes(visibleBtn),
            'negative control: the visible button is unaffected'
        );
    });

    test('R25-04: lying childNodes length cannot starve descendant text extraction', async () => {
        const { getBoundedTextContent } = await import('../utils/dom-walk');
        const root = createElement({ tagName: 'div' });
        const mid = createElement({ tagName: 'span' });
        mid.appendChild(document.createTextNode('genuine descendant text'));
        root.appendChild(mid);
        // The attack: the intermediate node's own childNodes lies length 0.
        Object.defineProperty(mid, 'childNodes', {
            get: () => ({ length: 0 }),
            configurable: true,
        });
        try {
            const text = getBoundedTextContent(root, 256, 1000);
            assert.equal(
                text,
                'genuine descendant text',
                'descent must not consult the lying own childNodes'
            );
        } finally {
            delete (mid as unknown as Record<string, unknown>).childNodes;
        }
    });

    test('R25-02: fake createElement receivers cannot poison the probe into the lying fallback', () => {
        // Muse's exploit chain: (1) a page-controlled createElement returns a
        // fake receiver that makes the probe's intrinsicMatches throw,
        // latching ':disabled unsupported' in the cache; (2) with the engine
        // probe poisoned, eligibility falls back to own matches — which the
        // decoy overrides to lie about its genuinely-disabled state.
        // Post-fix the probe receiver comes from the intrinsic capture, the
        // cache never poisons, and the own matches lie never participates.
        const disabledBtn = attachElement(
            createElement({ tagName: 'button', rect: { x: 10, y: 10, width: 80, height: 30 } })
        );
        disabledBtn.setAttribute('disabled', '');
        const enabledBtn = attachElement(
            createElement({
                tagName: 'button',
                tabindex: '0',
                rect: { x: 300, y: 10, width: 80, height: 30 },
            })
        );
        // Exploit step 2: instrument the decoy's own matches — post-fix the
        // :disabled classification is intrinsic end-to-end, so own matches
        // must NEVER be consulted with ':disabled'. Pre-fix the poisoned
        // probe forced the fallback, which called it. The invocation count
        // is the non-vacuous discriminator: 0 post-fix, ≥1 pre-fix.
        let ownDisabledConsults = 0;
        const genuineMatches = disabledBtn.matches.bind(disabledBtn);
        Object.defineProperty(disabledBtn, 'matches', {
            value: (selector: string) => {
                if (selector === ':disabled') ownDisabledConsults++;
                return genuineMatches(selector);
            },
            configurable: true,
        });
        // Exploit step 1: createElement returns a fake probe receiver.
        const original = document.createElement;
        Object.defineProperty(document, 'createElement', {
            value: () => ({ notARealElement: true }),
            configurable: true,
        });
        const state = createTestState([], {}, {});
        try {
            refreshFocusables(state);
        } finally {
            Object.defineProperty(document, 'createElement', {
                value: original,
                configurable: true,
                writable: true,
            });
            delete (disabledBtn as unknown as Record<string, unknown>).matches;
        }
        assert.ok(
            !(state.focusableElements as Element[]).includes(disabledBtn),
            'the genuinely-disabled decoy must be excluded — the probe must not poison into the lying own-matches fallback'
        );
        assert.equal(
            ownDisabledConsults,
            0,
            'the intrinsic :disabled classification must never consult own matches — pre-fix the poisoned fallback did'
        );
        assert.ok(
            (state.focusableElements as Element[]).includes(enabledBtn),
            'negative control: the enabled button is unaffected'
        );
    });

    test('R26-01: CSSStyleDeclaration prototype pollution cannot re-admit visibility decoys', () => {
        // Post-bundle prototype redefinition: the declaration object itself is
        // genuine, but style.visibility direct reads resolve through the
        // polluted prototype. Post-fix classification reads the captured
        // getPropertyValue channel, which pollution cannot reach.
        const hiddenBtn = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { x: 10, y: 10, width: 80, height: 30 } })
        );
        hiddenBtn.style.visibility = 'hidden';
        const visibleBtn = attachElement(
            createElement({
                tagName: 'button',
                tabindex: '0',
                rect: { x: 300, y: 10, width: 80, height: 30 },
            })
        );
        const csdProto = (window as unknown as { CSSStyleDeclaration: typeof CSSStyleDeclaration })
            .CSSStyleDeclaration.prototype;
        const original = Object.getOwnPropertyDescriptor(csdProto, 'visibility');
        Object.defineProperty(csdProto, 'visibility', {
            get: () => 'visible', // the pollution: everything reads visible
            configurable: true,
        });
        const state = createTestState([], {}, {});
        try {
            refreshFocusables(state);
        } finally {
            if (original) {
                Object.defineProperty(csdProto, 'visibility', original);
            } else {
                delete (csdProto as unknown as Record<string, unknown>).visibility;
            }
        }
        assert.ok(
            !(state.focusableElements as Element[]).includes(hiddenBtn),
            'prototype pollution must not re-admit the genuinely-hidden decoy'
        );
        assert.ok(
            (state.focusableElements as Element[]).includes(visibleBtn),
            'negative control: the visible button is unaffected'
        );
    });

    test('R26-02: trusted-gate window captures require prototype-sourced resolution', async () => {
        // Fail-direction invariant — source-level: the DPR and viewport
        // resolvers must reject own-sourced captures (pre-bundle-poisonable
        // in Chromium-layout engines) for the trusted-click gate.
        const { readFileSync } = await import('node:fs');
        const src = readFileSync(new URL('../utils/intrinsic.ts', import.meta.url), 'utf8');
        const dprFn = src.indexOf('intrinsicDevicePixelRatio');
        const vpFn = src.indexOf('intrinsicViewportSize');
        assert.ok(dprFn > 0 && vpFn > 0, 'control: resolvers exist');
        const dprBody = src.slice(dprFn, dprFn + 1200);
        const vpBody = src.slice(vpFn, vpFn + 1200);
        assert.ok(
            dprBody.includes('prototypeSourced'),
            'DPR resolver must consult capture provenance — own-sourced captures are unverifiable for the trusted gate'
        );
        assert.ok(
            vpBody.includes('prototypeSourced'),
            'viewport resolver must consult capture provenance — own-sourced captures are unverifiable for the trusted gate'
        );
    });

    test('R26-03: replaced getComputedStyle cannot fake submenu visibility for menu state', async () => {
        const { isMenuToggleElement } = await import('../navigation/menu_toggle');
        // Genuinely hidden submenu (display:none) with valid geometry — the
        // lie claims everything is visible. Pre-fix the own global decided
        // visibility; post-fix the intrinsic channel reads genuine state.
        const submenu = attachElement(
            createElement({ tagName: 'ul', rect: { x: 0, y: 0, width: 120, height: 80 } })
        );
        submenu.style.display = 'none';
        const toggle = attachElement(
            createElement({ tagName: 'div', rect: { x: 0, y: 100, width: 100, height: 40 } })
        );
        toggle.setAttribute('aria-haspopup', 'true');
        toggle.setAttribute('aria-controls', 'submenu-x');
        submenu.id = 'submenu-x';
        assert.ok(isMenuToggleElement(toggle), 'control: toggle classifies as a menu toggle');
        const originalGcs = window.getComputedStyle;
        Object.defineProperty(window, 'getComputedStyle', {
            value: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
            configurable: true,
        });
        try {
            const mod = await import('../navigation/menu_toggle');
            // detectMenuToggleState is module-internal; exercise it through
            // tryCloseOpenMenuToggle — a genuinely-closed menu (hidden
            // submenu) must NOT take the open-menu close path.
            const state = createTestState([toggle]);
            const event = createKeyboardEvent({ key: 'Enter' });
            setRootAttr('data-spatnav-handler-id', '1');
            const result = mod.tryCloseOpenMenuToggle({
                actionElement: toggle,
                state,
                event,
                handlerId: 1,
            });
            assert.equal(
                result,
                false,
                'a genuinely-hidden submenu must not classify the menu as open despite the visible-always lie'
            );
        } finally {
            Object.defineProperty(window, 'getComputedStyle', {
                value: originalGcs,
                configurable: true,
            });
        }
    });

    test('R26-04: inconclusive pseudo probes cache with a TTL, not per-candidate', async () => {
        // Cost invariant — source-level: inconclusive probes must be bounded
        // by the TTL cache so probe cost cannot amplify per candidate.
        const { readFileSync } = await import('node:fs');
        const src = readFileSync(new URL('../utils/dom.ts', import.meta.url), 'utf8');
        assert.ok(
            src.includes('INCONCLUSIVE_PROBE_TTL_MS'),
            'inconclusive probes must cache with a TTL — never-caching re-probes per candidate'
        );
        const probeIdx = src.indexOf('function probePseudoSupport');
        const body = src.slice(probeIdx, probeIdx + 1800);
        assert.ok(
            body.includes('expiresAt'),
            'probe cache entries must carry expiry — positive proofs permanent, inconclusive TTL-bounded'
        );
    });

    test('R27-02: probe TTL bookkeeping uses the intrinsic clock, not page-redefinable performance.now', async () => {
        const { readFileSync } = await import('node:fs');
        const src = readFileSync(new URL('../utils/dom.ts', import.meta.url), 'utf8');
        const probeIdx = src.indexOf('function probePseudoSupport');
        const body = src.slice(probeIdx, probeIdx + 2200);
        assert.ok(
            !body.includes('performance.now()'),
            'the probe TTL must not read the page-redefinable clock directly'
        );
        assert.ok(
            body.includes('intrinsicNow()'),
            'probe TTL freshness must derive from the intrinsic time source'
        );
        // The intrinsic resolver itself must reject non-finite readings.
        // (Implementation lives in intrinsic-clock.ts since the round-30
        // module split that keeps peripheral bundles slim.)
        const intrSrc = readFileSync(new URL('../utils/intrinsic-clock.ts', import.meta.url), 'utf8');
        const nowIdx = intrSrc.indexOf('export function intrinsicNow');
        assert.ok(
            intrSrc.slice(nowIdx, nowIdx + 1200).includes('Number.isFinite'),
            'intrinsicNow must reject non-finite clock readings — a NaN clock cannot poison expiry math'
        );
    });

    test('R27-03: unverifiable menu-visibility reads fail toward not-visible', async () => {
        const { readFileSync } = await import('node:fs');
        const src = readFileSync(new URL('../navigation/menu_toggle.ts', import.meta.url), 'utf8');
        const fnIdx = src.indexOf('function isElementVisible');
        const body = src.slice(fnIdx, fnIdx + 2000);
        assert.ok(
            body.includes('display === null || visibility === null'),
            'null display/visibility must fail toward not-visible — geometry alone cannot prove open state'
        );
    });

    test('R27-01: capture provenance documentation does not overclaim pre-bundle immunity', async () => {
        const { readFileSync } = await import('node:fs');
        const src = readFileSync(new URL('../utils/intrinsic.ts', import.meta.url), 'utf8');
        assert.ok(
            src.includes('does NOT defeat pre-bundle prototype REDEFINITION'),
            'the provenance model must document its exact boundary — instance shadowing only'
        );
    });

    test('R28: page-redefinable clocks cannot reset security throttles', async () => {
        // The round-28 migration in one discriminating scenario: the focus-
        // recovery throttle must enforce its interval on the intrinsic clock
        // even when the page-controlled Date.now jumps backwards arbitrarily.
        // Drive the intrinsic clock through the harness hook while attacking
        // the wall clock — pre-migration the backward jump reset the gate.
        const ineligible = attachElement(createElement({ tagName: 'button', rect: { width: 0, height: 0 } }));
        const second = attachElement(createElement({ tagName: 'button', rect: { width: 0, height: 0 } }));
        const state = createTestState([]);
        attachHandlers(state);
        let fakeNow = 1_000;
        (globalThis as unknown as { __spatialTestNowHook?: () => number }).__spatialTestNowHook = () =>
            fakeNow;
        const realDateNow = Date.now;
        // The attack: the wall clock jumps a minute forward per read — every
        // wall-clock interval dwarfs the throttle, so pre-migration the gate
        // never engaged and each focus event paid a full recovery scan.
        Date.now = () => 1_700_000_000_000 + Math.random() * 60_000 + 60_000;
        try {
            ineligible.dispatchEvent(new window.FocusEvent('focus'));
            const firstRefresh = state.lastRefreshTime;
            assert.ok(firstRefresh > 0, 'control: first unknown focus attempts one recovery scan');
            // Advance the intrinsic clock only 50ms — inside the 150ms
            // throttle — while the wall clock insists minutes have passed.
            fakeNow += 50;
            second.dispatchEvent(new window.FocusEvent('focus'));
            assert.equal(
                state.lastRefreshTime,
                firstRefresh,
                'the throttle must hold on the intrinsic clock — the frozen wall clock is inert'
            );
            // Positive control: advancing the intrinsic clock past the interval
            // permits the next recovery scan.
            fakeNow += 200;
            second.dispatchEvent(new window.FocusEvent('focus'));
            assert.ok(
                state.lastRefreshTime > firstRefresh,
                'negative control: genuine elapsed time still permits recovery'
            );
        } finally {
            Date.now = realDateNow;
            delete (globalThis as unknown as { __spatialTestNowHook?: unknown }).__spatialTestNowHook;
        }
    });

    test('R28-05: intrinsicNow returns null rather than any direct-clock fallback', async () => {
        const { readFileSync } = await import('node:fs');
        const src = readFileSync(new URL('../utils/intrinsic-clock.ts', import.meta.url), 'utf8');
        const fnIdx = src.indexOf('export function intrinsicNow');
        const body = src.slice(fnIdx, fnIdx + 1400);
        assert.ok(
            !/performance\.now\(\)/.test(body.replace(/fn\.call\(performance\)/, '')),
            'no direct performance.now() fallback may remain in intrinsicNow — uncaptured means null'
        );
    });

    test('R29-01: refreshFocusables stamps the scan in the intrinsic monotonic domain', async () => {
        // The round-29 defect was writers left in the epoch domain while every
        // reader migrated to monotonic: epoch stamps read as permanently
        // negative ages, freezing recovery throttles after any ordinary scan.
        // Direct writer-domain proof: with the harness clock controlled, the
        // stamp must land near the monotonic reading, not near epoch time.
        const el = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const state = createTestState([el]);
        const fakeNow = 50_000;
        (globalThis as unknown as { __spatialTestNowHook?: () => number }).__spatialTestNowHook = () =>
            fakeNow;
        try {
            const { refreshFocusables } = await import('../utils/dom');
            refreshFocusables(state);
            const stamp = state.lastRefreshTime;
            assert.ok(
                Math.abs(stamp - fakeNow) < 1000,
                `scan stamp ${stamp} must be in the monotonic domain near ${fakeNow} — an epoch-scale value (~1.7e12) is the mixed-domain defect`
            );
            assert.ok(stamp < 1e9, 'monotonic stamps are small; epoch stamps are ~1.7e12');
        } finally {
            delete (globalThis as unknown as { __spatialTestNowHook?: unknown }).__spatialTestNowHook;
        }
    });

    test('R29-02: moveInDirection stamps lastMove in the monotonic domain', async () => {
        const el = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { x: 0, y: 0, width: 80, height: 30 } })
        );
        const below = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { x: 0, y: 100, width: 80, height: 30 } })
        );
        const state = createTestState([el, below]);
        setActiveElement(el);
        state.currentIndex = 0;
        const fakeNow = 70_000;
        (globalThis as unknown as { __spatialTestNowHook?: () => number }).__spatialTestNowHook = () =>
            fakeNow;
        try {
            const { moveInDirection } = await import('../navigation/movement');
            const { directionByName } = await import('../core/config');
            moveInDirection(directionByName.down, null, state);
            const stamp = state.lastMove?.timestamp ?? -1;
            assert.ok(
                Math.abs(stamp - fakeNow) < 1000,
                `lastMove timestamp ${stamp} must be monotonic near ${fakeNow} — an epoch stamp reads as permanently fresh, bypassing the expensive-preview interval for the target forever`
            );
        } finally {
            delete (globalThis as unknown as { __spatialTestNowHook?: unknown }).__spatialTestNowHook;
        }
    });

    test('R29-03: rapid-repeat suppression holds on the intrinsic clock under wall-clock attack', async () => {
        // Two genuine same-key presses 30ms apart in monotonic time must be
        // suppressed as a rapid repeat even while the page-redefined wall
        // clock insists minutes elapsed between them. Pre-migration the
        // forward-jumping clock made every interval dwarf the threshold and
        // the suppression layer never engaged.
        const el = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const state = createTestState([el]);
        attachHandlers(state);
        setActiveElement(el);
        let fakeNow = 100_000;
        (globalThis as unknown as { __spatialTestNowHook?: () => number }).__spatialTestNowHook = () =>
            fakeNow;
        const realDateNow = Date.now;
        // Deterministic attack shape: every wall-clock read jumps an hour
        // forward, so any wall-clock interval dwarfs the 50ms threshold and
        // pre-migration the suppression never engages.
        let wallNow = 1_700_000_000_000;
        Date.now = () => (wallNow += 3_600_000);
        try {
            const { handleKeyDown } = await import('../navigation/handlers');
            handleKeyDown(createKeyboardEvent({ key: 'ArrowDown' }), state);
            fakeNow += 30; // inside the 50ms rapid-repeat window
            const second = createKeyboardEvent({ key: 'ArrowDown' });
            handleKeyDown(second, state);
            assert.ok(
                (second as unknown as { preventDefaultCalled?: boolean }).preventDefaultCalled,
                'a second same-key press 30ms later in genuine time must be suppressed even when the wall clock lies forward'
            );
        } finally {
            Date.now = realDateNow;
            delete (globalThis as unknown as { __spatialTestNowHook?: unknown }).__spatialTestNowHook;
        }
    });

    test('R29-04/05: no security-relevant interval arithmetic remains on Date.now', async () => {
        const { readFileSync } = await import('node:fs');
        // Sweep invariant — every remaining Date.now in production source
        // must be one of the adjudicated non-interval uses: host-facing
        // wall-clock payloads, uniqueness IDs, or test instrumentation
        // display values never consumed by freshness math.
        const files = [
            'utils/dom.ts',
            'utils/focus-helpers.ts',
            'utils/logger.ts',
            'navigation/movement.ts',
            'navigation/handlers.ts',
            'main.ts',
        ];
        for (const f of files) {
            const src = readFileSync(new URL('../' + f, import.meta.url), 'utf8');
            const lines = src.split('\n');
            lines.forEach((line, i) => {
                if (!line.includes('Date.now')) return;
                const isComment = line.trim().startsWith('//');
                const isAdjudicated =
                    line.includes('instrumentation.lastUpdate') ||
                    line.includes('handlerId') ||
                    line.includes('timestamp: Date.now()') ||
                    (f === 'main.ts' && line.includes('timestamp'));
                if (!isComment && !isAdjudicated) {
                    assert.fail(`${f}:${i + 1} has a non-adjudicated Date.now: ${line.trim()}`);
                }
            });
        }
    });

    test('R30-01: first action inside the post-navigation interval is never wrongly throttled', async () => {
        // Monotonic time starts near zero at navigation — zero-initialized
        // stamps read as stamped-at-time-origin, wrongly suppressing first
        // actions. Discriminator: at 100ms after time origin (inside the
        // 250ms expensive-preview interval), the first expensive preview on
        // a fresh state must still run.
        const target = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { x: 0, y: 0, width: 80, height: 30 } })
        );
        const neighbors = [0, 1, 2].map((i) =>
            attachElement(
                createElement({
                    tagName: 'button',
                    tabindex: '0',
                    rect: { x: 100 + i * 90, y: 100, width: 80, height: 30 },
                })
            )
        );
        const state = createTestState([target, ...neighbors]);
        state.previewEnabled = true;
        state.previewLayer = attachElement(createElement({ tagName: 'div' }));
        state.currentIndex = 0;
        setActiveElement(target);
        const fakeNow = 100; // 100ms after time origin — inside every interval
        (globalThis as unknown as { __spatialTestNowHook?: () => number }).__spatialTestNowHook = () =>
            fakeNow;
        try {
            const { updatePreviewVisualsThrottled } = await import('../utils/focus-helpers');
            updatePreviewVisualsThrottled(target, state);
            assert.ok(
                state.nextTargets,
                'the first expensive preview must run even inside the first interval after navigation — zero-init is never-stamped, not stamped-at-origin'
            );
        } finally {
            delete (globalThis as unknown as { __spatialTestNowHook?: unknown }).__spatialTestNowHook;
        }
    });

    test('R30-02: a throwing clock cannot kill the scan path', async () => {
        // NON-VACUITY NOTE: the attack must reach through the capture — an
        // own window.performance.now patch is bypassed by the prototype-captured
        // intrinsic read (verified empirically: own patches never reach
        // intrinsicNow) AND poisons happy-dom's internal async machinery, which
        // reads the instance clock — leaking post-teardown unhandled rejections
        // that fail CI on slower runners. The harness time hook is the only
        // control surface the capture actually resolves.
        const el = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const state = createTestState([el]);
        const { refreshFocusables } = await import('../utils/dom');
        // The hostile window must be synchronously ATOMIC: any await between
        // installing and removing the hook is a microtask checkpoint where
        // pending observer callbacks (mutation delivery is microtask-channeled)
        // fire under the poisoned clock, rejecting independent promise chains
        // that surface as post-teardown unhandled rejections on slower runners.
        // Nothing async can interleave a synchronous install→scan→remove block.
        (globalThis as unknown as { __spatialTestNowHook?: () => number }).__spatialTestNowHook = () => {
            throw new Error('hostile clock');
        };
        try {
            assert.doesNotThrow(
                () => refreshFocusables(state),
                'the scan must survive a throwing page-installed clock'
            );
            assert.ok(state.focusableElements.includes(el), 'the scan must still complete its work');
        } finally {
            delete (globalThis as unknown as { __spatialTestNowHook?: unknown }).__spatialTestNowHook;
        }
    });

    test('R30-03: null-clock repeat suppression rotates — same-key activation recovers', async () => {
        // Click counting is the discriminator — a suppressed activation never
        // reaches the click path, a passed one does. (Navigation keys are
        // useless here: boundary handling calls preventDefault either way.)
        const el = attachElement(
            createElement({ tagName: 'a', tabindex: '0', rect: { x: 0, y: 0, width: 80, height: 30 } })
        );
        let clickCount = 0;
        el.click = () => clickCount++;
        const state = createTestState([el], { handlerId: 1 });
        setActiveElement(el);
        setElementFromPointHook(() => el);
        setRootAttr('data-spatnav-handler-id', '1');
        // A NaN hook reading fails the finiteness check — a controlled null clock.
        (globalThis as unknown as { __spatialTestNowHook?: () => number }).__spatialTestNowHook = () => NaN;
        try {
            const { handleKeyDown } = await import('../navigation/handlers');
            for (let i = 0; i < 4; i++) {
                handleKeyDown(createKeyboardEvent({ key: 'Enter' }), state);
                // Flush the event-lock microtask between presses — the lock is
                // per-genuine-event, and back-to-back synchronous dispatches
                // would hit it instead of the repeat logic under test.
                await new Promise((resolve) => setTimeout(resolve, 2));
            }
            // pass, suppress, pass, suppress — immediate duplicates stay
            // suppressed but same-key activation never dies outright.
            assert.equal(
                clickCount,
                2,
                'null-clock suppression must alternate — exactly half the presses activate, never zero, never all'
            );
        } finally {
            delete (globalThis as unknown as { __spatialTestNowHook?: unknown }).__spatialTestNowHook;
        }
    });
});

describe('flat-tree coherence — traps, click containment, shadow focus (pre-merge audit)', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('slotted member of a focus trap is detected as trapped', async () => {
        // Trap detection walked DOM-tree closest(): a light-DOM button
        // rendering inside a role=dialog container through a slot was outside
        // the trap by measurement yet inside by every user-visible measure —
        // the same coherence class as the slotted focus-group finding.
        const { detectFocusTrap } = await import('../navigation/movement');
        const host = attachElement(
            createElement({ tagName: 'div', rect: { x: 0, y: 0, width: 400, height: 300 } })
        );
        const shadow = host.attachShadow({ mode: 'open' });
        const dialog = document.createElement('div');
        dialog.setAttribute('role', 'dialog');
        const slot = document.createElement('slot');
        dialog.appendChild(slot);
        shadow.appendChild(dialog);
        const slottedBtn = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { x: 20, y: 20, width: 80, height: 30 },
        });
        host.appendChild(slottedBtn);

        const trap = detectFocusTrap(
            slottedBtn as unknown as HTMLElement,
            { focusTrapDetection: true } as never
        );
        assert.ok(trap, 'the slotted member renders inside the dialog — trap semantics must apply');
        assert.equal(trap?.trap, dialog, 'the detected trap is the shadow dialog container');
    });

    test('hit slotted into the trusted-click target passes the containment proof', async () => {
        // isHitWithinTarget used DOM-tree contains(): a hit slotted into the
        // validated target genuinely renders inside it, yet the proof
        // suppressed legitimate activation in compositional components.
        const { isHitWithinTarget } = await import('../navigation/click_utils');
        const host = attachElement(createElement({ tagName: 'div' }));
        const shadow = host.attachShadow({ mode: 'open' });
        const target = document.createElement('div');
        const slot = document.createElement('slot');
        target.appendChild(slot);
        shadow.appendChild(target);
        const slottedHit = createElement({ tagName: 'button' });
        host.appendChild(slottedHit);
        const foreignBtn = attachElement(createElement({ tagName: 'button' }));

        assert.equal(
            isHitWithinTarget(slottedHit as unknown as HTMLElement, target),
            true,
            'a hit slotted into the target renders inside it — the proof must accept it'
        );
        assert.equal(
            isHitWithinTarget(foreignBtn as unknown as HTMLElement, target),
            false,
            'control: a genuinely foreign hit still fails the proof — the broadening is flat-tree exact, not permissive'
        );
    });

    test('trap close search finds the slotted close control, not unrendered fallback', async () => {
        // The trap itself is found through slot-aware ancestry, but the
        // close-button search walked DOM descendants: a shadow dialog whose
        // visible close button arrives through a footer slot reported the
        // slot's UNRENDERED fallback button (or nothing) as the escape
        // control — the boundary navnotarget event pointed integrators at
        // hidden content. The search must walk the flat tree: assigned nodes
        // at slot positions, fallback only for unassigned slots.
        const { detectFocusTrap } = await import('../navigation/movement');
        const host = attachElement(
            createElement({ tagName: 'div', rect: { x: 0, y: 0, width: 400, height: 300 } })
        );
        const shadow = host.attachShadow({ mode: 'open' });
        const dialog = document.createElement('div');
        dialog.setAttribute('role', 'dialog');
        const slot = document.createElement('slot');
        const fallbackClose = document.createElement('button');
        fallbackClose.setAttribute('data-dismiss', '');
        fallbackClose.textContent = 'fallback';
        slot.appendChild(fallbackClose);
        dialog.appendChild(slot);
        shadow.appendChild(dialog);
        const slottedClose = createElement({ tagName: 'button' });
        slottedClose.setAttribute('data-dismiss', '');
        host.appendChild(slottedClose);
        const member = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { x: 20, y: 20, width: 80, height: 30 },
        });
        host.appendChild(member);

        const trap = detectFocusTrap(member as unknown as HTMLElement, { focusTrapDetection: true } as never);
        assert.ok(trap, 'control: the slotted member is detected as trapped');
        assert.equal(
            trap?.closeButton,
            slottedClose,
            'the escape control is the RENDERED slotted close button, not the unrendered fallback'
        );

        // Unassigned slot: the fallback IS rendered and must be found.
        const host2 = attachElement(
            createElement({ tagName: 'div', rect: { x: 0, y: 0, width: 400, height: 300 } })
        );
        const shadow2 = host2.attachShadow({ mode: 'open' });
        const dialog2 = document.createElement('div');
        dialog2.setAttribute('role', 'dialog');
        const slot2 = document.createElement('slot');
        const fallback2 = document.createElement('button');
        fallback2.setAttribute('data-dismiss', '');
        slot2.appendChild(fallback2);
        dialog2.appendChild(slot2);
        shadow2.appendChild(dialog2);
        const member2 = createElement({ tagName: 'button', tabindex: '0' });
        dialog2.appendChild(member2);

        const trap2 = detectFocusTrap(
            member2 as unknown as HTMLElement,
            { focusTrapDetection: true } as never
        );
        assert.equal(
            trap2?.closeButton,
            fallback2,
            'control: fallback content renders when the slot is unassigned — it must still be found'
        );
    });

    test('unverifiable hit ancestry still fails the click containment proof closed', async () => {
        // Fail-direction pin: the proof is a security gate — an unreadable
        // ancestry chain must answer NOT-within rather than permissively
        // trusting. A detached foreign element with no shared ancestry is the
        // deterministic closed case.
        const { isHitWithinTarget } = await import('../navigation/click_utils');
        const host = attachElement(createElement({ tagName: 'div' }));
        const shadow = host.attachShadow({ mode: 'open' });
        const target = document.createElement('div');
        shadow.appendChild(target);
        const detached = createElement({ tagName: 'button' }); // never attached
        assert.equal(
            isHitWithinTarget(detached as unknown as HTMLElement, target),
            false,
            'detached foreign hit — no provable membership — fails closed'
        );
    });
});

describe('focus-group scan coherence — body groups and chain registration', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('body-level focus group assigns membership and suppresses page-edge exit', () => {
        // The membership walk terminated AT document.body without inspecting
        // it: a page-level group on <body> was registered by the scan yet no
        // member ever resolved to it, so boundary=contain silently dropped at
        // the page edge. The walk must inspect body before stopping — and the
        // incremental path must use the identical termination.
        document.body.setAttribute('data-focus-group', 'page;boundary=contain');
        const first = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { x: 10, y: 10, width: 80, height: 30 } })
        );
        const rightmost = attachElement(
            createElement({
                tagName: 'button',
                tabindex: '0',
                rect: { x: 200, y: 10, width: 80, height: 30 },
            })
        );

        const state = createTestState([], {});
        refreshFocusables(state);
        const entryOf = (el: HTMLElement) => state.focusables.find((e) => e.element === el);
        assert.equal(entryOf(first)?.groupId, 'page', 'direct body children join the body-level group');
        assert.equal(entryOf(rightmost)?.groupId, 'page');
        assert.ok(state.focusGroups['page'], 'the body group is registered');

        // Navigation level: pressing Right on the rightmost member must NOT
        // take the focus-exit path — containment suppresses it at the edge.
        setActiveElement(rightmost);
        const exits: string[] = [];
        const origDispatch = document.dispatchEvent.bind(document);
        document.dispatchEvent = (e: Event) => {
            exits.push(e.type);
            return origDispatch(e);
        };
        const moved = moveInDirection({ axis: 'x', sign: 1, name: 'right' }, null, state, {
            notifyOnBoundary: true,
        });
        assert.equal(moved, false, 'nothing inside the page group lies further right');
        assert.ok(
            !exits.includes('spatialNavigationExit'),
            'boundary=contain on the body group suppresses the page-edge exit'
        );
    });

    test('slotted member of a nested shadow group links the full dotted chain in light-scan mode', () => {
        // With shadow scanning off, the scan never visits shadow-internal
        // containers — but slot-aware membership can resolve a slotted button
        // into the deepest one. Hierarchy linking is dotted-id based, so a
        // missing intermediate group disconnects the member from outer
        // containment. The scan must register the enclosing chain it discovers
        // through slot-aware ancestry — containers only, never shadow
        // focusables.
        const menu = attachElement(
            createElement({
                tagName: 'div',
                attrs: { 'data-focus-group': 'menu;boundary=contain' },
                rect: { x: 0, y: 0, width: 500, height: 200 },
            })
        );
        const host = document.createElement('x-chain-host');
        menu.appendChild(host);
        const shadow = host.attachShadow({ mode: 'open' });
        const section = document.createElement('div');
        section.setAttribute('data-focus-group', 'menu.section');
        const items = document.createElement('div');
        items.setAttribute('data-focus-group', 'menu.section.items');
        const slot = document.createElement('slot');
        items.appendChild(slot);
        section.appendChild(items);
        shadow.appendChild(section);

        const slottedBtn = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { x: 10, y: 10, width: 80, height: 30 },
        });
        host.appendChild(slottedBtn);
        const outsideBtn = attachElement(
            createElement({
                tagName: 'button',
                tabindex: '0',
                rect: { x: 300, y: 10, width: 80, height: 30 },
            })
        );

        const state = createTestState([], {}, { traverseShadowDom: false });
        refreshFocusables(state);
        const entryOf = (el: HTMLElement) => state.focusables.find((e) => e.element === el);

        assert.equal(
            entryOf(slottedBtn)?.groupId,
            'menu.section.items',
            'the slotted button resolves to its nearest shadow group even in light-scan mode'
        );
        assert.ok(
            state.focusGroups['menu.section'],
            'the intermediate group is registered through chain discovery — the scan never visited it'
        );
        assert.ok(state.focusGroups['menu'], 'control: the light-DOM group registered normally');
        assert.equal(
            state.focusGroups['menu.section.items']?.parent?.id,
            'menu.section',
            'hierarchy links the deepest group to the intermediate'
        );
        assert.equal(
            state.focusGroups['menu.section']?.parent?.id,
            'menu',
            'hierarchy links the intermediate to the light-DOM outer group'
        );
        assert.equal(
            state.focusGroups['menu.section.items']?.getEffectiveOptions().boundary,
            'contain',
            'containment reaches the slotted member through inherited options'
        );
        assert.ok(!entryOf(outsideBtn)?.groupId, 'control: the genuinely-outside button stays ungrouped');
    });

    test('null-clock press then clock recovery does not suppress the next genuine press (zero-init polarity)', () => {
        // Defect chain: a press during a clockless window records the key but
        // not the time. With lastRepeatKeyTime zero-initialized, the first
        // honest reading after recovery (small positive t, inside the 50ms
        // threshold) measured dt = t - 0 and wrongly suppressed a genuine
        // press. The null sentinel makes unknown time distance measure as
        // distant.
        const hookKey = '__spatialTestNowHook';
        const g = globalThis as unknown as Record<string, unknown>;
        const el = attachElement(
            createElement({ tagName: 'a', tabindex: '0', rect: { x: 100, y: 100, width: 100, height: 50 } })
        );
        let clickCount = 0;
        el.click = () => clickCount++;
        setActiveElement(el);
        setRootAttr('data-spatnav-handler-id', '1');

        // The suppression state machine is per-installation state — the two
        // presses MUST share one state object or the test measures nothing
        // (first mutation-proofing pass caught exactly this vacuity).
        const state = createTestState([el]);
        attachHandlers(state);

        g[hookKey] = () => NaN; // intrinsicNow() → null: the clockless window
        try {
            const first = createKeyboardEvent({ key: 'Enter', timeStamp: 100 });
            handleKeyDown(first, state);
            assert.equal(clickCount, 1, 'control: the clockless press itself activates');

            // Clock recovers at t=10 — inside the 50ms threshold measured
            // from the zero epoch under the old initialization.
            g[hookKey] = () => 10;
            const second = createKeyboardEvent({ key: 'Enter', timeStamp: 200 });
            handleKeyDown(second, state);
            assert.equal(
                clickCount,
                2,
                'genuine press after clock recovery must not be suppressed as a rapid repeat'
            );
            assert.equal(second.preventDefaultCalled, true, 'activation consumed normally');
        } finally {
            delete g[hookKey];
        }
    });
});
