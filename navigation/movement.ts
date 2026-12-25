/**
 * Movement logic for Spatial Navigation System
 *
 * Handles directional movement, focus updates, and scroll alignment.
 * Features focus trap detection, accessibility announcements, and candidate caching.
 */

import { updateEntryGeometry, isRectVisible } from '../core/geometry';
import { findDirectionalCandidate, type NavigationCandidate } from '../core/scoring';
import {
    getActiveElement,
    simulatePointerEvents,
    describeElement,
    announce,
    getAccessibleDescription,
} from '../utils/dom';
import { dispatchNavEvent } from '../utils/events';
import { directionByName, type Direction, type DirectionMap, type SpatialNavConfig } from '../core/config';
import { sendFocusExit } from '../utils/bridge';
import { clearOverlaySuppression, suppressOverlay } from '../utils/focus-helpers';
import { intrinsicNow } from '../utils/intrinsic';
import { createLogger, DEBUG, debugLog, infoLog, warnThrottled } from '../utils/logger';
import { isCurrentInstall } from '../utils/installation';
import {
    containsShadowAware,
    walkElementsFlatBounded,
    closestShadowAware,
    getShadowAwareParent,
} from '../utils/dom-walk';
import { parseScrollSnapAlign } from '../utils/css-properties';
import { markInternalAttributeMutation } from '../utils/observer';
import type {
    SpatialNavState,
    FocusableEntry,
    PrecomputedTargets as PrecomputedTargets_State,
} from '../core/state';
import { toPageVisibleDetail } from '../utils/events';

const log = createLogger('Movement');

/** Position-hint expiry — older hints are stale for recovery. */
const POSITION_HINT_EXPIRY_MS = 2000;

// ===== Focus Trap Detection =====

interface FocusTrapInfo {
    trap: Element;
    escapeKey: string;
    closeButton: Element | null;
    trapId: string;
}

/**
 * Detect if element is within a focus trap (modal, dialog, overlay).
 *
 * @param element - Element to check
 * @param config - Configuration object
 * @returns Trap info or null
 */
const MAX_SNAP_CONTAINER_ANCESTORS = 32;

/**
 * The scroll container that OWNS the element's snap positions, walking the
 * FLAT tree (slotted carousel items must find the carousel they render
 * into). Per css-scroll-snap, snap positions are captured only by the
 * element's NEAREST scroll-container ancestor — and only if that container
 * has a non-none scroll-snap-type. An intervening non-snapping scroller
 * therefore INTERCEPTS: the target contributes no snap positions to any
 * outer snap container, and adjusting that outer one would introduce
 * movement after the ordinary reveal already exposed the target.
 * (Devin Review PR#70 round 4.)
 *
 * Overflow computation rule: once either axis computes to anything but
 * visible/clip the element is a scroll container on BOTH axes (the other
 * axis computes to auto), so reading the computed values directly is
 * sufficient — no manual visible/auto promotion needed.
 */
function findSnapScrollContainer(el: Element): HTMLElement | null {
    let current: Element | null = getShadowAwareParent(el);
    for (let depth = 0; current && depth < MAX_SNAP_CONTAINER_ANCESTORS; depth++) {
        if (current instanceof HTMLElement) {
            try {
                const style = window.getComputedStyle(current);
                const scrollsX =
                    style.overflowX === 'auto' ||
                    style.overflowX === 'scroll' ||
                    style.overflowX === 'hidden';
                const scrollsY =
                    style.overflowY === 'auto' ||
                    style.overflowY === 'scroll' ||
                    style.overflowY === 'hidden';
                // display:contents/none generate NO layout box — overflow on
                // them is inert computed noise, not a scroll boundary. Treating
                // a boxless component wrapper as the owning scroller would
                // intercept snap positions that genuinely belong to the outer
                // carousel (css-display + css-scroll-snap interplay, Devin
                // Review PR#70 round 5).
                const boxless = style.display === 'contents' || style.display === 'none';
                if (!boxless && (scrollsX || scrollsY)) {
                    // The nearest scroll container owns the snap positions,
                    // for better or worse — snapping applies only when it
                    // declares a snap type.
                    const snapType = style.scrollSnapType;
                    return snapType && snapType !== 'none' ? current : null;
                }
            } catch {
                // unreadable style — treat as no scroll boundary at this level
            }
        }
        current = getShadowAwareParent(current);
    }
    return null;
}

/**
 * Apply a scroll-snap-align component to the snap container ONLY, in
 * physical pixel space.
 *
 * Why not pass the alignment through scrollIntoView: `block`/`inline`
 * options are interpreted by EVERY scrolling ancestor in ITS OWN writing
 * mode. An alignment intended for a vertical-rl carousel (`block:center`,
 * horizontal there) is simultaneously read by the horizontal-tb page as
 * vertical centering — horizontal rail steps yank the page vertically.
 * scrollIntoView cannot scope logical alignment to one scroll box, so the
 * ancestor reveal uses nearest/nearest (mode-neutral) and the snap
 * alignment is applied here by direct container scroll adjustment.
 *
 * The axis and edge mapping is resolved against the CONTAINER's writing
 * mode and direction (the snapport is what interprets snap-align), then
 * executed in physical coordinates via rect arithmetic, so no per-engine
 * scrollLeft sign conventions are involved. Residual: scroll-padding and
 * per-item scroll-margin are not included in the manual math — mandatory
 * snap strictness re-snaps small residuals exactly; proximity/none may
 * rest a few pixels off in padded containers.
 */
function applySnapAlignmentInContainer(
    el: HTMLElement,
    container: HTMLElement,
    directionName: string,
    blockAlign: string,
    inlineAlign: string
): void {
    const cs = window.getComputedStyle(container);
    const wm = cs.writingMode || 'horizontal-tb';
    const dir = cs.direction || 'ltr';
    const moveIsHorizontal = directionName === 'left' || directionName === 'right';
    const inlineIsHorizontal = wm === 'horizontal-tb';
    // scroll-snap-type controls which axes PARTICIPATE in snapping: an
    // x-only snapport never snaps vertically even when snap-align supplies
    // a block component, and adjusting the unsnapped axis would recenter
    // already-visible controls for no reason. Axes resolve logically: x/y
    // are physical, block/inline follow the container's writing mode.
    const snapAxis = (cs.scrollSnapType || '').split(/\s+/)[0] || 'none';
    const snapsHorizontal =
        snapAxis === 'x' ||
        snapAxis === 'both' ||
        (inlineIsHorizontal ? snapAxis === 'inline' : snapAxis === 'block');
    const snapsVertical =
        snapAxis === 'y' ||
        snapAxis === 'both' ||
        (inlineIsHorizontal ? snapAxis === 'block' : snapAxis === 'inline');
    if (moveIsHorizontal ? !snapsHorizontal : !snapsVertical) return;

    const horizontalAlign = inlineIsHorizontal ? inlineAlign : blockAlign;
    const verticalAlign = inlineIsHorizontal ? blockAlign : inlineAlign;
    const align = moveIsHorizontal ? horizontalAlign : verticalAlign;
    if (!align || align === 'none') return;

    // Which physical edge is the logical start of the move axis. In
    // horizontal-tb the horizontal axis is inline (start depends on
    // direction) and the vertical axis is block (always top-first); in
    // vertical-rl the horizontal axis is block flowing right-to-left, in
    // vertical-lr left-to-right; the vertical axis there is inline.
    let startEdge: 'left' | 'right' | 'top' | 'bottom';
    if (moveIsHorizontal) {
        if (wm === 'horizontal-tb') startEdge = dir === 'rtl' ? 'right' : 'left';
        else if (wm === 'vertical-lr' || wm === 'sideways-lr') startEdge = 'left';
        else startEdge = 'right';
    } else {
        if (wm === 'horizontal-tb') startEdge = 'top';
        else if (wm === 'sideways-lr') startEdge = dir === 'rtl' ? 'top' : 'bottom';
        else startEdge = dir === 'rtl' ? 'bottom' : 'top';
    }

    let cRect: DOMRect;
    let tRect: DOMRect;
    try {
        cRect = container.getBoundingClientRect();
        tRect = el.getBoundingClientRect();
    } catch {
        return;
    }

    const horizontal = moveIsHorizontal;
    // Positive delta means the target sits past the alignment point along
    // the positive physical axis — scrolling the container by exactly that
    // physical amount brings it to rest at the aligned position.
    let deltaAlignStartEdges: number;
    let deltaAlignEndEdges: number;
    let deltaCenter: number;
    if (horizontal) {
        deltaAlignStartEdges = startEdge === 'left' ? tRect.left - cRect.left : tRect.right - cRect.right;
        deltaAlignEndEdges = startEdge === 'left' ? tRect.right - cRect.right : tRect.left - cRect.left;
        deltaCenter = tRect.left + tRect.width / 2 - (cRect.left + cRect.width / 2);
    } else {
        deltaAlignStartEdges = startEdge === 'top' ? tRect.top - cRect.top : tRect.bottom - cRect.bottom;
        deltaAlignEndEdges = startEdge === 'top' ? tRect.bottom - cRect.bottom : tRect.top - cRect.top;
        deltaCenter = tRect.top + tRect.height / 2 - (cRect.top + cRect.height / 2);
    }

    const rawDelta =
        align === 'center' ? deltaCenter : align === 'start' ? deltaAlignStartEdges : deltaAlignEndEdges;
    if (!Number.isFinite(rawDelta) || Math.abs(rawDelta) < 1) return;

    // Bounding rects are in VIEWPORT pixels — CSS transforms on the
    // container or any ancestor scale them — while scroll offsets are in
    // the container's LOCAL (unscaled) CSS pixels. Convert by the measured
    // axis scale, derived as border-box rect size over layout size
    // (offsetWidth/Height are unaffected by transforms). Degenerate
    // zero-layout containers (detached/hidden) skip the correction.
    let delta = rawDelta;
    const layoutSize = horizontal ? container.offsetWidth : container.offsetHeight;
    const rectSize = horizontal ? cRect.width : cRect.height;
    if (layoutSize > 0 && rectSize > 0) {
        const scale = rectSize / layoutSize;
        if (Number.isFinite(scale) && scale > 0 && Math.abs(scale - 1) > 0.001) {
            delta = rawDelta / scale;
        }
    }

    try {
        if (horizontal) container.scrollBy({ left: delta });
        else container.scrollBy({ top: delta });
    } catch {
        // ignore scroll failures — the reveal already happened
    }
}

export function detectFocusTrap(element: Element, config: Partial<SpatialNavConfig>): FocusTrapInfo | null {
    if (!config || !config.focusTrapDetection) {
        return null;
    }

    const trapSelectors = [
        '[role="dialog"]',
        '[aria-modal="true"]',
        '.modal:not([style*="display: none"]):not([style*="visibility: hidden"])',
        '.overlay:not([style*="display: none"])',
        '[data-focus-trap]',
        '.MuiDialog-root', // Material UI
        '.ReactModal__Content', // react-modal
        '.chakra-modal__content', // Chakra UI
    ];

    // Close-button search budget. Trap containers are commonly dialog roots
    // wrapping very large application subtrees, and detection runs on every
    // boundary keypress — an unbounded querySelector over a hostile subtree
    // turns ordinary arrow input into sustained main-thread stalls. The
    // bounded lazy walk preserves first-in-document-order match semantics
    // and simply finds no close button past the cap.
    const CLOSE_BUTTON_SEARCH_BUDGET = 2000;
    const CLOSE_BUTTON_SELECTOR =
        '[data-dismiss], [aria-label*="close" i], [aria-label*="Close" i], ' +
        'button[class*="close" i], .close-button, [data-testid*="close" i]';

    for (const selector of trapSelectors) {
        try {
            // Flat-tree membership proof (slot coherence): a member rendering
            // inside the trap through slot assignment is inside it by every
            // user-visible measure — DOM-tree closest() silently drops trap
            // semantics for exactly the compositional dialogs that need them.
            const trap = closestShadowAware(element, selector);
            if (trap) {
                // Find escape mechanism — budget-bounded rather than raw
                // querySelector over the trap's whole subtree.
                let closeButton: Element | null = null;
                const budget = { nodes: CLOSE_BUTTON_SEARCH_BUDGET };
                // Rendered-descendant search (flat tree): the trap itself is
                // found through slot-aware ancestry, so its visible close
                // control may equally arrive through a slot — the DOM-tree
                // walk would report the slot's UNRENDERED fallback content
                // and miss the visible slotted control entirely (Devin
                // Review round 4 — same coherence class as the trap
                // membership proof above).
                walkElementsFlatBounded(trap, budget, (node) => {
                    if (node.matches?.(CLOSE_BUTTON_SELECTOR)) {
                        closeButton = node;
                        return false;
                    }
                    return undefined;
                });

                // Attacker-controlled strings interpolated into ARIA
                // announcements on every boundary hit — bound at the source
                // (R11-02), consistent with the label/class/id caps elsewhere.
                const escapeKey = ((trap as HTMLElement).dataset.escapeKey || 'Escape').slice(0, 64);

                return {
                    trap,
                    escapeKey,
                    closeButton,
                    trapId: (trap.id || trap.getAttribute('aria-labelledby') || 'dialog').slice(0, 128),
                };
            }
        } catch {
            // Invalid selector, continue
        }
    }

    return null;
}

// ===== Candidate Pre-computation =====

interface PrecomputedTargets {
    [key: string]: NavigationCandidate | null;
}

/**
 * Pre-compute directional candidates in background for performance.
 *
 * @param state - Global state object
 */
export function precomputeCandidates(state: SpatialNavState): void {
    const config = state.config;
    if (!config.precomputeCandidates) {
        return;
    }

    const schedulePrecompute = (callback: () => void): void => {
        if (typeof requestIdleCallback !== 'undefined') {
            requestIdleCallback(callback, { timeout: 100 });
        } else {
            setTimeout(callback, 50);
        }
    };

    schedulePrecompute(() => {
        if (!isCurrentInstall(state.handlerId)) return;
        const active = getActiveElement();
        // active may be Element, but state.focusableElements is HTMLElement[]
        const currentIndex =
            active && active instanceof HTMLElement ? state.focusableElements.indexOf(active) : -1;

        if (currentIndex === -1) {
            return;
        }

        // Only recompute if index changed or cache is dirty
        if (state.precomputedForIndex === currentIndex && !state.dirty) {
            return;
        }

        const targets: PrecomputedTargets = {};
        const dirMap = directionByName as DirectionMap;
        for (const [name, dir] of Object.entries(dirMap)) {
            targets[name] = findDirectionalCandidate(currentIndex, dir, state);
        }

        // PrecomputedTargets interface in state.ts is strict with keys; the
        // runtime targets shape always covers all four directions.
        // Clockless writes are skipped rather than epoch-stamped: a zero
        // stamp reads as freshly written once the clock recovers at a small
        // positive reading, serving stale candidates as current. See the
        // preview.ts write path for the mirrored guard.
        const precomputeNow = intrinsicNow();
        if (precomputeNow !== null) {
            state.precomputedTargets = targets as unknown as PrecomputedTargets_State;
            state.precomputedForIndex = currentIndex;
            state.precomputedTimestamp = precomputeNow;
        }
        // Candidate computation is not a DOM scan. `dirty` remains owned by
        // refreshFocusables so a mutation cannot be hidden by an idle cache fill.
        debugLog(log, `pre-computed candidates for index ${currentIndex}`);
    });
}

/**
 * Get cached candidate or compute fresh.
 *
 * @param currentIndex - Current focus index
 * @param direction - Direction object
 * @param state - Global state object
 * @returns Candidate or null
 */
function getCachedOrComputeCandidate(
    currentIndex: number,
    direction: Direction,
    state: SpatialNavState
): NavigationCandidate | null {
    const config = state.config;
    const cacheTimeout = config.precomputeCacheTimeout ?? 500;

    // R28-02: cache freshness arithmetic runs on the intrinsic clock —
    // the same domain as the writes. A null reading treats the cache as
    // stale (recompute), never as fresh.
    const cacheNow = intrinsicNow();
    const cacheAge = cacheNow === null ? Infinity : cacheNow - (state.precomputedTimestamp || 0);
    const cacheValid =
        config.precomputeCandidates !== false &&
        state.precomputedForIndex === currentIndex &&
        !state.dirty &&
        cacheAge < cacheTimeout &&
        state.precomputedTargets;

    if (cacheValid && state.precomputedTargets) {
        const cached = state.precomputedTargets[direction.name];
        // Null is a meaningful cache entry: it means this direction was
        // already scored as a boundary. Treating null as a cache miss used
        // to make boundary keys re-scan the entire candidate list.
        if (cached !== undefined) {
            debugLog(log, `using cached candidate for ${direction.name}`);
            return cached;
        }
    }

    return findDirectionalCandidate(currentIndex, direction, state);
}

/**
 * Move focus in the specified direction.
 * Includes focus trap detection, accessibility announcements, and candidate caching.
 *
 * @param direction - Direction object {axis, sign, name}
 * @param event - Original keyboard event (optional)
 * @param state - Global state object
 * @returns True if focus moved, false otherwise
 */
/**
 * Options for `moveInDirection`.
 */
export interface MoveInDirectionOptions {
    /**
     * When true (default), boundary detection runs the full "no target"
     * pipeline: `sendFocusExit` is relayed to the native host,
     * `spatialNavigationExit` CustomEvent is dispatched on document, the
     * overlay is suppressed.
     *
     * When false, the function returns false on boundary WITHOUT
     * triggering side effects. Used by `handleKeyDown` for the first of
     * its two-attempt navigate-and-retry sequence — the retry decides
     * whether the boundary is genuine, and only THEN do we notify.
     *
     * Before this option existed, both attempts triggered `sendFocusExit`,
     * which propagated to the native host as two `onFocusExit` events,
     * which propagated to analytics as two `trackFocusExit` events.
     * Users saw "noisy clusters" of 2× analytics per boundary keypress
     * (4× across two presses, 8× across four, etc.). Gating the
     * notification on `notifyOnBoundary: true` for the final attempt
     * only collapses each user keypress to at most one analytics event.
     */
    notifyOnBoundary?: boolean;
}

export function moveInDirection(
    direction: Direction,
    event: Event | null,
    state: SpatialNavState,
    options: MoveInDirectionOptions = {}
): boolean {
    const config = state.config;
    const active = getActiveElement();
    const currentIndex =
        active && active instanceof HTMLElement ? state.focusableElements.indexOf(active) : -1;

    if (currentIndex === -1) {
        // Bail BEFORE clearing `overlaySuppressed` — we never actually
        // attempted navigation. The previous order cleared the
        // suppression flag eagerly at the top of the function, then
        // returned `false` here without showing the overlay or wiring
        // any recovery. That stranded the page in the "not suppressed,
        // not shown" state until a NEW suppression source ran. Now the
        // suppression flag only changes when a real navigation attempt
        // begins.
        return false;
    }

    // Past the bail-out: we have a valid active focusable and are
    // committing to a navigation attempt. Clear any in-flight
    // suppression — AND cancel any pending recovery timer — so the
    // overlay is free to follow the new target. The atomic helper
    // matches the cleanup the listener sites in main.ts do, eliminating
    // the prior asymmetry where a successful nav left an orphan timer
    // that would fire 350ms later on stale state.
    if (state.overlaySuppressed) {
        clearOverlaySuppression(state);
    }

    const currentEntry = state.focusables[currentIndex];
    if (!currentEntry) {
        return false;
    }
    updateEntryGeometry(currentEntry, state);

    // Use cached candidate if available and fresh
    const target = getCachedOrComputeCandidate(currentIndex, direction, state);

    if (!target) {
        // `notifyOnBoundary` defaults to `true` for backwards compatibility
        // with direct callers (debug menu, scripts). The internal
        // `handleKeyDown` retry sets it `false` on the first attempt to
        // avoid double-firing analytics — see `MoveInDirectionOptions`
        // doc-comment above.
        const notifyOnBoundary = options.notifyOnBoundary !== false;

        // Focus trap detection
        const trapInfo = detectFocusTrap(currentEntry.element, config);

        // Dispatch navnotarget event with trap info
        const navEventDetails: {
            dir: string;
            inTrap: boolean;
            trapElement?: Element;
            escapeElement?: Element | null;
            escapeKey?: string;
        } = {
            dir: direction.name,
            inTrap: !!trapInfo,
        };
        if (trapInfo?.trap) navEventDetails.trapElement = trapInfo.trap;
        if (trapInfo?.closeButton) navEventDetails.escapeElement = trapInfo.closeButton;
        if (trapInfo?.escapeKey !== undefined) navEventDetails.escapeKey = trapInfo.escapeKey;
        dispatchNavEvent('navnotarget', currentEntry.element, navEventDetails);

        // Focus-group containment is part of the boundary decision, not just
        // candidate scoring. Otherwise a `boundary=contain` or `boundary=stop`
        // group would filter every outside candidate and then paradoxically
        // emit the very focus-exit notification the boundary mode exists to
        // prevent. `boundary=wrap` still reports canExit=true: when wrapping
        // is impossible (for example a one-member group), normal exit remains
        // available as a recovery path.
        const currentGroup = currentEntry.groupId ? state.focusGroups[currentEntry.groupId] : undefined;
        if (currentGroup && !currentGroup.canExit(direction.axis)) {
            if (state.nextTargets) {
                state.nextTargets[direction.name] = null;
            }
            state.currentTrap = trapInfo;
            debugLog(
                log,
                `boundary ${direction.name}: focus group ${currentGroup.id} mode ${currentGroup.getEffectiveOptions().boundary} suppresses exit`
            );
            return false;
        }

        if (notifyOnBoundary) {
            // `boundaryScrollBehavior` controls what happens here:
            //   - 'scroll': scroll the page by half a viewport in
            //     vertical directions; suppress the host notification.
            //     Falls through to 'exit' when the page is already at
            //     the scroll extent in that direction — without that
            //     fallthrough, the user can't escape the WebView once
            //     they reach top/bottom of the page (no `focusExit` is
            //     ever sent to the host).
            //   - 'none': silent — no exit event, no scroll.
            //   - 'exit' (default): dispatch `spatialNavigationExit` and
            //     post `focusExit` to the native host.
            const boundaryBehavior = config.boundaryScrollBehavior;

            // Whether the exit-branch below was reached via fall-through
            // from `boundaryScrollBehavior === 'scroll'` (no scroll room
            // in the direction). In that case the host's `focusExit`
            // handler should still get the chance to act (e.g. AAOS
            // pulls focus to the address bar on `up`), but the extension
            // MUST NOT pre-emptively suppress the overlay — for `down`
            // at the page bottom the host typically does nothing and
            // the suppress-then-auto-recover dance produces a visible
            // 350ms "ring slides off and returns" artifact with no
            // actual focus change.
            let fellThroughFromScroll = false;

            if (boundaryBehavior === 'scroll' && (direction.name === 'up' || direction.name === 'down')) {
                const scrollY = window.scrollY;
                const maxScrollY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
                const hasScrollRoom = direction.name === 'up' ? scrollY > 0 : scrollY < maxScrollY - 1; // 1px tolerance for subpixel rounding

                if (hasScrollRoom) {
                    try {
                        const reducedMotion =
                            window.matchMedia &&
                            window.matchMedia('(prefers-reduced-motion: reduce)').matches;
                        const step = Math.max(120, Math.round(window.innerHeight * 0.5));
                        const delta = direction.name === 'down' ? step : -step;
                        window.scrollBy({
                            top: delta,
                            behavior: reducedMotion ? 'auto' : 'smooth',
                        });
                        debugLog(log, `boundary scroll: ${direction.name} by ${delta}px`);
                    } catch (e) {
                        debugLog(log, 'boundary scroll failed', e);
                    }
                    if (state.nextTargets) {
                        state.nextTargets[direction.name] = null;
                    }
                    state.currentTrap = trapInfo;
                    return false;
                }
                // No scroll room — fall through to the 'exit' branch so
                // the user can escape (e.g., return to the native
                // address bar above the WebView). Mark the fall-through
                // so we skip the local overlay suppress below.
                fellThroughFromScroll = true;
                debugLog(log, `boundary ${direction.name}: no scroll room, falling through to exit`);
            }

            if (boundaryBehavior === 'none') {
                // Silent boundary — no exit dispatch, no scroll.
                if (state.nextTargets) {
                    state.nextTargets[direction.name] = null;
                }
                state.currentTrap = trapInfo;
                return false;
            }

            // Default 'exit' behaviour. Also reached when
            // `boundaryScrollBehavior === 'scroll'` had no scroll room
            // (see fall-through above).
            // Accessibility announcement for boundaries
            if (config.announceBoundaries) {
                if (trapInfo) {
                    announce(`In ${trapInfo.trapId}. Press ${trapInfo.escapeKey} to close.`, state, 'polite');
                } else {
                    announce(`Edge of content. Cannot move ${direction.name}.`, state, 'polite');
                }
            }

            debugLog(log, `boundary reached, notifying native: ${direction.name}`);
            sendFocusExit(direction.name, !!trapInfo)
                .then((result) => {
                    if (!result.success) {
                        debugLog(log, 'focusExit relay error', result.error);
                    }
                })
                .catch((e) => {
                    debugLog(log, 'focusExit error', e);
                });

            if (!fellThroughFromScroll) {
                // Real exit (boundaryScrollBehavior:'exit' OR a
                // legitimately-unscrollable direction in 'scroll' mode
                // — i.e. horizontal). Dispatch the custom event so any
                // wrapper-side suppress-on-exit listener fires.
                try {
                    const exitEvent = new CustomEvent('spatialNavigationExit', {
                        detail: toPageVisibleDetail({
                            direction: direction.name,
                            inTrap: !!trapInfo,
                            trapInfo: trapInfo,
                        }),
                        bubbles: true,
                        cancelable: false,
                    });
                    document.dispatchEvent(exitEvent);
                } catch (e) {
                    log.warn('failed to dispatch exit event', e);
                }

                // Hide overlay & previews while focus exits to native UI.
                // This is deliberately an internal call rather than a listener
                // on the outbound CustomEvent: page scripts can dispatch that
                // event type themselves, so it must not be an unauthenticated
                // command channel back into overlay state. The helper also
                // starts the bounded auto-recovery timer for real exits.
                suppressOverlay(state, 'spatialNavigationExit');
            } else {
                debugLog(
                    log,
                    'scroll-fall-through exit — skipping local overlay suppress; ' +
                        'host handler decides whether focus actually leaves'
                );
            }
        }

        if (state.nextTargets) {
            state.nextTargets[direction.name] = null;
        }

        // Update current trap state
        state.currentTrap = trapInfo;

        return false;
    }

    // Dispatch navbeforefocus event (cancelable)
    const canMove = dispatchNavEvent('navbeforefocus', target.data.element, {
        dir: direction.name,
        relatedTarget: currentEntry.element,
    });

    if (!canMove) {
        // Web app called preventDefault() on navbeforefocus — cancel navigation.
        debugLog(log, 'navigation cancelled by navbeforefocus handler');
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }
        return false;
    }

    if (event) {
        event.preventDefault();
        event.stopPropagation();
    }

    state.lastMove = {
        fromIndex: currentIndex,
        toIndex: target.index,
        direction: direction.name,
        passIndex: typeof target.passIndex === 'number' ? target.passIndex : 0,
        // R29-02: intrinsic clock — isNavigationDrivenFocus measures age in
        // the monotonic domain; an epoch stamp reads as permanently fresh,
        // bypassing the expensive-preview interval for the target forever.
        // Null clock stamps 0, which reads as maximally stale — the safe
        // direction for a freshness proof.
        timestamp: intrinsicNow() ?? 0,
    };

    // log.info (stripped from prod bundle) so debug builds show which
    // element wins the directional scoring without flooding prod
    // logcat at navigation rate. Switch to the .debug.js bundle to
    // capture these via adb when diagnosing "DOWN went somewhere
    // unexpected" reports.
    if (DEBUG) {
        infoLog(
            log,
            `moveInDirection(${direction.name}) from=${describeElement(currentEntry.element)} to=${describeElement(target.data.element)} passIndex=${target.passIndex ?? 0}`
        );
    }

    simulatePointerEvents(currentEntry.element, target.data.element);

    const focusApplied = applyFocus(target.data.element, state);

    if (!focusApplied) {
        return false;
    }

    // FIX: Update state.currentIndex immediately so scroll listeners and other logic
    // see the correct active element.
    state.currentIndex = target.index;

    // Keep focus-group enterMode=last memory current without waiting for the
    // next full/incremental scan to observe the focus change.
    if (target.data.groupId) {
        state.focusGroups[target.data.groupId]?.updateLastFocused(target.data);
    }

    // Clear trap state when successfully moving
    state.currentTrap = null;

    // Accessibility announcement for successful navigation
    if (config.announceNavigation) {
        const description = getAccessibleDescription(target.data.element as HTMLElement, config);
        announce(description, state, 'polite');
    }

    // Update instrumentation immediately for tests
    if (state.instrumentation) {
        state.instrumentation.lastActive = describeElement(target.data.element);
        state.instrumentation.lastOverlay = describeElement(target.data.element);
        state.instrumentation.activeIndex = target.data.index;
        state.instrumentation.lastUpdate = Date.now();
        state.instrumentation.lastDirection = direction.name;
    }

    // Schedule pre-computation for next navigation
    precomputeCandidates(state);

    requestAnimationFrame(function () {
        if (!isCurrentInstall(state.handlerId)) return;
        try {
            const style = window.getComputedStyle(target.data.element);
            const snapAlign = style.scrollSnapAlign;
            const el0 = target.data.element as HTMLElement;

            // scroll-snap-align is [block inline] per spec (single value
            // both axes) — parseScrollSnapAlign handles the two-value
            // syntax the substring checks used to misread (both axes ended
            // up equal, so 'end start' parsed as start/start).
            //
            // scrollIntoView deliberately receives nearest/nearest ALWAYS:
            // its logical block/inline options are interpreted by EVERY
            // scrolling ancestor in that ancestor's OWN writing mode, so an
            // alignment intended for the snap container leaks onto outer
            // scrollers — in mixed writing modes with axes inverted, but
            // even in uniform modes where a carousel's inline alignment
            // applies to the page. Snap alignment applies ONLY on the
            // navigation axis and ONLY inside the snap container: the
            // reveal is mode-neutral here, and the alignment is applied
            // scoped in physical coordinates below.
            let snapBlockAlign = 'none';
            let snapInlineAlign = 'none';
            if (snapAlign && snapAlign !== 'none') {
                const parsed = parseScrollSnapAlign(snapAlign);
                snapBlockAlign = parsed.blockAlign;
                snapInlineAlign = parsed.inlineAlign;
            }

            // Add visual breathing room so the focus ring's outer halo
            // (glow box-shadow + outline-offset) isn't clipped by the
            // viewport edge when `block: 'nearest'` would snap the
            // element flush against the edge.
            //
            // Previously this was a follow-up `scrollBy` in a nested
            // `requestAnimationFrame`, which produced a visible
            // "double-stage" focus settle (element snaps to the edge,
            // then jumps 16 px inward one frame later). The fix:
            // temporarily set `scroll-margin` on the target element
            // BEFORE calling `scrollIntoView`. Native scroll math
            // honours `scroll-margin` and bakes the buffer into the
            // SINGLE atomic scroll — no second frame, no visible
            // double-stage.
            //
            // We restore the prior inline `scroll-margin` after a
            // microtask so page styles aren't permanently mutated.
            const el = target.data.element;
            const SCROLL_BUFFER = '16px';
            const prevScrollMargin = el.style.scrollMargin;
            // An author inline scroll-margin is deliberate layout information —
            // respect it as-is instead of clobbering it with the generic halo
            // buffer (also sparing two mutation-observer records per move).
            const applyBuffer = prevScrollMargin === '';
            try {
                // This temporary implementation detail is not a page-driven
                // visibility mutation. Mark it before assignment so the
                // extension's own observer does not turn every successful
                // move into a trailing full DOM rescan.
                if (applyBuffer) {
                    markInternalAttributeMutation(el, 'style');
                    el.style.scrollMargin = SCROLL_BUFFER;
                }
                el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                // Scoped snap alignment: manual physical-axis adjustment of
                // the snap container alone (see applySnapAlignmentInContainer
                // for why scrollIntoView cannot carry this). Runs after the
                // reveal so the rects reflect the settled position.
                if (snapBlockAlign !== 'none' || snapInlineAlign !== 'none') {
                    const snapContainer = findSnapScrollContainer(el0);
                    if (snapContainer) {
                        applySnapAlignmentInContainer(
                            el0,
                            snapContainer,
                            direction.name,
                            snapBlockAlign,
                            snapInlineAlign
                        );
                    }
                }
            } finally {
                // Restore on the next microtask so the scroll math runs
                // with the buffer applied, then the inline style is
                // cleared. We do NOT restore synchronously because some
                // browsers schedule the scroll computation off the main
                // thread and might re-read style mid-scroll. The restore is
                // marked internal for the same reason as the write — an
                // unmarked restore is indistinguishable from a page style
                // mutation and escalates container tiles into full rescans.
                if (applyBuffer) {
                    queueMicrotask(() => {
                        try {
                            markInternalAttributeMutation(el, 'style');
                            el.style.scrollMargin = prevScrollMargin;
                        } catch {
                            // ignore
                        }
                    });
                }
            }
        } catch {
            // ignore scroll failures
        }
    });

    return true;
}

/**
 * Ensure there is a valid focused element before processing navigation.
 * Attempts to recover focus if the current element was removed from the DOM.
 * Uses position-based recovery to prevent "popping to top" during virtual scroll.
 *
 * @param state - Global state object
 * @returns Valid focused element or null if none available
 */
export function ensureValidFocus(state: SpatialNavState): Element | null {
    if (state.config && state.config.autoRefocus === false) {
        return getActiveElement();
    }

    const active = getActiveElement();
    if (active && active instanceof HTMLElement && state.focusableElements.includes(active)) {
        return active;
    }

    const lastElement = state.lastFocusedElement;
    if (lastElement && state.focusableElements.includes(lastElement)) {
        // If focus was lost (e.g. due to scrolling/touch), re-apply focus to the last known
        // element so the next D-pad press continues navigation instead of "boundary" no-op.
        if (applyFocus(lastElement, state)) {
            state.currentIndex = state.focusableElements.indexOf(lastElement);
            return lastElement;
        }
    }

    debugLog(log, 'focus lost, attempting recovery');

    // 1. Recover via stored element description from the last overlay update.
    const lastOverlay = state.instrumentation?.lastOverlay;
    if (lastOverlay) {
        const recovered = state.focusables.find((entry: FocusableEntry) => {
            return describeElement(entry.element) === lastOverlay;
        });
        if (recovered?.element && applyFocus(recovered.element, state)) {
            debugLog(log, `recovered via lastOverlay: ${lastOverlay}`);
            state.currentIndex = state.focusableElements.indexOf(recovered.element);
            return recovered.element;
        }
    }

    // 2. Position-based recovery using a stored geometric hint.
    // Prevents "popping to top" when virtual scroll recycles the focused element.
    const positionHint = state.lastFocusPosition;
    const hintNow = intrinsicNow();
    const hintAgeMs = positionHint && hintNow !== null ? hintNow - positionHint.timestamp : Infinity;

    if (positionHint && hintAgeMs < POSITION_HINT_EXPIRY_MS && state.focusables.length > 0) {
        debugLog(log, `using position hint (${hintAgeMs}ms old)`);

        let bestEntry: FocusableEntry | null = null;
        let bestDistance = Infinity;

        for (const entry of state.focusables) {
            if (!entry.rect) continue;
            const dx = entry.centerX - positionHint.centerX;
            const dy = entry.centerY - positionHint.centerY;
            const distance = Math.sqrt(dx * dx + dy * dy);

            if (distance < bestDistance) {
                bestDistance = distance;
                bestEntry = entry;
            }
        }

        if (bestEntry?.element && applyFocus(bestEntry.element, state)) {
            debugLog(
                log,
                `position-based recovery: ${describeElement(bestEntry.element)} at ${bestDistance.toFixed(0)}px`
            );
            state.currentIndex = state.focusableElements.indexOf(bestEntry.element);
            state.lastFocusPosition = null;
            return bestEntry.element;
        }
    }

    // 3. Configured resting element (v3.3.0 R4) — where focus rests when
    // nothing else is valid, e.g. the playback surface root. Consulted before
    // the arbitrary fallback: the contract is deterministic recovery, not
    // nearest-random. Eligibility is checked at use time — a resting element
    // that is itself ineligible degrades to ordinary recovery below rather
    // than stranding focus harder.
    //
    // Precedence vs position-hint (step 2), decided and documented: the hint
    // expires after POSITION_HINT_EXPIRY_MS (2s), while playback overlays
    // auto-hide on idle timers longer than that — so for UC2 (overlay auto-
    // hide) the hint has always already expired and this resting step is the
    // first live candidate. The ordering only matters when focus was lost
    // within 2s of the last movement, where spatial continuity is the better
    // answer anyway (that timing is the virtualization-recycling signature
    // position hints exist for). Light-DOM limitation: querySelector does not
    // pierce open shadow roots — a resting element inside shadow DOM is not
    // reachable even with traverseShadowDom enabled.
    const restingSelector = state.config.focusRestingElement;
    if (restingSelector) {
        try {
            const resting = document.querySelector(restingSelector);
            if (
                resting instanceof HTMLElement &&
                state.focusableElements.includes(resting) &&
                applyFocus(resting, state)
            ) {
                debugLog(log, `resting-element recovery: ${restingSelector}`);
                state.currentIndex = state.focusableElements.indexOf(resting);
                return resting;
            }
        } catch {
            // A selector that passed validation but throws at query time
            // degrades to ordinary recovery — config must never brick input.
        }
    }

    // 4. Strategy fallback: visible element or first. Computed lazily after
    // resting recovery — the visibility scan is wasted work when resting wins.
    const strategy = state.config?.refocusStrategy ?? 'closest';
    const fallbackEntry: FocusableEntry | undefined =
        strategy === 'first'
            ? state.focusables[0]
            : state.focusables.find((entry: FocusableEntry) => entry.rect && isRectVisible(entry.rect, 0)) ||
              state.focusables[0];

    if (fallbackEntry?.element && applyFocus(fallbackEntry.element, state)) {
        debugLog(log, `fallback recovery: ${describeElement(fallbackEntry.element)}`);
        state.currentIndex = state.focusableElements.indexOf(fallbackEntry.element);
        return fallbackEntry.element;
    }

    return null;
}

/**
 * Focus-verification success check. `getActiveElement` resolves through open
 * shadow roots, so a plain equality check would misreport two legitimate
 * outcomes: focus landing on the target itself, and focus delegated INTO the
 * target's own shadow tree (delegatesFocus hosts) — both mean the target
 * received focus in composed terms.
 */
function isFocusWithin(active: Element | null, element: Element): boolean {
    if (!active) return false;
    if (active === element) return true;
    try {
        return containsShadowAware(element, active);
    } catch {
        return false;
    }
}

function applyFocus(element: Element, state: SpatialNavState): Element | null {
    if (!element) {
        return null;
    }

    const htmlEl = element as HTMLElement;
    // Read inside the guard (R17-03): tagName is attacker-overridable and this
    // sat before the try, letting a throwing focus target escape applyFocus.
    let tagName: string;
    try {
        tagName = typeof htmlEl.tagName === 'string' ? htmlEl.tagName.toLowerCase() : '';

        // Handle IFrames separately
        if (tagName === 'iframe' && state.config?.iframeSupport?.enabled) {
            const iframeEl = htmlEl as HTMLIFrameElement;
            if (
                state.config.iframeSupport.focusMethod === 'contentWindow' &&
                iframeEl.contentWindow &&
                typeof iframeEl.contentWindow.focus === 'function'
            ) {
                iframeEl.contentWindow.focus();
                state.lastFocusedElement = htmlEl;
                return element;
            }
        }

        const focusWithFallback = (): void => {
            if (typeof htmlEl.focus !== 'function') return;
            try {
                htmlEl.focus({ preventScroll: true });
            } catch {
                // Some pages/browsers don't support focus options.
                try {
                    htmlEl.focus();
                } catch {
                    // ignore
                }
            }
        };

        // Standard focus call
        focusWithFallback();

        // Verify focus was accepted. Verification must use the shadow-aware
        // active-element resolution: for a candidate inside an open shadow
        // root, document.activeElement is the HOST, never the target — raw
        // comparison would report every successful shadow focus as failure
        // (and needlessly mutate native shadow buttons with tabindex="-1").
        if (!isFocusWithin(getActiveElement(), htmlEl)) {
            // Attempt to make it focusable if it's not
            if (!htmlEl.hasAttribute('tabindex')) {
                debugLog(
                    log,
                    `element not accepting focus, setting tabindex="-1": ${describeElement(htmlEl)}`
                );
                htmlEl.setAttribute('tabindex', '-1');
                focusWithFallback();
            }
        }

        if (isFocusWithin(getActiveElement(), htmlEl)) {
            state.lastFocusedElement = htmlEl;
            return element;
        }
        debugLog(
            log,
            `focus call failed to change activeElement for ${describeElement(htmlEl)}; current=${describeElement(document.activeElement)}`
        );
    } catch (e) {
        warnThrottled(log, 'apply-focus-error', 10_000, 'error during applyFocus', e);
    }

    // Fallback: update state anyway if we're sure this is what we want?
    // Usually it's better to NOT update state if focus didn't move,
    // but some apps manage focus manually on click/keydown.
    // For now, only update if it's actually active.
    if (isFocusWithin(getActiveElement(), htmlEl)) {
        state.lastFocusedElement = htmlEl;
        return element;
    }

    return null;
}
