/**
 * Integration tests for main.ts content-script orchestrator.
 *
 * main.ts schedules initSpatialNavigation() one task after module load, gated behind
 * `process.env.NODE_ENV !== 'test'`. The test runner sets NODE_ENV=test (see
 * package.json), so importing main.ts here has no side effects and we drive
 * init explicitly.
 *
 * Because ESM modules are cached, all tests in this file share the same
 * module instance.
 */

import { test, describe, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
    setupDomEnv,
    teardownDomEnv,
    installBrowserBridge,
    removeAllBridges,
    attachElement,
    createElement,
    createTestState,
    setActiveElement,
} from './helpers/dom_env';
import { directionByName, getConfig } from '../core/config';
import { moveInDirection } from '../navigation/movement';
import { ensureOverlay } from '../core/overlay';
import type { InboundMessage } from '../messaging/types';
import type { SpatialNavState } from '../core/state';

let initSpatialNavigation: () => void;
let applyNativeConfigUpdate: (
    config: unknown,
    state: ReturnType<typeof createTestState>
) => Record<string, unknown> | null;
let handleNativeResponse: (message: InboundMessage, state: SpatialNavState) => void;

before(async () => {
    const mod = await import('../main');
    initSpatialNavigation = (mod as { initSpatialNavigation: () => void }).initSpatialNavigation;
    applyNativeConfigUpdate = (mod as { applyNativeConfigUpdate: typeof applyNativeConfigUpdate })
        .applyNativeConfigUpdate;
    handleNativeResponse = (mod as { handleNativeResponse: typeof handleNativeResponse })
        .handleNativeResponse;
});

describe('initSpatialNavigation — happy-path init', () => {
    beforeEach(() => {
        setupDomEnv();
        installBrowserBridge();
    });
    afterEach(() => {
        removeAllBridges();
        teardownDomEnv();
    });

    test('exposes window.spatialNavState after init', () => {
        initSpatialNavigation();
        const state = (window as unknown as { spatialNavState: unknown }).spatialNavState;
        assert.notEqual(state, undefined);
        assert.notEqual(state, null);
    });

    test('sets window.__SPATIAL_NAV_INIT_COMPLETE__', () => {
        initSpatialNavigation();
        const flag = (window as unknown as { __SPATIAL_NAV_INIT_COMPLETE__?: boolean })
            .__SPATIAL_NAV_INIT_COMPLETE__;
        assert.equal(flag, true);
    });

    test('installs window.navigate WICG polyfill', () => {
        initSpatialNavigation();
        const navFn = (window as unknown as { navigate?: unknown }).navigate;
        assert.equal(typeof navFn, 'function');
    });

    test('installs window.spatialNavDebug debug API', () => {
        initSpatialNavigation();
        const dbg = (window as unknown as { spatialNavDebug?: { move: unknown } }).spatialNavDebug;
        assert.notEqual(dbg, undefined);
        assert.equal(typeof dbg!.move, 'function');
    });

    test('installs legacy flutterFocusState deprecation alias', () => {
        initSpatialNavigation();
        const legacy = (window as unknown as Record<string, unknown>).flutterFocusState;
        assert.notEqual(legacy, undefined);
    });

    test('stamps handler-id attribute on documentElement', () => {
        initSpatialNavigation();
        const id = document.documentElement.getAttribute('data-spatnav-handler-id');
        assert.notEqual(id, null);
    });

    test('attaches Element.prototype.spatialNavigationSearch / focusableAreas polyfills', () => {
        initSpatialNavigation();
        const elProto = window.Element.prototype as unknown as {
            spatialNavigationSearch?: unknown;
            focusableAreas?: unknown;
            getSpatialNavigationContainer?: unknown;
        };
        assert.equal(typeof elProto.spatialNavigationSearch, 'function');
        assert.equal(typeof elProto.focusableAreas, 'function');
        assert.equal(typeof elProto.getSpatialNavigationContainer, 'function');
    });
});

describe('native navigate command modality', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('navigate marks trusted host hardware input in state and on the overlay host', () => {
        const state = createTestState([], {}, { visibilityMode: 'hardware-nav-only' });
        state.handlerId = 1;
        document.documentElement.setAttribute('data-spatnav-handler-id', '1');
        state.lastReportedModality = 'touch';
        ensureOverlay(state.config, state);

        handleNativeResponse({ type: 'navigate', direction: 'down' }, state);

        assert.equal(state.lastReportedModality, 'hardware-nav');
        assert.equal(
            document.getElementById('spatnav-focus-host')?.getAttribute('data-modality'),
            'hardware-nav'
        );
    });

    test('invalid navigate direction does not flip modality', () => {
        const state = createTestState([], {}, { visibilityMode: 'hardware-nav-only' });
        state.handlerId = 1;
        document.documentElement.setAttribute('data-spatnav-handler-id', '1');
        state.lastReportedModality = 'touch';
        ensureOverlay(state.config, state);

        handleNativeResponse({ type: 'navigate', direction: 'sideways' }, state);

        assert.equal(state.lastReportedModality, 'touch');
        assert.equal(document.getElementById('spatnav-focus-host')?.getAttribute('data-modality'), 'touch');
    });
});

describe('pageshow re-init debounce', () => {
    beforeEach(() => {
        setupDomEnv();
        installBrowserBridge();
    });
    afterEach(() => {
        removeAllBridges();
        teardownDomEnv();
    });

    test('pageshow event triggers re-init logic without throwing', () => {
        initSpatialNavigation();
        // Dispatch a pageshow — the debounce gate should accept the first one.
        const evt = new window.Event('pageshow', { bubbles: false, cancelable: false });
        assert.doesNotThrow(() => window.dispatchEvent(evt));
    });

    test('untrusted synthetic pageshow cannot force a re-init rescan', () => {
        initSpatialNavigation();
        const state = (
            window as unknown as {
                spatialNavState: { perf?: { refreshCount: number } };
            }
        ).spatialNavState;
        const baseline = state.perf?.refreshCount ?? 0;

        // Force the expensive re-init branch, then prove an explicitly
        // untrusted pageshow does not enter it.
        document.getElementById('spatnav-focus-host')?.remove();
        const synthetic = new window.Event('pageshow', { bubbles: false, cancelable: false });
        Object.defineProperty(synthetic, 'isTrusted', { value: false });
        window.dispatchEvent(synthetic);
        assert.equal(state.perf?.refreshCount ?? 0, baseline);

        // happy-dom does not populate isTrusted; undefined models the existing
        // test environment while real browser pageshow events are trusted.
        window.dispatchEvent(new window.Event('pageshow', { bubbles: false, cancelable: false }));
        assert.equal((state.perf?.refreshCount ?? 0) > baseline, true);
    });

    test('stale pageshow listener cannot restamp an older handler id', () => {
        initSpatialNavigation();
        const firstId = document.documentElement.getAttribute('data-spatnav-handler-id');
        initSpatialNavigation();
        const secondId = document.documentElement.getAttribute('data-spatnav-handler-id');
        assert.ok(firstId);
        assert.ok(secondId);
        assert.notEqual(firstId, secondId);

        // Force the re-init branch. Without the stale-listener guard, the first
        // installation's pageshow listener runs before the current one and
        // restamps the DOM with its older id, disabling the current key handler.
        document.getElementById('spatnav-focus-host')?.remove();
        window.dispatchEvent(new window.Event('pageshow', { bubbles: false, cancelable: false }));

        assert.equal(document.documentElement.getAttribute('data-spatnav-handler-id'), secondId);
    });
    test('foreign stamp observed on pageshow permanently latches off repair rights', async () => {
        // page-tamperable-installation-identity round-5 regression: the pageshow
        // handler's foreign-stamp branch must route through the latch-aware
        // guard — otherwise a world could observe the current installation's
        // stamp there without ever latching, leaving mayRepairInstallation open
        // to a later replay of its own recorded id.
        initSpatialNavigation();
        initSpatialNavigation();
        const newestId = document.documentElement.getAttribute('data-spatnav-handler-id');
        assert.ok(newestId);

        const installation = await import('../utils/installation');
        assert.equal(
            installation.mayRepairInstallation(Number(newestId)),
            true,
            'sanity: newest install is repair-eligible before tampering'
        );

        // Page rewrites the stamp to a foreign id, then a genuine pageshow
        // fires. The listener observes the foreign stamp — exactly once is
        // enough to latch permanently.
        document.documentElement.setAttribute('data-spatnav-handler-id', '99999999');
        window.dispatchEvent(new window.Event('pageshow', { bubbles: false, cancelable: false }));

        assert.equal(
            installation.mayRepairInstallation(Number(newestId)),
            false,
            'one foreign-stamp observation on the pageshow path ends repair rights'
        );

        // Even restoring the world's own stamp must not restore them.
        document.documentElement.setAttribute('data-spatnav-handler-id', String(newestId));
        document.getElementById('spatnav-focus-host')?.remove();
        window.dispatchEvent(new window.Event('pageshow', { bubbles: false, cancelable: false }));
        assert.equal(
            installation.mayRepairInstallation(Number(newestId)),
            false,
            'restoring the stamp never re-enables repair'
        );
    });

    test('missing handler stamp after a document swap is repaired by the newest same-world install', () => {
        initSpatialNavigation();
        initSpatialNavigation();
        const newestId = document.documentElement.getAttribute('data-spatnav-handler-id');
        assert.ok(newestId);

        // Model the document side of a swap: both the handler stamp and the
        // overlay host vanish while the window-level listeners survive.
        document.documentElement.removeAttribute('data-spatnav-handler-id');
        document.getElementById('spatnav-focus-host')?.remove();
        window.dispatchEvent(new window.Event('pageshow', { bubbles: false, cancelable: false }));

        assert.equal(document.documentElement.getAttribute('data-spatnav-handler-id'), newestId);
    });
});

describe('visibilitychange handler', () => {
    beforeEach(() => {
        setupDomEnv();
        installBrowserBridge();
    });
    afterEach(() => {
        removeAllBridges();
        teardownDomEnv();
    });

    test('responds to visibilitychange without throwing', () => {
        initSpatialNavigation();
        const evt = new window.Event('visibilitychange', { bubbles: false, cancelable: false });
        assert.doesNotThrow(() => document.dispatchEvent(evt));
    });
});

describe('spatnav-clear-suppress / spatnav-engage-overlay event handlers', () => {
    beforeEach(() => {
        setupDomEnv();
        installBrowserBridge();
    });
    afterEach(() => {
        removeAllBridges();
        teardownDomEnv();
    });

    test('spatnav-clear-suppress dispatch does not throw', () => {
        initSpatialNavigation();
        const evt = new window.CustomEvent('spatnav-clear-suppress', {
            detail: { reason: 'manual' },
        });
        assert.doesNotThrow(() => window.dispatchEvent(evt));
    });

    test('spatnav-engage-overlay dispatch does not throw', () => {
        initSpatialNavigation();
        const evt = new window.CustomEvent('spatnav-engage-overlay', { detail: {} });
        assert.doesNotThrow(() => window.dispatchEvent(evt));
    });

    test('page-dispatched host bridge events are rate-limited', () => {
        initSpatialNavigation();
        const state = (
            window as unknown as {
                spatialNavState: {
                    focusables: unknown[];
                    focusableElements: unknown[];
                    perf: { refreshCount: number };
                };
            }
        ).spatialNavState;
        let fakeNow = 1_000_000;
        (globalThis as unknown as { __spatialTestNowHook?: () => number }).__spatialTestNowHook = () =>
            fakeNow;
        try {
            // Force the engage path to need a refresh on every unthrottled dispatch.
            state.focusables = [];
            state.focusableElements = [];
            const before = state.perf.refreshCount;
            document.dispatchEvent(new window.CustomEvent('spatnav-engage-overlay', { detail: {} }));
            const afterFirst = state.perf.refreshCount;

            state.focusables = [];
            state.focusableElements = [];
            document.dispatchEvent(new window.CustomEvent('spatnav-engage-overlay', { detail: {} }));
            assert.equal(
                state.perf.refreshCount,
                afterFirst,
                'same-tick duplicate bridge event must not rescan'
            );

            fakeNow += 501;
            state.focusables = [];
            state.focusableElements = [];
            document.dispatchEvent(new window.CustomEvent('spatnav-engage-overlay', { detail: {} }));
            // The bridge event is accepted after the rate-limit interval, but the
            // EMPTY-result rescan is cooldown-gated (round 6): on a page with no
            // focusables the scan outcome cannot change between mutations, so a
            // hostile focusable-free page must not turn 2Hz bridge events into
            // perpetual full scans. Within the cooldown the scan is skipped.
            assert.equal(
                state.perf.refreshCount,
                afterFirst,
                'empty-result rescan must be suppressed inside the cooldown window'
            );

            fakeNow += 5001;
            state.focusables = [];
            state.focusableElements = [];
            document.dispatchEvent(new window.CustomEvent('spatnav-engage-overlay', { detail: {} }));
            assert.ok(
                state.perf.refreshCount > afterFirst,
                'empty-result rescan runs again once the cooldown elapses'
            );
            assert.ok(afterFirst >= before, 'first bridge event reached the handler');
        } finally {
            delete (globalThis as unknown as { __spatialTestNowHook?: unknown }).__spatialTestNowHook;
        }
    });
});

describe('native configUpdate application', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => {
        (globalThis as { spatialNavConfig?: unknown }).spatialNavConfig = undefined;
        (globalThis as { flutterSpatialNavConfig?: unknown }).flutterSpatialNavConfig = undefined;
        teardownDomEnv();
    });

    test('wrapNavigation patch updates the authoritative state config and affects movement', () => {
        const left = attachElement(
            createElement({ tagName: 'button', rect: { x: 50, y: 100, width: 80, height: 30 } })
        );
        const right = attachElement(
            createElement({ tagName: 'button', rect: { x: 800, y: 100, width: 80, height: 30 } })
        );
        const state = createTestState([left, right], {}, { wrapNavigation: false });

        const validated = applyNativeConfigUpdate({ wrapNavigation: true }, state);
        assert.ok(validated);
        assert.equal(state.config.wrapNavigation, true);

        setActiveElement(right);
        const moved = moveInDirection(directionByName.right, null, state, { notifyOnBoundary: false });
        assert.equal(moved, true, 'native config patch must affect the next scoring decision');
        assert.equal(document.activeElement, left);
    });

    test('observer lifecycle follows native observeMutations/observeVirtualContainers/enableAria patches', () => {
        const button = attachElement(createElement({ tagName: 'button', rect: { width: 80, height: 30 } }));
        const state = createTestState([button]);
        let mutationDisconnected = 0;
        let sentinelDisconnected = 0;
        state.mutationObserver = {
            disconnect: () => mutationDisconnected++,
        } as unknown as MutationObserver;
        state.virtualSentinelObserver = {
            disconnect: () => sentinelDisconnected++,
        } as unknown as IntersectionObserver;
        state.virtualContainers = [button];

        applyNativeConfigUpdate(
            { observeMutations: false, observeVirtualContainers: false, enableAria: true },
            state
        );

        assert.equal(mutationDisconnected, 1);
        assert.equal(state.mutationObserver, null);
        assert.equal(sentinelDisconnected, 1);
        assert.equal(state.virtualSentinelObserver, null);
        assert.deepEqual(state.virtualContainers, []);
        assert.ok(state.announcer, 'enableAria patch installs the live-region announcer');
    });

    test('nested focusGroups patch deep-merges sibling defaults and triggers a rescan', () => {
        const button = attachElement(createElement({ tagName: 'button', rect: { width: 80, height: 30 } }));
        const state = createTestState([button]);
        const before = state.perf.refreshCount;

        const validated = applyNativeConfigUpdate({ focusGroups: { enabled: false } }, state);

        assert.ok(validated);
        assert.equal(state.config.focusGroups.enabled, false);
        assert.equal(
            state.config.focusGroups.boundaryBehavior,
            'exit',
            'sibling default survives nested patch'
        );
        assert.ok(state.perf.refreshCount > before, 'config application performs a bounded rescan');
    });

    test('native patches never round-trip through page-controlled config slots', () => {
        const g = globalThis as Record<string, unknown>;
        const priorWrapped = g.wrappedJSObject;
        const pageSide: Record<string, unknown> = {};
        let pageReads = 0;
        let pageWrites = 0;
        Object.defineProperty(pageSide, 'spatialNavConfig', {
            configurable: true,
            get() {
                pageReads++;
                return { wrapNavigation: false };
            },
            set() {
                pageWrites++;
            },
        });

        try {
            g.wrappedJSObject = pageSide;
            const button = attachElement(
                createElement({ tagName: 'button', rect: { width: 80, height: 30 } })
            );
            const state = createTestState([button], {}, { wrapNavigation: false });

            const validated = applyNativeConfigUpdate({ wrapNavigation: true }, state);

            assert.ok(validated);
            assert.equal(state.config.wrapNavigation, true, 'host patch reaches authoritative state');
            assert.equal(pageReads, 0, 'runtime application must not read page-controlled config');
            assert.equal(pageWrites, 0, 'runtime application must not write page-controlled config');

            assert.equal(
                getConfig().wrapNavigation,
                true,
                'extension-owned native layer survives the initialization-time config reread'
            );

            applyNativeConfigUpdate({ observeMutations: false }, state);
            assert.equal(
                state.config.wrapNavigation,
                true,
                'positive control: later patches preserve earlier native config layers'
            );
            assert.equal(state.config.observeMutations, false);
        } finally {
            if (priorWrapped === undefined) delete g.wrappedJSObject;
            else g.wrappedJSObject = priorWrapped;
        }
    });
});

describe('idempotency: init called twice is safe', () => {
    beforeEach(() => {
        setupDomEnv();
        installBrowserBridge();
    });
    afterEach(() => {
        removeAllBridges();
        teardownDomEnv();
    });

    test('second init does not throw and __SPATIAL_NAV_INIT_COUNT__ increments', () => {
        initSpatialNavigation();
        const firstCount = (window as unknown as { __SPATIAL_NAV_INIT_COUNT__?: number })
            .__SPATIAL_NAV_INIT_COUNT__;
        initSpatialNavigation();
        const secondCount = (window as unknown as { __SPATIAL_NAV_INIT_COUNT__?: number })
            .__SPATIAL_NAV_INIT_COUNT__;
        assert.ok((secondCount ?? 0) > (firstCount ?? 0));
    });
});

describe('pageshow debounce + visibility branches', () => {
    beforeEach(() => {
        setupDomEnv();
        installBrowserBridge();
    });
    afterEach(() => {
        removeAllBridges();
        teardownDomEnv();
    });

    test('two pageshow events within 100ms — second is debounced', async () => {
        initSpatialNavigation();
        const evt = new window.Event('pageshow', { bubbles: false, cancelable: false });
        window.dispatchEvent(evt);
        window.dispatchEvent(evt); // second within debounce window
        // Both pageshows are handled (the second debounced); init stays complete
        // and is not torn down or re-run from scratch.
        assert.equal(
            (window as unknown as { __SPATIAL_NAV_INIT_COMPLETE__?: boolean }).__SPATIAL_NAV_INIT_COMPLETE__,
            true
        );
    });

    test('visibilitychange with document.hidden=true triggers suppressOverlay branch', () => {
        initSpatialNavigation();
        Object.defineProperty(window.document, 'hidden', { value: true, configurable: true });
        const evt = new window.Event('visibilitychange', { bubbles: false, cancelable: false });
        assert.doesNotThrow(() => document.dispatchEvent(evt));
        // Reset hidden for subsequent tests.
        Object.defineProperty(window.document, 'hidden', { value: false, configurable: true });
    });

    test('page-dispatched spatialNavigationExit is outbound-only and cannot suppress the overlay', () => {
        initSpatialNavigation();
        const state = (window as unknown as { spatialNavState: { overlaySuppressed: boolean } })
            .spatialNavState;
        state.overlaySuppressed = false;
        const evt = new window.Event('spatialNavigationExit', {
            bubbles: false,
            cancelable: false,
        });
        assert.doesNotThrow(() => document.dispatchEvent(evt));
        assert.equal(
            state.overlaySuppressed,
            false,
            'host notification events are not an unauthenticated inbound command channel'
        );
    });

    test('window.blur dispatches → suppressOverlay branch', () => {
        initSpatialNavigation();
        const evt = new window.Event('blur', { bubbles: false, cancelable: false });
        assert.doesNotThrow(() => window.dispatchEvent(evt));
    });
});
