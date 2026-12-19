/**
 * Tests for utils/dom.ts — focus on under-covered branches:
 * shadow DOM traversal, virtual-scroll detection + sentinels, accessibility
 * announcer, simulatePointerEvents, focusInitialElement, refreshAttributes,
 * getAccessibleDescription, describeElement.
 *
 * Shadow-DOM coverage drives the bulk of the file's missed branches; happy-dom
 * supports `attachShadow({mode:'open'})` and `slot.assignedElements` natively.
 */

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
    detectVirtualContainers,
    attachVirtualScrollSentinels,
    setupAccessibilityAnnouncer,
    announce,
    getAccessibleDescription,
    describeElement,
    getActiveElement,
    refreshFocusables,
    simulatePointerEvents,
    focusInitialElement,
    insertEntry,
    removeEntry,
    refreshAttributes,
    MAX_FOCUSABLE_NODES,
    MAX_VIRTUAL_CONTAINERS,
} from '../utils/dom';
import {
    setupDomEnv,
    teardownDomEnv,
    createElement,
    attachElement,
    createTestState,
    createShadowHost,
    installFakeIntersectionObserver,
    setActiveElement,
    stampRect,
    type IntersectionRecorder,
} from './helpers/dom_env';
import type { SpatialNavConfig } from '../core/config';

describe('findFocusablesDeep (via refreshFocusables with traverseShadowDom)', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('flat light-DOM focusables — shadow path bypassed when disabled', () => {
        attachElement(createElement({ tagName: 'button', text: 'one', rect: { width: 80, height: 30 } }));
        attachElement(createElement({ tagName: 'button', text: 'two', rect: { width: 80, height: 30 } }));
        const state = createTestState([], {}, { traverseShadowDom: false });
        refreshFocusables(state);
        assert.equal(state.focusableCount, 2);
    });

    test('discovers focusables inside open shadow root when traverseShadowDom is true', () => {
        const { host, shadow } = createShadowHost();
        stampRect(host);
        const innerBtn = host.ownerDocument!.createElement('button');
        innerBtn.textContent = 'shadow-btn';
        innerBtn.setAttribute('data-id', 'sd1');
        stampRect(innerBtn);
        (shadow as unknown as { appendChild: (n: unknown) => void }).appendChild(innerBtn);

        const state = createTestState([], {}, { traverseShadowDom: true });
        refreshFocusables(state);

        const foundIds = state.focusableElements.map((el) => el.getAttribute('data-id') ?? '');
        assert.ok(foundIds.includes('sd1'), 'shadow descendant must be discovered');
    });

    test('cycle guard: visited shadow root is not revisited', () => {
        const { host, shadow } = createShadowHost();
        stampRect(host);
        const a = host.ownerDocument!.createElement('button');
        a.textContent = 'a';
        stampRect(a);
        (shadow as unknown as { appendChild: (n: unknown) => void }).appendChild(a);

        const state = createTestState([], {}, { traverseShadowDom: true });
        refreshFocusables(state);
        // No infinite loop / duplicate — at most one entry for the shadow button.
        const count = state.focusableElements.filter((e) => e.textContent === 'a').length;
        assert.equal(count, 1);
    });

    test('slot flattening: assignedElements are reachable when focusable', () => {
        // Build a host with a <slot>, and assign light-DOM children to it.
        const { host, shadow } = createShadowHost('<slot></slot>');
        stampRect(host);
        const slotted = host.ownerDocument!.createElement('button');
        slotted.textContent = 'slotted-button';
        stampRect(slotted);
        (host as unknown as { appendChild: (n: unknown) => void }).appendChild(slotted);
        // Reference shadow so happy-dom keeps it alive across the test
        void shadow;
        const state = createTestState([], {}, { traverseShadowDom: true });
        refreshFocusables(state);

        // The light-DOM-side button is reachable via standard light-DOM querySelectorAll
        // OR via the slot-flattening branch. Either path counts.
        const labels = state.focusableElements.map((el) => el.textContent || '');
        assert.ok(labels.includes('slotted-button'));
    });

    test('shadow recursion is depth-capped without hanging or recursing indefinitely', () => {
        let host = attachElement(createElement({ tagName: 'div', rect: { width: 100, height: 100 } }));
        for (let i = 0; i < 24; i++) {
            const shadow = host.attachShadow({ mode: 'open' });
            const next = document.createElement('div');
            stampRect(next);
            shadow.appendChild(next);
            host = next;
        }
        const deepestShadow = host.attachShadow({ mode: 'open' });
        const tooDeep = document.createElement('button');
        stampRect(tooDeep);
        deepestShadow.appendChild(tooDeep);

        const state = createTestState([], {}, { traverseShadowDom: true });
        assert.doesNotThrow(() => refreshFocusables(state));
        assert.equal(
            state.focusableElements.includes(tooDeep),
            false,
            'content beyond the bounded shadow depth is not trusted/scanned'
        );
    });

    test('aria-hidden on a shadow host excludes focusables inside its open shadow root', () => {
        const { host, shadow } = createShadowHost();
        stampRect(host);
        host.setAttribute('aria-hidden', 'true');
        const inner = document.createElement('button');
        stampRect(inner);
        shadow.appendChild(inner);

        const state = createTestState([], {}, { traverseShadowDom: true });
        refreshFocusables(state);

        assert.equal(state.focusableElements.includes(inner), false);
    });

    test('a focus group on the shadow host owns focusables inside its open shadow root', () => {
        const { host, shadow } = createShadowHost();
        stampRect(host);
        host.setAttribute('data-focus-group', 'outer;boundary=contain');
        const inner = document.createElement('button');
        stampRect(inner);
        shadow.appendChild(inner);

        const state = createTestState([], {}, { traverseShadowDom: true });
        refreshFocusables(state);

        const entry = state.focusables.find((item) => item.element === inner);
        assert.equal(entry?.groupId, 'outer');
        assert.ok(state.focusGroups.outer?.members.includes(entry!), 'shadow child registered in host group');
    });

    test('focus-group containers inside shadow roots are discovered during the same bounded scan', () => {
        const { host, shadow } = createShadowHost();
        stampRect(host);
        const group = document.createElement('div');
        group.setAttribute('data-focus-group', 'shadow.group');
        const inner = document.createElement('button');
        inner.setAttribute('tabindex', '0');
        stampRect(inner);
        group.appendChild(inner);
        shadow.appendChild(group);

        const state = createTestState([], {}, { traverseShadowDom: true });
        refreshFocusables(state);
        assert.ok(state.focusGroups['shadow.group'], 'shadow group container registered');
    });
});

describe('detectVirtualContainers', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('returns [] when observeVirtualContainers is off', () => {
        const list = detectVirtualContainers({
            observeVirtualContainers: false,
            virtualContainerSelectors: ['.list'],
        });
        assert.deepEqual(list, []);
    });

    test('returns [] when no selectors are provided', () => {
        const list = detectVirtualContainers({
            observeVirtualContainers: true,
            virtualContainerSelectors: [],
        });
        assert.deepEqual(list, []);
    });

    test('finds containers by selector and dedups', () => {
        const a = attachElement(createElement({ className: 'list', id: 'L1' }));
        attachElement(createElement({ className: 'list', id: 'L2' }));
        void a;
        const list = detectVirtualContainers({
            observeVirtualContainers: true,
            virtualContainerSelectors: ['.list', '.list'],
        });
        assert.equal(list.length, 2, 'duplicates from repeated selector are deduped');
    });

    test('skips invalid CSS selectors silently', () => {
        attachElement(createElement({ className: 'list' }));
        const list = detectVirtualContainers({
            observeVirtualContainers: true,
            virtualContainerSelectors: ['::invalid::', '.list'],
        });
        assert.equal(list.length, 1, 'valid selector still resolves');
    });

    test('matches across multiple distinct selectors, in document order', () => {
        attachElement(createElement({ className: 'alpha', id: 'A' }));
        attachElement(createElement({ className: 'beta', id: 'B' }));
        const list = detectVirtualContainers({
            observeVirtualContainers: true,
            virtualContainerSelectors: ['.alpha', '.beta'],
        });
        assert.deepEqual(
            list.map((el) => el.id),
            ['A', 'B'],
            'combined selector matched both patterns in one bounded walk'
        );
    });
    test('caps instrumented virtual containers to bound sentinel observer cost', () => {
        for (let i = 0; i < MAX_VIRTUAL_CONTAINERS + 4; i++) {
            const container = attachElement(createElement({ tagName: 'div' }));
            container.setAttribute('data-virtualized', '');
        }
        const containers = detectVirtualContainers({
            observeVirtualContainers: true,
            virtualContainerSelectors: ['[data-virtualized]'],
        });
        assert.equal(containers.length, MAX_VIRTUAL_CONTAINERS);
    });
});

describe('attachVirtualScrollSentinels', () => {
    let recorder: IntersectionRecorder;

    beforeEach(() => {
        setupDomEnv();
        recorder = installFakeIntersectionObserver();
    });
    afterEach(() => {
        recorder.restore();
        teardownDomEnv();
    });

    test('no-op when observeVirtualContainers is off', () => {
        const state = createTestState(
            [],
            {},
            { observeVirtualContainers: false, virtualContainerSelectors: ['.list'] }
        );
        attachElement(createElement({ className: 'list' }));
        attachVirtualScrollSentinels(state);
        assert.equal(recorder.instances.length, 0);
    });

    test('observes 3 sentinels (first/middle/last) when container has ≥3 children', () => {
        const container = attachElement(createElement({ className: 'list' }));
        for (let i = 0; i < 5; i++) {
            const child = createElement({ tagName: 'div', text: `c${i}` });
            (container as unknown as { appendChild: (n: unknown) => void }).appendChild(child);
        }
        const state = createTestState(
            [],
            {},
            { observeVirtualContainers: true, virtualContainerSelectors: ['.list'] }
        );
        attachVirtualScrollSentinels(state);
        assert.equal(recorder.lastObserver?.observed.length, 3);
    });

    test('observes 1-2 sentinels for short lists', () => {
        const container = attachElement(createElement({ className: 'list' }));
        const onlyChild = createElement({ tagName: 'div', text: 'only' });
        (container as unknown as { appendChild: (n: unknown) => void }).appendChild(onlyChild);
        const state = createTestState(
            [],
            {},
            { observeVirtualContainers: true, virtualContainerSelectors: ['.list'] }
        );
        attachVirtualScrollSentinels(state);
        assert.equal(recorder.lastObserver?.observed.length, 1);
    });

    test('disconnects the previous observer when re-attaching', () => {
        const container = attachElement(createElement({ className: 'list' }));
        for (let i = 0; i < 5; i++) {
            const child = createElement({ tagName: 'div', text: `c${i}` });
            (container as unknown as { appendChild: (n: unknown) => void }).appendChild(child);
        }
        const state = createTestState(
            [],
            {},
            { observeVirtualContainers: true, virtualContainerSelectors: ['.list'] }
        );
        attachVirtualScrollSentinels(state);
        const first = recorder.lastObserver;
        attachVirtualScrollSentinels(state);
        assert.equal(first?.disconnected, true);
        // A new observer was created on the second attach.
        assert.ok(recorder.lastObserver !== first);
    });
});

describe('setupAccessibilityAnnouncer + announce', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('no-op when enableAria is false', () => {
        const state = createTestState([], {}, { enableAria: false });
        setupAccessibilityAnnouncer(state);
        assert.equal(state.announcer, null);
    });

    test('creates an aria-live=polite region when enabled', () => {
        const state = createTestState([], {}, { enableAria: true });
        setupAccessibilityAnnouncer(state);
        assert.notEqual(state.announcer, null);
        assert.equal(state.announcer!.getAttribute('aria-live'), 'polite');
        assert.equal(state.announcer!.getAttribute('role'), 'status');
    });

    test('reuses an existing #spatnav-announcer element', () => {
        const pre = createElement({ id: 'spatnav-announcer' });
        attachElement(pre);
        const state = createTestState([], {}, { enableAria: true });
        setupAccessibilityAnnouncer(state);
        assert.equal(state.announcer, pre);
    });

    test('announce is a no-op without announcer or enableAria', () => {
        const state = createTestState([], {}, { enableAria: false });
        announce('hello', state);
        assert.equal(state.announcer, null);
    });

    test('announce sets aria-live priority then writes message after rAF', async () => {
        const state = createTestState([], {}, { enableAria: true });
        setupAccessibilityAnnouncer(state);
        announce('moved up', state, 'assertive');
        assert.equal(state.announcer!.getAttribute('aria-live'), 'assertive');
        // The textContent assignment is deferred via requestAnimationFrame — let it run.
        await new Promise((r) => setTimeout(r, 0));
        assert.equal(state.announcer!.textContent, 'moved up');
    });
});

describe('getAccessibleDescription / describeElement', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('aria-label takes precedence over text content', () => {
        const el = createElement({
            tagName: 'button',
            text: 'inner text',
            attrs: { 'aria-label': 'real-label' },
        });
        const desc = getAccessibleDescription(el, { verboseDescriptions: false });
        assert.match(desc, /real-label/);
    });

    test('aria-labelledby resolves to referenced element textContent', () => {
        const label = attachElement(createElement({ id: 'lbl', text: 'External label' }));
        const el = attachElement(createElement({ tagName: 'button', attrs: { 'aria-labelledby': 'lbl' } }));
        void label;
        const desc = getAccessibleDescription(el, { verboseDescriptions: false });
        assert.match(desc, /External label/);
    });

    test('verbose mode appends role name in parens', () => {
        const el = createElement({ tagName: 'button', text: 'click me' });
        const desc = getAccessibleDescription(el, { verboseDescriptions: true });
        assert.match(desc, /\(button\)/);
    });

    test('falls back to tagName when no name and not verbose', () => {
        // Empty button — no aria, no text, no title → falls back to role name.
        const el = createElement({ tagName: 'button' });
        const desc = getAccessibleDescription(el, { verboseDescriptions: false });
        assert.equal(desc, 'button');
    });

    test('appends title when not duplicate of name', () => {
        const el = createElement({
            tagName: 'a',
            text: 'visible text',
            href: '#',
            attrs: { title: 'extra-tooltip' },
        });
        const desc = getAccessibleDescription(el, { verboseDescriptions: false });
        assert.match(desc, /extra-tooltip/);
        assert.match(desc, /visible text/);
    });

    test('returns empty string for empty input', () => {
        const desc = getAccessibleDescription(null as unknown as HTMLElement, {});
        assert.equal(desc, '');
    });

    test('describeElement returns tag#id.classes("text") shape', () => {
        const el = createElement({
            tagName: 'div',
            id: 'foo',
            className: 'bar baz qux',
            text: 'hello',
        });
        const out = describeElement(el);
        assert.match(out, /^div#foo\.bar\.baz/);
        assert.match(out, /"hello"/);
    });

    test('describeElement returns empty for null', () => {
        assert.equal(describeElement(null), '');
    });
});

describe('getActiveElement', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('returns null when body is the active element', () => {
        // happy-dom defaults activeElement to body.
        assert.equal(getActiveElement(), null);
    });

    test('returns the focused element when one is focused', () => {
        const btn = attachElement(createElement({ tagName: 'button', tabindex: '0' }));
        setActiveElement(btn);
        const active = getActiveElement();
        assert.equal(active, btn);
    });

    test('descends through open shadow roots to the deepest active element', () => {
        const host = attachElement(createElement({ tagName: 'div', tabindex: '0' }));
        const shadow = host.attachShadow({ mode: 'open' });
        const inner = document.createElement('button');
        shadow.appendChild(inner);
        inner.focus();

        assert.equal(document.activeElement, host);
        assert.equal(getActiveElement(), inner);
    });
});

describe('simulatePointerEvents', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('dispatches mouseout/leave on old and mouseover/enter/move on new', () => {
        const fired: string[] = [];
        const a = attachElement(createElement({ tagName: 'button' }));
        const b = attachElement(createElement({ tagName: 'button' }));
        for (const ev of ['mouseout', 'mouseleave']) {
            a.addEventListener(ev, () => fired.push(`a:${ev}`));
        }
        for (const ev of ['mouseover', 'mouseenter', 'mousemove']) {
            b.addEventListener(ev, () => fired.push(`b:${ev}`));
        }
        simulatePointerEvents(a, b);
        assert.ok(fired.includes('a:mouseout'));
        assert.ok(fired.includes('a:mouseleave'));
        assert.ok(fired.includes('b:mouseover'));
        assert.ok(fired.includes('b:mouseenter'));
        assert.ok(fired.includes('b:mousemove'));
    });

    test('handles null old element (no dispatch)', () => {
        const fired: string[] = [];
        const b = attachElement(createElement({ tagName: 'button' }));
        b.addEventListener('mouseover', () => fired.push('over'));
        simulatePointerEvents(null, b);
        assert.deepEqual(fired, ['over']);
    });

    test('handles null new element (no dispatch)', () => {
        const fired: string[] = [];
        const a = attachElement(createElement({ tagName: 'button' }));
        a.addEventListener('mouseout', () => fired.push('out'));
        simulatePointerEvents(a, null);
        assert.deepEqual(fired, ['out']);
    });

    test('swallows dispatch errors silently', () => {
        const exploding = {
            dispatchEvent: () => {
                throw new Error('boom');
            },
        } as unknown as Element;
        // Must not throw.
        simulatePointerEvents(exploding, exploding);
    });
});

describe('focusInitialElement', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('returns false with empty focusables', () => {
        const state = createTestState();
        assert.equal(focusInitialElement(true, state), false);
    });

    test('returns false when not forced and something is already active', () => {
        const a = attachElement(createElement({ tagName: 'button', tabindex: '0' }));
        const b = attachElement(createElement({ tagName: 'button', tabindex: '0' }));
        setActiveElement(b);
        const state = createTestState([a]);
        assert.equal(focusInitialElement(false, state), false);
    });

    test('focuses the first entry when forced', () => {
        const a = attachElement(createElement({ tagName: 'button', tabindex: '0' }));
        const state = createTestState([a]);
        assert.equal(focusInitialElement(true, state), true);
        assert.equal(getActiveElement(), a);
    });

    test('falls back to plain focus() when focus({preventScroll}) throws', () => {
        const a = attachElement(createElement({ tagName: 'button', tabindex: '0' }));
        // Override focus to throw on the first call with options, then succeed.
        let callCount = 0;
        const orig = a.focus.bind(a);
        (a as { focus: (opts?: FocusOptions) => void }).focus = (opts?: FocusOptions) => {
            callCount++;
            if (callCount === 1 && opts?.preventScroll) {
                throw new Error('preventScroll unsupported');
            }
            orig(opts);
        };
        const state = createTestState([a]);
        assert.equal(focusInitialElement(true, state), true);
        assert.equal(callCount, 2, 'second-try fallback fires');
    });

    test('returns false when both focus attempts throw', () => {
        const a = attachElement(createElement({ tagName: 'button', tabindex: '0' }));
        (a as { focus: () => void }).focus = () => {
            throw new Error('detached');
        };
        const state = createTestState([a]);
        assert.equal(focusInitialElement(true, state), false);
    });
});

describe('insertEntry / removeEntry / refreshAttributes', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('insertEntry adds a new focusable and reindexes', () => {
        const a = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const state = createTestState([a]);
        const b = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        insertEntry(b, state);
        assert.equal(state.focusableCount, 2);
        assert.equal(state.focusables[1]!.element, b);
    });

    test('insertEntry preserves document order for a newly focusable earlier sibling', () => {
        const later = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const state = createTestState([later]);
        const earlier = createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } });
        document.body.insertBefore(earlier, later);

        insertEntry(earlier, state);

        assert.deepEqual(state.focusableElements, [earlier, later]);
    });

    test('focus-group membership preserves document order on incremental insertion', () => {
        const groupContainer = attachElement(createElement({ tagName: 'div' }));
        groupContainer.setAttribute('data-focus-group', 'ordered;enterMode=first');
        const later = createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } });
        groupContainer.appendChild(later);
        const state = createTestState([later]);
        refreshFocusables(state);

        const earlier = createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } });
        groupContainer.insertBefore(earlier, later);
        insertEntry(earlier, state);

        const members = state.focusGroups.ordered?.members.map((entry) => entry.element);
        assert.deepEqual(members, [earlier, later]);
        assert.equal(state.focusGroups.ordered?.getPreferredEntry()?.element, earlier);
    });

    test('insertEntry does not merge members from duplicate focus-group containers', () => {
        const firstWrap = attachElement(createElement({ tagName: 'div' }));
        firstWrap.setAttribute('data-focus-group', 'dup-inc');
        const firstButton = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { width: 80, height: 30 },
        });
        firstWrap.appendChild(firstButton);

        const secondWrap = attachElement(createElement({ tagName: 'div' }));
        secondWrap.setAttribute('data-focus-group', 'dup-inc');

        const state = createTestState();
        refreshFocusables(state);
        assert.equal(state.focusGroups['dup-inc']?.element, firstWrap);

        const secondButton = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { width: 80, height: 30 },
        });
        secondWrap.appendChild(secondButton);
        insertEntry(secondButton, state);

        const inserted = state.focusables.find((entry) => entry.element === secondButton);
        assert.ok(inserted, 'element itself remains focusable');
        assert.equal(inserted?.groupId, null, 'duplicate container member stays outside canonical group');
        assert.equal(
            state.focusGroups['dup-inc']?.members.some((entry) => entry.element === secondButton),
            false
        );
    });

    test('insertEntry skips invisible elements (display:none)', () => {
        const a = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const state = createTestState([a]);
        const hidden = attachElement(
            createElement({
                tagName: 'button',
                tabindex: '0',
                style: { display: 'none' },
                rect: { width: 80, height: 30 },
            })
        );
        insertEntry(hidden, state);
        assert.equal(state.focusableCount, 1, 'hidden element rejected');
    });

    test('removeEntry drops the indexed focusable and reindexes', () => {
        const a = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const b = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const state = createTestState([a, b]);
        removeEntry(0, state);
        assert.equal(state.focusableCount, 1);
        assert.equal(state.focusables[0]!.element, b);
    });

    test('removeEntry rejects out-of-range indices', () => {
        const a = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const state = createTestState([a]);
        removeEntry(99, state);
        assert.equal(state.focusableCount, 1);
        removeEntry(-1, state);
        assert.equal(state.focusableCount, 1);
    });

    test('refreshAttributes inserts a newly-focusable element on attribute mutation', () => {
        const a = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const state = createTestState([a]);
        const b = attachElement(createElement({ tagName: 'div', rect: { width: 80, height: 30 } }));
        // Initially not focusable — no tabindex, no role.
        b.setAttribute('role', 'button');
        b.setAttribute('tabindex', '0');
        const records = [
            {
                type: 'attributes',
                target: b,
                attributeName: 'tabindex',
            } as unknown as MutationRecord,
        ];
        refreshAttributes(state, records);
        assert.ok(state.focusableElements.includes(b), 'element with new focusable attribute is added');
    });

    test('refreshAttributes removes an element that became unfocusable', () => {
        const a = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const b = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const state = createTestState([a, b]);
        // Hide b — refreshAttributes must remove it.
        b.style.display = 'none';
        const records = [
            {
                type: 'attributes',
                target: b,
                attributeName: 'style',
            } as unknown as MutationRecord,
        ];
        refreshAttributes(state, records);
        assert.ok(!state.focusableElements.includes(b), 'hidden element removed');
    });

    test('refreshAttributes updates geometry for still-focusable elements', () => {
        const a = attachElement(
            createElement({
                tagName: 'button',
                tabindex: '0',
                rect: { x: 10, y: 10, width: 80, height: 30 },
            })
        );
        const state = createTestState([a]);
        // Mutate rect via override before triggering refreshAttributes.
        const newRect: DOMRect = {
            x: 50,
            y: 50,
            top: 50,
            left: 50,
            right: 130,
            bottom: 80,
            width: 80,
            height: 30,
            toJSON: () => ({}),
        };
        a.getBoundingClientRect = () => newRect;
        const records = [
            {
                type: 'attributes',
                target: a,
                attributeName: 'class',
            } as unknown as MutationRecord,
        ];
        refreshAttributes(state, records);
        assert.equal(state.focusables[0]!.left, 50);
    });

    test('refreshAttributes ignores aria-hidden=true ancestors', () => {
        const wrap = attachElement(createElement({ tagName: 'div' }));
        wrap.setAttribute('aria-hidden', 'true');
        const inner = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { width: 80, height: 30 },
        });
        (wrap as unknown as { appendChild: (n: unknown) => void }).appendChild(inner);
        const state = createTestState([]);
        const records = [
            {
                type: 'attributes',
                target: inner,
                attributeName: 'tabindex',
            } as unknown as MutationRecord,
        ];
        refreshAttributes(state, records);
        assert.equal(
            state.focusableElements.includes(inner as HTMLElement),
            false,
            'incremental path must match full-scan ancestor aria-hidden exclusion'
        );
    });

    test('aria-hidden cannot be bypassed by nesting beyond the bounded ancestor walk', () => {
        let container = attachElement(createElement({ tagName: 'div' }));
        container.setAttribute('aria-hidden', 'true');
        for (let i = 0; i < 140; i++) {
            const next = document.createElement('div');
            container.appendChild(next);
            container = next;
        }
        const deepButton = document.createElement('button');
        stampRect(deepButton);
        container.appendChild(deepButton);

        const state = createTestState();
        refreshFocusables(state);

        assert.equal(state.focusableElements.includes(deepButton), false);
    });

    test('refreshAttributes and insertEntry enforce the same minElementSize rule as full scans', () => {
        const tiny = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 4, height: 4 } })
        );
        const state = createTestState([], {}, { minElementSize: 8 });

        insertEntry(tiny, state);
        assert.equal(state.focusableElements.includes(tiny), false, 'insertEntry rejects undersized element');

        refreshAttributes(state, [
            { type: 'attributes', target: tiny, attributeName: 'tabindex' } as unknown as MutationRecord,
        ]);
        assert.equal(
            state.focusableElements.includes(tiny),
            false,
            'refreshAttributes rejects undersized element'
        );
    });

    test('insertEntry refuses growth beyond the focusable-entry cap', () => {
        const state = createTestState([]);
        state.focusables = Array.from({ length: MAX_FOCUSABLE_NODES }, () => ({}) as never);
        state.focusableElements = Array.from({ length: MAX_FOCUSABLE_NODES }, () =>
            document.createElement('button')
        );
        state.focusableCount = MAX_FOCUSABLE_NODES;
        const extra = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );

        insertEntry(extra, state);
        assert.equal(
            state.focusables.length,
            MAX_FOCUSABLE_NODES,
            'hostile mutation floods cannot grow the cache without bound'
        );
        assert.equal(state.focusableElements.includes(extra), false);
    });
});

describe('refreshFocusables — focus group + iframe + visibility paths', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('iframe support: iframes added when iframeSupport.enabled', () => {
        const ifr = attachElement(createElement({ tagName: 'iframe', rect: { width: 800, height: 600 } }));
        const state = createTestState([], {}, {
            iframeSupport: { enabled: true, selector: 'iframe', focusMethod: 'element' },
        } as Partial<SpatialNavConfig>);
        refreshFocusables(state);
        assert.ok(state.focusableElements.includes(ifr), 'iframe is included when iframeSupport.enabled');
    });

    test('focus group container is registered in state.focusGroups', () => {
        const wrap = attachElement(createElement({ tagName: 'div' }));
        wrap.setAttribute('data-focus-group', 'g1');
        const inner = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { width: 80, height: 30 },
        });
        (wrap as unknown as { appendChild: (n: unknown) => void }).appendChild(inner);
        const state = createTestState(
            [],
            {},
            { focusGroups: { enabled: true, defaultRules: {}, boundaryBehavior: 'exit' } }
        );
        refreshFocusables(state);
        assert.ok(state.focusGroups['g1'], 'group g1 registered');
    });

    test('duplicate focus-group ids do not merge separate containment containers', () => {
        const firstWrap = attachElement(createElement({ tagName: 'div' }));
        firstWrap.setAttribute('data-focus-group', 'dup');
        const firstButton = createElement({ tagName: 'button', rect: { width: 80, height: 30 } });
        firstWrap.appendChild(firstButton);

        const secondWrap = attachElement(createElement({ tagName: 'div' }));
        secondWrap.setAttribute('data-focus-group', 'dup');
        const secondButton = createElement({ tagName: 'button', rect: { width: 80, height: 30 } });
        secondWrap.appendChild(secondButton);

        const state = createTestState();
        refreshFocusables(state);

        const firstEntry = state.focusables.find((entry) => entry.element === firstButton);
        const secondEntry = state.focusables.find((entry) => entry.element === secondButton);
        assert.equal(firstEntry?.groupId, 'dup');
        assert.equal(
            secondEntry?.groupId,
            null,
            'later duplicate container must not join the first container boundary'
        );
        assert.equal(state.focusGroups.dup?.element, firstWrap);
    });

    test('enterMode=last memory is rebound to surviving entries and dropped for ineligible elements', () => {
        const wrap = attachElement(createElement({ tagName: 'div' }));
        wrap.setAttribute('data-focus-group', 'memory;enterMode=last');
        const button = createElement({ tagName: 'button', rect: { width: 80, height: 30 } });
        wrap.appendChild(button);

        const state = createTestState();
        refreshFocusables(state);
        const firstEntry = state.focusables.find((entry) => entry.element === button);
        assert.ok(firstEntry);
        state.focusGroups.memory!.updateLastFocused(firstEntry!);

        refreshFocusables(state);
        const rebound = state.focusGroups.memory?.lastFocused;
        assert.ok(rebound, 'same surviving element keeps memory');
        assert.equal(rebound?.element, button);
        assert.notEqual(rebound, firstEntry, 'memory is rebound to the fresh entry object');

        button.style.display = 'none';
        refreshFocusables(state);
        assert.equal(
            state.focusGroups.memory?.lastFocused === null,
            true,
            'hidden ineligible element loses memory'
        );
    });

    test('hidden + display:none elements are skipped', () => {
        const visible = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        attachElement(
            createElement({
                tagName: 'button',
                tabindex: '0',
                rect: { width: 80, height: 30 },
                style: { display: 'none' },
            })
        );
        attachElement(
            createElement({
                tagName: 'button',
                tabindex: '0',
                rect: { width: 80, height: 30 },
                style: { visibility: 'hidden' },
            })
        );
        const state = createTestState();
        refreshFocusables(state);
        assert.equal(state.focusableCount, 1);
        assert.equal(state.focusables[0]!.element, visible);
    });
});
