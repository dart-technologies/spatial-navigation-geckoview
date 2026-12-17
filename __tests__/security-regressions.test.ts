/**
 * Regression tests for the external adversarial review findings.
 *
 * Each test names the finding id it covers:
 *  - trusted-click-deterministic-toctou
 *  - focus-cycle-full-rescan-amplification
 *  - menu-toggle-ancestor-click-redirection
 *  - fieldset-disabled-focusable-phantom (unit-testable portion)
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
} from './helpers/dom_env';
import { handleKeyDown, attachHandlers } from '../navigation/handlers';
import { refreshFocusables } from '../utils/dom';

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
        document.elementFromPoint = () => (substituted ? attacker : target);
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
        document.elementFromPoint = () => target;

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
        document.elementFromPoint = () => (substituted ? attacker : target);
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

        const realNow = Date.now;
        let fakeTime = 100_000;
        Date.now = () => fakeTime;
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
            Date.now = realNow;
        }
    });

    test('focus landing on a genuinely new eligible element still recovers', () => {
        const state = createTestState([]);
        attachHandlers(state);

        const realNow = Date.now;
        let fakeTime = 100_000;
        Date.now = () => fakeTime;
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
            Date.now = realNow;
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
        document.elementFromPoint = (px: number, py: number) => {
            // topmost = last painted
            for (let i = elements.length - 1; i >= 0; i--) {
                const r = elements[i]!;
                if (px >= r.x && px < r.x + r.w && py >= r.y && py < r.y + r.h) return r.el;
            }
            return null;
        };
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
        document.elementFromPoint = () => (planted ? plantedChild : target);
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
        document.elementFromPoint = (px: number, py: number) => {
            for (let i = elements.length - 1; i >= 0; i--) {
                const r = elements[i]!;
                if (px >= r.x && px < r.x + r.w && py >= r.y && py < r.y + r.h) return r.el;
            }
            return null;
        };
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
