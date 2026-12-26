/**
 * Focus recovery and overlay update helpers for Spatial Navigation System
 *
 * These utilities are extracted from handlers.ts to reduce coupling
 * and prevent circular dependencies with observer.ts.
 */

import { showOverlay, hideOverlay } from '../core/overlay';
import { safeTagName } from './json';
import { hidePreviewElements, updatePreviewVisuals } from '../core/preview';
import { findDirectionalCandidate } from '../core/scoring';
import { directionByName, type DirectionMap } from '../core/config';
import { getActiveElement, describeElement } from './dom';
import { createLogger, DEBUG, debugLog, infoLog } from './logger';
import { isCurrentInstall } from './installation';
import { intrinsicNow } from './intrinsic';
import type { SpatialNavState, FocusPositionHint } from '../core/state';

const log = createLogger('Focus');

/**
 * Minimum interval between expensive preview computations that were not caused
 * by spatial navigation. Browser-generated focus events are `isTrusted` even
 * when a page initiated them with `element.focus()`, so without this bound a
 * page can cycle focus and turn each animation frame into four directional
 * scoring passes. Navigation-driven updates bypass the throttle because the
 * chevrons are part of immediate D-pad feedback; cached computations are cheap
 * and also bypass it.
 */
const EXPENSIVE_PREVIEW_MIN_INTERVAL_MS = 250;
const SUPPRESSED_WARNING_MIN_INTERVAL_MS = 1000;
const expensivePreviewAt = new WeakMap<SpatialNavState, number>();
const suppressedWarningAt = new WeakMap<SpatialNavState, number>();

function hasFreshPreviewCache(target: HTMLElement, state: SpatialNavState, now: number): boolean {
    const index = state.focusableElements.indexOf(target);
    if (index === -1 || !state.precomputedTargets) return false;
    if (state.config.precomputeCandidates === false) return false;
    const timeout = state.config.precomputeCacheTimeout ?? 500;
    return (
        state.precomputedForIndex === index &&
        !state.dirty &&
        now - (state.precomputedTimestamp || 0) < timeout
    );
}

function isNavigationDrivenFocus(target: HTMLElement, state: SpatialNavState, now: number): boolean {
    const lastMove = state.lastMove;
    if (!lastMove || now - lastMove.timestamp > EXPENSIVE_PREVIEW_MIN_INTERVAL_MS) return false;
    return state.focusableElements.indexOf(target) === lastMove.toIndex;
}

/**
 * Run the expensive 4-direction preview computation under the shared throttle:
 * fresh precomputed cache, navigation-driven focus, or the minimum interval.
 * Page-initiated focus cycling is already routed through here — and the
 * page-dispatchable host bridge handlers must be as well, since alternating
 * `spatnav-clear-suppress`/`spatnav-engage-overlay` events would otherwise
 * sustain near-continuous directional scoring with no user input.
 */
export function updatePreviewVisualsThrottled(target: HTMLElement, state: SpatialNavState): void {
    // R28-02: the expensive-preview throttle and its freshness inputs run on
    // the intrinsic clock — page-initiated trusted focus events can arrive
    // in a loop, and a redefined Date.now could reset the gate to per-event
    // four-direction scoring. Null clock stays throttled (skip the preview).
    const now = intrinsicNow();
    if (now === null) return;
    const cacheFresh = hasFreshPreviewCache(target, state, now);
    const navigationDriven = isNavigationDrivenFocus(target, state, now);
    // R30-01: a missing stamp means the expensive pass has never run — not
    // that it ran at time origin. Zero-init would wrongly suppress the first
    // preview in the first interval after navigation.
    const lastExpensivePreview = expensivePreviewAt.get(state);
    if (
        cacheFresh ||
        navigationDriven ||
        lastExpensivePreview === undefined ||
        now - lastExpensivePreview >= EXPENSIVE_PREVIEW_MIN_INTERVAL_MS
    ) {
        const dirMap = directionByName as DirectionMap;
        updatePreviewVisuals(target, null, findDirectionalCandidate, dirMap, describeElement, state);
        if (!cacheFresh) expensivePreviewAt.set(state, now);
    }
}

function modalityGateHidesOverlay(state: SpatialNavState): boolean {
    return (
        state.config?.visibilityMode === 'hardware-nav-only' && state.lastReportedModality !== 'hardware-nav'
    );
}

/**
 * Schedule an overlay update with requestAnimationFrame.
 * Respects overlay suppression state for focus-exit scenarios.
 *
 * @param target - Target element to highlight
 * @param state - Global state object
 */
export function scheduleOverlayUpdate(target: HTMLElement, state: SpatialNavState): void {
    if (!isCurrentInstall(state.handlerId)) return;
    // Modality gate (v3.3.0): in 'hardware-nav-only' mode the ring and
    // chevron previews may only paint while the last observed input was a
    // hardware key. A tap-to-focus (capture-phase `focus` listener in
    // handlers.ts) or a touch drag-scroll otherwise repaints them — the
    // exact leak users saw on Trusted-Types pages where the wrapper's CSS
    // gate injection is CSP-blocked. Enforced here, in the extension's own
    // compartment, so no host round-trip can break it. The same verdict is
    // re-evaluated inside the deferred callback below: a trusted pointer can
    // arrive between scheduling and paint.
    const modalityHidden = modalityGateHidesOverlay(state);
    if (modalityHidden || state.overlaySuppressed) {
        if (modalityHidden) {
            hideOverlay(state);
            hidePreviewElements(state);
        } else {
            // [diag] If "ring vanished" coincides with this branch firing,
            // the bug is upstream — someone set `overlaySuppressed = true`
            // before scroll-tracking could re-position. Cross-reference the
            // adjacent "suppressOverlay(reason=...)" log to identify the
            // culprit. R29-04: same intrinsic-clock migration as warnThrottled
            // — null stays throttled rather than risking per-event console writes.
            const now = intrinsicNow();
            const lastSuppressedWarn = suppressedWarningAt.get(state);
            if (
                now !== null &&
                (lastSuppressedWarn === undefined ||
                    now - lastSuppressedWarn >= SUPPRESSED_WARNING_MIN_INTERVAL_MS)
            ) {
                suppressedWarningAt.set(state, now);
                log.warn(
                    `scheduleOverlayUpdate: SKIPPED — overlaySuppressed=true target=${safeTagName(target)}`
                );
            }
        }
        // Ensure no pending overlay update re-shows the overlay after an exit.
        if (state.updateTimer) {
            cancelAnimationFrame(state.updateTimer);
            state.updateTimer = null;
        }
        if (target && target.nodeType === 1) {
            state.lastFocusedElement = target;
        }
        return;
    }

    if (state.updateTimer) {
        cancelAnimationFrame(state.updateTimer);
    }
    state.updateTimer = requestAnimationFrame(function () {
        if (!isCurrentInstall(state.handlerId)) {
            state.updateTimer = null;
            return;
        }
        if (state.overlaySuppressed) {
            state.updateTimer = null;
            return;
        }
        if (modalityGateHidesOverlay(state)) {
            hideOverlay(state);
            hidePreviewElements(state);
            state.updateTimer = null;
            return;
        }
        showOverlay(target, state, true);
        updatePreviewVisualsThrottled(target, state);

        // Update instrumentation for tests
        if (state.instrumentation) {
            state.instrumentation.lastActive = describeElement(target) || 'EMPTY_DESC';
            state.instrumentation.lastOverlay = describeElement(target);
            state.instrumentation.activeIndex = state.focusableElements
                ? state.focusableElements.indexOf(target)
                : -1;
            state.instrumentation.lastUpdate = Date.now();
        }
        if (target && target.nodeType === 1) {
            state.lastFocusedElement = target;
        }

        state.updateTimer = null;
    });
}

/**
 * Repaint the currently retained web-content focus after trusted hardware
 * input intentionally fails to move it (containment, silent boundary, or a
 * scroll boundary). Actual focus exits remain protected because they set
 * `overlaySuppressed` synchronously before returning to the caller; this
 * helper never overrides that suppression.
 */
export function scheduleRetainedFocusOverlayUpdate(state: SpatialNavState): void {
    if (state.overlaySuppressed) return;
    const retained = getActiveElement() as HTMLElement | null;
    if (
        retained &&
        retained !== document.body &&
        retained !== document.documentElement &&
        state.focusableElements.indexOf(retained) !== -1
    ) {
        scheduleOverlayUpdate(retained, state);
    }
}

/**
 * Store the current focus position as a hint for recovery.
 * Called before DOM mutations to preserve geometric position.
 * This prevents "popping to top" when virtual scroll recycles the focused element.
 *
 * @param state - Global state object
 */
export function storePositionHint(state: SpatialNavState): void {
    const active = getActiveElement();
    if (!active || !(active instanceof HTMLElement)) {
        return;
    }

    const currentIndex = state.focusableElements.indexOf(active);
    if (currentIndex === -1) {
        return;
    }

    const entry = state.focusables[currentIndex];
    if (!entry || !entry.rect) {
        return;
    }

    // A hint that cannot be honestly timestamped is never usable: while the
    // clock stays null the reader measures infinite age, and once the clock
    // recovers at a small positive reading an epoch-stamped hint measures as
    // freshly written — a stale recovery position misread as current. Skip
    // the write rather than store a misdated hint.
    const hintNow = intrinsicNow();
    if (hintNow === null) return;
    state.lastFocusPosition = {
        centerX: entry.centerX,
        centerY: entry.centerY,
        top: entry.top,
        left: entry.left,
        elementDesc: describeElement(active),
        timestamp: hintNow,
    } as FocusPositionHint;

    if (DEBUG) {
        debugLog(
            log,
            `Stored position hint: ${state.lastFocusPosition.elementDesc} at (${entry.centerX.toFixed(0)}, ${entry.centerY.toFixed(0)})`
        );
    }
}

/**
 * Clear pending overlay update timer and hide the overlay.
 * Used during focus-exit to prevent stale overlays from appearing.
 *
 * @param state - Global state object
 */
export function clearPendingOverlayUpdate(state: SpatialNavState): void {
    if (state.updateTimer) {
        cancelAnimationFrame(state.updateTimer);
        state.updateTimer = null;
    }
}

/**
 * Suppress the focus overlay while focus is treated as having left web content.
 *
 * This is an internal state transition, not a page-command surface. In
 * particular, untrusted documents must not be able to trigger it merely by
 * dispatching the outbound `spatialNavigationExit` notification event. For
 * real internal boundary exits the helper starts the bounded auto-recovery
 * timer: if focus is still on a real element after host scrolling settles,
 * the ring returns; if focus genuinely moved to browser/native chrome, it
 * stays hidden.
 */
function safeActiveTag(): string {
    try {
        return safeTagName(document.activeElement);
    } catch {
        return '(unknown)';
    }
}

export function suppressOverlay(state: SpatialNavState, reason: string): void {
    const now = intrinsicNow();
    const lastSuppressedWarn = suppressedWarningAt.get(state);
    if (
        now !== null &&
        (lastSuppressedWarn === undefined || now - lastSuppressedWarn >= SUPPRESSED_WARNING_MIN_INTERVAL_MS)
    ) {
        suppressedWarningAt.set(state, now);
        log.warn(`suppressOverlay(reason=${reason}) scrollY=${window.scrollY} active=${safeActiveTag()}`);
    }
    state.overlaySuppressed = true;
    if (state.updateTimer) {
        cancelAnimationFrame(state.updateTimer);
        state.updateTimer = null;
    }
    hideOverlay(state);
    hidePreviewElements(state);
    debugLog(log, `overlay suppressed (${reason})`);

    if (state.suppressRecoveryTimer != null) {
        clearTimeout(state.suppressRecoveryTimer);
        state.suppressRecoveryTimer = null;
    }

    if (reason !== 'spatialNavigationExit') return;

    state.suppressRecoveryTimer = setTimeout(() => {
        state.suppressRecoveryTimer = null;
        if (!isCurrentInstall(state.handlerId)) return;
        if (!state.overlaySuppressed) return;

        const active = getActiveElement();
        if (!active || active === document.body || active === document.documentElement) {
            return;
        }
        if (!(active instanceof HTMLElement)) return;

        state.overlaySuppressed = false;
        infoLog(log, 'suppressOverlay auto-recover firing', {
            activeTag: active.tagName.toLowerCase(),
        });
        showOverlay(active, state);
        debugLog(log, 'overlay auto-recovered after spatialNavigationExit settle');
    }, 350);
}

/**
 * Atomically clear `overlaySuppressed` AND any pending auto-recover timer.
 *
 * Centralizes the cleanup that the four ad-hoc clear sites used to
 * duplicate (with subtly different completeness): the moveInDirection
 * entry point, the auto-recover timer callback, the
 * `spatnav-clear-suppress` event listener, and the
 * `spatnav-engage-overlay` event listener. The latter two cancelled the
 * pending timer; the former two did not. If a new
 * `spatialNavigationExit` auto-recover is pending and the user
 * successfully D-pads to a new target (movement.ts:247), the orphan
 * timer would fire 350ms later, observe `!overlaySuppressed`, and
 * harmlessly bail — but on a subsequent suppression race it could
 * resurrect a stale state. One helper, one invariant.
 *
 * @param state - Global state object
 */
export function clearOverlaySuppression(state: SpatialNavState): void {
    state.overlaySuppressed = false;
    if (state.suppressRecoveryTimer != null) {
        clearTimeout(state.suppressRecoveryTimer);
        state.suppressRecoveryTimer = null;
    }
}
