/**
 * Click/hit-testing helpers for Spatial Navigation.
 *
 * Kept separate from handlers.ts to reduce file size and make the
 * click path easier to test and reason about.
 */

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

export function isFrameLikeElement(el: Element | null | undefined): boolean {
    if (!el) return false;
    const tagName = el.tagName;
    return typeof tagName === 'string' && FRAME_LIKE_TAGS.has(tagName.toLowerCase());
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
    hit: Element | null;
    /** True only when the chosen viewport point hit the target or its descendant. */
    withinTarget: boolean;
} {
    const rect = target.getBoundingClientRect();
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
        const hit = document.elementFromPoint(clamped.x, clamped.y);
        // A frame-like hit is within-target by containment yet delivers the
        // native event to a different principal — treat it as occluded and
        // keep scanning for a point that provably hits same-document content.
        if (isHitWithinTarget(hit, target) && !isFrameLikeElement(hit)) {
            return { x: clamped.x, y: clamped.y, label: point.label, hit, withinTarget: true };
        }
    }

    const fallback = clampToViewport(centerPoint.x, centerPoint.y);
    return {
        x: fallback.x,
        y: fallback.y,
        label: 'center',
        hit:
            Number.isFinite(fallback.x) && Number.isFinite(fallback.y)
                ? document.elementFromPoint(fallback.x, fallback.y)
                : null,
        // Center fallback means every verified target point was occluded or
        // untestable. Callers must not spend a trusted native click there.
        withinTarget: false,
    };
}
