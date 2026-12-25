/**
 * Tests for utils/observer.ts — MutationObserver attach/detach + flush behaviour.
 *
 * Covers attachMutationObserver (config-off no-op, idempotent re-attach),
 * the mutation-buffer flush + debounce, needsFullRefresh matrix (childList
 * → true, aria-hidden/hidden/style/class/data-focus-group → true), framework
 * detection cache, and detachMutationObserver cleanup.
 *
 * The MutationObserver in happy-dom is real, but we manually pump the
 * observer's callback to keep tests deterministic.
 */

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
    attachMutationObserver,
    detachMutationObserver,
    markInternalAttributeMutation,
} from '../utils/observer';
import {
    setupDomEnv,
    teardownDomEnv,
    createElement,
    attachElement,
    createTestState,
} from './helpers/dom_env';

interface RecorderMO {
    callback: MutationCallback;
    observed: { target: Node; options: MutationObserverInit }[];
    disconnected: boolean;
}

let lastRecorder: RecorderMO | null = null;

function installRecordingMutationObserver(): {
    instances: RecorderMO[];
    restore(): void;
} {
    const g = globalThis as { MutationObserver: typeof MutationObserver };
    const orig = g.MutationObserver;
    const instances: RecorderMO[] = [];

    function FakeMO(this: RecorderMO, cb: MutationCallback) {
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        const self: RecorderMO = this;
        self.callback = cb;
        self.observed = [];
        self.disconnected = false;
        instances.push(self);
        lastRecorder = self;
    }
    (FakeMO as unknown as { prototype: object }).prototype = {
        observe(this: RecorderMO, target: Node, options: MutationObserverInit) {
            this.observed.push({ target, options });
        },
        disconnect(this: RecorderMO) {
            this.disconnected = true;
        },
        takeRecords() {
            return [];
        },
    };
    g.MutationObserver = FakeMO as unknown as typeof MutationObserver;

    return {
        instances,
        restore() {
            g.MutationObserver = orig;
            lastRecorder = null;
        },
    };
}

describe('attachMutationObserver', () => {
    let mo: ReturnType<typeof installRecordingMutationObserver>;

    beforeEach(() => {
        setupDomEnv();
        mo = installRecordingMutationObserver();
    });
    afterEach(() => {
        mo.restore();
        teardownDomEnv();
    });

    test('no-op when observeMutations is false', () => {
        const state = createTestState([], {}, { observeMutations: false });
        attachMutationObserver(state);
        assert.equal(mo.instances.length, 0);
        assert.equal(state.mutationObserver, null);
    });

    test('attaches with attributeFilter on the relevant attributes', () => {
        const state = createTestState([], {}, { observeMutations: true });
        attachMutationObserver(state);
        assert.equal(mo.instances.length, 1);
        const o = mo.instances[0]!;
        assert.equal(o.observed.length, 1);
        assert.deepEqual(o.observed[0]!.options.attributeFilter, [
            'style',
            'class',
            'disabled',
            'hidden',
            'aria-hidden',
            'inert',
            'open',
            'tabindex',
            'contenteditable',
            'href',
            'role',
            'aria-haspopup',
            'data-focus-group',
        ]);
    });

    test('stale installation observer disconnects instead of scanning after reinjection', () => {
        const state = createTestState([], { handlerId: 1 }, { observeMutations: true });
        document.documentElement.setAttribute('data-spatnav-handler-id', '2');
        attachMutationObserver(state);
        const observer = mo.instances[0]!;

        const obs = lastRecorder!;
        obs.callback([], obs as unknown as MutationObserver);

        assert.equal(observer.disconnected, true);
        assert.equal(state.mutationObserver, null);
    });

    test('idempotent — second call when observer already exists is a no-op', () => {
        const state = createTestState([], {}, { observeMutations: true });
        attachMutationObserver(state);
        const first = state.mutationObserver;
        attachMutationObserver(state);
        assert.equal(state.mutationObserver, first);
        assert.equal(mo.instances.length, 1);
    });
});

describe('flushMutations / needsFullRefresh matrix', () => {
    let mo: ReturnType<typeof installRecordingMutationObserver>;

    beforeEach(() => {
        setupDomEnv();
        mo = installRecordingMutationObserver();
    });
    afterEach(() => {
        mo.restore();
        teardownDomEnv();
    });

    function fireMutations(records: Partial<MutationRecord>[]): void {
        const obs = lastRecorder!;
        obs.callback(records as MutationRecord[], obs as unknown as MutationObserver);
    }

    test('childList mutation buffers and flushes after debounce', async () => {
        const a = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const state = createTestState([a], {}, { observeMutations: true, mutationDebounce: 5 });
        attachMutationObserver(state);
        const added = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const docFragment = window.document.createDocumentFragment();
        fireMutations([
            {
                type: 'childList',
                target: window.document.body,
                addedNodes: [added] as unknown as NodeList,
                removedNodes: docFragment.childNodes as unknown as NodeList,
            },
        ]);
        // Wait debounce + a tick for the framework-aware-refresh inline path.
        await new Promise((r) => setTimeout(r, 20));
        // After flush: focusableElements should include the new button.
        assert.ok(state.focusableElements.includes(added));
    });

    test('attribute-only mutations take the incremental path (no full refresh)', async () => {
        const a = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const state = createTestState([a], {}, { observeMutations: true, mutationDebounce: 5 });
        attachMutationObserver(state);
        // Toggle hidden on `a` — should mark unfocusable and remove.
        a.style.display = 'none';
        fireMutations([
            {
                type: 'attributes',
                target: a,
                attributeName: 'style',
            },
        ]);
        await new Promise((r) => setTimeout(r, 20));
        // refreshAttributes removes the now-hidden button.
        assert.ok(!state.focusableElements.includes(a));
    });

    test('mutations inside extension-owned overlay/announcer roots do not trigger a rescan', async () => {
        const announcer = attachElement(createElement({ tagName: 'div', id: 'spatnav-announcer' }));
        const injected = createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } });
        announcer.appendChild(injected);
        const state = createTestState([], {}, { observeMutations: true, mutationDebounce: 5 });
        state.announcer = announcer as unknown as HTMLElement;
        attachMutationObserver(state);
        const docFragment = window.document.createDocumentFragment();

        fireMutations([
            {
                type: 'childList',
                target: announcer,
                addedNodes: [injected] as unknown as NodeList,
                removedNodes: docFragment.childNodes as unknown as NodeList,
            },
        ]);
        await new Promise((r) => setTimeout(r, 20));

        assert.ok(
            !state.focusableElements.includes(injected as unknown as HTMLElement),
            'extension-internal live-region mutations stay out of the page mutation pipeline'
        );
    });

    test('extension-marked internal mutations never force a full scan (round 8)', async () => {
        // The internal mark exists to stop the extension's own transient writes
        // (scrollMargin, spatnav-pressed) from echoing into full DOM rescans.
        // Restored-state echoes are rechecked incrementally at trivial cost.
        const a = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const newcomer = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const state = createTestState([a], {}, { observeMutations: true, mutationDebounce: 5 });
        attachMutationObserver(state);

        markInternalAttributeMutation(a, 'style');
        fireMutations([{ type: 'attributes', target: a, attributeName: 'style' }]);
        await new Promise((r) => setTimeout(r, 20));

        // A full scan would have discovered the newcomer; incremental-only
        // processing must not. The marked element itself stays eligible.
        assert.ok(!state.focusableElements.includes(newcomer), 'internal echo must not force a full scan');
        assert.ok(state.focusableElements.includes(a), 'unchanged element survives the incremental recheck');
    });

    test('marks written in a clockless window cannot misdate into a live mark after recovery', async () => {
        // Polarity: a null-clock mark write is skipped entirely rather than
        // epoch-stamped. Discriminating signal: a NON-internal style mutation
        // escalates to a full scan (style can transitively affect siblings
        // through selectors); an internal leaf mutation stays incremental.
        // An epoch-stamped mark (expiry 50) misread as live at recovery t=10
        // would misclassify the genuine page mutation as internal — the
        // full scan would never run and transitive changes would go stale.
        const a = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const newcomer = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const state = createTestState([a], {}, { observeMutations: true, mutationDebounce: 5 });
        attachMutationObserver(state);

        const hookKey = '__spatialTestNowHook';
        const g = globalThis as unknown as Record<string, unknown>;
        g[hookKey] = () => NaN; // clockless window — the mark must not record
        try {
            markInternalAttributeMutation(a, 'style');

            // Recovery at a small controlled reading inside the mark window —
            // the exact misorder shape; genuine harness time is already past
            // 50ms and cannot reach it, so recovery stays hook-controlled.
            g[hookKey] = () => 10;
            fireMutations([{ type: 'attributes', target: a, attributeName: 'style' }]);
            await new Promise((r) => setTimeout(r, 20));

            assert.ok(
                state.focusableElements.includes(newcomer),
                'full scan must run: a mutation with no honest mark is page-driven, not echo'
            );
        } finally {
            delete g[hookKey];
        }
    });

    test('page mutations to internally-marked elements are not retroactively suppressed (round 8)', async () => {
        // Regression for internal-attribute-mutation-page-change-suppressed:
        // records carry no timestamp, so a genuine page mutation to the same
        // element+attribute inside the mark window is indistinguishable from
        // the extension echo. Dropping the record used to hide the change.
        const a = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const state = createTestState([a], {}, { observeMutations: true, mutationDebounce: 5 });
        attachMutationObserver(state);
        assert.ok(state.focusableElements.includes(a), 'sanity: initially eligible');

        // The extension marks the element, then the PAGE hides it for real.
        markInternalAttributeMutation(a, 'style');
        a.style.display = 'none';
        fireMutations([{ type: 'attributes', target: a, attributeName: 'style' }]);
        await new Promise((r) => setTimeout(r, 20));

        assert.ok(
            !state.focusableElements.includes(a),
            'genuine page change inside the mark window must still be processed'
        );
    });

    test('wrapper style mutation triggers a full refresh for descendant visibility', async () => {
        const wrap = attachElement(createElement({ tagName: 'div' }));
        const inner = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { width: 80, height: 30 },
        });
        (wrap as unknown as { appendChild: (n: unknown) => void }).appendChild(inner);
        const unrelated = attachElement(
            createElement({
                tagName: 'button',
                tabindex: '0',
                id: 'style-full-scan-newcomer',
                rect: { width: 80, height: 30 },
            })
        );
        const state = createTestState(
            [inner as unknown as HTMLElement],
            {},
            { observeMutations: true, mutationDebounce: 5 }
        );
        attachMutationObserver(state);

        wrap.setAttribute('style', 'display:none');
        // happy-dom has no layout engine, so model the real browser geometry
        // consequence of the wrapper becoming display:none.
        const zeroRect = {
            x: 0,
            y: 0,
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            width: 0,
            height: 0,
            toJSON: () => ({}),
        } as DOMRect;
        (inner as unknown as HTMLElement).getBoundingClientRect = () => zeroRect;
        fireMutations([{ type: 'attributes', target: wrap, attributeName: 'style' }]);
        await new Promise((r) => setTimeout(r, 20));

        assert.ok(
            !state.focusableElements.includes(inner as unknown as HTMLElement),
            'descendant hidden by the wrapper is removed'
        );
        assert.ok(
            state.focusableElements.includes(unrelated),
            'full scan semantics also pick up unrelated focusables'
        );
    });

    test('aria-hidden flip triggers a FULL refresh (not incremental)', async () => {
        const wrap = attachElement(createElement({ tagName: 'div' }));
        const inner = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { width: 80, height: 30 },
        });
        (wrap as unknown as { appendChild: (n: unknown) => void }).appendChild(inner);
        const state = createTestState(
            [inner as unknown as HTMLElement],
            {},
            { observeMutations: true, mutationDebounce: 5 }
        );
        attachMutationObserver(state);
        // Set aria-hidden on the wrapper.
        wrap.setAttribute('aria-hidden', 'true');
        fireMutations([{ type: 'attributes', target: wrap, attributeName: 'aria-hidden' }]);
        await new Promise((r) => setTimeout(r, 20));
        // Full refresh removes the inner button because its ancestor is aria-hidden.
        assert.ok(!state.focusableElements.includes(inner as unknown as HTMLElement));
    });

    test('data-focus-group mutation triggers a full refresh and discovers group hierarchy', async () => {
        const wrap = attachElement(createElement({ tagName: 'div' }));
        const inner = createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } });
        (wrap as unknown as { appendChild: (n: unknown) => void }).appendChild(inner);
        const state = createTestState(
            [inner as unknown as HTMLElement],
            {},
            { observeMutations: true, mutationDebounce: 5, focusGroups: { enabled: true } }
        );
        attachMutationObserver(state);

        wrap.setAttribute('data-focus-group', 'sidebar;boundary=contain');
        fireMutations([{ type: 'attributes', target: wrap, attributeName: 'data-focus-group' }]);
        await new Promise((r) => setTimeout(r, 20));

        assert.ok(state.focusGroups.sidebar, 'dynamic focus-group container is discovered');
        assert.equal(
            state.focusGroups.sidebar!.members.some((entry) => entry.element === inner),
            true,
            'existing descendant focusable is assigned to the new group'
        );
    });

    test('mutation-buffer overflow forces a full refresh instead of unbounded retention', async () => {
        const mutated = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const unrelatedNewcomer = attachElement(
            createElement({
                tagName: 'button',
                tabindex: '0',
                id: 'overflow-newcomer',
                rect: { width: 80, height: 30 },
            })
        );
        const state = createTestState([], {}, { observeMutations: true, mutationDebounce: 5 });
        attachMutationObserver(state);

        const records = Array.from({ length: 501 }, () => ({
            type: 'attributes',
            target: mutated,
            attributeName: 'class',
        }));
        fireMutations(records as Partial<MutationRecord>[]);
        await new Promise((r) => setTimeout(r, 20));

        assert.ok(state.focusableElements.includes(mutated), 'mutated element is discovered');
        assert.ok(
            state.focusableElements.includes(unrelatedNewcomer),
            'overflow fell back to a full scan, so an unrelated new focusable is also discovered'
        );
    });

    test('continuous mutations cannot starve refresh beyond the bounded extension window', async () => {
        const victim = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const state = createTestState([], {}, { observeMutations: true, mutationDebounce: 200 });
        attachMutationObserver(state);

        // R28 harness migration: production throttle arithmetic reads the
        // intrinsic monotonic clock, so the simulation drives time through
        // the controllable harness hook — own Date.now patches are inert by
        // design (that inertness IS the security property).
        let fakeNow = 10_000;
        (globalThis as unknown as { __spatialTestNowHook?: () => number }).__spatialTestNowHook = () =>
            fakeNow;
        try {
            fireMutations([{ type: 'attributes', target: victim, attributeName: 'class' }]);
            await new Promise((r) => setTimeout(r, 50));

            // Simulate a continuous mutation stream whose wall-clock start is now
            // beyond the maximum debounce extension. This second mutation must not
            // push the flush another full debounce interval into the future.
            fakeNow = 10_600;
            fireMutations([{ type: 'attributes', target: victim, attributeName: 'class' }]);
        } finally {
            delete (globalThis as unknown as { __spatialTestNowHook?: unknown }).__spatialTestNowHook;
        }

        await new Promise((r) => setTimeout(r, 170));
        assert.ok(
            state.focusableElements.includes(victim),
            'flush happened at the bounded first-mutation deadline rather than being starved'
        );
    });

    test('large attribute batches fall back to one full scan instead of hundreds of incremental splices', async () => {
        const target = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const unrelated = attachElement(
            createElement({
                tagName: 'button',
                tabindex: '0',
                id: 'large-batch-full-scan-newcomer',
                rect: { width: 80, height: 30 },
            })
        );
        const state = createTestState([target], {}, { observeMutations: true, mutationDebounce: 5 });
        attachMutationObserver(state);

        fireMutations(
            Array.from({ length: 17 }, () => ({
                type: 'attributes',
                target,
                attributeName: 'tabindex',
            })) as unknown as MutationRecord[]
        );
        await new Promise((r) => setTimeout(r, 20));

        assert.ok(
            state.focusableElements.includes(unrelated),
            'large attribute fanout uses full-scan semantics rather than per-record incremental updates'
        );
    });

    test('filters irrelevant attributes (only RELEVANT_ATTRIBUTES make it past the filter)', async () => {
        const a = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const state = createTestState([a], {}, { observeMutations: true, mutationDebounce: 5 });
        attachMutationObserver(state);
        fireMutations([
            // 'data-foo' is NOT in RELEVANT_ATTRIBUTES — should be filtered out.
            { type: 'attributes', target: a, attributeName: 'data-foo' },
        ]);
        await new Promise((r) => setTimeout(r, 20));
        // Element should still be in the focusableElements list.
        assert.ok(state.focusableElements.includes(a));
    });
});

describe('framework detection (frameworkAwareRefresh enabled)', () => {
    let mo: ReturnType<typeof installRecordingMutationObserver>;

    beforeEach(() => {
        setupDomEnv();
        mo = installRecordingMutationObserver();
    });
    afterEach(() => {
        mo.restore();
        teardownDomEnv();
        delete (window as unknown as { __REACT_DEVTOOLS_GLOBAL_HOOK__?: unknown })
            .__REACT_DEVTOOLS_GLOBAL_HOOK__;
        delete (window as unknown as { __VUE__?: unknown }).__VUE__;
    });

    test('caches detection on state.detectedFramework after first detect', async () => {
        // Stub React presence.
        (window as unknown as { __REACT_DEVTOOLS_GLOBAL_HOOK__?: unknown }).__REACT_DEVTOOLS_GLOBAL_HOOK__ =
            {};
        const a = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const state = createTestState(
            [a],
            {
                // createTestState defaults detectedFramework: false ("cached no-framework").
                // Override to undefined so detectFramework actually runs.
                detectedFramework: undefined as unknown as never,
            },
            {
                observeMutations: true,
                mutationDebounce: 5,
                frameworkAwareRefresh: true,
            }
        );
        attachMutationObserver(state);
        const obs = lastRecorder!;
        obs.callback(
            [{ type: 'attributes', target: a, attributeName: 'class' }] as unknown as MutationRecord[],
            obs as unknown as MutationObserver
        );
        // Allow debounce + microtask + setTimeout fallback.
        await new Promise((r) => setTimeout(r, 50));
        const adapter = state.detectedFramework as { name?: string } | false;
        assert.notEqual(adapter, false);
        assert.equal((adapter as { name: string }).name, 'React');
    });
});

describe('inert attribute observation (round 7)', () => {
    let mo: ReturnType<typeof installRecordingMutationObserver>;

    beforeEach(() => {
        setupDomEnv();
        mo = installRecordingMutationObserver();
    });
    afterEach(() => {
        mo.restore();
        teardownDomEnv();
    });

    test('inert is in the mutation observer attributeFilter', () => {
        const state = createTestState([], {}, { observeMutations: true });
        attachMutationObserver(state);
        const filter = mo.instances[0]?.observed[0]?.options?.attributeFilter as string[] | undefined;
        assert.ok(Array.isArray(filter), 'observer attached with an attribute filter');
        assert.ok(
            filter!.includes('inert'),
            'inert must be observed — toggles change descendant eligibility'
        );
    });

    test('inert attribute mutation forces a FULL refresh like aria-hidden', async () => {
        const wrapper = attachElement(createElement({ tagName: 'div', rect: { width: 400, height: 200 } }));
        const inner = createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } });
        wrapper.appendChild(inner);
        const state = createTestState([inner], {}, { observeMutations: true, mutationDebounce: 5 });
        attachMutationObserver(state);
        assert.ok(state.focusableElements.includes(inner), 'sanity: initially focusable');

        // Toggle inert on the wrapper, then pump the mutation.
        wrapper.setAttribute('inert', '');
        const obs = lastRecorder!;
        obs.callback(
            [{ type: 'attributes', target: wrapper, attributeName: 'inert' }] as unknown as MutationRecord[],
            obs as unknown as MutationObserver
        );
        await new Promise((r) => setTimeout(r, 30));
        assert.ok(
            !state.focusableElements.includes(inner),
            'inert wrapper must drop descendants from the focusable list without any unrelated mutation'
        );
    });
});

describe('observation root + ownership structure (round 10)', () => {
    let mo: ReturnType<typeof installRecordingMutationObserver>;

    beforeEach(() => {
        setupDomEnv();
        mo = installRecordingMutationObserver();
    });
    afterEach(() => {
        mo.restore();
        teardownDomEnv();
    });

    test('observer roots at documentElement, not body (R9-2)', () => {
        const state = createTestState([], {}, { observeMutations: true });
        attachMutationObserver(state);
        const obs = lastRecorder!;
        assert.equal(
            obs.observed[0]?.target,
            document.documentElement,
            'dialogs outside <body> must not escape open-transition observation'
        );
    });

    test('head-internal childList churn is filtered, attributes still observed (R9-2)', async () => {
        const a = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const newcomer = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const state = createTestState([a], {}, { observeMutations: true, mutationDebounce: 5 });
        attachMutationObserver(state);
        const obs = lastRecorder!;

        // childList inside <head> — filtered (no scan)
        obs.callback(
            [
                {
                    type: 'childList',
                    target: document.head,
                    addedNodes: [document.createElement('meta')],
                    removedNodes: [],
                },
            ] as unknown as MutationRecord[],
            obs as unknown as MutationObserver
        );
        await new Promise((r) => setTimeout(r, 25));
        assert.ok(!state.focusableElements.includes(newcomer), 'head childList must not trigger scans');

        // attribute record inside head — still relevant (dialog open coverage)
        const headDialog = document.createElement('dialog');
        document.head.appendChild(headDialog);
        obs.callback(
            [
                { type: 'attributes', target: headDialog, attributeName: 'open' },
            ] as unknown as MutationRecord[],
            obs as unknown as MutationObserver
        );
        await new Promise((r) => setTimeout(r, 25));
        assert.ok(
            state.focusableElements.includes(newcomer),
            'open attribute in head must force a full scan'
        );
        headDialog.remove();
    });

    test('page-planted dialog inside the overlay host is NOT filtered as extension-owned (R9-3)', async () => {
        const host = attachElement(createElement({ tagName: 'div' }));
        (host as HTMLElement).id = 'spatnav-focus-host';
        const a = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const newcomer = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const state = createTestState([a], {}, { observeMutations: true, mutationDebounce: 5 });
        state.overlayHost = host as HTMLElement;
        attachMutationObserver(state);
        const obs = lastRecorder!;

        // foreign attribute mutation targeting an element INSIDE the host —
        // under the old containment filter this was dropped as extension-owned
        const planted = document.createElement('dialog');
        host.appendChild(planted);
        obs.callback(
            [{ type: 'attributes', target: planted, attributeName: 'open' }] as unknown as MutationRecord[],
            obs as unknown as MutationObserver
        );
        await new Promise((r) => setTimeout(r, 25));
        assert.ok(
            state.focusableElements.includes(newcomer),
            'planted content inside the overlay host must not launder mutations (full scan expected)'
        );
    });

    test('announcer text updates remain exempt (control)', async () => {
        const announcer = attachElement(createElement({ tagName: 'div' }));
        (announcer as HTMLElement).id = 'spatnav-announcer';
        const a = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const newcomer = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const state = createTestState([a], {}, { observeMutations: true, mutationDebounce: 5 });
        state.announcer = announcer as HTMLElement;
        attachMutationObserver(state);
        const obs = lastRecorder!;

        const textNode = document.createTextNode('navigated');
        obs.callback(
            [
                { type: 'childList', target: announcer, addedNodes: [textNode], removedNodes: [] },
            ] as unknown as MutationRecord[],
            obs as unknown as MutationObserver
        );
        await new Promise((r) => setTimeout(r, 25));
        assert.ok(!state.focusableElements.includes(newcomer), 'announcer text writes must stay exempt');
    });
});

describe('ownership and escalation hardening (round 11)', () => {
    let mo: ReturnType<typeof installRecordingMutationObserver>;

    beforeEach(() => {
        setupDomEnv();
        mo = installRecordingMutationObserver();
    });
    afterEach(() => {
        mo.restore();
        teardownDomEnv();
    });

    test('fake page-planted <head> does not hijack the head filter (R10-02)', async () => {
        const a = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const newcomer = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const state = createTestState([a], {}, { observeMutations: true, mutationDebounce: 5 });
        attachMutationObserver(state);
        const obs = lastRecorder!;

        const fakeHead = attachElement(createElement({ tagName: 'head' }));
        obs.callback(
            [
                {
                    type: 'childList',
                    target: fakeHead,
                    addedNodes: [document.createElement('div')],
                    removedNodes: [],
                },
            ] as unknown as MutationRecord[],
            obs as unknown as MutationObserver
        );
        await new Promise((r) => setTimeout(r, 25));
        assert.ok(
            state.focusableElements.includes(newcomer),
            'mutations inside a fake head must NOT be filtered (full scan expected)'
        );
    });

    test('element nodes past index 8 do not launder announcer childList (R10-03)', async () => {
        const announcer = attachElement(createElement({ tagName: 'div' }));
        const a = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const newcomer = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const state = createTestState([a], {}, { observeMutations: true, mutationDebounce: 5 });
        state.announcer = announcer as HTMLElement;
        attachMutationObserver(state);
        const obs = lastRecorder!;

        // nine text nodes then an element at index 9 — over-cap lists must
        // fail toward foreign even though the first 8 are clean
        const nodes = Array.from({ length: 9 }, () => document.createTextNode('x'));
        nodes.push(document.createElement('dialog') as unknown as Text);
        obs.callback(
            [
                { type: 'childList', target: announcer, addedNodes: nodes, removedNodes: [] },
            ] as unknown as MutationRecord[],
            obs as unknown as MutationObserver
        );
        await new Promise((r) => setTimeout(r, 25));
        assert.ok(
            state.focusableElements.includes(newcomer),
            'over-cap or element-bearing announcer childList must not be exempt'
        );
    });

    test('escalation walk truncation escalates rather than fails silent (R10-04)', async () => {
        // container with >2000 non-focusable descendants then a focusable —
        // the truncated walk cannot prove absence, so it must escalate.
        const container = attachElement(createElement({ tagName: 'div' }));
        for (let i = 0; i < 2100; i++) {
            (container as unknown as { appendChild: (n: unknown) => void }).appendChild(
                document.createElement('span')
            );
        }
        const newcomer = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const state = createTestState([], {}, { observeMutations: true, mutationDebounce: 5 });
        attachMutationObserver(state);

        markInternalAttributeMutation(container, 'class');
        const obs = lastRecorder!;
        obs.callback(
            [
                { type: 'attributes', target: container, attributeName: 'class' },
            ] as unknown as MutationRecord[],
            obs as unknown as MutationObserver
        );
        await new Promise((r) => setTimeout(r, 30));
        assert.ok(
            state.focusableElements.includes(newcomer),
            'truncated escalation proofs must escalate, not stay incremental'
        );
    });
});

describe('internal-mark container escalation (round 9)', () => {
    let mo: ReturnType<typeof installRecordingMutationObserver>;

    beforeEach(() => {
        setupDomEnv();
        mo = installRecordingMutationObserver();
    });
    afterEach(() => {
        mo.restore();
        teardownDomEnv();
    });

    test('internal mark on a container of focusable descendants escalates to full refresh', async () => {
        // R8-3: the extension marks leaf-ish elements for feedback, but a mark
        // on a CONTAINER is indistinguishable from a page change affecting the
        // descendants — the per-target recheck cannot see them, so escalate.
        const container = attachElement(createElement({ tagName: 'div' }));
        const nested = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { width: 80, height: 30 },
        });
        (container as unknown as { appendChild: (n: unknown) => void }).appendChild(nested);
        const newcomer = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const state = createTestState(
            [nested as unknown as HTMLElement],
            {},
            { observeMutations: true, mutationDebounce: 5 }
        );
        attachMutationObserver(state);

        markInternalAttributeMutation(container, 'class');
        const obs = lastRecorder!;
        obs.callback(
            [
                { type: 'attributes', target: container, attributeName: 'class' },
            ] as unknown as MutationRecord[],
            obs as unknown as MutationObserver
        );
        await new Promise((r) => setTimeout(r, 30));
        assert.ok(
            state.focusableElements.includes(newcomer),
            'container-level internal mark must escalate to a full scan (newcomer discovered)'
        );
    });

    test('internal mark on a container with UNTRACKED focusable descendants escalates (R9-4)', async () => {
        // The round-9 tracked-only escalation missed this: the descendant is
        // display-none at scan time (never tracked), then a page class change
        // in the mark window reveals it. The broadened selector-match check
        // escalates regardless of tracked state.
        const container = attachElement(createElement({ tagName: 'div' }));
        const hidden = createElement({
            tagName: 'button',
            tabindex: '0',
            rect: { width: 80, height: 30 },
        });
        (hidden as HTMLElement).style.display = 'none';
        (container as unknown as { appendChild: (n: unknown) => void }).appendChild(hidden);
        const newcomer = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        // note: hidden is NOT in the tracked list — only the empty state
        const state = createTestState([], {}, { observeMutations: true, mutationDebounce: 5 });
        attachMutationObserver(state);

        markInternalAttributeMutation(container, 'class');
        const obs = lastRecorder!;
        obs.callback(
            [
                { type: 'attributes', target: container, attributeName: 'class' },
            ] as unknown as MutationRecord[],
            obs as unknown as MutationObserver
        );
        await new Promise((r) => setTimeout(r, 30));
        assert.ok(
            state.focusableElements.includes(newcomer),
            'untracked-descendant containers must escalate to a full scan'
        );
    });

    test('internal mark on a leaf stays incremental-only (negative control)', async () => {
        const leaf = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const newcomer = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const state = createTestState([leaf], {}, { observeMutations: true, mutationDebounce: 5 });
        attachMutationObserver(state);

        markInternalAttributeMutation(leaf, 'class');
        const obs = lastRecorder!;
        obs.callback(
            [{ type: 'attributes', target: leaf, attributeName: 'class' }] as unknown as MutationRecord[],
            obs as unknown as MutationObserver
        );
        await new Promise((r) => setTimeout(r, 30));
        assert.ok(
            !state.focusableElements.includes(newcomer),
            'leaf-level internal mark must NOT force a full scan — cost protection preserved'
        );
    });
});

describe('fieldset dynamic disabled toggle (round 8)', () => {
    let mo: ReturnType<typeof installRecordingMutationObserver>;

    beforeEach(() => {
        setupDomEnv();
        mo = installRecordingMutationObserver();
    });
    afterEach(() => {
        mo.restore();
        teardownDomEnv();
    });

    test('disabled mutation forces a full refresh, dropping fieldset descendants', async () => {
        // happy-dom lacks fieldset :disabled semantics, so emulate with a
        // wrapper whose class controls visibility — no. Instead: direct proof
        // that a 'disabled' attribute mutation takes the FULL path (not the
        // per-target incremental path) by observing a newcomer discovery.
        const a = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const newcomer = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const state = createTestState([a], {}, { observeMutations: true, mutationDebounce: 5 });
        attachMutationObserver(state);

        const fieldset = attachElement(createElement({ tagName: 'fieldset' }));
        fieldset.setAttribute('disabled', '');
        const obs = lastRecorder!;
        obs.callback(
            [
                { type: 'attributes', target: fieldset, attributeName: 'disabled' },
            ] as unknown as MutationRecord[],
            obs as unknown as MutationObserver
        );
        await new Promise((r) => setTimeout(r, 30));
        assert.ok(
            state.focusableElements.includes(newcomer),
            'disabled attribute mutation must force a full scan (newcomer discovered)'
        );
    });
});

describe('framework-deferred refresh staleness re-check (round 6)', () => {
    let mo: ReturnType<typeof installRecordingMutationObserver>;

    beforeEach(() => {
        setupDomEnv();
        mo = installRecordingMutationObserver();
    });
    afterEach(() => {
        mo.restore();
        teardownDomEnv();
    });

    test('deferred refresh is dropped when installation superseded before execution', async () => {
        const a = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        // Stamp the document so handlerId 1 is genuinely installed.
        document.documentElement.setAttribute('data-spatnav-handler-id', '1');

        // Capturing framework adapter: defers execution until the test decides.
        let deferredCallback: (() => void) | null = null;
        const capturingAdapter = {
            name: 'CaptureMock',
            detect: () => true,
            scheduleRefresh: (cb: () => void) => {
                deferredCallback = cb;
            },
        };

        const state = createTestState(
            [a],
            { handlerId: 1, detectedFramework: capturingAdapter as never },
            { observeMutations: true, mutationDebounce: 5, frameworkAwareRefresh: true }
        );
        attachMutationObserver(state);

        const added = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const obs = lastRecorder!;
        obs.callback(
            [
                {
                    type: 'childList',
                    target: window.document.body,
                    addedNodes: [added] as unknown as NodeList,
                    removedNodes: window.document.createDocumentFragment().childNodes as unknown as NodeList,
                },
            ] as unknown as MutationRecord[],
            obs as unknown as MutationObserver
        );

        // Wait past the debounce: the refresh is now captured by the framework
        // adapter but NOT yet executed.
        await new Promise((r) => setTimeout(r, 30));
        assert.notEqual(deferredCallback, null, 'sanity: framework scheduling captured the refresh');
        assert.ok(!state.focusableElements.includes(added), 'sanity: refresh has not run yet');

        // Supersede the installation AFTER scheduling but BEFORE execution.
        document.documentElement.setAttribute('data-spatnav-handler-id', '999');
        deferredCallback!();

        assert.ok(
            !state.focusableElements.includes(added),
            'superseded world must not execute the deferred refresh'
        );
    });

    test('deferred refresh executes normally when installation remains current', async () => {
        const a = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        document.documentElement.setAttribute('data-spatnav-handler-id', '1');

        let deferredCallback: (() => void) | null = null;
        const capturingAdapter = {
            name: 'CaptureMock',
            detect: () => true,
            scheduleRefresh: (cb: () => void) => {
                deferredCallback = cb;
            },
        };

        const state = createTestState(
            [a],
            { handlerId: 1, detectedFramework: capturingAdapter as never },
            { observeMutations: true, mutationDebounce: 5, frameworkAwareRefresh: true }
        );
        attachMutationObserver(state);

        const added = attachElement(
            createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } })
        );
        const obs = lastRecorder!;
        obs.callback(
            [
                {
                    type: 'childList',
                    target: window.document.body,
                    addedNodes: [added] as unknown as NodeList,
                    removedNodes: window.document.createDocumentFragment().childNodes as unknown as NodeList,
                },
            ] as unknown as MutationRecord[],
            obs as unknown as MutationObserver
        );

        await new Promise((r) => setTimeout(r, 30));
        assert.notEqual(deferredCallback, null);
        deferredCallback!();
        assert.ok(state.focusableElements.includes(added), 'current installation must refresh normally');
    });
});

describe('detachMutationObserver', () => {
    let mo: ReturnType<typeof installRecordingMutationObserver>;

    beforeEach(() => {
        setupDomEnv();
        mo = installRecordingMutationObserver();
    });
    afterEach(() => {
        mo.restore();
        teardownDomEnv();
    });

    test('disconnects observer and clears state.mutationObserver', () => {
        const state = createTestState([], {}, { observeMutations: true });
        attachMutationObserver(state);
        const obs = mo.instances[0]!;
        detachMutationObserver(state);
        assert.equal(obs.disconnected, true);
        assert.equal(state.mutationObserver, null);
    });

    test('idempotent — second call is a no-op', () => {
        const state = createTestState();
        detachMutationObserver(state);
        detachMutationObserver(state);
        assert.equal(state.mutationObserver, null);
    });
});
