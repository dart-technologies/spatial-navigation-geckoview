/**
 * DOM utilities for Spatial Navigation System
 *
 * Handles element discovery, focus management, and element description.
 * Features Shadow DOM traversal, virtual scroll detection, and accessibility announcer.
 */

import { updateEntryGeometry } from '../core/geometry';
import {
    intrinsicIsConnected,
    intrinsicShadowRootGet,
    intrinsicShadowActiveGet,
    intrinsicNodeContains,
    intrinsicDocumentActiveGet,
    intrinsicTagNameGet,
    intrinsicMatches,
    intrinsicAttr,
    intrinsicHasAttr,
    intrinsicComputedStyle,
    intrinsicCreateElement,
    intrinsicStyleProperty,
    intrinsicNow,
} from './intrinsic';
import {
    FocusGroup,
    parseFocusGroupAttribute,
    findFocusGroupContainer,
    buildGroupHierarchy,
} from '../core/focus_group';
import { syncIntersectionObserver, observeNewElement, unobserveElement } from './intersection';
import { createLogger, debugLog, warnThrottled } from './logger';
import { isCurrentInstall } from './installation';
import {
    walkElementsBounded,
    walkComposedElementsBounded,
    MAX_SCAN_NODES,
    getShadowAwareParent,
    getBoundedTextContent,
} from './dom-walk';
import type { SpatialNavConfig } from '../core/config';
import type { SpatialNavState, FocusableEntry } from '../core/state';

const log = createLogger('DOM');

/** Threshold above which a focusable refresh is logged as slow (ms). */
const SLOW_REFRESH_THRESHOLD_MS = 50;

export const focusableSelector =
    'a[href], a[aria-haspopup], [role="link"], button:not([disabled]), [role="button"], [aria-haspopup="true"], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

// ===== Shadow DOM Traversal =====

/** Maximum nested shadow-root depth. Prevents stack overflow before the node budget applies. */
export const MAX_SHADOW_DEPTH = 16;

/** Maximum virtualized containers instrumented per scan. Each container costs up to three sentinel observations. */
export const MAX_VIRTUAL_CONTAINERS = 64;

/** Maximum focus-group containers instantiated per refresh. Bounds FocusGroup allocation and hierarchy sorting on hostile pages. */
export const MAX_FOCUS_GROUP_CONTAINERS = 512;

// `walkElementsBounded` and `MAX_SCAN_NODES` were extracted to ./dom-walk so
// low-level modules (e.g. core/geometry) can reuse the bounded walk without an
// import cycle — utils/dom imports from core/geometry, so core/geometry must not
// import from utils/dom. Re-exported here for backward compatibility with
// existing importers and tests.
export { walkElementsBounded, MAX_SCAN_NODES };

/**
 * Focus-group container discovery during the scan. Membership resolution
 * itself happens per-candidate over slot-aware flat-tree ancestry (see
 * createGroupMembershipResolver) — scan-time depth tracking resolved DOM-tree
 * ancestry, which cannot represent slot reparenting and left slotted members
 * recorded as ungrouped while movement-time containment treated them as
 * members. Discovery remains scan-time work: every scanned element carrying
 * data-focus-group is collected once, feeding group registration independent
 * of whether the container is itself focusable.
 */
function collectGroupContainer(element: Element, groupContainers: HTMLElement[] | null): void {
    if (!groupContainers || groupContainers.length >= MAX_FOCUS_GROUP_CONTAINERS) return;
    // Direct attribute read matches the movement-time and incremental
    // membership definitions exactly — one container definition everywhere.
    if (element.hasAttribute('data-focus-group')) {
        groupContainers.push(element as HTMLElement);
    }
}

/**
 * Find focusable elements including those in Shadow DOM.
 * Recursively traverses shadow roots; slotted light-DOM content needs no special
 * handling — it is the host's light children, which the same walk already visits.
 *
 * Performance optimizations:
 * - Uses Set<Element> for O(1) duplicate detection instead of Array.includes() O(n)
 * - Single pass through light DOM elements
 * - Early bailout for non-Shadow DOM mode
 *
 * @param root - Root node to search from (document, shadowRoot, or element)
 * @param config - Configuration object
 * @param visited - Set of visited shadow roots (to prevent infinite loops)
 * @param seen - Set of already-found elements (for deduplication)
 * @returns Array of focusable elements
 */
function findFocusablesDeep(
    root: Node,
    config: Partial<SpatialNavConfig>,
    groupContainers: HTMLElement[] = [],
    visited = new Set<Node>(),
    seen = new Set<Element>(),
    budget: { nodes: number } = { nodes: MAX_SCAN_NODES },
    shadowDepth = 0,
    modals: Element[] = []
): HTMLElement[] {
    const results: HTMLElement[] = [];

    // Prevent infinite loops with circular shadow DOM references
    if (visited.has(root)) {
        return results;
    }
    if (root.nodeType === 11) {
        // ShadowRoot. Depth is separate from the scan-node budget: deeply nested
        // shadow roots recurse before enough hosts are visited to exhaust it.
        if (shadowDepth > MAX_SHADOW_DEPTH) {
            warnThrottled(
                log,
                'shadow-depth-cap',
                10_000,
                `shadow DOM depth cap ${MAX_SHADOW_DEPTH} exceeded; truncating traversal`
            );
            return results;
        }
        visited.add(root);
    }

    const traverseShadow = !!(config && config.traverseShadowDom);

    // Single lazy, budget-bounded pre-order walk of this root's light tree. Per
    // element: collect it if focusable and descend into its shadow root. One
    // bounded walk (rather than querySelectorAll, which materializes the full
    // match list up front) means a hostile, very large DOM can never force a
    // complete enumeration before the shared node budget applies. The walk stays
    // within this root; the recursion descends across shadow boundaries, sharing
    // the same budget.
    try {
        walkElementsBounded(root as Element | Document, budget, (element, _depth) => {
            // Per-element exception isolation (R14-01): a hostile page can
            // define own throwing `matches`/`hasAttribute`/`shadowRoot`/
            // `tagName` properties on individual elements. Without isolation
            // the first such element aborts the entire scan, and the outer
            // catch fires a prod-retained warn per refresh at mutation cadence.
            // A throwing element is treated as a non-match — it can only
            // degrade its own page.
            try {
                if (isModalDialog(element)) modals.push(element);
                if (config.focusGroups?.enabled !== false) collectGroupContainer(element, groupContainers);
                if (!seen.has(element) && element.matches(focusableSelector)) {
                    seen.add(element);
                    results.push(element as HTMLElement);
                }

                if (!traverseShadow) {
                    return;
                }

                // Descend into the element's shadow root, sharing the budget. We do
                // NOT separately resolve <slot> assignments: slotted content is the
                // host's LIGHT-DOM children, which this same walk already visits in
                // the host's containing tree (deduped via `seen`). Calling
                // slot.assignedElements() would materialize the full assigned array
                // up front — exactly what this bounded walk exists to avoid.
                const host = element as HTMLElement;
                // Intrinsic shadow read (R23-05): in deep-scan mode this
                // descent is also the modal-collection path — a lying own
                // shadowRoot=null hides shadow-hosted dialogs from discovery
                // and their inertness scoping never applies.
                let hostShadow: ShadowRoot | null = null;
                const hostShadowGet = intrinsicShadowRootGet();
                try {
                    hostShadow =
                        typeof hostShadowGet === 'function'
                            ? (hostShadowGet.call(host) ?? null)
                            : (host.shadowRoot ?? null);
                } catch {
                    hostShadow = null;
                }
                if (hostShadow && !visited.has(hostShadow)) {
                    const shadowResults = findFocusablesDeep(
                        hostShadow,
                        config,
                        groupContainers,
                        visited,
                        seen,
                        budget,
                        shadowDepth + 1,
                        modals
                    );
                    // Do not use `results.push(...shadowResults)`: the scan budget
                    // permits enough matches for spread arguments to hit engine
                    // argument-count limits on hostile pages. A plain loop keeps
                    // deep shadow traversal within the same bounded-memory model.
                    for (const shadowResult of shadowResults) {
                        results.push(shadowResult);
                    }
                }
            } catch {
                return;
            }
        });
    } catch (e) {
        warnThrottled(log, 'deep-scan-failed', 10_000, 'deep DOM traversal error', e);
    }

    return results;
}

// ===== Virtual Scroll / Infinite List Support =====

/**
 * Detect virtual scroll containers on the page.
 *
 * @param config - Configuration object with virtualContainerSelectors
 * @returns Array of detected virtual containers
 */
export function detectVirtualContainers(config: Partial<SpatialNavConfig>): HTMLElement[] {
    if (!config || !config.observeVirtualContainers) {
        return [];
    }

    const selectors = config.virtualContainerSelectors || [];
    const containers: HTMLElement[] = [];
    if (selectors.length === 0) {
        return containers;
    }

    // Validate selectors once on a detached probe (matches() throws on invalid
    // syntax without touching the document), then find matches in a single lazy,
    // budget-bounded walk testing the COMBINED selector list. This avoids
    // querySelectorAll's full match-list materialization — a page matching many
    // of the (default-on) virtual-container selectors cannot force a huge
    // allocation during sentinel setup — while staying one matches() per element
    // regardless of how many selectors are configured.
    const probe = document.createElement('div');
    const valid = selectors.filter((s) => {
        try {
            probe.matches(s);
            return true;
        } catch {
            return false;
        }
    });
    if (valid.length === 0) {
        return containers;
    }
    const combined = valid.join(', ');

    const seen = new Set<HTMLElement>();
    try {
        walkElementsBounded(document, { nodes: MAX_SCAN_NODES }, (el) => {
            if (containers.length >= MAX_VIRTUAL_CONTAINERS) return false;
            // Per-element isolation (R14-01): own throwing `matches` properties
            // must not abort the scan — throwing elements are non-matches.
            try {
                if (el.matches(combined)) {
                    const host = el as HTMLElement;
                    if (!seen.has(host)) {
                        seen.add(host);
                        containers.push(host);
                    }
                }
            } catch {
                return undefined;
            }
            return undefined;
        });
    } catch (e) {
        warnThrottled(log, 'virtual-container-scan-failed', 10_000, 'virtual container scan failed', e);
    }

    return containers;
}

/**
 * Attach sentinel observers to virtual scroll containers.
 * Triggers refresh when sentinel elements become visible (indicating scroll near boundary).
 *
 * @param state - Global state object
 */
export function attachVirtualScrollSentinels(state: SpatialNavState): void {
    const config = state.config; // Assuming initialized state has config
    if (!config.observeVirtualContainers) {
        return;
    }

    // Disconnect existing observer
    if (state.virtualSentinelObserver) {
        state.virtualSentinelObserver.disconnect();
        state.virtualSentinelObserver = null;
    }

    const containers = detectVirtualContainers(config);
    state.virtualContainers = containers;

    if (containers.length === 0) {
        return;
    }

    debugLog(log, `detected ${containers.length} virtual scroll containers`);

    const debounceMs = config.virtualScrollDebounce ?? 150;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    if (typeof IntersectionObserver !== 'function') {
        debugLog(log, 'virtual scroll sentinels unavailable: IntersectionObserver missing');
        return;
    }

    const observer = new IntersectionObserver(
        (entries) => {
            if (!isCurrentInstall(state.handlerId)) {
                observer.disconnect();
                if (state.virtualSentinelObserver === observer) state.virtualSentinelObserver = null;
                return;
            }
            const shouldRefresh = entries.some((entry) => entry.isIntersecting);

            if (shouldRefresh && !state.virtualScrollPending) {
                state.virtualScrollPending = true;

                if (debounceTimer) {
                    clearTimeout(debounceTimer);
                }

                debounceTimer = setTimeout(() => {
                    // A runtime config update, re-scan, or newer content-script
                    // installation can detach this observer before its trailing
                    // debounce fires. Do not let a stale timer resurrect scanning
                    // work that the active config/installation disabled.
                    if (state.virtualSentinelObserver !== observer) return;
                    if (!isCurrentInstall(state.handlerId)) {
                        observer.disconnect();
                        if (state.virtualSentinelObserver === observer) state.virtualSentinelObserver = null;
                        return;
                    }
                    debugLog(log, 'virtual scroll sentinel triggered refresh');
                    state.dirty = true; // Invalidate precomputed cache before the scan
                    refreshFocusables(state);
                    state.dirty = false; // The scan just consumed the mutation state
                    state.virtualScrollPending = false;
                }, debounceMs);
            }
        },
        {
            rootMargin: '300px',
            threshold: 0,
        }
    );

    // Observe sentinel elements (first and last visible children)
    for (const container of containers) {
        // Per-container isolation (R15-05): children is an attacker-overridable
        // accessor — a throwing container must not abort sentinel setup (which
        // runs before key handler attachment during init) nor config updates.
        // The ENTIRE per-container block stays inside the guard (R16-03): the
        // accessor need not throw — it can return a throwing proxy or fake
        // collection whose length/index reads throw, or non-Element entries.
        try {
            const children = container.children;
            const observeIfElement = (candidate: unknown) => {
                if (candidate instanceof Element) observer.observe(candidate);
            };
            if (children.length > 2) {
                // Observe elements near the boundaries
                const sentinelIndexes = [1, Math.floor(children.length / 2), children.length - 2];
                for (const index of sentinelIndexes) {
                    observeIfElement(children[index]);
                }
            } else if (children.length > 0) {
                observeIfElement(children[0]);
                if (children.length > 1) {
                    observeIfElement(children[children.length - 1]);
                }
            }
        } catch {
            continue;
        }
    }

    state.virtualSentinelObserver = observer;
}

/**
 * Detach virtual-scroll sentinel tracking, including any stale-container state.
 * Used by runtime config updates that disable `observeVirtualContainers`.
 */
export function detachVirtualScrollSentinels(state: SpatialNavState): void {
    if (state.virtualSentinelObserver) {
        state.virtualSentinelObserver.disconnect();
        state.virtualSentinelObserver = null;
    }
    state.virtualContainers = [];
    state.virtualScrollPending = false;
}

// ===== Accessibility Announcer =====

/**
 * Setup ARIA live region for accessibility announcements.
 *
 * @param state - Global state object
 */
export function setupAccessibilityAnnouncer(state: SpatialNavState): void {
    const config = state.config;
    if (!config.enableAria) {
        return;
    }

    let announcer = document.getElementById('spatnav-announcer');
    const created = !announcer;
    if (!announcer) {
        announcer = document.createElement('div');
        announcer.id = 'spatnav-announcer';
        document.body.appendChild(announcer);
    }

    // Normalize even when reusing an existing node. The id is reserved extension
    // chrome; a page-precreated node must not be able to remove the live-region
    // semantics or visually expose announcement text/focusables.
    announcer.setAttribute('aria-live', 'polite');
    announcer.setAttribute('aria-atomic', 'true');
    announcer.setAttribute('role', 'status');
    announcer.className = 'sr-only';
    announcer.style.cssText =
        'position: absolute !important;' +
        'width: 1px !important;' +
        'height: 1px !important;' +
        'padding: 0 !important;' +
        'margin: -1px !important;' +
        'overflow: hidden !important;' +
        'clip: rect(0, 0, 0, 0) !important;' +
        'white-space: nowrap !important;' +
        'border: 0 !important;';
    if (created) {
        debugLog(log, 'accessibility announcer created');
    }

    state.announcer = announcer;
}

/**
 * Announce a message via ARIA live region.
 *
 * @param message - Message to announce
 * @param state - Global state object
 * @param priority - 'polite' or 'assertive'
 */
export function announce(
    message: string,
    state: SpatialNavState,
    priority: 'polite' | 'assertive' = 'polite'
): void {
    const config = state.config;
    if (!config.enableAria || !state.announcer) {
        return;
    }

    // Set priority
    state.announcer.setAttribute('aria-live', priority);

    // Clear then set to trigger announcement (required for repeated messages)
    state.announcer.textContent = '';
    requestAnimationFrame(() => {
        if (!isCurrentInstall(state.handlerId)) return;
        if (state.announcer) {
            state.announcer.textContent = message;
        }
    });
}

/**
 * Get a verbose description of an element for accessibility.
 *
 * @param el - Element to describe
 * @param config - Configuration object
 * @returns Verbose description
 */
export function getAccessibleDescription(el: HTMLElement, config: Partial<SpatialNavConfig>): string {
    // Fail-soft wrapper (R16-04): every read below is attacker-overridable and
    // this runs on the live-region announcement path per navigation — one
    // throwing accessor or non-string malicious return degrades the
    // description to '' instead of escaping into the keydown handler.
    try {
        return getAccessibleDescriptionInner(el, config);
    } catch {
        return '';
    }
}

function getAccessibleDescriptionInner(el: HTMLElement, config: Partial<SpatialNavConfig>): string {
    let tagName: string;
    try {
        tagName = typeof el?.tagName === 'string' ? el.tagName : '';
    } catch {
        return '';
    }
    if (!el || !tagName) {
        return '';
    }

    const parts: string[] = [];

    // Accessibility text is attacker-controlled and is copied into a live
    // region on every navigation. Cap each source AT THE ATTRIBUTE — before any
    // trim/split/compare touches it — so a huge label/title cannot amplify a
    // keypress into a large transient copy.
    const ACCESSIBLE_TEXT_MAX = 256;
    const ariaLabelRaw: unknown = el.getAttribute('aria-label');
    const ariaLabelledByRaw: unknown = el.getAttribute('aria-labelledby');
    const titleRaw: unknown = el.getAttribute('title');
    const ariaLabel =
        typeof ariaLabelRaw === 'string' ? ariaLabelRaw.slice(0, ACCESSIBLE_TEXT_MAX) : undefined;
    const ariaLabelledBy =
        typeof ariaLabelledByRaw === 'string' ? ariaLabelledByRaw.slice(0, 512) : undefined;
    const title = typeof titleRaw === 'string' ? titleRaw.slice(0, ACCESSIBLE_TEXT_MAX) : undefined;
    if (ariaLabel) {
        parts.push(ariaLabel.trim().substring(0, ACCESSIBLE_TEXT_MAX));
    } else if (ariaLabelledBy) {
        const labelledText = ariaLabelledBy
            .split(/\s+/)
            .slice(0, 8)
            .map((id) => {
                const labelEl = document.getElementById(id);
                // Bounded extraction: raw `textContent` materializes the label
                // element's ENTIRE descendant text before the 256-char trim —
                // a page pointing every focusable's aria-labelledby at one huge
                // container turned each navigation into a multi-megabyte copy.
                if (!labelEl) return '';
                return getBoundedTextContent(labelEl, ACCESSIBLE_TEXT_MAX, 64)
                    .trim()
                    .substring(0, ACCESSIBLE_TEXT_MAX);
            })
            .filter(Boolean)
            .join(' ')
            .substring(0, ACCESSIBLE_TEXT_MAX);
        if (labelledText) {
            parts.push(labelledText);
        }
    } else {
        const text = getBoundedTextContent(el, 256, 256).trim().substring(0, 50);
        if (text) {
            parts.push(text);
        }
    }

    if (title && !parts.includes(title)) {
        parts.push(title.trim().substring(0, ACCESSIBLE_TEXT_MAX));
    }

    // Add role information
    const role = (el.getAttribute('role') || el.tagName.toLowerCase()).substring(0, 32);
    const roleNames = Object.assign(Object.create(null) as Record<string, string>, {
        a: 'link',
        button: 'button',
        input: (el as HTMLInputElement).type || 'text field',
        select: 'dropdown',
        textarea: 'text area',
        checkbox: 'checkbox',
        radio: 'radio button',
    });
    const roleName = roleNames[role] || role;

    if (config && config.verboseDescriptions) {
        return `${parts.join(', ')} (${roleName})`;
    }

    return parts.join(', ') || roleName;
}

/**
 * Get the currently active element (focused).
 * Ignores body/documentElement.
 *
 * @returns Active element or null
 */
export function getActiveElement(): Element | null {
    // Entry read inside a guard (R17-07): document.activeElement is itself an
    // overridable accessor — a throwing document degrades to no-active-element
    // rather than escaping every keydown/refresh caller.
    let active: Element | null;
    try {
        // Intrinsic-first (R23-01): this read is the ROOT nomination of the
        // activation-target chain — an own document.activeElement getter can
        // nominate any element as user-focused, and every downstream shadow
        // step being intrinsic does not help if the root is forged. The
        // intrinsic getter bypasses own/prototype tampering entirely; the own
        // read is the harness-only fallback where no capture exists.
        const docActiveGet = intrinsicDocumentActiveGet();
        active = typeof docActiveGet === 'function' ? docActiveGet.call(document) : document.activeElement;
    } catch {
        return null;
    }

    // `document.activeElement` stops at an open shadow host. Spatial navigation
    // tracks focusables inside open shadow roots, so descend to the deepest
    // active element with the same depth cap used for shadow traversal. Closed
    // roots intentionally remain opaque at their host.
    for (let depth = 0; active && depth < MAX_SHADOW_DEPTH; depth++) {
        // R22-03: this descent decides which element activation treats as
        // user-focused — own shadowRoot/activeElement reads let a lying getter
        // NOMINATE an arbitrary element as the activation target. Descend
        // intrinsically and verify each nominated active element is genuinely
        // contained in that shadow tree; any unverifiable or foreign step
        // stops at the last verified host rather than accepting the
        // nomination. Per-step isolation from R16-01 is subsumed.
        let shadow: ShadowRoot | null;
        const shadowGet = intrinsicShadowRootGet();
        try {
            shadow =
                typeof shadowGet === 'function'
                    ? (shadowGet.call(active) ?? null)
                    : ((active as HTMLElement).shadowRoot ?? null);
        } catch {
            break;
        }
        if (!shadow) break;
        let shadowActive: Element | null;
        const activeGet = intrinsicShadowActiveGet();
        try {
            shadowActive =
                typeof activeGet === 'function' ? activeGet.call(shadow) : (shadow.activeElement ?? null);
        } catch {
            break;
        }
        if (!shadowActive || shadowActive === active) break;
        // Membership proof: the nominated element must belong to this shadow
        // tree — a lying activeElement nomination outside it is rejected.
        // DOM-tree contains is CORRECT here — verified platform truth, not an
        // oversight: a shadow root's activeElement nomination is always
        // shadow-tree-internal by construction. Slotted light-DOM content is
        // never nominated (WHATWG html#4837 — rniwa: "activeElement wouldn't
        // point to a slot even if the element inside the slot had focus";
        // empirically verified in Chromium 2026-12: document.activeElement IS
        // the slotted element itself, shadow.activeElement is null). Do not
        // "fix" this to flat-tree — there is no scenario it would serve, and
        // strict tree membership is the strictest correct forgery proof.
        // Intrinsic contains (R23-03): in fallback embeddings where the
        // nomination itself came from an own read, an own contains=()=>true
        // would let the attacker verify their own forgery. Unverifiable
        // containment fails closed — the descent stops at the last verified
        // host rather than accepting the nomination.
        let member: boolean;
        const containsFn = intrinsicNodeContains();
        try {
            member =
                typeof containsFn === 'function'
                    ? containsFn.call(shadow, shadowActive) === true
                    : shadow.contains(shadowActive) === true;
        } catch {
            member = false;
        }
        if (!member) break;
        active = shadowActive;
    }

    if (!active || active === document.body || active === document.documentElement) {
        return null;
    }
    return active;
}

/**
 * Create a short string description of an element for debugging.
 * Format: tag#id.class1.class2
 *
 * @param el - Element to describe
 * @returns Description string
 */
export function describeElement(el: Element | null): string {
    // Fail-soft throughout (R16-04): every property read on a page element is
    // attacker-overridable, and this descriptor runs on non-debug paths
    // (position hints, preview data-target writes, instrumentation). A
    // throwing accessor degrades that piece of the description, not the
    // caller. Non-string malicious returns are type-checked the same way.
    let tagName: string;
    try {
        tagName = typeof el?.tagName === 'string' ? el.tagName : '';
    } catch {
        return '';
    }
    if (!el || !tagName) {
        return '';
    }
    // ids/classes are attacker-controlled and this descriptor is copied into
    // logs, position hints, and test instrumentation. Bound them so a huge
    // attribute cannot amplify routine navigation into large string copies.
    let rawId: string;
    try {
        rawId = typeof el.id === 'string' ? el.id : '';
    } catch {
        rawId = '';
    }
    const id = rawId ? '#' + rawId.substring(0, 64) : '';
    let classes = '';
    // Slice before trim — the focus-recovery scan evaluates this once per
    // entry, so an unbounded whitespace-heavy class multiplied a full-string
    // trim by the candidate count (measured ~3.6ms per element pre-fix).
    let rawClassName: string;
    try {
        rawClassName = typeof el.className === 'string' ? el.className : '';
    } catch {
        rawClassName = '';
    }
    const boundedClassName = rawClassName.slice(0, 128);
    if (boundedClassName.trim().length > 0) {
        classes =
            '.' +
            boundedClassName
                .trim()
                .split(/\s+/)
                .slice(0, 2)
                .map((cls) => cls.substring(0, 32))
                .join('.');
    }
    let boundedText: string;
    try {
        boundedText = getBoundedTextContent(el, 256, 256).trim();
    } catch {
        boundedText = '';
    }
    const text = boundedText ? ` ("${boundedText.substring(0, 20)}")` : '';
    return tagName.toLowerCase() + id + classes + text;
}

/**
 * Upper bound on focusable candidates processed per refresh. Each candidate
 * incurs a `getComputedStyle` plus geometry/group work in the loop below, so an
 * uncapped list would let a hostile page that renders millions of focusable
 * elements turn every focus refresh into a denial of service. 5,000 is already
 * far beyond a usable D-pad navigation set and several times the benchmarked
 * large-page target (1,000 nodes); legitimate virtualized UIs keep their DOM
 * far below this bound.
 */
export const MAX_FOCUSABLE_NODES = 5_000;

/**
 * Truncate the focusable-candidate list to `max`, warning once on overflow.
 * Returns the original array reference when under the cap (no copy on the hot
 * path). Final guard on the per-node processing loop, after the bounded scan
 * (which already caps elements visited) and any iframe additions.
 */
export function capFocusableNodes<T>(nodes: T[], max: number = MAX_FOCUSABLE_NODES): T[] {
    if (nodes.length <= max) {
        return nodes;
    }
    warnThrottled(
        log,
        'focusable-candidate-cap',
        10_000,
        `focusable candidates (${nodes.length}) exceed cap ${max}; truncating`
    );
    return nodes.slice(0, max);
}

function invalidatePrecomputedTargets(state: SpatialNavState): void {
    state.precomputedTargets = null;
    state.precomputedForIndex = -1;
    state.precomputedTimestamp = 0;
}

/**
 * Bounded `aria-hidden` ancestor check. Native `closest()` is linear in
 * attacker-controlled DOM depth and runs once per focusable candidate; a very
 * deeply nested page could otherwise multiply the scan cap by hundreds of
 * thousands of ancestor steps. Beyond the bound we fail CLOSED: treating an
 * unverifiable deep subtree as hidden is safer than letting a hostile page
 * bypass `aria-hidden` merely by adding nesting.
 */
function hasAriaHiddenAncestor(el: Element): boolean {
    const MAX_ARIA_HIDDEN_ANCESTORS = 128;
    let current: Element | null = el;
    for (let depth = 0; current && depth < MAX_ARIA_HIDDEN_ANCESTORS; depth++) {
        // Intrinsic attribute read (R24-05) — unverifiable fails closed
        // (hidden), matching the depth-cap policy.
        const hidden = intrinsicAttr(current, 'aria-hidden');
        if (hidden === undefined) return true;
        if (hidden === 'true') return true;
        current = getShadowAwareParent(current);
    }
    return current !== null;
}

/**
 * Bounded `inert` ancestor check, mirroring the aria-hidden fail-closed depth
 * policy. Inert descendants match the focusable selector and pass every other
 * eligibility test, yet HTMLElement.focus() can never focus them — scoring
 * keeps selecting geometrically-optimal inert decoys, focus application fails,
 * and the keypress is consumed without progress. Attribute-based: the `inert`
 * IDL property reflects the attribute, so one check covers both assignment
 * paths. An unterminated chain (beyond the depth cap) is treated as inert —
 * deep nesting must not bypass the exclusion. The implicit inertness an open
 * modal <dialog> creates for background content is handled separately in
 * buildEligibleFocusableEntry through the batch-memoized `:modal` lookup.
 */
function hasInertAncestor(el: Element, stopAtModal: Element | null = null): boolean {
    const MAX_INERT_ANCESTORS = 128;
    let current: Element | null = el;
    for (let depth = 0; current && depth < MAX_INERT_ANCESTORS; depth++) {
        // Intrinsic attribute read (R24-05): a lying hasAttribute hides genuine
        // inert state the browser still enforces — the decoy is admitted and
        // focus() never reaches it. Unverifiable fails closed (inert).
        const inert = intrinsicHasAttr(current, 'inert');
        if (inert !== false) return true;
        // Modal-inertness escape: when a dialog is modal, the platform makes
        // the whole document inert EXCEPT the dialog's flat-tree subtree — and
        // that exception overrides inertness INHERITED from the dialog's own
        // ancestors. A showModal() dialog inside an inert wrapper (directly or
        // through a slot) still accepts browser focus, so walking above the
        // active modal rejects controls the platform truthfully renders
        // interactive. The modal itself is still checked above — explicit
        // inert on the dialog element is not inherited inertness.
        if (stopAtModal && current === stopAtModal) return false;
        current = getShadowAwareParent(current);
    }
    return current !== null;
}

/**
 * Is this element a currently-modal <dialog>? `:modal` is the only reliable
 * signal for showModal()-created implicit inertness; engines without the
 * pseudo-class degrade to false (no modal filtering) rather than throwing.
 */
function isModalDialog(el: Element): boolean {
    // Intrinsic reads (R23-05): modality decides page-wide candidate
    // exclusion, so its evidence must be ground truth — own tagName/matches
    // reads let a genuine dialog hide (filtering silently absent) or a plain
    // element masquerade (page-wide exclusion). Unverifiable fails closed to
    // not-modal, matching the historical throwing-accessor degradation.
    try {
        const tagGet = intrinsicTagNameGet();
        const tag = typeof tagGet === 'function' ? tagGet.call(el) : ((el as HTMLElement).tagName as unknown);
        if (tag !== 'DIALOG') return false;
        return intrinsicMatches(el, ':modal') === true;
    } catch {
        return false;
    }
}

/**
 * Pick the effective modal dialog from all currently-open modals. Platforms
 * do not expose the top-layer stack, so when several modal dialogs are open
 * simultaneously the LAST in document/composed order is the heuristic — later
 * dialogs are overwhelmingly appended later and opened later. The residual
 * (pathological reordering of stacked modals) is documented in SECURITY.md;
 * single-modal pages — the overwhelming case — are exact.
 */
function topmostModal(modals: Element[]): Element | null {
    return modals.length > 0 ? modals[modals.length - 1]! : null;
}

/**
 * Light+shadow modal discovery for the incremental paths. The full scan does
 * NOT use this — it collects dialogs from its own walked node array instead,
 * at zero extra DOM cost and with exactly the scan's shadow-traversal policy.
 * This bounded composed walk exists because document.querySelector never
 * pierces shadow roots, where overlay frameworks sometimes host dialogs.
 * Missing a deeper-than-budget shadow modal degrades to pre-modal-filtering
 * behavior (candidates remain) — never to wrongful exclusion.
 */
// Engine pseudo-class support probes (R24-04): the historical probe ran
// document.querySelector('dialog:modal') and discarded the result — but
// querySelector is a page-controlled own method, and a throwing one silently
// disabled ALL modal filtering on incremental flushes (the null was cached as
// authoritative). Probing through intrinsicMatches on a DETACHED element is
// page-invisible: the element is never inserted, the read is intrinsic, and
// the result is an engine property — cached once per pseudo.
// R26-04: probe results cache with TTL — positive proofs cache forever (an
// engine that supports a pseudo never stops supporting it), but inconclusive
// results cache only briefly: permanent caching could latch transient
// tampering, while never caching re-ran the full probe — intrinsic
// createElement plus a throwing matches call — for EVERY one of up to 5000
// candidates on every refresh, a per-element amplification. The TTL keeps
// the fail-closed posture while bounding probe cost to once per window.
const pseudoSupportCache = new Map<string, { supported: boolean | null; expiresAt: number }>();
const INCONCLUSIVE_PROBE_TTL_MS = 5_000;
function probePseudoSupport(doc: Document, pseudo: string): boolean | null {
    const cached = pseudoSupportCache.get(pseudo);
    // R27-02: the freshness clock is the intrinsic time source — a redefined
    // performance.now can neither freeze an inconclusive verdict into
    // permanence nor NaN the expiry into per-candidate re-probing. A null
    // (unverifiable) reading does NOT expire entries — that would re-probe
    // per candidate, recreating the amplification the TTL exists to bound;
    // the cached verdict stands until the clock recovers, which on genuine
    // engines is never. Positive proofs cache permanently regardless.
    const now = intrinsicNow();
    if (cached !== undefined && (cached.supported !== null || now === null || cached.expiresAt > now)) {
        return cached.supported;
    }
    // R25-02: the probe element must come from the INTRINSIC createElement —
    // a page-controlled replacement returning a fake receiver makes
    // intrinsicMatches throw, and treating that throw as 'unsupported' would
    // poison the support verdict. Tri-state: true = the pseudo provably
    // parses and evaluates (a boolean result in either direction is proof of
    // support); null = inconclusive (genuinely unsupported engine OR
    // unverifiable probe). Only positive proof caches permanently;
    // inconclusive results cache for the short TTL above (R26-04).
    const probeBase = intrinsicNow();
    const probe = intrinsicCreateElement(doc, pseudo === ':modal' ? 'dialog' : 'button');
    if (probe === null) {
        pseudoSupportCache.set(pseudo, {
            supported: null,
            expiresAt: (probeBase ?? 0) + INCONCLUSIVE_PROBE_TTL_MS,
        });
        return null;
    }
    const result = intrinsicMatches(probe, pseudo);
    if (result === null) {
        pseudoSupportCache.set(pseudo, {
            supported: null,
            expiresAt: (probeBase ?? 0) + INCONCLUSIVE_PROBE_TTL_MS,
        });
        return null;
    }
    pseudoSupportCache.set(pseudo, { supported: true, expiresAt: Infinity });
    return true;
}

export function findOpenModalDialog(doc: Document): Element | null {
    // Uniform composed-order discovery — no light fast path: a light hit that
    // short-circuits shadow discovery picks the wrong modal whenever a light
    // dialog and a later shadow dialog are stacked (R8-1). Engines without
    // :modal support degrade to no filtering, exactly as before; an
    // inconclusive probe fails toward discovery (R24-04).
    if (probePseudoSupport(doc, ':modal') !== true) {
        // Inconclusive/unsupported: no incremental modal filtering — fail
        // toward discovery semantics exactly as pre-probe versions did.
        return null;
    }
    const modals: Element[] = [];
    try {
        walkComposedElementsBounded(doc.documentElement, { nodes: MAX_SCAN_NODES }, (el) => {
            if (isModalDialog(el)) modals.push(el);
        });
    } catch {
        // walker failures degrade to no filtering
    }
    return topmostModal(modals);
}

/**
 * O(1) modal resolution for incremental flushes (R8-6). The scan-cached value
 * is authoritative because every observable modal-state transition forces the
 * scan to re-run: showModal()/close() toggle the mutation-observed 'open'
 * attribute, which is full-refresh-classified. The only incremental-visible
 * transition is DETACHMENT (childList removal), caught by isConnected — a
 * disconnected or no-longer-modal cache entry triggers exactly one bounded
 * re-evaluation, amortizing the walk to genuine modal churn rather than every
 * flush. Shadow-internal showModal is invisible to document-level observers
 * platform-wide; that gap predates this design and bounds any implementation.
 */
/**
 * Re-evaluation throttle for unverifiable modal-cache probes (R16-07): a
 * dialog with an own throwing isConnected getter made every probe throw, and
 * treating that as proven-stale re-ran the full composed discovery walk on
 * EVERY incremental flush — permanently defeating the O(1) scan cache the
 * flush design depends on. Keyed per state so separate installations do not
 * share the budget.
 */
const modalReevalAt = new WeakMap<object, number>();
const MODAL_REEVAL_MIN_INTERVAL_MS = 2_000;

function resolveFlushModalDialog(state: SpatialNavState): Element | null {
    const cached = state.scanModalDialog;
    if (cached === null) {
        // Authoritative negative: a modal can only appear through a transition
        // that forces a full scan (open is full-refresh-classified), which
        // re-populates this cache. Re-walking here would recreate the per-flush
        // full-tree amplification this design exists to remove.
        return null;
    }
    let valid = false;
    let probeThrew = false;
    // Prefer the intrinsic connection read: own isConnected overrides —
    // throwing OR lying — are invisible to it (R18-06). Only when the intrinsic
    // read is unavailable does the own property participate at all.
    const intrinsic = intrinsicIsConnected(cached);
    if (intrinsic !== null) {
        try {
            valid = intrinsic && isModalDialog(cached);
        } catch {
            probeThrew = true;
        }
    } else {
        try {
            valid = cached.isConnected && isModalDialog(cached);
        } catch {
            probeThrew = true;
        }
    }
    if (valid) return cached;
    // Throttle re-evaluation whenever the entry is verifiably CONNECTED but
    // the probe nonetheless failed — whether the probe threw (R16-07) or
    // modal-ness read as false (R19-05). The false-modality case covers lying
    // or throwing tagName/matches reads inside isModalDialog, which fail-soft
    // to not-modal indistinguishably from a genuine close. The throttle is
    // safe for genuine light-DOM closes: closing toggles the observed
    // 'open' attribute, which the mutation path already classifies as
    // full-scan — the cache is authoritatively refreshed there, making
    // per-flush re-evaluation pure amplification. Shadow-hosted closes are
    // covered instead by resetting the throttle on every authoritative scan
    // re-cache (R20-07).
    const connectedButInvalid = intrinsic === true || probeThrew;
    if (connectedButInvalid) {
        // R28-03: the throttle clock is the intrinsic time source — a page-
        // redefined Date.now could otherwise force per-flush composed-tree
        // re-walks or freeze the throttle shut. On an unverifiable clock the
        // cached verdict stands and no re-walk happens, matching the
        // probe-TTL fail-bounded policy (R27-02).
        const now = intrinsicNow();
        // R30-01: a missing stamp means never re-evaluated — the first genuine
        // invalidation must re-walk even inside the first interval after
        // navigation, or a stale modal verdict persists exactly when cold-load
        // modal churn is most likely.
        const lastReeval = modalReevalAt.get(state);
        if (now === null || (lastReeval !== undefined && now - lastReeval < MODAL_REEVAL_MIN_INTERVAL_MS)) {
            return cached;
        }
        modalReevalAt.set(state, now);
    }
    // intrinsic === false (genuine detachment) and non-throwing invalid probes
    // both land here without throttling — exactly the pre-existing amortized
    // behavior for genuine modal churn. Lying own isConnected getters never
    // reach this point at all (R18-06): the intrinsic read above either
    // validated the cache or reported true detachment.
    // The cached modal vanished through the one incremental-visible transition
    // (detachment) or closed without a scan in between. Re-evaluate once and
    // re-cache — the walk is amortized to genuine modal churn, not per-flush.
    const reevaluated = findOpenModalDialog(document);
    state.scanModalDialog = reevaluated;
    return reevaluated;
}

/**
 * Bounded composed containment: is `el` within `root`'s composed subtree?
 * Light-DOM contains() covers the common case; the shadow-aware walk handles
 * content composed across shadow boundaries (e.g. focusables inside a modal
 * dialog's shadow tree or slotted content).
 */
function isComposedlyWithin(el: Element, root: Element): boolean {
    if (root === el) return true;
    // R22-04: this proof decides modal implicit-inert admission — an own
    // contains=()=>true on the modal fail-OPENS it (background candidates
    // admitted despite browser inertness). Intrinsic containment is immune;
    // unverifiable falls through to the bounded composed walk, which reads
    // structure directly.
    const intrinsic = intrinsicNodeContains();
    if (typeof intrinsic === 'function') {
        try {
            if (intrinsic.call(root, el)) return true;
        } catch {
            // fall through to the composed walk
        }
    } else {
        try {
            if (root.contains(el)) return true;
        } catch {
            // fall through to the composed walk
        }
    }
    let current: Element | null = el;
    for (let depth = 0; current && depth < 128; depth++) {
        if (current === root) return true;
        current = getShadowAwareParent(current);
    }
    return false;
}

/**
 * Build a focusable entry only when the element satisfies the shared
 * visibility/enabled/geometry criteria. Used by full scans and incremental
 * updates so the two paths cannot drift apart.
 *
 * `modalDialog` is the batch-memoized result of findOpenModalDialog — callers
 * compute it once per scan/flush rather than per element. While a modal
 * dialog is open the browser makes everything outside it implicitly inert;
 * candidates outside can never receive focus, so they are excluded exactly
 * like explicitly-inert content (otherwise scoring keeps selecting geometric
 * decoys behind the dialog and navigation stalls on failed focus attempts).
 */
function isWithinExtensionChrome(el: Element, state: SpatialNavState): boolean {
    let current: Element | null = el;
    for (let depth = 0; current && depth < 16; depth++) {
        if (current === state.overlayHost || current === state.announcer) return true;
        current = getShadowAwareParent(current);
    }
    return false;
}

/**
 * Resolve focus-group membership over the SAME slot-aware flat-tree ancestry
 * the movement-time containment checks use (containsShadowAware) and the
 * incremental insertion path uses (findFocusGroupContainer). Scan-time
 * depth-tracking resolves DOM-tree ancestry instead, which diverges for
 * slotted members: a light-DOM button rendering inside a shadow group through
 * a slot is a member by every movement-time measure yet recorded as ungrouped,
 * so boundary containment silently drops exactly when the member becomes the
 * current element.
 *
 * Memoization preserves the scan-time exactness economics (R3-1): candidates
 * are processed in scan order and every intermediate ancestor is cached with
 * its resolution, so shared chains cost O(1) amortized per element rather than
 * O(focusables × depth). The per-walk cap matches the incremental path exactly
 * — one ancestry definition, one container definition, one bound.
 */
function createGroupMembershipResolver(): (element: Element) => HTMLElement | null {
    const cache = new Map<Element, HTMLElement | null>();
    const MAX_CHAIN_ANCESTORS = 256; // aligned with findFocusGroupContainer
    return function resolve(element: Element): HTMLElement | null {
        const existing = cache.get(element);
        if (existing !== undefined || cache.has(element)) return existing ?? null;
        const chain: Element[] = [];
        let current: Element | null = element;
        let resolved: HTMLElement | null = null;
        let depth = 0;
        while (current && depth < MAX_CHAIN_ANCESTORS) {
            if (current !== element) {
                const hit = cache.get(current);
                if (hit !== undefined || cache.has(current)) {
                    resolved = hit ?? null;
                    break;
                }
            }
            if (current.hasAttribute('data-focus-group')) {
                // Container-focusable membership in ITSELF matches the prior
                // scan-tracker semantics exactly (visit() returns the element
                // when it carries the attribute).
                resolved = current as HTMLElement;
                break;
            }
            // <body> is inspected BEFORE the walk stops — a page-level group
            // declared on body is a legitimate container (the scan visits body
            // like any other element and registers it), so terminating the
            // climb at body without checking it orphaned the body's own group.
            // Nothing above body is inspected: html/document-level groups are
            // outside the contract, matching findFocusGroupContainer.
            if (current === document.body) break;
            chain.push(current);
            current = getShadowAwareParent(current);
            depth++;
        }
        // Every element passed en route shares the same nearest container —
        // caching the intermediates is what makes repeated scans over shared
        // ancestor chains amortized-linear rather than quadratic.
        for (const intermediate of chain) {
            if (!cache.has(intermediate)) cache.set(intermediate, resolved);
        }
        cache.set(element, resolved);
        return resolved;
    };
}

function buildEligibleFocusableEntry(
    el: Element,
    state: SpatialNavState,
    modalDialog: Element | null = null
): FocusableEntry | null {
    if (!el || typeof (el as HTMLElement).getBoundingClientRect !== 'function') {
        return null;
    }
    if (modalDialog && !isComposedlyWithin(el, modalDialog)) {
        return null;
    }
    // Overlay/live-region internals are extension chrome, not page navigation
    // content. This also prevents a hostile page that injects focusables into
    // those fixed containers from consuming the bounded page-scan budget.
    if (isWithinExtensionChrome(el, state)) {
        return null;
    }

    // Actually-disabled test. The `disabled` IDL property only reflects the
    // element's own attribute; a control disabled through an ancestor
    // <fieldset disabled> is unfocusable in reality yet passed the property
    // check, producing phantom candidates that scoring kept selecting but
    // HTMLElement.focus() could never focus. `:disabled` implements the
    // full HTML semantics (fieldset ancestry, optgroup) for form elements
    // and never matches non-form elements. Intrinsic classification (R24-05):
    // lying own disabled/matches accessors hide genuine browser-enforced
    // blocking state, admitting decoys focus() can never reach — where the
    // engine provably supports :disabled an unverifiable element read fails
    // closed (ineligible); the IDL fallback remains only for engines without
    // the pseudo at all.
    const idlDisabled = !!(el as HTMLButtonElement).disabled;
    let actuallyDisabled: boolean;
    if (probePseudoSupport(document, ':disabled') === true) {
        const intrinsicDisabled = intrinsicMatches(el, ':disabled');
        if (intrinsicDisabled === null) {
            return null; // unverifiable eligibility — fail closed
        }
        // Belt-and-suspenders composition: the IDL read can ADD blocking (a
        // genuinely-disabled control stays ineligible even if classification
        // is interfered with) and can never REMOVE it — in a genuine engine
        // :disabled is a superset of the IDL state, so this composition is
        // identical for untampered pages and stricter under tampering.
        actuallyDisabled = idlDisabled || intrinsicDisabled;
    } else {
        // R25-02: an inconclusive probe is fail-closed ineligible, not a
        // fallback to own matches — the probe receiver is intrinsically
        // genuine in every real deployment, so inconclusive means either a
        // genuinely ancient engine (outside the supported GeckoView target)
        // or active tampering with platform object graphs, and neither
        // justifies trusting page-controlled classification for a security
        // gate. The own-IDL `disabled` property read above is retained as
        // belt-and-suspenders only — it can ADD blocking, never remove it.
        return null;
    }

    // R25-03: visibility/display classification is a browser-enforced
    // eligibility signal — reading it through page-controllable
    // window.getComputedStyle lets a replaced global admit invisible decoys
    // focus() can never reach. The intrinsic capture bypasses the
    // replacement; unverifiable visibility fails closed (ineligible).
    const style = intrinsicComputedStyle(el);
    // R26-01: the declaration object is genuine, but direct property reads
    // resolve through its prototype accessors — which shared-realm tampering
    // can redefine AFTER bundle load. The captured getPropertyValue channel
    // reads genuine declaration state regardless. Unverifiable reads (null)
    // fail closed like every other axis of this gate — visibility is
    // browser-enforced blocking state, and eligibility is provable-or-absent.
    const visibility = style === null ? null : intrinsicStyleProperty(style, 'visibility');
    const display = style === null ? null : intrinsicStyleProperty(style, 'display');
    if (
        style === null ||
        visibility === null ||
        display === null ||
        visibility === 'hidden' ||
        visibility === 'collapse' ||
        display === 'none' ||
        actuallyDisabled ||
        hasAriaHiddenAncestor(el) ||
        hasInertAncestor(el, modalDialog)
    ) {
        return null;
    }

    const entry: FocusableEntry = { element: el, groupId: null } as FocusableEntry;
    updateEntryGeometry(entry, state);
    const minSize = state.config.minElementSize ?? 1;
    if (
        !entry.rect ||
        entry.width <= 1 ||
        entry.height <= 1 ||
        entry.width < minSize ||
        entry.height < minSize
    ) {
        return null;
    }

    return entry;
}

/**
 * Refresh the list of focusable elements in the state.
 * Scans DOM for elements matching focusableSelector and updates geometry.
 * Supports Shadow DOM traversal and virtual scroll detection.
 *
 * @param state - Global state object
 */
export function refreshFocusables(state: SpatialNavState): void {
    // R30-02: scan timing uses the intrinsic clock like every other security-
    // path read — an own performance.now replacement that throws would
    // otherwise escape at scan entry, killing every refresh on the page.
    // Null clock degrades to no timing sample rather than no scan.
    const startTime = intrinsicNow();
    const config = state.config;
    const focusGroupsEnabled = config.focusGroups?.enabled !== false;

    // Style/class mutations can change which ancestor is scrollable. WeakMap
    // entries cannot be selectively invalidated, so a dirty refresh starts a
    // fresh scroll-key cache rather than reusing stale overflow groupings.
    if (state.dirty) {
        state.scrollCache = new WeakMap();
    }

    // Use Shadow DOM traversal if enabled, otherwise a lazy bounded light-DOM scan.
    // Group membership resolves per-candidate through the memoized flat-tree
    // resolver (see createGroupMembershipResolver) — the same ancestry
    // definition movement-time containment uses, exact at any depth, with
    // amortized-linear cost from chain caching.
    let nodes: HTMLElement[];
    const groupContainers: HTMLElement[] = [];
    const scanModals: Element[] = [];
    let scanHasDialogOrShadow = true; // deep-scan mode collects modals regardless
    const membershipResolver = focusGroupsEnabled ? createGroupMembershipResolver() : null;
    if (config.traverseShadowDom) {
        nodes = findFocusablesDeep(
            document,
            config,
            groupContainers,
            undefined,
            undefined,
            undefined,
            0,
            scanModals
        );
        debugLog(log, `shadow DOM traversal found ${nodes.length} focusables`);
    } else {
        // Lazy, budget-bounded light scan (rather than querySelectorAll, which
        // materializes the full match list) so a hostile page cannot force a
        // complete DOM enumeration before the cap below. Light-only by design
        // (R9-5): shadow content cannot consume this budget and starve light
        // candidates — modal discovery runs as a separate pass with its own
        // budget below.
        const collected: HTMLElement[] = [];
        let sawDialog = false;
        let sawShadowHost = false;
        walkElementsBounded(document, { nodes: MAX_SCAN_NODES }, (el, _depth) => {
            // Per-element exception isolation (R14-01): own throwing
            // matches/hasAttribute/tagName/shadowRoot properties abort the
            // whole light scan otherwise — this visitor has no outer catch at
            // all, so the throw escapes refreshFocusables. A throwing element
            // is a non-match; it can only degrade its own page.
            try {
                // Cheap one-read-per-element signals that gate the modal pass
                // below: without any dialog or shadow host in the light tree the
                // composed pass provably finds nothing, and most pages skip it.
                // Intrinsic signal reads (R23-05): these cheap gates decide
                // whether the composed modal pass runs at all — own reads
                // would let a lying element suppress the very scan that
                // discovers its modality. Unverifiable reads fail toward
                // RUNNING the pass (cost-positive, bounded, correctness-closed).
                if (!sawDialog) {
                    const tagGet = intrinsicTagNameGet();
                    let tag: unknown = null;
                    let tagVerifiable = true;
                    try {
                        tag =
                            typeof tagGet === 'function'
                                ? tagGet.call(el)
                                : ((el as HTMLElement).tagName as unknown);
                        if (typeof tagGet !== 'function') tagVerifiable = false;
                    } catch {
                        tagVerifiable = false;
                    }
                    if (tag === 'DIALOG' || !tagVerifiable) sawDialog = true;
                }
                // The extension's own overlay host always carries an open shadow
                // root; counting it would defeat this gate in every production
                // page. It is extension chrome, not page content (R10-01).
                if (!sawShadowHost && el !== state.overlayHost) {
                    const gateShadowGet = intrinsicShadowRootGet();
                    let hostShadow: unknown = null;
                    let shadowVerifiable = true;
                    try {
                        hostShadow =
                            typeof gateShadowGet === 'function'
                                ? gateShadowGet.call(el)
                                : ((el as HTMLElement).shadowRoot as unknown);
                        if (typeof gateShadowGet !== 'function') shadowVerifiable = false;
                    } catch {
                        shadowVerifiable = false;
                    }
                    if (hostShadow || !shadowVerifiable) sawShadowHost = true;
                }
                if (focusGroupsEnabled) collectGroupContainer(el, groupContainers);
                if (el.matches(focusableSelector)) {
                    collected.push(el as HTMLElement);
                }
            } catch {
                return;
            }
        });
        scanHasDialogOrShadow = sawDialog || sawShadowHost;
        nodes = collected;
    }

    debugLog(log, `candidate nodes found: ${nodes.length}`);

    // Add iframes if iframe support is enabled. Lazy bounded scan (rather than
    // querySelectorAll, which materializes the full match list) so a hostile page
    // cannot force a complete enumeration on this opt-in path either.
    if (config.iframeSupport && config.iframeSupport.enabled) {
        // Probe-validate the selector once per refresh on a detached element
        // (R13-04), mirroring detectVirtualContainers: an invalid-but-
        // complexity-passing selector otherwise throws on the first element of
        // EVERY refresh and the catch below emits an unthrottled prod-retained
        // warn at mutation cadence.
        const iframeProbe = document.createElement('div');
        const selector = config.iframeSupport.selector || 'iframe';
        let selectorValid = false;
        try {
            iframeProbe.matches(selector);
            selectorValid = true;
        } catch {
            warnThrottled(
                log,
                'iframe-selector-invalid',
                10_000,
                'iframe selector invalid; skipping iframe scan'
            );
        }
        try {
            const existing = new Set<HTMLElement>(nodes);
            // Container DISCOVERY was completed by the primary scan; membership
            // for these extra matches resolves per-candidate in the eligibility
            // loop below through the same flat-tree resolver as everything else.
            if (selectorValid) {
                walkElementsBounded(document, { nodes: MAX_SCAN_NODES }, (el, _depth) => {
                    // Per-element isolation (R14-01) — the probe validates
                    // selector SYNTAX, not element behavior; own throwing
                    // matches/hasAttribute properties must not abort the walk.
                    try {
                        if (el.matches(selector) && !existing.has(el as HTMLElement)) {
                            existing.add(el as HTMLElement);
                            nodes.push(el as HTMLElement);
                        }
                    } catch {
                        return;
                    }
                });
            }
        } catch (err) {
            warnThrottled(log, 'iframe-selector-scan-failed', 10_000, 'iframe selector scan failed', err);
        }
    }

    // Bound the candidate list before the per-node getComputedStyle/geometry
    // pass below — without this, a page rendering millions of focusable elements
    // would make every refresh a DoS.
    nodes = capFocusableNodes(nodes);

    const results: FocusableEntry[] = [];

    // Reset groups for fresh discovery
    // We keep the objects if possible to preserve state (lastFocused), but for now simpler to rebuild
    // TODO: Optimize to preserve group state across refreshes
    const oldGroups = state.focusGroups || Object.create(null);
    // Null-prototype map — focus-group ids are page-controlled (`data-focus-group`),
    // so a plain `{}` would let keys like `__proto__`/`constructor` resolve to
    // inherited members and throw on `group.addMember`. See core/state.ts.
    state.focusGroups = Object.create(null);

    let instantiatedGroups = 0;
    const discoverFocusGroup = (groupContainer: HTMLElement): FocusGroup | null => {
        // getAttribute is attacker-overridable per element (R15-03): a throwing
        // container is skipped — its members degrade to ungrouped rather than
        // aborting the refresh mid-scan.
        let attr: string | null;
        try {
            attr = groupContainer.getAttribute('data-focus-group');
        } catch {
            return null;
        }
        // Non-string malicious returns (R16-02): an overridden getAttribute
        // need not throw — returning an object breaks parseFocusGroupAttribute
        // mid-refresh with the group map already reset.
        if (typeof attr !== 'string') return null;
        const parsed = parseFocusGroupAttribute(attr);
        if (!parsed || !parsed.id) {
            return null;
        }
        let group = state.focusGroups[parsed.id];
        if (!group) {
            // Enforce the instantiation cap here — not only at container
            // collection — so members of containers beyond the cap cannot
            // bypass it by materializing additional FocusGroup objects.
            if (instantiatedGroups >= MAX_FOCUS_GROUP_CONTAINERS) {
                warnThrottled(
                    log,
                    'focus-group-container-cap',
                    10_000,
                    `focus-group container cap ${MAX_FOCUS_GROUP_CONTAINERS} reached; treating further members as ungrouped`
                );
                return null;
            }
            // Restore old group state if available to keep lastFocused
            const oldGroup = oldGroups[parsed.id];
            group = new FocusGroup(parsed.id, groupContainer, parsed.options);
            if (oldGroup) {
                group.lastFocused = oldGroup.lastFocused;
            }
            state.focusGroups[parsed.id] = group;
            instantiatedGroups++;
            return group;
        }
        if (group.element !== groupContainer) {
            // Duplicate ids must not merge physically separate containers into
            // the first group's containment boundary. Fail closed: the first
            // container owns the id for this scan and later duplicates are
            // treated as ordinary ungrouped content.
            warnThrottled(
                log,
                'duplicate-focus-group-id',
                10_000,
                `duplicate data-focus-group id "${parsed.id}" ignored`
            );
            return null;
        }
        return group;
    };

    // Register group containers independently of whether they are themselves
    // focusable. Nested groups otherwise only come into existence when a
    // descendant happens to be focusable, leaving ancestors absent from the
    // hierarchy and breaking boundary/enter inheritance.
    if (focusGroupsEnabled) {
        for (const el of new Set(groupContainers)) {
            discoverFocusGroup(el);
        }
    }

    // Modal discovery in light-scan mode: inertness scoping is orthogonal to
    // focusable traversal policy (the browser inerts the light document for a
    // shadow-hosted modal regardless of host config), so a bounded modal-only
    // composed pass completes discovery. It runs under its OWN budget (R9-5):
    // sharing the candidate budget would let a large shadow tree starve light
    // focusable coverage. In deep-scan mode the deep walker already collected
    // modals across the shadow tree for free.
    if (!config.traverseShadowDom && scanHasDialogOrShadow) {
        try {
            walkComposedElementsBounded(document, { nodes: MAX_SCAN_NODES }, (el) => {
                if (isModalDialog(el)) scanModals.push(el);
            });
        } catch {
            // walker failure degrades to light-only modal filtering
        }
    }
    const scanModalDialog = topmostModal(scanModals);
    // Cache for O(1) incremental-flush reuse: modal state changes only through
    // paths that force this scan to re-run (open is full-refresh-classified),
    // so the cached value stays authoritative between scans. See R8-6.
    state.scanModalDialog = scanModalDialog;
    // An authoritative scan resets the re-evaluation throttle (R20-07/R21-02):
    // a window armed under a previous dialog must not suppress the first
    // invalid-probe re-evaluation of the freshly cached one — the
    // shadow-hosted-close edge where no document-observed 'open' mutation
    // ever fires.
    modalReevalAt.delete(state);
    // Chain-registration completion set: an element enters once its inclusive
    // upward group-container chain has been registered, so each ancestor
    // segment is walked at most once per scan regardless of how many
    // candidates share it.
    // Same 256-ancestor bound as the membership resolver and incremental
    // insertion path — one ancestry definition, one bound, everywhere.
    const MAX_GROUP_CHAIN_ANCESTORS = 256;
    const chainCompleted = new Set<Element>();
    for (let i = 0; i < nodes.length; i++) {
        const el = nodes[i];
        if (!el) continue;
        // Per-candidate isolation (R15-02): buildEligibleFocusableEntry reads
        // attacker-overridable properties (disabled, getAttribute, ancestor
        // traversal) — one throwing element must not abort the batch midway
        // through state reassignment, desynchronizing groups and candidates.
        let entry: FocusableEntry | null;
        try {
            entry = buildEligibleFocusableEntry(el, state, scanModalDialog);
        } catch {
            continue;
        }
        if (!entry) {
            continue;
        }
        entry.index = i;

        // Off-screen elements remain in the candidate list — many apps host
        // legitimate off-screen content (carousels, virtual lists). The
        // scorer applies an OFFSCREEN_PENALTY rather than excluding them.

        // Focus Group Logic — membership resolved over slot-aware flat-tree
        // ancestry, the same definition movement-time containment and the
        // incremental insertion path use. A slotted member rendering inside a
        // shadow group is a member by every measure; the DOM-depth tracker
        // semantic it replaces could not represent slot reparenting. The
        // memoized resolver keeps the amortized-linear scan cost the tracker
        // was introduced for.
        try {
            const groupContainer = membershipResolver ? membershipResolver(el) : null;
            if (groupContainer) {
                discoverFocusGroup(groupContainer)?.addMember(entry);
                // Enclosing-chain registration: the resolver can discover a
                // shadow-internal container through slot-aware ancestry even
                // when shadow scanning is off — the scan never visited that
                // container or the intermediate ones above it. Hierarchy
                // linking is dotted-id based, so a missing intermediate (e.g.
                // menu.section between menu.section.items and menu) silently
                // disconnects the member from outer containment rules. Walk
                // the container's slot-aware ancestry and register every
                // group container up to the scan boundary. Registration is
                // idempotent and each segment is walked once per scan via
                // chainCompleted — a completed ancestor implies its whole
                // inclusive upward chain is already registered, so the walk
                // stops there. This registers CONTAINERS only: no shadow
                // focusable becomes eligible in light-scan mode.
                let chainNode: Element | null = groupContainer;
                let chainDepth = 0;
                while (chainNode && chainDepth < MAX_GROUP_CHAIN_ANCESTORS) {
                    if (chainCompleted.has(chainNode)) break;
                    chainCompleted.add(chainNode);
                    if (chainNode !== groupContainer && chainNode.hasAttribute('data-focus-group')) {
                        discoverFocusGroup(chainNode as HTMLElement);
                    }
                    if (chainNode === document.body) break;
                    chainNode = getShadowAwareParent(chainNode);
                    chainDepth++;
                }
            }
        } catch {
            // ungrouped membership is the fail-safe for a throwing container
        }

        results.push(entry);
    }

    // Build parent/child relationships after all groups are discovered. Without
    // this, entries carry groupPath metadata but FocusGroup.parent/children stay
    // empty and boundary/enter semantics cannot walk the hierarchy.
    buildGroupHierarchy(state.focusGroups);

    // Rebind preserved enterMode=last memory to the fresh entry objects.
    // Entries are rebuilt on every scan, so object identity from the previous
    // scan is stale even when the same element survived. Memory for elements
    // that are no longer eligible members (hidden, disabled, removed, or now
    // outside the group) must be dropped rather than pointing navigation at
    // an ineligible target.
    for (const group of Object.values(state.focusGroups)) {
        const remembered = group.lastFocused;
        if (!remembered) continue;
        group.lastFocused = group.members.find((member) => member.element === remembered.element) ?? null;
    }

    // Update indices in final array
    results.forEach((entry, index) => {
        entry.index = index;
    });

    state.focusables = results;
    state.focusableElements = results.map((item) => item.element as HTMLElement);
    // Rebuild the element→entry index wholesale: entries are new objects each
    // scan, so stale mappings must not survive.
    const entryIndex = new WeakMap<Element, FocusableEntry>();
    results.forEach((entry) => entryIndex.set(entry.element, entry));
    state.focusableEntryByElement = entryIndex;
    state.focusableCount = results.length;
    // Timestamp every completed scan, not only caller-triggered recovery scans.
    // Keydown/focus throttling otherwise cannot see mutation-driven refreshes
    // and may immediately duplicate the same expensive DOM walk.
    // R29-01: the stamp must live in the same clock domain as every reader —
    // the intrinsic monotonic clock. An epoch write against monotonic reads
    // yields permanently negative intervals, freezing the recovery throttles
    // after the first ordinary scan. Null clock: keep the previous stamp —
    // the scan cost was paid, but no honest time exists to record it; the
    // prior stamp is the most conservative available approximation.
    const scanStamp = intrinsicNow();
    if (scanStamp !== null) state.lastRefreshTime = scanStamp;
    state.currentIndex = state.focusableElements.indexOf(getActiveElement() as HTMLElement);

    syncIntersectionObserver(state);

    // Update lastFocused for active group
    if (state.currentIndex !== -1) {
        const activeEntry = state.focusables[state.currentIndex];
        if (activeEntry && activeEntry.groupId) {
            const group = state.focusGroups[activeEntry.groupId];
            if (group) {
                group.updateLastFocused(activeEntry);
            }
        }
    }

    // Record refresh timing into state.perf and warn on slow refreshes.
    // Null clock (or a null start) yields no honest duration — skip the
    // timing sample entirely rather than recording a lie or, worse, letting
    // a throwing replacement escape the refresh at scan exit.
    const endTime = intrinsicNow();
    const duration = startTime !== null && endTime !== null ? endTime - startTime : null;
    if (state.perf && duration !== null) {
        state.perf.refreshCount++;
        state.perf.totalRefreshTime += duration;
        state.perf.averageRefreshTime = state.perf.totalRefreshTime / state.perf.refreshCount;
        state.perf.lastRefreshTime = duration;

        if (duration > SLOW_REFRESH_THRESHOLD_MS) {
            state.perf.slowRefreshCount++;
            warnThrottled(
                log,
                'slow-focusable-refresh',
                10_000,
                `slow refresh: ${duration.toFixed(2)}ms (${results.length} elements)`
            );
        }
    }

    // A completed full scan consumes every pending DOM-dirty signal and rebuilds
    // every entry object. Cached directional candidates would otherwise keep
    // references to the previous scan's entries, making the forced retry in the
    // key handler reuse exactly the stale result it was meant to escape.
    invalidatePrecomputedTargets(state);
    state.dirty = false;
}

/**
 * Simulate pointer events (hover) for an element transition.
 * Dispatches mouseout/mouseleave on oldEl and mouseover/mouseenter on newEl.
 *
 * @param oldEl - Element losing focus
 * @param newEl - Element gaining focus
 */
export function simulatePointerEvents(oldEl: Element | null, newEl: Element | null): void {
    if (oldEl) {
        try {
            oldEl.dispatchEvent(
                new MouseEvent('mouseout', { bubbles: true, cancelable: true, view: window })
            );
            oldEl.dispatchEvent(
                new MouseEvent('mouseleave', { bubbles: false, cancelable: false, view: window })
            );
        } catch {
            /* ignore */
        }
    }
    if (newEl) {
        try {
            newEl.dispatchEvent(
                new MouseEvent('mouseover', { bubbles: true, cancelable: true, view: window })
            );
            newEl.dispatchEvent(
                new MouseEvent('mouseenter', { bubbles: false, cancelable: false, view: window })
            );
            // Some sites might need mousemove to trigger tooltips
            newEl.dispatchEvent(
                new MouseEvent('mousemove', { bubbles: true, cancelable: true, view: window })
            );
        } catch {
            /* ignore */
        }
    }
}

/**
 * Focus the initial element on the page.
 *
 * @param force - Force focus even if something is already focused
 * @param state - Global state object
 * @returns True if element was focused
 */
export function focusInitialElement(force: boolean, state: SpatialNavState): boolean {
    if (!state.focusables || state.focusables.length === 0) {
        return false;
    }
    const active = getActiveElement();
    if (!force && active) {
        return false;
    }
    const firstEntry = state.focusables[0];
    if (!firstEntry || !firstEntry.element) {
        return false;
    }
    try {
        (firstEntry.element as HTMLElement).focus({ preventScroll: true });
        return true;
    } catch {
        try {
            (firstEntry.element as HTMLElement).focus();
            return true;
        } catch {
            return false;
        }
    }
}

/**
 * Insert a new focusable entry into the state.
 * LLM 2: Incremental diffing for attribute mutations.
 *
 * @param el - Element to insert
 * @param state - Global state object
 */
export function insertEntry(el: Element, state: SpatialNavState, modalDialog?: Element | null): void {
    if (!el || typeof (el as HTMLElement).getBoundingClientRect !== 'function') {
        return;
    }
    if (state.focusables.length >= MAX_FOCUSABLE_NODES) {
        warnThrottled(
            log,
            'incremental-focusable-cap',
            10_000,
            `focusable cap ${MAX_FOCUSABLE_NODES} reached; incremental insert skipped`
        );
        return;
    }

    // undefined = caller did not batch-hoist discovery (direct external callers);
    // null is a meaningful batch result (no modal open) and must NOT recompute.
    // The lazy path resolves through the same scan cache as flush batching so
    // direct callers cannot bypass the per-flush cost discipline.
    const entry = buildEligibleFocusableEntry(
        el,
        state,
        modalDialog === undefined ? resolveFlushModalDialog(state) : modalDialog
    );
    if (!entry) {
        return;
    }

    // Handle focus groups
    const groupContainer =
        state.config.focusGroups?.enabled !== false ? findFocusGroupContainer(el as HTMLElement) : null;
    if (groupContainer) {
        // Same guard as the full-scan discoverFocusGroup (R17-04): getAttribute
        // is attacker-overridable — a throwing read or non-string malicious
        // return must degrade this insertion to ungrouped, not escape the
        // incremental path.
        let attr: string | null;
        try {
            attr = groupContainer.getAttribute('data-focus-group');
        } catch {
            attr = null;
        }
        const parsed = typeof attr === 'string' ? parseFocusGroupAttribute(attr) : null;
        if (parsed && parsed.id) {
            const group = state.focusGroups[parsed.id];
            // Duplicate data-focus-group ids are fail-closed during full scans:
            // the first container owns the id. Incremental insertion must not
            // bypass that by merging members from a later duplicate container.
            if (group && group.element === groupContainer) {
                group.addMember(entry);
            }
        }
    }

    // Keep incremental insertion in document order. Appending a newly focusable
    // earlier sibling corrupts wrap ordering and enterMode=first semantics until
    // the next full scan.
    let insertAt = state.focusables.length;
    for (let i = 0; i < state.focusables.length; i++) {
        const existing = state.focusables[i]?.element;
        if (!existing) continue;
        try {
            if ((el.compareDocumentPosition(existing) & 4) !== 0) {
                insertAt = i;
                break;
            }
        } catch {
            // Detached/cross-document nodes fall back to append order.
        }
    }
    invalidatePrecomputedTargets(state);
    state.focusables.splice(insertAt, 0, entry);
    state.focusableElements.splice(insertAt, 0, el as HTMLElement);
    state.focusableEntryByElement.set(el, entry);
    // The splice shifts every entry at/after insertAt one position up. If the
    // focused element sat at or past the insertion point, currentIndex must
    // shift with it — otherwise it silently points at the inserted element
    // (removeEntry already maintains the mirror-image invariant).
    if (state.currentIndex >= insertAt) {
        state.currentIndex += 1;
    }

    // Re-index all entries
    state.focusables.forEach((e, i) => (e.index = i));
    state.focusableCount = state.focusables.length;

    observeNewElement(state, el);
    debugLog(log, 'inserted entry', describeElement(el));
}

/**
 * Remove a focusable entry from the state by index.
 * LLM 2: Incremental diffing for attribute mutations.
 *
 * @param idx - Index to remove
 * @param state - Global state object
 */
export function removeEntry(idx: number, state: SpatialNavState): void {
    if (idx < 0 || idx >= state.focusables.length) {
        return;
    }

    const entry = state.focusables[idx];
    if (!entry) return;
    debugLog(log, 'removing entry', describeElement(entry.element));

    // Remove from focus group
    if (entry.groupId) {
        const group = state.focusGroups[entry.groupId];
        if (group) {
            group.removeMember(entry);
        }
    }

    invalidatePrecomputedTargets(state);
    state.focusables.splice(idx, 1);
    state.focusableElements.splice(idx, 1);
    state.focusableEntryByElement.delete(entry.element);
    unobserveElement(state, entry.element);
    if (state.lastFocusedElement === entry.element) {
        state.lastFocusedElement = null;
    }

    // Re-index
    state.focusables.forEach((e, i) => (e.index = i));
    state.focusableCount = state.focusables.length;

    // Update currentIndex if needed
    if (state.currentIndex === idx) {
        state.currentIndex = -1;
    } else if (state.currentIndex > idx) {
        state.currentIndex--;
    }
}

/**
 * Refresh focusables based on attribute mutations (incremental update).
 * LLM 2: Only updates elements that changed, avoiding full DOM scan.
 * FIX (MEDIUM): Check visibility and disabled state, not just selector match
 *
 * @param state - Global state object
 * @param mutationList - List of mutations from MutationObserver
 */
export function refreshAttributes(state: SpatialNavState, mutationList: MutationRecord[]): void {
    if (mutationList.length > 0) {
        // Attribute mutations can alter membership or attribute-selector-based
        // layout. Even when the incremental path is sufficient for scan
        // membership, directional caches keyed to the prior entries are not.
        invalidatePrecomputedTargets(state);
    }
    // Batch-hoisted AND scan-cached: the cached scan value is authoritative
    // between full scans (see resolveFlushModalDialog), so a modal-free page
    // pays nothing per flush instead of a full composed walk at debounce cadence.
    const flushModalDialog = resolveFlushModalDialog(state);
    for (const mutation of mutationList) {
        if (mutation.type === 'attributes') {
            // Per-record isolation (R15-04): matches/eligibility/insertion all
            // read attacker-overridable element properties. One throwing
            // mutation target must not abort the rest of the batch nor escape
            // into the observer callback as an unthrottled warn per flush —
            // the record degrades to a no-op.
            try {
                const el = mutation.target as Element;
                // O(1) WeakMap lookup instead of a linear scan per record —
                // mutation-heavy flushes against large focusable lists are
                // otherwise O(K·N) per flush. The entry index is verified
                // against the array before use; a violated invariant falls
                // back to the linear scan rather than trusting a stale slot.
                const indexedEntry = state.focusableEntryByElement.get(el);
                let idx =
                    indexedEntry && state.focusables[indexedEntry.index]?.element === el
                        ? indexedEntry.index
                        : -1;
                if (idx === -1 && indexedEntry) {
                    idx = state.focusableElements.indexOf(el as HTMLElement);
                }

                // FIX (MEDIUM): Check both selector AND visibility/disabled state
                const matchesSelector = el.matches && el.matches(focusableSelector);
                let isFocusableNow = false;

                if (matchesSelector) {
                    // Reuse the exact full-scan visibility/disabled/geometry logic,
                    // including inherited aria-hidden and minElementSize.
                    isFocusableNow = buildEligibleFocusableEntry(el, state, flushModalDialog) !== null;
                }

                if (idx === -1 && isFocusableNow) {
                    // Element became focusable
                    insertEntry(el, state, flushModalDialog);
                } else if (idx !== -1 && !isFocusableNow) {
                    // Element no longer focusable (hidden, disabled, or removed from DOM)
                    removeEntry(idx, state);
                } else if (idx !== -1) {
                    // Element still focusable, update geometry
                    const entry = state.focusables[idx];
                    if (entry) updateEntryGeometry(entry, state);
                }
            } catch {
                continue;
            }
        }
    }

    debugLog(log, `incremental refresh complete: ${state.focusables.length} focusables`);
}
