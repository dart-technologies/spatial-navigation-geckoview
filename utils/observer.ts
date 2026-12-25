/**
 * Mutation Observer utilities for Spatial Navigation System
 *
 * Handles DOM mutation detection with buffered architecture and conditional refresh.
 * Features framework-aware refresh scheduling for React/Vue/Angular.
 */

import { refreshFocusables, refreshAttributes, getActiveElement, focusableSelector } from './dom';
import { safeIsConnected, intrinsicNow, intrinsicNodeContains } from './intrinsic';
import { scheduleOverlayUpdate, storePositionHint } from './focus-helpers';
import { hideOverlay } from '../core/overlay';
import { createLogger, debugLog } from './logger';
import type { SpatialNavState } from '../core/state';
import { isCurrentInstall } from './installation';
import { walkComposedElementsBounded } from './dom-walk';

const log = createLogger('Observer');

/** Mutation attributes worth observing — narrow filter improves perf on busy SPAs. */
const RELEVANT_ATTRIBUTES = [
    'style',
    'class',
    'disabled',
    'hidden',
    'aria-hidden',
    // inert is ancestor-inherited focus exclusion (round 5): toggling it on a
    // wrapper changes the eligibility of every focusable inside, exactly like
    // aria-hidden — it must both be observed and force a full refresh.
    'inert',
    // open: <dialog> showModal()/close() lifecycle — a modal dialog inverts
    // the implicit-inertness of the entire background, so open/close must
    // rescan just like inert/aria-hidden flips. (<details open> is likewise
    // visibility-affecting for its content.)
    'open',
    'tabindex',
    'contenteditable',
    'href',
    'role',
    'aria-haspopup',
    'data-focus-group',
];

// Mutation buffer for batching changes. A page can generate mutations faster
// than the debounce interval; without a cap those records are unbounded memory.
const MAX_BUFFERED_MUTATIONS = 500;
// Trailing debounce may be extended briefly by new mutations, but not forever —
// otherwise a continuously mutating page can starve focusable refresh.
const MAX_DEBOUNCE_EXTENSION_MS = 500;
// Above this many attribute mutations in one flush, a single bounded full scan
// is cheaper and more predictable than hundreds of O(n) incremental splices.
const MAX_INCREMENTAL_ATTRIBUTE_MUTATIONS = 16;
type BufferedMutation = {
    type: 'childList' | 'attributes';
    target: Node | null;
    attributeName: string | null;
    /**
     * The extension marked this element+attribute as its own write. Records
     * carry no timestamp, so a page mutation to the same element+attribute in
     * the same window is indistinguishable — dropping the record entirely used
     * to retroactively suppress genuine page changes. Instead such records are
     * processed as incremental-only: they never force a full scan, but they DO
     * get the targeted eligibility recheck, which is correct for both cases.
     */
    internal?: boolean;
};

const mutationBuffer: BufferedMutation[] = [];
let mutationBufferOverflowed = false;
let mutationTimer: ReturnType<typeof setTimeout> | null = null;
let mutationTimerStartedAt = 0;

// ===== Framework Detection & Scheduling =====

interface FrameworkAdapter {
    name: string;
    detect: () => boolean | null | undefined | Element;
    scheduleRefresh: (callback: () => void) => void;
}

/**
 * Framework adapters for delayed refresh after reconciliation.
 */
const frameworkAdapters: Record<string, FrameworkAdapter> = {
    react: {
        name: 'React',
        detect: () => {
            const hasHook = typeof window !== 'undefined' && window.__REACT_DEVTOOLS_GLOBAL_HOOK__;
            const reactRoot = document.querySelector('[data-reactroot]');
            const reactId = document.querySelector('[data-reactid]');
            return !!(hasHook || reactRoot || reactId);
        },
        scheduleRefresh: (callback) => {
            // React uses scheduler internally; use postTask if available
            if (typeof scheduler !== 'undefined' && scheduler.postTask) {
                scheduler.postTask(callback, { priority: 'background' });
            } else if (typeof requestIdleCallback !== 'undefined') {
                requestIdleCallback(callback, { timeout: 200 });
            } else {
                // Fallback: wait for microtask + rAF
                Promise.resolve().then(() => requestAnimationFrame(callback));
            }
        },
    },
    vue: {
        name: 'Vue',
        detect: () => {
            const hasVue = typeof window !== 'undefined' && window.__VUE__;
            const vueData = document.querySelector('[data-v-]');
            const vueApp = document.querySelector('.__vue_app__');
            return !!(hasVue || vueData || vueApp);
        },
        scheduleRefresh: (callback) => {
            // Vue uses nextTick which schedules after microtasks
            Promise.resolve().then(() => setTimeout(callback, 50));
        },
    },
    angular: {
        name: 'Angular',
        detect: () => {
            const hasTestability =
                typeof window !== 'undefined' && typeof window.getAllAngularTestabilities === 'function';
            const ngVersion = document.querySelector('[ng-version]');
            const appRoot = document.querySelector('app-root');
            return !!(hasTestability || ngVersion || appRoot);
        },
        scheduleRefresh: (callback) => {
            // Use Angular's testability API if available
            if (typeof window.getAllAngularTestabilities === 'function') {
                const testabilities = window.getAllAngularTestabilities() as {
                    whenStable: (cb: () => void) => void;
                }[];
                const firstTestability = testabilities?.[0];
                if (firstTestability) {
                    firstTestability.whenStable(callback);
                    return;
                }
            }
            // Fallback: wait for zone.js to settle
            setTimeout(callback, 100);
        },
    },
    svelte: {
        name: 'Svelte',
        detect: () => {
            return !!(typeof window !== 'undefined' && document.querySelector('[class*="svelte-"]'));
        },
        scheduleRefresh: (callback) => {
            // Svelte is synchronous, just use microtask
            Promise.resolve().then(callback);
        },
    },
};

/**
 * Detect which framework is being used (cached).
 *
 * @param state - Global state object
 * @returns Framework adapter or null
 */
function detectFramework(state: SpatialNavState): FrameworkAdapter | null {
    // Use cached result if available
    if (state.detectedFramework) {
        return state.detectedFramework as FrameworkAdapter;
    }
    if (state.detectedFramework === false) {
        return null;
    }

    for (const [, adapter] of Object.entries(frameworkAdapters)) {
        try {
            if (adapter.detect()) {
                debugLog(log, `detected framework: ${adapter.name}`);
                state.detectedFramework = adapter;
                return adapter;
            }
        } catch {
            // Detection failed, try next.
        }
    }

    state.detectedFramework = false; // Mark as "no framework detected"
    return null;
}

/**
 * Schedule a refresh with framework-aware timing.
 *
 * @param callback - Refresh callback
 * @param state - Global state object
 */
function scheduleFrameworkAwareRefresh(callback: () => void, state: SpatialNavState): void {
    const config = state.config;
    const safeCallback = (): void => {
        try {
            callback();
        } catch (error) {
            log.warn('framework-aware refresh callback failed', error);
        }
    };

    if (!config.frameworkAwareRefresh) {
        // Framework-aware refresh disabled, run immediately
        safeCallback();
        return;
    }

    const framework = detectFramework(state);
    if (framework) {
        let fired = false;
        const runOnce = (): void => {
            if (fired) return;
            fired = true;
            safeCallback();
        };
        try {
            framework.scheduleRefresh(runOnce);
            // Framework stability hooks are integration points controlled by the
            // page/framework. A hook that never settles must not starve focusable
            // refresh forever; the trailing fallback is idempotent when the
            // framework callback runs first.
            setTimeout(runOnce, MAX_DEBOUNCE_EXTENSION_MS);
        } catch (error) {
            // Framework hooks are page/framework-controlled integration points.
            // A throwing or broken hook must not escape the mutation flush or
            // permanently drop the refresh.
            log.warn(`framework scheduler ${framework.name} failed; using direct refresh`, error);
            runOnce();
        }
    } else {
        // No framework detected, run immediately
        safeCallback();
    }
}

/**
 * Process buffered mutations with conditional refresh strategy.
 * Uses framework-aware scheduling for optimal performance.
 *
 * @param state - Global state object
 */
function flushMutations(state: SpatialNavState): void {
    if (mutationBuffer.length === 0) return;

    const config = state.config;
    const debounce = config.mutationDebounce ?? 100;
    // R28-04: the anti-starvation window runs on the intrinsic clock — a
    // frozen or manipulated page clock could defeat the extension bound
    // (starving refreshes forever) or collapse it (per-mutation scans).
    // A null reading preserves the existing timer schedule exactly as-is:
    // no further extension, no reset — the pending flush fires on its
    // original timer.
    const now = intrinsicNow();

    if (mutationTimer) {
        // Preserve normal trailing debounce for short bursts, but stop resetting
        // the timer after MAX_DEBOUNCE_EXTENSION_MS. This bounds refresh latency
        // even if the page mutates forever.
        if (now === null) {
            return;
        }
        if (now - mutationTimerStartedAt < MAX_DEBOUNCE_EXTENSION_MS) {
            clearTimeout(mutationTimer);
        } else {
            return;
        }
    } else {
        mutationTimerStartedAt = now ?? 0;
    }

    mutationTimer = setTimeout(() => {
        if (state.mutationObserver && staleObserverDisconnect(state, state.mutationObserver)) return;
        // Snapshot and clear BEFORE framework-aware scheduling. React/Angular
        // callbacks are asynchronous; clearing the shared buffer first used to
        // erase the very attribute records the incremental path needed.
        const bufferedMutations = mutationBuffer.splice(0);
        const overflowed = mutationBufferOverflowed;
        mutationBufferOverflowed = false;
        mutationTimer = null;
        mutationTimerStartedAt = 0;
        // CRITICAL: Store position hint BEFORE any refresh to enable geometric recovery
        // This prevents "popping to top" when virtual scroll recycles the focused element
        storePositionHint(state);

        // Force a full refresh whenever the DOM tree changes OR a visibility-
        // affecting attribute flips. The incremental path inspects only the
        // mutation target, but aria-hidden/hidden/style/class on a wrapper
        // transitively excludes/restores every focusable inside (class and
        // style commonly control display/visibility through selectors or
        // inline CSS). Without this, toggling a tab panel's wrapper leaves
        // stale focusables until the next childList mutation.
        const wasAlreadyDirty = state.dirty;
        const attributeMutationCount = bufferedMutations.filter((m) => m.type === 'attributes').length;
        const needsFullRefresh =
            wasAlreadyDirty ||
            overflowed ||
            attributeMutationCount > MAX_INCREMENTAL_ATTRIBUTE_MUTATIONS ||
            bufferedMutations.some((m) => {
                if (m.type === 'childList') return true;
                if (m.type === 'attributes') {
                    if (m.internal) {
                        // Internal marks exist for leaf-ish feedback writes
                        // (spatnav-pressed, scroll-margin). When the marked
                        // target is a CONTAINER of tracked candidates, the
                        // mark is indistinguishable from a page class/style
                        // change affecting those descendants — a per-target
                        // recheck would leave them stale (R8-3). Escalate.
                        if (m.target && internalTargetContainsFocusable(m.target as Element, state)) {
                            return true;
                        }
                        return false;
                    }
                    return (
                        m.attributeName === 'aria-hidden' ||
                        m.attributeName === 'inert' ||
                        m.attributeName === 'open' ||
                        // disabled is ancestor-inherited through <fieldset>: a
                        // toggle on the fieldset changes every descendant
                        // control's eligibility, which the per-target incremental
                        // path cannot see. (The same mutation on a leaf control
                        // over-triggers a full scan — bounded and rare.)
                        m.attributeName === 'disabled' ||
                        m.attributeName === 'hidden' ||
                        m.attributeName === 'style' ||
                        m.attributeName === 'class' ||
                        m.attributeName === 'data-focus-group'
                    );
                }
                return false;
            });

        // Invalidate precomputed cache
        state.dirty = true;
        state.precomputedTargets = null;

        const doRefresh = (): void => {
            // Framework-aware scheduling (React/Angular callbacks, or the
            // fallback timeout) defers execution past the staleness check
            // above. Re-check currency at execution time so a world superseded
            // between scheduling and execution never runs one more full scan —
            // the check every other deferred path in this codebase performs.
            if (!isCurrentInstall(state.handlerId)) {
                debugLog(log, 'deferred refresh dropped — installation superseded');
                return;
            }
            if (needsFullRefresh) {
                debugLog(log, 'childList mutation → full refresh');
                refreshFocusables(state);
            } else {
                debugLog(log, 'attribute mutation → incremental update');
                refreshAttributes(state, bufferedMutations as MutationRecord[]);
                state.dirty = false;
            }

            const active = getActiveElement() as HTMLElement | null;
            // Earlier versions hid the overlay whenever `state.focusableElements`
            // didn't include the active element. That over-fires:
            //   - React/Vue/etc. re-mount focused elements with new node
            //     identity during render — same logical focus, different
            //     node reference; the new node hadn't yet been picked up
            //     by `refreshFocusables` at this point in the mutation.
            //   - Scroll-driven lazy-loads on rich pages (e.g. dart.art's
            //     hero animations) fire frequent childList mutations
            //     that trigger a full refresh; transient races between
            //     the refresh and the host's still-attached focus
            //     element caused the user-reported "focus ring vanishes
            //     after viewport shift" bug.
            //
            // Only hide if the active element is genuinely no longer a
            // valid focus target — disconnected from the DOM or fallen
            // back to body / documentElement. Otherwise reposition.
            // Rendered-visibility is part of validity: a connected element
            // hidden by display:none (self or ancestor — empty client rects)
            // or visibility:hidden (inherited, so the computed value reflects
            // ancestors) is not a focus target the overlay should track.
            // Browsers self-correct focus in these cases within a task, so
            // this governs the interim window; inertness is deliberately not
            // walked here — engines blur on inert application eagerly, and
            // the flat-tree inertness walk per flush is cost-unjustified for
            // the residual sub-task window.
            let renderedHidden = false;
            if (active && active instanceof HTMLElement && safeIsConnected(active)) {
                try {
                    if (active.getClientRects().length === 0) {
                        renderedHidden = true;
                    } else {
                        const activeStyle = window.getComputedStyle(active);
                        if (activeStyle.visibility === 'hidden' || activeStyle.display === 'none') {
                            renderedHidden = true;
                        }
                    }
                } catch {
                    renderedHidden = false; // unreadable style — keep prior behavior
                }
            }
            const isValidFocus =
                !!active &&
                active instanceof HTMLElement &&
                safeIsConnected(active) &&
                active !== document.body &&
                active !== document.documentElement &&
                !renderedHidden;
            if (isValidFocus) {
                scheduleOverlayUpdate(active, state);
            } else if (state.overlay) {
                debugLog(log, 'current focus invalidated by mutation, hiding overlay', {
                    hasActive: !!active,
                    isConnected: active ? safeIsConnected(active) : false,
                    isBody: active === document.body,
                });
                hideOverlay(state);
            }
        };

        // Use framework-aware scheduling
        scheduleFrameworkAwareRefresh(doRefresh, state);
    }, debounce);
}

const MAX_OWNED_CHILDLIST_NODES = 8;

function childListInvolvesElementNodes(nodeList: NodeList): boolean {
    // Over-cap lists fail toward FOREIGN (R10-03): an element at index 8+
    // must not launder the record into the exemption — the extension's
    // announcer writes are single text nodes, so anything this large is
    // suspicious by construction.
    if (nodeList.length > MAX_OWNED_CHILDLIST_NODES) return true;
    for (let i = 0; i < nodeList.length; i++) {
        if (nodeList[i]?.nodeType === 1) return true;
    }
    return false;
}

function isExtensionOwnedMutation(mutation: MutationRecord, state: SpatialNavState): boolean {
    // Structural ownership (R9-3): the exemption must cover exactly what the
    // extension itself mutates, nothing more. Everything the overlay renders
    // lives in the host's SHADOW tree — invisible to this document-level
    // observer — so any light-DOM node inside the host is foreign by
    // construction, and a page planting a <dialog> (or anything else) there
    // can no longer launder its mutations through the exemption.
    const target = mutation.target;
    if (target === state.overlayHost) {
        // The extension writes host attributes (z-index, theme). It never
        // inserts light children — a childList record on the host is foreign.
        return mutation.type === 'attributes';
    }
    if (target === state.announcer) {
        // The announcer is leaf text: the extension replaces its textContent
        // per navigation. Element insertions inside it are foreign-planted.
        if (mutation.type !== 'childList') return false;
        return (
            !childListInvolvesElementNodes(mutation.addedNodes) &&
            !childListInvolvesElementNodes(mutation.removedNodes)
        );
    }
    return false;
}

const internalAttributeMutationUntil = new WeakMap<Element, Map<string, number>>();

/**
 * Mark an attribute mutation that the extension itself is about to perform.
 *
 * Navigation uses temporary inline `scroll-margin` and press-feedback classes.
 * Those implementation details are not page visibility changes, but they flow
 * through the same subtree observer and would otherwise force a full focusable
 * rescan after every successful activation/movement. Suppression is narrowly
 * scoped to one element/attribute for a short microtask-scale window; external
 * mutations on other elements (or later mutations on this one) still refresh.
 */
export function markInternalAttributeMutation(
    element: Element,
    attributeName: 'style' | 'class',
    durationMs = 50
): void {
    let attrs = internalAttributeMutationUntil.get(element);
    if (!attrs) {
        attrs = new Map();
        internalAttributeMutationUntil.set(element, attrs);
    }
    // Null clock: skip the mark entirely. An epoch-stamped expiry written in
    // a clockless window misreads as live after the clock recovers at a small
    // positive reading, misclassifying genuine page mutations as extension
    // echoes (suppressed rechecks — the round-8 defect shape). The unmarked
    // echo instead reads as a page mutation and costs one recheck — the
    // benign direction.
    // Null clock: skip the mark entirely. An epoch-stamped expiry written in
    // a clockless window misreads as live after the clock recovers at a small
    // positive reading, misclassifying genuine page mutations as extension
    // echoes (suppressed rechecks — the round-8 defect shape). The unmarked
    // echo instead reads as a page mutation and costs one recheck — the
    // benign direction.
    const markNow = intrinsicNow();
    if (markNow === null) return;
    attrs.set(attributeName, markNow + durationMs);
}

function isInternalAttributeMutation(element: Element, attributeName: string | null): boolean {
    if (!attributeName) return false;
    const attrs = internalAttributeMutationUntil.get(element);
    if (!attrs) return false;
    const expiry = attrs.get(attributeName);
    if (expiry === undefined) return false;
    const now = intrinsicNow();
    if (now === null) return false;
    if (now <= expiry) return true;
    attrs.delete(attributeName);
    if (attrs.size === 0) internalAttributeMutationUntil.delete(element);
    return false;
}

function staleObserverDisconnect(state: SpatialNavState, observer: MutationObserver): boolean {
    if (isCurrentInstall(state.handlerId)) return false;
    observer.disconnect();
    if (state.mutationObserver === observer) state.mutationObserver = null;
    mutationBuffer.length = 0;
    mutationBufferOverflowed = false;
    mutationTimerStartedAt = 0;
    if (mutationTimer) {
        clearTimeout(mutationTimer);
        mutationTimer = null;
    }
    return true;
}

/**
 * Does `target` contain any focusable-matching descendant — tracked or not?
 * (R9-4: the tracked-only check missed the exact exploit — a page class/style
 * change on the marked container that REVEALS a previously hidden, therefore
 * untracked, focusable descendant.) Composed-aware so shadow-internal
 * descendants count too. Early-terminating bounded walk; only evaluated for
 * internal-marked records, which the extension itself rate-limits to a few
 * per user action.
 */
function internalTargetContainsFocusable(target: Element, _state: SpatialNavState): boolean {
    let found = false;
    let visited = 0;
    const budget = 2000;
    try {
        walkComposedElementsBounded(target, { nodes: budget }, (el) => {
            visited++;
            if (el.matches(focusableSelector)) {
                found = true;
                return false; // stop the walk
            }
            return undefined;
        });
    } catch {
        // Matcher/walker failures fail open toward escalation — the safe side.
        return true;
    }
    if (found) return true;
    // Budget exhaustion is not a proof of absence (R10-04): a container
    // larger than the walk budget could hide the match past the truncation
    // point. Escalate — the conservative direction, and bounded in frequency
    // because internal marks are rare.
    return visited >= budget;
}

/**
 * Attach MutationObserver with buffered architecture.
 *
 * @param state - Global state object
 */
export function attachMutationObserver(state: SpatialNavState): void {
    if (state.mutationObserver) return;

    const config = state.config;
    if (config.observeMutations === false) {
        debugLog(log, 'mutation observer disabled by config');
        return;
    }

    const observer = new MutationObserver((mutations) => {
        if (staleObserverDisconnect(state, observer)) return;
        const relevantMutations = mutations
            .filter((mutation) => {
                if (isExtensionOwnedMutation(mutation, state)) return false;
                if (mutation.type === 'childList') {
                    // Head tree churn (title/meta/script insertions) is
                    // visibility-irrelevant to focusable scanning and was never
                    // covered when the observer was body-rooted. Modal state
                    // does not depend on childList insertion — only showModal()
                    // creates modal-ness, and that 'open' attribute record is
                    // observed regardless of where the dialog sits — so this
                    // filter cannot launder modal transitions.
                    // Identity, not tag name (R10-02): closest('head') would
                    // match a page-planted fake <head> anywhere in the tree,
                    // letting page-controlled tag names decide mutation
                    // ownership. Only the document's actual head counts.
                    const t = mutation.target as Element;
                    const realHead = document.head;
                    if (realHead && t instanceof Node) {
                        // Intrinsic-preferred containment: a runtime-patched
                        // Node.prototype.contains must not launder head-tree
                        // churn into the scan pipeline or vice versa.
                        const containsFn = intrinsicNodeContains();
                        let inHead: boolean;
                        try {
                            inHead =
                                typeof containsFn === 'function'
                                    ? containsFn.call(realHead, t) === true
                                    : realHead.contains(t);
                        } catch {
                            inHead = false;
                        }
                        if (inHead) return false;
                    }
                    return mutation.addedNodes.length > 0 || mutation.removedNodes.length > 0;
                }
                if (mutation.type === 'attributes') {
                    return RELEVANT_ATTRIBUTES.includes(mutation.attributeName || '');
                }
                return false;
            })
            // Copy only the fields the refresh path needs. Retaining the raw
            // MutationRecord would also retain its added/removed NodeLists,
            // which can be very large on virtualized or chaotic pages.
            .map((mutation): BufferedMutation => {
                if (mutation.type === 'attributes') {
                    return {
                        type: 'attributes',
                        target: mutation.target,
                        attributeName: mutation.attributeName,
                        internal: isInternalAttributeMutation(
                            mutation.target as Element,
                            mutation.attributeName
                        ),
                    };
                }
                return { type: 'childList', target: null, attributeName: null };
            });

        if (relevantMutations.length > 0) {
            const capacity = Math.max(0, MAX_BUFFERED_MUTATIONS - mutationBuffer.length);
            if (capacity > 0) {
                mutationBuffer.push(...relevantMutations.slice(0, capacity));
            }
            if (relevantMutations.length > capacity) {
                mutationBufferOverflowed = true;
            }
            flushMutations(state);
        }
    });

    // Rooted at documentElement, not body (R9-2): a dialog appended to <html>
    // or <head> is connected and showModal()-capable, and a body-only observer
    // never sees its 'open' transition — silently breaking the scan-cache
    // invariant that modal state changes force full scans. documentElement
    // covers <head>, <body>, and direct html children; the head-childList
    // filter below preserves the historical non-coverage of head tree churn.
    observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: RELEVANT_ATTRIBUTES,
    });

    state.mutationObserver = observer;
    debugLog(log, 'mutation observer attached');
}

/**
 * Detach mutation observer (for cleanup).
 *
 * @param state - Global state object
 */
export function detachMutationObserver(state: SpatialNavState): void {
    if (state.mutationObserver) {
        state.mutationObserver.disconnect();
        state.mutationObserver = null;
        mutationBuffer.length = 0;
        mutationBufferOverflowed = false;
        mutationTimerStartedAt = 0;
        if (mutationTimer) {
            clearTimeout(mutationTimer);
            mutationTimer = null;
        }
        debugLog(log, 'mutation observer detached');
    }
}
