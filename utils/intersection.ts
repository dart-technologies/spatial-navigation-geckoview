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
            return;
        }
        entries.forEach((entry) => {
            const element = entry.target as HTMLElement;
            if (!state.focusableElements) {
                return;
            }
            const idx = state.focusableElements.indexOf(element);
            if (idx === -1) {
                observer.unobserve(element);
                return;
            }
            const focusEntry = state.focusables && state.focusables[idx];
            if (focusEntry) {
                updateEntryGeometry(focusEntry, state);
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
    } else {
        state.intersectionObserver.disconnect();
    }

    if (!state.intersectionObserver) {
        return;
    }

    if (Array.isArray(state.focusableElements)) {
        state.focusableElements.forEach((element) => {
            try {
                if (state.intersectionObserver) {
                    state.intersectionObserver.observe(element);
                }
            } catch {
                // Ignore observation failures (detached nodes, etc.).
            }
        });
    }
}

export function observeNewElement(state: SpatialNavState, element: Element): void {
    if (!state || !element || !state.intersectionObserver) {
        return;
    }
    try {
        state.intersectionObserver.observe(element);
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
    } catch {
        // ignore
    }
}

export function detachIntersectionObserver(state: SpatialNavState): void {
    if (state && state.intersectionObserver) {
        state.intersectionObserver.disconnect();
        state.intersectionObserver = null;
    }
    if (state) observerConfigKeys.delete(state);
}
