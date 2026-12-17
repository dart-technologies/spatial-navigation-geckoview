/**
 * Tests for utils/intersection.ts — IntersectionObserver lifecycle for the
 * focusable cache. Covers syncIntersectionObserver (config-off detach, first
 * create vs re-sync, observe-throw recovery), observeNewElement / unobserveElement
 * null-state + try/catch limbs, detachIntersectionObserver idempotency, and the
 * orphaned-element branch in the IO callback.
 */

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
    syncIntersectionObserver,
    observeNewElement,
    unobserveElement,
    detachIntersectionObserver,
} from '../utils/intersection';
import {
    setupDomEnv,
    teardownDomEnv,
    createElement,
    attachElement,
    createTestState,
    installFakeIntersectionObserver,
    type IntersectionRecorder,
} from './helpers/dom_env';

describe('syncIntersectionObserver', () => {
    let recorder: IntersectionRecorder;

    beforeEach(() => {
        setupDomEnv();
        recorder = installFakeIntersectionObserver();
    });
    afterEach(() => {
        recorder.restore();
        teardownDomEnv();
    });

    test('detaches when observeIntersection is false', () => {
        const el = attachElement(createElement({ tagName: 'button', tabindex: '0' }));
        const state = createTestState([el], {}, { observeIntersection: false });
        // Pre-seed an observer to verify it gets detached.
        syncIntersectionObserver({
            ...state,
            config: { ...state.config, observeIntersection: true },
        } as unknown as typeof state);
        // Now toggle off and re-sync the original.
        const state2 = createTestState([el], {}, { observeIntersection: false });
        // Manually attach an observer object so we can confirm detach clears it.
        state2.intersectionObserver = recorder.lastObserver as unknown as IntersectionObserver;
        syncIntersectionObserver(state2);
        assert.equal(state2.intersectionObserver, null);
    });

    test('creates observer on first call when enabled', () => {
        const el = attachElement(createElement({ tagName: 'button', tabindex: '0' }));
        const state = createTestState([el], {}, { observeIntersection: true });
        syncIntersectionObserver(state);
        assert.notEqual(state.intersectionObserver, null);
        assert.equal(recorder.instances.length, 1);
        assert.equal(recorder.lastObserver?.observed.length, 1);
    });

    test('re-sync diff-syncs observations without disconnecting', () => {
        const el = attachElement(createElement({ tagName: 'button', tabindex: '0' }));
        const state = createTestState([el], {}, { observeIntersection: true });
        syncIntersectionObserver(state);
        const first = recorder.lastObserver;
        // Add a second element and re-sync.
        const el2 = attachElement(createElement({ tagName: 'button', tabindex: '0' }));
        state.focusableElements = [el, el2];
        syncIntersectionObserver(state);
        // Diff-sync: the observer is NOT disconnected, the already-observed
        // element is NOT re-observed, and only the new element is observed.
        // A disconnect + re-observe-all regenerated the initial entry batch
        // for the entire list on every refresh — the quadratic amplification.
        assert.equal(first?.disconnected, false);
        assert.equal(state.intersectionObserver, first as unknown as IntersectionObserver);
        assert.deepEqual(first?.observed, [el, el2]);
    });

    test('re-sync unobserves elements removed from the focusable list', () => {
        const el = attachElement(createElement({ tagName: 'button', tabindex: '0' }));
        const el2 = attachElement(createElement({ tagName: 'button', tabindex: '0' }));
        const state = createTestState([el, el2], {}, { observeIntersection: true });
        syncIntersectionObserver(state);
        const first = recorder.lastObserver;
        state.focusableElements = [el];
        syncIntersectionObserver(state);
        assert.deepEqual(first?.unobserved, [el2]);
        assert.equal(first?.disconnected, false);
    });

    test('unchanged re-sync performs zero observe/unobserve calls', () => {
        const el = attachElement(createElement({ tagName: 'button', tabindex: '0' }));
        const state = createTestState([el], {}, { observeIntersection: true });
        syncIntersectionObserver(state);
        const first = recorder.lastObserver;
        const observedBefore = first?.observed.length ?? 0;
        syncIntersectionObserver(state);
        syncIntersectionObserver(state);
        assert.equal(first?.observed.length, observedBefore, 'no redundant re-observation');
        assert.equal(first?.unobserved.length, 0);
    });

    test('orphaned entries are resolved through the element index, not indexOf', () => {
        const el = attachElement(createElement({ tagName: 'button', tabindex: '0' }));
        const state = createTestState([el], {}, { observeIntersection: true });
        syncIntersectionObserver(state);
        // Break the indexOf correlation the legacy callback depended on:
        // the entry exists in the WeakMap index but NOT in the raw array order
        // the linear scan used to correlate. The callback must still find it.
        state.focusableElements = [];
        const entry = state.focusableEntryByElement.get(el);
        assert.ok(entry, 'entry indexed by element');
        entry!.width = -999;
        recorder.trigger([{ target: el, isIntersecting: true }]);
        // updateEntryGeometry rewrites width from the element rect; -999 must be gone.
        assert.notEqual(entry!.width, -999, 'callback resolved the entry via the element index');
    });

    test('recreates observer when rootMargin or threshold config changes', () => {
        const el = attachElement(createElement({ tagName: 'button', tabindex: '0' }));
        const state = createTestState(
            [el],
            {},
            { observeIntersection: true, intersectionRootMargin: '200px' }
        );
        syncIntersectionObserver(state);
        const first = recorder.lastObserver;
        assert.equal(recorder.instances.length, 1);

        state.config = { ...state.config, intersectionRootMargin: '300px' };
        syncIntersectionObserver(state);

        assert.equal(recorder.instances.length, 2, 'immutable observer options require a new instance');
        assert.equal(first?.disconnected, true);
        assert.notEqual(state.intersectionObserver, first as unknown as IntersectionObserver);
        assert.equal(recorder.instances[1]!.options?.rootMargin, '300px');

        const second = recorder.lastObserver;
        state.config = { ...state.config, intersectionThreshold: 0.5 };
        syncIntersectionObserver(state);
        assert.equal(recorder.instances.length, 3, 'threshold changes also recreate the observer');
        assert.equal(second?.disconnected, true);
        assert.equal(recorder.instances[2]!.options?.threshold, 0.5);
    });

    test('staleness disconnect clears the tracked observation set', () => {
        const el = attachElement(createElement({ tagName: 'button', tabindex: '0' }));
        document.documentElement.setAttribute('data-spatnav-handler-id', '1');
        const state = createTestState([el], { handlerId: 1 }, { observeIntersection: true });
        syncIntersectionObserver(state);
        assert.equal(state.intersectionObserved.size, 1);

        // Supersede the installation, then deliver an entry: the callback must
        // disconnect AND drop the tracked set. Otherwise a post-repair re-sync
        // would skip re-observing every unchanged element — silently dead
        // geometry tracking.
        document.documentElement.setAttribute('data-spatnav-handler-id', '999');
        recorder.trigger([{ target: el, isIntersecting: true }]);
        assert.equal(state.intersectionObserver, null);
        assert.equal(state.intersectionObserved.size, 0, 'tracked set must be dropped with the disconnect');
    });

    test('invalid configured rootMargin falls back instead of disabling intersection tracking', () => {
        const el = attachElement(createElement({ tagName: 'button', tabindex: '0' }));
        const fake = (globalThis as { IntersectionObserver: typeof IntersectionObserver })
            .IntersectionObserver;
        function ValidatingIO(
            this: unknown,
            cb: IntersectionObserverCallback,
            options?: IntersectionObserverInit
        ) {
            if (options?.rootMargin === 'definitely-invalid') {
                throw new SyntaxError('Invalid rootMargin');
            }
            return Reflect.construct(fake, [cb, options], ValidatingIO);
        }
        ValidatingIO.prototype = fake.prototype;
        (globalThis as { IntersectionObserver: typeof IntersectionObserver }).IntersectionObserver =
            ValidatingIO as unknown as typeof IntersectionObserver;

        const state = createTestState(
            [el],
            {},
            {
                observeIntersection: true,
                intersectionRootMargin: 'definitely-invalid',
            }
        );
        syncIntersectionObserver(state);

        assert.notEqual(state.intersectionObserver, null, 'fallback observer was constructed');
        assert.equal(recorder.instances.length, 1, 'fallback observer was recorded');
        assert.equal(recorder.instances[0]!.options?.rootMargin, '200px');
    });

    test('swallows observe() throw silently', () => {
        const el = attachElement(createElement({ tagName: 'button', tabindex: '0' }));
        const state = createTestState([el], {}, { observeIntersection: true });
        syncIntersectionObserver(state);
        // Patch observer.observe to throw.
        state.intersectionObserver!.observe = () => {
            throw new Error('detached');
        };
        // Re-sync — must not throw on observe.
        syncIntersectionObserver(state);
        assert.ok(state.intersectionObserver !== null);
    });
});

describe('observeNewElement / unobserveElement', () => {
    let recorder: IntersectionRecorder;

    beforeEach(() => {
        setupDomEnv();
        recorder = installFakeIntersectionObserver();
    });
    afterEach(() => {
        recorder.restore();
        teardownDomEnv();
    });

    test('observeNewElement: no-op when state has no observer', () => {
        const el = attachElement(createElement({ tagName: 'button' }));
        const state = createTestState([], {}, { observeIntersection: true });
        // No observer present.
        observeNewElement(state, el);
        // Must not throw — assertion is that we got here.
        assert.equal(state.intersectionObserver, null);
    });

    test('observeNewElement forwards to observer.observe', () => {
        const state = createTestState([], {}, { observeIntersection: true });
        syncIntersectionObserver(state);
        const obs = recorder.lastObserver!;
        const initial = obs.observed.length;
        const newEl = createElement({ tagName: 'button' });
        observeNewElement(state, newEl);
        assert.equal(obs.observed.length, initial + 1);
    });

    test('observeNewElement swallows observe-throw', () => {
        const el = attachElement(createElement({ tagName: 'button' }));
        const state = createTestState([el], {}, { observeIntersection: true });
        syncIntersectionObserver(state);
        state.intersectionObserver!.observe = () => {
            throw new Error('boom');
        };
        observeNewElement(state, el);
        // No throw → win.
    });

    test('unobserveElement: no-op when state has no observer', () => {
        const el = attachElement(createElement({ tagName: 'button' }));
        const state = createTestState([], {}, { observeIntersection: true });
        unobserveElement(state, el);
        assert.equal(state.intersectionObserver, null);
    });

    test('unobserveElement forwards to observer.unobserve', () => {
        const el = attachElement(createElement({ tagName: 'button' }));
        const state = createTestState([el], {}, { observeIntersection: true });
        syncIntersectionObserver(state);
        const obs = recorder.lastObserver!;
        unobserveElement(state, el);
        assert.ok(obs.unobserved.includes(el));
    });

    test('unobserveElement swallows unobserve-throw', () => {
        const el = attachElement(createElement({ tagName: 'button' }));
        const state = createTestState([el], {}, { observeIntersection: true });
        syncIntersectionObserver(state);
        state.intersectionObserver!.unobserve = () => {
            throw new Error('boom');
        };
        unobserveElement(state, el);
    });
});

describe('detachIntersectionObserver', () => {
    let recorder: IntersectionRecorder;

    beforeEach(() => {
        setupDomEnv();
        recorder = installFakeIntersectionObserver();
    });
    afterEach(() => {
        recorder.restore();
        teardownDomEnv();
    });

    test('disconnects + nulls the observer', () => {
        const el = attachElement(createElement({ tagName: 'button' }));
        const state = createTestState([el], {}, { observeIntersection: true });
        syncIntersectionObserver(state);
        const obs = recorder.lastObserver!;
        detachIntersectionObserver(state);
        assert.equal(obs.disconnected, true);
        assert.equal(state.intersectionObserver, null);
    });

    test('is idempotent — second call with null observer is a no-op', () => {
        const state = createTestState();
        detachIntersectionObserver(state);
        detachIntersectionObserver(state);
        assert.equal(state.intersectionObserver, null);
    });
});

describe('orphaned-element branch in IO callback', () => {
    let recorder: IntersectionRecorder;

    beforeEach(() => {
        setupDomEnv();
        recorder = installFakeIntersectionObserver();
    });
    afterEach(() => {
        recorder.restore();
        teardownDomEnv();
    });

    test('unobserves elements that are no longer in focusableElements', () => {
        const tracked = attachElement(createElement({ tagName: 'button' }));
        const orphan = attachElement(createElement({ tagName: 'button' }));
        const state = createTestState([tracked], {}, { observeIntersection: true });
        syncIntersectionObserver(state);
        // Trigger an IO entry for the orphan — the callback should unobserve.
        recorder.trigger([{ target: orphan, isIntersecting: true }]);
        assert.ok(recorder.lastObserver?.unobserved.includes(orphan));
    });

    test('updates entry geometry when target is tracked', () => {
        const tracked = attachElement(
            createElement({
                tagName: 'button',
                tabindex: '0',
                rect: { x: 0, y: 0, width: 100, height: 40 },
            })
        );
        const state = createTestState([tracked], {}, { observeIntersection: true });
        syncIntersectionObserver(state);

        // Mutate the rect, then fire the IO callback — geometry should refresh.
        const newRect: DOMRect = {
            x: 100,
            y: 200,
            top: 200,
            left: 100,
            right: 200,
            bottom: 240,
            width: 100,
            height: 40,
            toJSON: () => ({}),
        };
        tracked.getBoundingClientRect = () => newRect;
        recorder.trigger([{ target: tracked, isIntersecting: true }]);
        assert.equal(state.focusables[0]!.left, 100);
        assert.equal(state.focusables[0]!.top, 200);
    });
});
