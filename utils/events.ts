/**
 * Event utilities for WICG-compliant Navigation Events
 *
 * Implements dispatchNavEvent for navbeforefocus and navnotarget events.
 * Spec: https://drafts.csswg.org/css-nav-1/#events-navigationevent
 */

import type { DirectionName } from '../core/config';

/**
 * Cross-world detail adapter (Gecko isolated-world visibility).
 *
 * When the extension runs as a WebExtension content script in Gecko, it lives
 * in an isolated compartment: plain JavaScript objects it creates reach page
 * listeners only through Xray vision, which exposes none of their custom
 * properties. Every page-facing CustomEvent detail — `navbeforefocus`,
 * `navnotarget`, `spatialNavigationExit`, `spatialNavigationLongPress` — is
 * such an object, so in that delivery mode page listeners would read
 * `event.detail.key` (or `.dir`, `.direction`) as undefined and the contract
 * silently breaks: a cancellable gesture the page cannot inspect can never be
 * deliberately cancelled. Chromium delivery and direct page-world injection
 * are single-compartment and unaffected. Both local harnesses are same-world
 * too, so the defect class is invisible to unit and Chromium e2e — correctness
 * here is by construction against documented Gecko behavior (MDN Xray vision
 * / cloneInto), with Gecko verification in the emulator lane.
 *
 * `cloneInto` with `wrapReflectors` clones the payload into the page
 * compartment; DOM element values (target/relatedTarget/escapeElement/
 * trapElement/trapInfo) cross as reflector wrappers, which is exactly what
 * page listeners expect. Absent `cloneInto` (same-world builds) the payload
 * passes through untouched at zero cost. A cloning failure degrades to the
 * unadapted payload — no worse than the pre-adapter behavior in that engine.
 */
export function toPageVisibleDetail<T>(detail: T): T {
    const cloneInto = (globalThis as { cloneInto?: unknown }).cloneInto;
    if (typeof cloneInto !== 'function') {
        return detail;
    }
    try {
        return (cloneInto as (value: T, targetScope: object, options?: { wrapReflectors?: boolean }) => T)(
            detail,
            window,
            { wrapReflectors: true }
        );
    } catch {
        return detail;
    }
}

interface NavEventDetails {
    dir: DirectionName | string; // Allow string for flexibility, typically DirectionName
    relatedTarget?: Element | null;
    inTrap?: boolean;
    trapElement?: Element;
    escapeElement?: Element | null;
    escapeKey?: string;
}

/**
 * Dispatch a standard navigation event.
 *
 * @param type - Event type ('navbeforefocus' or 'navnotarget')
 * @param target - Target element to dispatch event on
 * @param details - Event details
 * @returns False if preventDefault() was called, true otherwise
 */
export function dispatchNavEvent(type: string, target: Element, details: NavEventDetails): boolean {
    if (!target || !details) {
        return true;
    }

    // Build detail payload with all provided fields
    const detail: NavEventDetails = {
        dir: details.dir,
        relatedTarget: details.relatedTarget || null,
    };

    // Forward focus-trap metadata for navnotarget events
    if (details.inTrap !== undefined) {
        detail.inTrap = !!details.inTrap;
    }
    if (details.trapElement) {
        detail.trapElement = details.trapElement;
    }
    if (details.escapeElement) {
        detail.escapeElement = details.escapeElement;
    }
    if (details.escapeKey) {
        detail.escapeKey = details.escapeKey;
    }

    const event = new CustomEvent(type, {
        bubbles: true,
        cancelable: true,
        detail: toPageVisibleDetail(detail),
    });

    return target.dispatchEvent(event);
}
