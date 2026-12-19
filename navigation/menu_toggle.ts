/**
 * Menu-toggle handling helpers for Spatial Navigation.
 *
 * Some sites use hover-driven navigation menus that open on pointer enter and
 * do not reliably close on click/tap. For D-pad/Enter interactions we treat
 * `aria-haspopup`/`aria-expanded` toggles as true toggles: a second press
 * closes them. We try a hover-exit first (cheap, doesn't move focus); if the
 * menu is still open we fall back to a synthetic "outside click".
 */

import { safeGetAttr } from '../utils/json';
import {
    safeIsConnected,
    intrinsicMatches,
    intrinsicNodeContains,
    intrinsicDocumentHitTest,
    intrinsicComputedStyle,
    intrinsicStyleProperty,
} from '../utils/intrinsic';
import { getShadowAwareParent } from '../utils/dom-walk';
import { safeGetBoundingClientRect } from '../core/geometry';
import { INTERACTIVE_DESCENDANT_SELECTOR } from './handlers';
import { describeElement } from '../utils/dom';
import { scheduleOverlayUpdate } from '../utils/focus-helpers';
import { clampToViewport } from './click_utils';
import { walkElementsBounded } from '../utils/dom-walk';
import { isCurrentInstall } from '../utils/installation';
import { createLogger, debugLog } from '../utils/logger';
import type { SpatialNavState } from '../core/state';

const log = createLogger('MenuToggle');

interface MenuToggleState {
    isOpen: boolean;
    ariaExpanded: string | null;
    submenu: HTMLElement | null;
    reason: 'aria-expanded' | 'submenu-visible' | 'submenu-hidden' | 'no-submenu';
}

const NAV_ROOT_DEPTH_LIMIT = 12;
const HOVER_EXIT_INSET_PX = 8;
const FALLBACK_FOCUS_RESTORE_DELAY_MS = 120;

export function isMenuToggleElement(el: Element): boolean {
    const ariaHasPopup = safeGetAttr(el, 'aria-haspopup');
    const ariaExpanded = safeGetAttr(el, 'aria-expanded');
    return (ariaHasPopup !== null && ariaHasPopup !== 'false') || ariaExpanded !== null;
}

function isElementVisible(el: HTMLElement | null): boolean {
    if (!el) return false;
    // R26-03/R28-06: intrinsic classification — this read decides menu-open
    // state when aria-expanded is absent, and therefore whether the
    // hover-exit and deferred outside-click fallback fire. A page-replaceable
    // global getComputedStyle must not participate, and unverifiable reads
    // fail toward not-visible rather than letting geometry alone prove a
    // menu open.
    const style = intrinsicComputedStyle(el);
    // R28-06: when the whole style read is unverifiable the geometry fallback
    // must not alone prove open state — visibility classification is the
    // menu-open signal and geometry cannot corroborate what was never
    // measured. This matches the eligibility posture (style null → closed).
    if (style === null) return false;
    const display = intrinsicStyleProperty(style, 'display');
    const visibility = intrinsicStyleProperty(style, 'visibility');
    const opacity = intrinsicStyleProperty(style, 'opacity');
    // R27-03: unverifiable display/visibility reads (null) must not let
    // the geometry fallback alone prove open state — a visibility:hidden
    // submenu has a non-zero rect. Null fails toward not-visible.
    if (display === null || visibility === null) return false;
    if (display === 'none' || visibility === 'hidden' || visibility === 'collapse') return false;
    if (opacity !== null && opacity.length > 0 && parseFloat(opacity) <= 0) return false;
    try {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    } catch {
        return false;
    }
}

function hasInteractiveDescendant(el: Element, selector: string, budget: { nodes: number }): boolean {
    let found = false;
    try {
        walkElementsBounded(el, budget, (node) => {
            if (node.matches(selector)) {
                found = true;
                return false;
            }
            return undefined;
        });
    } catch {
        return false;
    }
    return found;
}

function looksLikeSubmenu(el: HTMLElement, budget: { nodes: number }): boolean {
    if (budget.nodes <= 0) return false;
    // Guarded per R18-04: classification reads on page-owned elements degrade
    // to non-matching rather than escaping the close path.
    let tag = '';
    try {
        tag = typeof el.tagName === 'string' ? el.tagName.toLowerCase() : '';
    } catch {
        return false;
    }
    if (tag === 'ul' || tag === 'ol') return true;

    const role = safeGetAttr(el, 'role');
    if (role === 'menu' || role === 'listbox') return true;

    // Slice before regex: this runs per sibling/child candidate during
    // escalation, so an unbounded whitespace/token-heavy class would multiply
    // a full-string scan across the container's children (R10-05). The regex
    // is a heuristic — precision-only tradeoff, same as the key/descriptor caps.
    const className = (safeGetAttr(el, 'class') || '').slice(0, 512);
    if (/(menu|submenu|dropdown|child)/i.test(className)) return true;

    return hasInteractiveDescendant(
        el,
        'a[href], button, [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]',
        budget
    );
}

function findNavigationRoot(start: Element, budget: { nodes: number }): Element | null {
    let current: Element | null = start;
    let depth = 0;

    while (current && depth < NAV_ROOT_DEPTH_LIMIT) {
        if (budget.nodes <= 0) return null;
        // Optional chaining does not contain a throwing own getter or a
        // non-string return (R18-04) — degrade this node to non-matching.
        let tagName = '';
        try {
            tagName = typeof current.tagName === 'string' ? current.tagName.toLowerCase() : '';
        } catch {
            tagName = '';
        }
        if (tagName === 'nav' || tagName === 'header') return current;

        const role = safeGetAttr(current, 'role');
        if (role === 'navigation') return current;

        // Length-gate BEFORE the regex (R11-03): the unguarded test scanned
        // the full attacker-controlled id on every menu-close before the
        // 48-char bound could reject it — the guard never bounded anything.
        const id = safeGetAttr(current, 'id') || '';
        if (id && id.length <= 48 && /nav/i.test(id)) {
            if (hasInteractiveDescendant(current, 'a, [role="menuitem"], [role="link"]', budget)) {
                return current;
            }
        }

        // Guarded per R20-05: parentElement is attacker-overridable per
        // element — a throwing ancestor ends the ascent (degrading to
        // no-nav-root-found) rather than escaping the close path.
        try {
            current = current.parentElement;
        } catch {
            return null;
        }
        depth += 1;
    }

    return null;
}

function findAssociatedSubmenu(
    toggle: Element,
    budget: { nodes: number },
    hint?: HTMLElement | null
): HTMLElement | null {
    const ariaControls = safeGetAttr(toggle, 'aria-controls');
    if (ariaControls) {
        // nodeType participates in the overridable surface (R21-04) — a
        // throwing read here escaped the activation path.
        try {
            const controlled = document.getElementById(ariaControls);
            if (controlled && controlled.nodeType === 1) return controlled;
        } catch {
            // degrade to the sibling/child search below
        }
    }

    // Submenu identity rarely changes across the three detection passes of a
    // single activation (initial, post-hover-exit, deferred fallback) — only
    // its visibility/expanded state does. Reusing a still-connected hint
    // avoids repeating the bounded-but-expensive sibling/child search.
    if (hint && safeIsConnected(hint)) return hint;

    // Sibling/child structural reads are attacker-overridable (R20-05) —
    // a throwing read degrades to no-associated-submenu rather than escaping
    // the activation path.
    let nextSibling: Element | null = null;
    try {
        nextSibling = (toggle as HTMLElement).nextElementSibling;
    } catch {
        nextSibling = null;
    }
    if (nextSibling) {
        // nodeType sits inside its own guard too (R22-05) — a throwing own
        // getter on the sibling escaped even the guarded sibling read.
        let isElementSibling = false;
        try {
            isElementSibling = nextSibling.nodeType === 1;
        } catch {
            isElementSibling = false;
        }
        if (isElementSibling && looksLikeSubmenu(nextSibling as HTMLElement, budget)) {
            return nextSibling as HTMLElement;
        }
    }

    // Common wrappers for drop-down menus. The child scan shares ONE node
    // budget with every other walk in this activation: per-walk caps alone
    // still allowed ~512 x 1000 node visits per detection (x3 detections per
    // keypress) — a main-thread stall on low-power TV hardware. The children
    // cap is also lowered; real menu containers have a handful of children.
    let container: HTMLElement | null = null;
    try {
        container = (toggle as HTMLElement).closest?.(
            '.folder-parent, li, nav, header, [role="menuitem"]'
        ) as HTMLElement | null;
    } catch {
        container = null;
    }
    if (container) {
        // The children collection is attacker-overridable per element — the
        // whole scan sits inside one guard, degrading to no-submenu-found.
        try {
            const children = container.children;
            const maxChildren = Math.min(children.length, 64);
            for (let i = 0; i < maxChildren; i++) {
                if (budget.nodes <= 0) return null;
                const child = children[i];
                if (!child || child === toggle) continue;
                if (child.nodeType === 1 && looksLikeSubmenu(child as HTMLElement, budget)) {
                    return child as HTMLElement;
                }
            }
        } catch {
            return null;
        }
    }

    return null;
}

function detectMenuToggleState(
    toggle: Element,
    budget: { nodes: number },
    hintSubmenu?: HTMLElement | null
): MenuToggleState {
    const ariaExpanded = safeGetAttr(toggle, 'aria-expanded');
    const submenu = findAssociatedSubmenu(toggle, budget, hintSubmenu);

    if (ariaExpanded === 'true') {
        return { isOpen: true, ariaExpanded, submenu, reason: 'aria-expanded' };
    }
    if (ariaExpanded === 'false') {
        return { isOpen: false, ariaExpanded, submenu, reason: 'aria-expanded' };
    }

    if (submenu && isElementVisible(submenu)) {
        return { isOpen: true, ariaExpanded, submenu, reason: 'submenu-visible' };
    }
    if (submenu) {
        return { isOpen: false, ariaExpanded, submenu, reason: 'submenu-hidden' };
    }
    return { isOpen: false, ariaExpanded, submenu: null, reason: 'no-submenu' };
}

function isWithinAny(hit: Element | null, roots: Array<Element | null | undefined>): boolean {
    if (!hit) return false;
    for (const root of roots) {
        if (!root) continue;
        if (hit === root) return true;
        // Intrinsic containment (R24-03): exclusion verification is a safety
        // classification for synthetic click delivery — an own contains
        // =()=>false on the toggle/submenu would steer the fallback INTO the
        // very regions it must avoid. Unverifiable containment fails toward
        // exclusion (the point is skipped), never toward clicking blind.
        const contains = intrinsicNodeContains();
        let within: boolean | null = null;
        try {
            within =
                typeof contains === 'function'
                    ? contains.call(root, hit) === true
                    : root.contains(hit) === true;
        } catch {
            within = null;
        }
        if (within === null) return true; // unverifiable — treat as excluded
        if (within) return true;
    }
    return false;
}

function looksInteractive(el: Element | null): boolean {
    if (!el) return false;
    // Intrinsic classification throughout (R24-03): this predicate decides
    // whether a synthetic click may be DELIVERED to the hit — own matches
    // =()=>false plus closest=()=>null makes a genuinely interactive hit
    // classify as passive background and RECEIVE the click. Unverifiable
    // reads fail toward interactive (the click is suppressed), never toward
    // delivery. The closest() ancestor query is replaced by a bounded
    // intrinsic-ancestry walk — closest itself is an own read.
    const MAX_ANCESTORS = 32;
    let current: Element | null = el;
    for (let depth = 0; current && depth < MAX_ANCESTORS; depth++) {
        let interactive: boolean | null = null;
        try {
            interactive = intrinsicMatches(current, INTERACTIVE_DESCENDANT_SELECTOR);
        } catch {
            interactive = null;
        }
        // true = interactive proven; null = unverifiable — both suppress the
        // click. Only a verified false descends further.
        if (interactive !== false) return true;
        try {
            current = getShadowAwareParent(current);
        } catch {
            return true; // ancestry unverifiable — suppress
        }
    }
    // An unterminated chain (depth cap) cannot be proven passive — suppress.
    if (current) return true;
    return false;
}

function pickOutsidePoint(options: {
    toggleRect: DOMRect;
    submenuRect: DOMRect | null;
    exclusions: Element[];
}): { x: number; y: number; label: string; hit: Element | null } {
    const inset = HOVER_EXIT_INSET_PX;
    const { toggleRect, submenuRect, exclusions } = options;

    const points: Array<{ label: string; x: number; y: number }> = [];

    if (submenuRect) {
        points.push({
            label: 'submenu-below',
            x: submenuRect.left + submenuRect.width / 2,
            y: submenuRect.bottom + inset,
        });
        points.push({ label: 'submenu-right', x: submenuRect.right + inset, y: submenuRect.top + inset });
        points.push({ label: 'submenu-left', x: submenuRect.left - inset, y: submenuRect.top + inset });
        points.push({
            label: 'submenu-above',
            x: submenuRect.left + submenuRect.width / 2,
            y: submenuRect.top - inset,
        });
    }

    points.push({
        label: 'toggle-below',
        x: toggleRect.left + toggleRect.width / 2,
        y: toggleRect.bottom + inset,
    });
    points.push({
        label: 'toggle-above',
        x: toggleRect.left + toggleRect.width / 2,
        y: toggleRect.top - inset,
    });
    points.push({
        label: 'viewport-center',
        x: (window?.innerWidth ?? 0) / 2,
        y: (window?.innerHeight ?? 0) / 2,
    });
    points.push({ label: 'viewport-top-left', x: inset, y: inset });
    points.push({ label: 'viewport-top-right', x: (window?.innerWidth ?? 0) - inset, y: inset });
    points.push({ label: 'viewport-bottom-left', x: inset, y: (window?.innerHeight ?? 0) - inset });
    points.push({
        label: 'viewport-bottom-right',
        x: (window?.innerWidth ?? 0) - inset,
        y: (window?.innerHeight ?? 0) - inset,
    });

    let fallback: { x: number; y: number; label: string; hit: Element | null } | null = null;

    for (const point of points) {
        const clamped = clampToViewport(point.x, point.y);
        // Fail-soft hit-tests (R21-04): a throwing elementFromPoint degrades
        // the point to a null hit (non-interactive, excludable) rather than
        // escaping the activation path.
        let hit: Element | null = null;
        try {
            // Intrinsic hit-test (R24-03): the fallback's target acquisition —
            // an own elementFromPoint steers the synthetic click at
            // attacker-chosen elements.
            const hitTest = intrinsicDocumentHitTest();
            hit =
                typeof hitTest === 'function'
                    ? hitTest.call(document, clamped.x, clamped.y)
                    : document.elementFromPoint(clamped.x, clamped.y);
        } catch {
            hit = null;
        }
        if (isWithinAny(hit, exclusions)) continue;

        const candidate = { x: clamped.x, y: clamped.y, label: point.label, hit };
        if (!looksInteractive(hit)) {
            return candidate;
        }
        if (!fallback) fallback = candidate;
    }

    if (fallback) return fallback;

    const center = clampToViewport(
        toggleRect.left + toggleRect.width / 2,
        toggleRect.top + toggleRect.height / 2
    );
    let centerHit: Element | null = null;
    try {
        const hitTest = intrinsicDocumentHitTest();
        centerHit =
            typeof hitTest === 'function'
                ? hitTest.call(document, center.x, center.y)
                : document.elementFromPoint(center.x, center.y);
    } catch {
        centerHit = null;
    }
    return {
        x: center.x,
        y: center.y,
        label: 'toggle-center',
        hit: centerHit,
    };
}

function dispatchHoverExit(target: Element, clientX: number, clientY: number): void {
    const commonOptions = {
        bubbles: true,
        cancelable: true,
        view: window,
        clientX,
        clientY,
        buttons: 0,
        detail: 0,
    };

    if (typeof PointerEvent === 'function') {
        const pointerExit = {
            ...commonOptions,
            pointerId: 1,
            pointerType: 'mouse',
            isPrimary: true,
            button: -1,
            pressure: 0,
        };
        target.dispatchEvent(new PointerEvent('pointerout', pointerExit));
        target.dispatchEvent(new PointerEvent('pointerleave', pointerExit));
    }

    target.dispatchEvent(new MouseEvent('mouseout', commonOptions));
    target.dispatchEvent(new MouseEvent('mouseleave', commonOptions));
}

export function tryCloseOpenMenuToggle(options: {
    actionElement: Element;
    state: SpatialNavState;
    event: KeyboardEvent;
    handlerId: number;
}): boolean {
    const { actionElement, state, event, handlerId } = options;

    // One shared node budget for every walk this activation performs —
    // initial detection, the post-hover-exit recheck, the navigation-root
    // search, and the deferred fallback. Per-walk caps alone still permitted
    // roughly half a million element visits per keypress on a hostile page.
    const searchBudget = { nodes: 4000 };

    const menuState = detectMenuToggleState(actionElement, searchBudget);
    if (!menuState.isOpen) return false;

    const closeHandlerId = handlerId;
    // Fail-soft structural resolution (R21-04): a throwing parentElement or
    // closest degrades to the action element itself as container rather than
    // escaping the whole Enter/Space activation — including the untrusted
    // JS-click fallback the escalation exists to preserve.
    let parent: HTMLElement | null = null;
    let closestFolder: HTMLElement | null = null;
    try {
        parent = (actionElement as HTMLElement).parentElement;
    } catch {
        parent = null;
    }
    try {
        closestFolder = ((actionElement as HTMLElement).closest?.('.folder-parent') ||
            null) as HTMLElement | null;
    } catch {
        closestFolder = null;
    }
    const parentContainer =
        parent && parent !== document.body && parent !== document.documentElement ? parent : null;
    const menuContainer = closestFolder || parentContainer || actionElement;

    const navRoot = findNavigationRoot(actionElement, searchBudget);
    const exclusions = [menuContainer, menuState.submenu, actionElement, navRoot].filter(
        Boolean
    ) as Element[];

    // Safe rect reads (R17-05): throwing own getters here escaped the close
    // path entirely — an unclosable menu trap. Zero rects degrade the
    // outside-point geometry instead.
    const submenuRect = menuState.submenu ? safeGetBoundingClientRect(menuState.submenu) : null;
    const toggleRect = safeGetBoundingClientRect(actionElement);
    const outside = pickOutsidePoint({ toggleRect, submenuRect, exclusions });

    debugLog(log, `menu toggle OPEN (${menuState.reason}) — closing via hover-exit + outside click`, {
        toggle: describeElement(actionElement),
        ariaExpanded: menuState.ariaExpanded,
        submenu: menuState.submenu ? describeElement(menuState.submenu) : null,
        navRoot: navRoot ? describeElement(navRoot) : null,
        outside: { label: outside.label, x: outside.x, y: outside.y, hit: describeElement(outside.hit) },
    });

    // 1. Try to close hover-driven menus first (no focus disruption).
    dispatchHoverExit(actionElement, outside.x, outside.y);
    if (menuState.submenu) {
        dispatchHoverExit(menuState.submenu, outside.x, outside.y);
    }

    // 2. If hover-exit closed the menu, skip the outside click entirely.
    //    Outside clicks can steal focus or accidentally trigger nav chrome.
    const afterHover = detectMenuToggleState(actionElement, searchBudget, menuState.submenu);
    if (!afterHover.isOpen) {
        debugLog(log, `menu closed via hover-exit (${menuState.reason}) — skipping outside click`);
        state.dirty = true;
        try {
            (actionElement as HTMLElement).focus?.();
            scheduleOverlayUpdate(actionElement as HTMLElement, state);
        } catch {
            // ignore
        }
        event.preventDefault();
        event.stopPropagation();
        return true;
    }

    // 3. Still open — synthetic outside click as fallback. Defer to a later
    //    task to let any close transitions settle and avoid re-entrancy.
    setTimeout(() => {
        // Latch-aware staleness guard — a raw stamp compare would re-validate
        // on replay of this world's own recorded id after supersession.
        if (!isCurrentInstall(closeHandlerId)) return;

        const stillOpen = detectMenuToggleState(actionElement, searchBudget, menuState.submenu);
        if (!stillOpen.isOpen) return;

        const toggleRectNow = safeGetBoundingClientRect(actionElement);
        const submenuRectNow = stillOpen.submenu ? safeGetBoundingClientRect(stillOpen.submenu) : submenuRect;
        const outsideNow = pickOutsidePoint({
            toggleRect: toggleRectNow,
            submenuRect: submenuRectNow,
            exclusions,
        });

        debugLog(log, 'menu still open — outside-click fallback', {
            toggle: describeElement(actionElement),
            outside: {
                label: outsideNow.label,
                x: outsideNow.x,
                y: outsideNow.y,
                hit: describeElement(outsideNow.hit),
            },
        });

        // SECURITY: never spend a trusted native click on an arbitrary "outside"
        // coordinate. Unlike activation of the focused element, the user did not
        // intend to activate whatever happens to be there; a hostile page could
        // use that trusted user activation as a popup/fullscreen/permission
        // oracle. The fallback below is deliberately untrusted. It is also
        // skipped when the hit is interactive or inside an excluded menu root,
        // because even an untrusted `.click()` on an occluder could navigate or
        // submit something the user did not focus.
        const hit = outsideNow.hit;
        const safeOutsideHit = !looksInteractive(hit) && !isWithinAny(hit, exclusions);
        if (!safeOutsideHit) {
            log.warn('outside-click fallback suppressed: no safe non-interactive hit', {
                hit: describeElement(hit),
                point: outsideNow.label,
            });
        } else {
            try {
                if (hit && typeof hit.dispatchEvent === 'function') {
                    hit.dispatchEvent(
                        new MouseEvent('mousedown', {
                            bubbles: true,
                            cancelable: true,
                            view: window,
                            clientX: outsideNow.x,
                            clientY: outsideNow.y,
                            buttons: 1,
                            detail: 1,
                        })
                    );
                    hit.dispatchEvent(
                        new MouseEvent('mouseup', {
                            bubbles: true,
                            cancelable: true,
                            view: window,
                            clientX: outsideNow.x,
                            clientY: outsideNow.y,
                            buttons: 1,
                            detail: 1,
                        })
                    );
                }
                if (hit && typeof (hit as HTMLElement).click === 'function') {
                    (hit as HTMLElement).click();
                } else if (typeof document.body?.click === 'function') {
                    document.body.click();
                }
            } catch {
                // ignore
            }
        }

        // Restore focus to the toggle after the outside-click has propagated.
        // Native injection typically moves focus to the clicked element.
        setTimeout(() => {
            if (!isCurrentInstall(closeHandlerId)) return;
            try {
                (actionElement as HTMLElement).focus?.();
                scheduleOverlayUpdate(actionElement as HTMLElement, state);
            } catch {
                // ignore
            }
        }, FALLBACK_FOCUS_RESTORE_DELAY_MS);
    }, 0);

    state.dirty = true;
    event.preventDefault();
    event.stopPropagation();
    return true;
}
