/**
 * Click/hit-testing helpers for Spatial Navigation.
 *
 * Kept separate from handlers.ts to reduce file size and make the
 * click path easier to test and reason about.
 */

import { safeGetBoundingClientRect } from '../core/geometry';
import {
    intrinsicTagNameGet,
    intrinsicShadowRootGet,
    intrinsicShadowHitTest,
    intrinsicDocumentHitTest,
    intrinsicNodeContains,
} from '../utils/intrinsic';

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
import { containsShadowAware } from '../utils/dom-walk';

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
export function isFrameLikeElement(el: Element | null | undefined): boolean {
    if (!el) return false;
    // Every consumer is a security gate (hit classification, trusted-click
    // eligibility), so unreadability must fail CLOSED: an own throwing
    // tagName getter, non-string malicious return (R16-06), or plausible
    // lying override (R17-01) makes the element unverifiable-as-non-frame —
    // treat it as frame-like rather than either propagating the throw or
    // opening the cross-principal click gate for a tampered frame.
    const intrinsicGet = intrinsicTagNameGet();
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
    // The document-level entry is equally instance-overridable (R20-01 self-
    // review): a fake elementFromPoint on document could substitute a benign
    // outer hit for the real frame-like one. Prefer the captured intrinsic;
    // a throwing hit-test is unverifiable — outer null with fullyResolved
    // FALSE, since "no hit" and "unverifiable hit" must not share a verdict.
    let outer: Element | null;
    let entryUnverifiable = false;
    const docHitTest = intrinsicDocumentHitTest();
    try {
        if (typeof docHitTest === 'function') {
            outer = docHitTest.call(document, x, y);
        } else {
            outer = document.elementFromPoint(x, y);
        }
    } catch {
        outer = null;
        entryUnverifiable = true;
    }
    if (!outer) {
        return { outer: null, deepest: null, frameLikeInChain: false, fullyResolved: !entryUnverifiable };
    }
    let deepest: Element = outer;
    let frameLikeInChain = isFrameLikeElement(outer);
    let fullyResolved = true;
    let depth = 0;
    for (; depth < MAX_COMPOSED_HIT_DEPTH; depth++) {
        // R20-01: this loop is a SECURITY PROOF — its output decides whether a
        // trusted cross-principal-capable native click is spent. Every step
        // that cannot be verified must therefore fail CLOSED
        // (fullyResolved=false), never degrade to a resolved-looking partial
        // answer. Pre-fix, a throwing or null-lying own shadowRoot getter (or
        // a throwing/fake shadow hit-test) silently broke the loop with
        // fullyResolved still true, and the compositor physically delivered
        // the trusted event into an uninspected shadow-hosted iframe.
        let shadow: ShadowRoot | null;
        const intrinsicShadowGet = intrinsicShadowRootGet();
        if (typeof intrinsicShadowGet === 'function') {
            try {
                shadow = intrinsicShadowGet.call(deepest) ?? null;
            } catch {
                fullyResolved = false;
                break;
            }
        } else {
            // Fallback for non-standard embeddings: the own read is the only
            // option, but any irregularity is unverifiable — fail closed.
            try {
                shadow = (deepest as HTMLElement).shadowRoot ?? null;
            } catch {
                fullyResolved = false;
                break;
            }
        }
        if (!shadow) break; // genuine absence of an open shadow — resolved
        // Hit-test inside the shadow: the captured intrinsic method is immune
        // to post-load prototype replacement and instance fakes; instance
        // properties are consulted only when no intrinsic exists in the
        // embedding at all (test shims — production browsers always expose
        // ShadowRoot.prototype.elementFromPoint, so the fallback is dead code
        // in real deployments).
        let shadowHitTest: unknown = intrinsicShadowHitTest();
        if (typeof shadowHitTest !== 'function') {
            shadowHitTest = (shadow as ShadowRoot & { elementFromPoint?: unknown }).elementFromPoint;
        }
        if (typeof shadowHitTest !== 'function') {
            fullyResolved = false;
            break;
        }
        let inner: Element | null;
        try {
            inner = (shadowHitTest as (x: number, y: number) => Element | null).call(shadow, x, y);
        } catch {
            // A throwing hit-test is unverifiable, not empty (R20-01).
            fullyResolved = false;
            break;
        }
        if (!inner || inner === deepest) break; // genuine termination — nothing deeper hit
        // A hit result outside the shadow tree is proof of a fake hit-test —
        // unverifiable, fail closed. Intrinsic contains (R23-03): wherever the
        // hit-test itself fell back to an own read, an own contains=()=>true
        // would be the attacker verifying their own forgery.
        let innerIsComposedMember: boolean;
        const containsFn = intrinsicNodeContains();
        try {
            innerIsComposedMember =
                typeof containsFn === 'function'
                    ? containsFn.call(shadow, inner) === true
                    : shadow.contains(inner) === true;
        } catch {
            innerIsComposedMember = false;
        }
        if (!innerIsComposedMember) {
            fullyResolved = false;
            break;
        }
        deepest = inner;
        if (isFrameLikeElement(inner)) frameLikeInChain = true;
    }
    if (depth >= MAX_COMPOSED_HIT_DEPTH) fullyResolved = false;
    return { outer, deepest, frameLikeInChain, fullyResolved };
}

export function isHitWithinTarget(hit: Element | null, target: Element): boolean {
    if (!hit) return false;
    if (hit === target) return true;
    // R21-01: this is a containment PROOF gating trusted clicks — an own
    // contains=()=>true on the target validates foreign hits at face value.
    // Slot-aware flat-tree containment: hit-testing is a RENDERED-position
    // concept, and rendered ancestry is the flat tree — a hit slotted into the
    // target's shadow tree genuinely renders inside it, and the DOM-tree proof
    // wrongly suppressed legitimate activation in compositional components
    // (the same coherence class as the slotted modal/focus-group findings).
    // The broadening grants no attacker power: flat-tree membership means the
    // hit visibly renders inside the target, and a same-origin page could
    // already arrange any visual overlap it wanted (SECURITY.md) — what this
    // proof continues to refuse is hits whose RENDERING is outside. Every hop
    // is intrinsic-verified through getShadowAwareParent; an unreadable or
    // over-deep chain fails CLOSED (not within target — no click), exactly as
    // the intrinsic-contains proof did before.
    try {
        return containsShadowAware(target, hit);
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
