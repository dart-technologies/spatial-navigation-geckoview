/**
 * IntersectionObserver helpers for Spatial Navigation.
 *
 * Keeps geometry in sync for lazily-loaded elements that enter the viewport.
 */

import { updateEntryGeometry } from '../core/geometry';
import { createLogger, debugLog } from './logger';
import type { SpatialNavState } from '../core/state';
import { isCurrentInstall } from './installation';

const log = createLogger('Intersection');

const observerConfigKeys = new WeakMap<SpatialNavState, string>();

function supportsIntersectionObserver(): boolean {
    return typeof window !== 'undefined' && typeof window.IntersectionObserver !== 'undefined';
}

function createObserver(state: SpatialNavState): IntersectionObserver | null {
    if (!supportsIntersectionObserver()) {
        debugLog(log, 'IntersectionObserver unsupported in this environment');
        return null;
    }

    const config = state.config; // Assuming proper config
    const makeOptions = (rootMargin: string): IntersectionObserverInit => ({
        root: null,
        rootMargin,
        threshold: config.intersectionThreshold ?? 0,
    });

    const callback: IntersectionObserverCallback = (entries, observer) => {
        if (!isCurrentInstall(state.handlerId)) {
            observer.disconnect();
            if (state.intersectionObserver === observer) state.intersectionObserver = null;
            // disconnect() drops every native observation — the tracked set must
            // be dropped with it, or a later re-sync would treat never-re-observed
            // elements as already observed and silently kill geometry tracking.
            state.intersectionObserved?.clear();
            return;
        }
        entries.forEach((entry) => {
            const element = entry.target as HTMLElement;
            // O(1) indexed lookup: a per-entry linear indexOf scan turned one
            // post-re-observation entry batch into O(N^2) identity comparisons
            // at the focusable cap — sustained main-thread jank on TV hardware.
            const focusEntry = state.focusableEntryByElement?.get(element);
            if (!focusEntry) {
                observer.unobserve(element);
                state.intersectionObserved?.delete(element);
                return;
            }
            // Per-entry isolation (R17-08): the element may have been tampered
            // after the scan — a throwing geometry read must not abort the
            // observer callback batch for the remaining entries.
            try {
                updateEntryGeometry(focusEntry, state);
            } catch {
                // skip this entry's update
            }
        });
    };

    const configuredMargin = config.intersectionRootMargin || '200px';
    try {
        return new IntersectionObserver(callback, makeOptions(configuredMargin));
    } catch (error) {
        // intersectionRootMargin is consumer/page-adjacent configuration. An
        // invalid CSS margin must degrade to the safe default, not abort every
        // focus refresh by throwing out of the observer construction path.
        log.warn(`invalid intersectionRootMargin "${configuredMargin}" — using 200px`, error);
        try {
            return new IntersectionObserver(callback, makeOptions('200px'));
        } catch (fallbackError) {
            log.warn('IntersectionObserver construction failed', fallbackError);
            return null;
        }
    }
}

export function syncIntersectionObserver(state: SpatialNavState): void {
    const config = state.config;
    if (!config.observeIntersection || !supportsIntersectionObserver()) {
        detachIntersectionObserver(state);
        return;
    }

    const configKey = `${config.intersectionRootMargin || '200px'}\0${config.intersectionThreshold ?? 0}`;
    if (state.intersectionObserver && observerConfigKeys.get(state) !== configKey) {
        // IntersectionObserver options are immutable. A native config update to
        // rootMargin/threshold must recreate the observer rather than silently
        // keeping the stale geometry expansion contract.
        detachIntersectionObserver(state);
    }

    if (!state.intersectionObserver) {
        state.intersectionObserver = createObserver(state);
        if (state.intersectionObserver) observerConfigKeys.set(state, configKey);
    }

    if (!state.intersectionObserver) {
        return;
    }

    // Diff-sync observations instead of disconnect + re-observe-all. A full
    // re-observation regenerates an initial entry batch for EVERY element on
    // EVERY refresh — the batch alone is linear before any callback work.
    const observer = state.intersectionObserver;
    const observed = state.intersectionObserved;
    const current = new Set<Element>(Array.isArray(state.focusableElements) ? state.focusableElements : []);
    observed.forEach((element) => {
        if (!current.has(element)) {
            try {
                observer.unobserve(element);
            } catch {
                // ignore
            }
            observed.delete(element);
        }
    });
    current.forEach((element) => {
        if (!observed.has(element)) {
            try {
                observer.observe(element);
                observed.add(element);
            } catch {
                // Ignore observation failures (detached nodes, etc.).
            }
        }
    });
}

export function observeNewElement(state: SpatialNavState, element: Element): void {
    if (!state || !element || !state.intersectionObserver) {
        return;
    }
    try {
        state.intersectionObserver.observe(element);
        state.intersectionObserved?.add(element);
    } catch {
        // ignore
    }
}

export function unobserveElement(state: SpatialNavState, element: Element): void {
    if (!state || !element || !state.intersectionObserver) {
        return;
    }
    try {
        state.intersectionObserver.unobserve(element);
        state.intersectionObserved?.delete(element);
    } catch {
        // ignore
    }
}

export function detachIntersectionObserver(state: SpatialNavState): void {
    if (state && state.intersectionObserver) {
        state.intersectionObserver.disconnect();
        state.intersectionObserver = null;
    }
    if (state) {
        state.intersectionObserved?.clear();
        observerConfigKeys.delete(state);
    }
}
