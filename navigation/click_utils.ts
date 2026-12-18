/**
 * Click/hit-testing helpers for Spatial Navigation.
 *
 * Kept separate from handlers.ts to reduce file size and make the
 * click path easier to test and reason about.
 */

import { safeGetBoundingClientRect } from '../core/geometry';

function clamp(value: number, min: number, max: number): number {
    return Math.min(Math.max(value, min), max);
}

export function clampToViewport(x: number, y: number): { x: number; y: number } {
    const maxX = Math.max(0, (window?.innerWidth ?? 0) - 1);
    const maxY = Math.max(0, (window?.innerHeight ?? 0) - 1);
    return {
        x: clamp(x, 0, maxX),
        y: clamp(y, 0, maxY),
    };
}

/**
 * Elements whose rendered area is a window into a DIFFERENT browsing context
 * or principal: iframes/frames (child documents, potentially cross-origin),
 * object/embed (nested documents or plugins), fencedframe/portal/webview
 * (isolated embeds). Hit-testing never pierces them — elementFromPoint returns
 * the element itself — but a native MotionEvent at those coordinates is
 * delivered to the embedded context. Spending a trusted click there makes the
 * extension a clickjacking deputy: the user focused and vetted the wrapper,
 * yet the gesture lands inside a principal the content script cannot inspect.
 */
const FRAME_LIKE_TAGS = new Set(['iframe', 'frame', 'object', 'embed', 'fencedframe', 'portal', 'webview']);

/**
 * The intrinsic tagName getter, captured at module load (R17-01). An own
 * property override — even a non-throwing, plausible LYING string getter
 * ('DIV' on a real cross-origin IFRAME) — cannot affect the prototype
 * accessor invoked through .call(). This is the only tag read in the codebase
 * that feeds a cross-principal security gate, so it is the one place identity
 * must be intrinsic rather than merely throw-guarded.
 */
/**
 * The intrinsic tagName getter (R17-01/R18-01). Capture is EAGER at module
 * load — the earliest moment available — because in shared-realm deployments
 * a page script running after bundle load but before first use could
 * otherwise poison Element.prototype.tagName and have the poisoned getter
 * memoized (R18-01). The lazy fallback inside resolveIntrinsicTagNameGet
 * exists ONLY for non-DOM embeddings (test harnesses that import before
 * installing DOM globals); production content-script/module evaluation always
 * has Element defined, so production captures eagerly and the fallback never
 * runs. Own-property overrides and post-capture prototype tampering are both
 * invisible to the captured reference regardless.
 */
const moduleLoadTagNameGet: ((this: Element) => string) | undefined =
    typeof Element !== 'undefined'
        ? (Object.getOwnPropertyDescriptor(Element.prototype, 'tagName')?.get as
              ((this: Element) => string) | undefined)
        : undefined;

let lazyTagNameGet: ((this: Element) => string) | null | undefined = null;

function resolveIntrinsicTagNameGet(): ((this: Element) => string) | undefined {
    if (moduleLoadTagNameGet) return moduleLoadTagNameGet;
    // Fallback path for non-DOM-at-load embeddings only: resolve once a DOM
    // exists. Re-resolution when unavailable is deliberate — a missing-at-load
    // DOM must not latch permanent fail-closed.
    if (lazyTagNameGet == null) {
        lazyTagNameGet =
            typeof Element !== 'undefined'
                ? ((Object.getOwnPropertyDescriptor(Element.prototype, 'tagName')?.get as
                      ((this: Element) => string) | undefined) ?? null)
                : null;
    }
    return lazyTagNameGet ?? undefined;
}

export function isFrameLikeElement(el: Element | null | undefined): boolean {
    if (!el) return false;
    // Every consumer is a security gate (hit classification, trusted-click
    // eligibility), so unreadability must fail CLOSED: an own throwing
    // tagName getter, non-string malicious return (R16-06), or plausible
    // lying override (R17-01) makes the element unverifiable-as-non-frame —
    // treat it as frame-like rather than either propagating the throw or
    // opening the cross-principal click gate for a tampered frame.
    const intrinsicGet = resolveIntrinsicTagNameGet();
    if (typeof intrinsicGet !== 'function') return true;
    let tagName: unknown;
    try {
        tagName = intrinsicGet.call(el);
    } catch {
        return true;
    }
    if (typeof tagName !== 'string') return true;
    return FRAME_LIKE_TAGS.has(tagName.toLowerCase());
}

/** Cap on shadow-boundary crossings when resolving the composed recipient of a point. */
const MAX_COMPOSED_HIT_DEPTH = 16;

export interface ComposedHitResolution {
    /** Hit in the document tree — retargeted to the outermost shadow host. */
    outer: Element | null;
    /** Deepest hit resolved by descending OPEN shadow roots — the physical recipient. */
    deepest: Element | null;
    /** True when any element along the composed chain embeds a browsing context. */
    frameLikeInChain: boolean;
    /**
     * False when the chain could not be fully resolved (shadow hit-testing API
     * missing, or pathologically deep nesting). Unresolved chains are
     * unverifiable and must not receive trusted clicks. CLOSED shadow roots
     * are undetectable platform-wide — see SECURITY.md for that residual.
     */
    fullyResolved: boolean;
}

/**
 * Resolve the composed recipient of a viewport point. `document.elementFromPoint`
 * retargets shadow-included content to the host, but a native MotionEvent is
 * physically delivered into the shadow tree — a host hit says nothing about
 * what is really at the point, including cross-origin frames. Descend through
 * open shadow roots with `ShadowRoot.elementFromPoint` (part of the
 * DocumentOrShadowRoot mixin in real engines) until the deepest recipient is
 * found, recording whether any level embeds a browsing context. Shadow roots
 * whose hit-testing API is unavailable make the chain unverifiable.
 */
export function resolveComposedHit(x: number, y: number): ComposedHitResolution {
    let outer: Element | null;
    try {
        outer = document.elementFromPoint(x, y);
    } catch {
        outer = null;
    }
    if (!outer) {
        return { outer: null, deepest: null, frameLikeInChain: false, fullyResolved: true };
    }
    let deepest: Element = outer;
    let frameLikeInChain = isFrameLikeElement(outer);
    let fullyResolved = true;
    let depth = 0;
    for (; depth < MAX_COMPOSED_HIT_DEPTH; depth++) {
        let shadow: ShadowRoot | null;
        try {
            shadow = (deepest as HTMLElement).shadowRoot ?? null;
        } catch {
            shadow = null;
        }
        if (!shadow) break;
        const shadowHitTest = (shadow as ShadowRoot & { elementFromPoint?: unknown }).elementFromPoint;
        if (typeof shadowHitTest !== 'function') {
            fullyResolved = false;
            break;
        }
        let inner: Element | null;
        try {
            inner = (shadowHitTest as (x: number, y: number) => Element | null).call(shadow, x, y);
        } catch {
            inner = null;
        }
        if (!inner || inner === deepest) break;
        deepest = inner;
        if (isFrameLikeElement(inner)) frameLikeInChain = true;
    }
    if (depth >= MAX_COMPOSED_HIT_DEPTH) fullyResolved = false;
    return { outer, deepest, frameLikeInChain, fullyResolved };
}

export function isHitWithinTarget(hit: Element | null, target: Element): boolean {
    if (!hit) return false;
    if (hit === target) return true;
    try {
        return target.contains(hit);
    } catch {
        return false;
    }
}

export function pickClickPoint(target: Element): {
    x: number;
    y: number;
    label: string;
    /** Deepest composed hit at the chosen point — the physical recipient. */
    hit: Element | null;
    /** Document-tree hit at the chosen point (retargeted); identity-compared at revalidation. */
    outerHit: Element | null;
    /** True only when the chosen viewport point hit the target or its descendant. */
    withinTarget: boolean;
} {
    // Routed through the guarded helper (R16-06): an own throwing
    // getBoundingClientRect on the target otherwise propagates through
    // handleActivationKey, which has no guard around this call — breaking even
    // the untrusted JS-click fallback. The safe helper degrades to a zero rect,
    // and downstream finite/withinTarget checks then refuse trusted injection.
    const rect = safeGetBoundingClientRect(target);
    const inset = 1;

    const centerPoint = { label: 'center', x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    const points = [
        centerPoint,
        { label: 'top-left', x: rect.left + inset, y: rect.top + inset },
        { label: 'top-right', x: rect.right - inset, y: rect.top + inset },
        { label: 'bottom-left', x: rect.left + inset, y: rect.bottom - inset },
        { label: 'bottom-right', x: rect.right - inset, y: rect.bottom - inset },
        { label: 'top-center', x: rect.left + rect.width / 2, y: rect.top + inset },
        { label: 'bottom-center', x: rect.left + rect.width / 2, y: rect.bottom - inset },
        { label: 'center-left', x: rect.left + inset, y: rect.top + rect.height / 2 },
        { label: 'center-right', x: rect.right - inset, y: rect.top + rect.height / 2 },
    ];

    for (const point of points) {
        const clamped = clampToViewport(point.x, point.y);
        if (!Number.isFinite(clamped.x) || !Number.isFinite(clamped.y)) continue;
        const composed = resolveComposedHit(clamped.x, clamped.y);
        // A frame-like hit anywhere in the composed chain — light DOM or any
        // open shadow level — delivers the native event to a different
        // principal; unverifiable chains (missing hit-test API, pathological
        // nesting) cannot be proven same-document either. Both are treated as
        // occluded — keep scanning for a provably same-document point.
        if (
            isHitWithinTarget(composed.outer, target) &&
            composed.deepest !== null &&
            composed.fullyResolved &&
            !composed.frameLikeInChain
        ) {
            return {
                x: clamped.x,
                y: clamped.y,
                label: point.label,
                hit: composed.deepest,
                outerHit: composed.outer,
                withinTarget: true,
            };
        }
    }

    const fallback = clampToViewport(centerPoint.x, centerPoint.y);
    const fallbackHit =
        Number.isFinite(fallback.x) && Number.isFinite(fallback.y)
            ? document.elementFromPoint(fallback.x, fallback.y)
            : null;
    return {
        x: fallback.x,
        y: fallback.y,
        label: 'center',
        hit: fallbackHit,
        outerHit: fallbackHit,
        // Center fallback means every verified target point was occluded or
        // untestable. Callers must not spend a trusted native click there.
        withinTarget: false,
    };
}
