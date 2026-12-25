/**
 * CSS Custom Property Integration for Spatial Navigation
 *
 * Reads WICG-defined CSS custom properties at runtime:
 * - --spatial-navigation-contain: auto | contain
 * - --spatial-navigation-action: auto | focus | scroll
 * - --spatial-navigation-function: normal | grid
 *
 * Also detects CSS Scroll Snap containers for enhanced grid navigation:
 * - scroll-snap-type: x | y | block | inline | both (mandatory | proximity)
 * - scroll-snap-align: start | end | center
 *
 * @see https://drafts.csswg.org/css-nav-1/#css-properties
 * @see https://drafts.csswg.org/css-scroll-snap-1/
 */

import { getConfig, type ScoringMode, type SpatialNavConfig } from '../core/config';
import { getShadowAwareParent } from './dom-walk';

export type NavContain = 'auto' | 'contain';
export type NavAction = 'auto' | 'focus' | 'scroll';
export type NavFunction = 'normal' | 'grid';

export interface CSSNavProperties {
    contain: NavContain;
    action: NavAction;
    function: NavFunction;
}

/**
 * Get all CSS navigation properties for an element.
 */
export function getCSSNavProperties(
    element: Element,
    config: SpatialNavConfig = getConfig()
): CSSNavProperties {
    // Return defaults if CSS properties disabled
    if (!config.useCSSProperties) {
        return {
            contain: 'auto',
            action: 'auto',
            function: 'normal',
        };
    }

    try {
        const style = getComputedStyle(element);

        // Slice before trim (R12-02): custom properties are stored as
        // verbatim token streams, so a hostile page can set a multi-megabyte
        // value once and have it copied on every read — up to 64 ancestors x
        // 3 scoring passes per keypress. Every accepted keyword is <= 7
        // chars; 64 is generous.
        const containValue = style.getPropertyValue('--spatial-navigation-contain').slice(0, 64).trim();
        const actionValue = style.getPropertyValue('--spatial-navigation-action').slice(0, 64).trim();
        const functionValue = style.getPropertyValue('--spatial-navigation-function').slice(0, 64).trim();

        return {
            contain: containValue === 'contain' ? 'contain' : 'auto',
            action: actionValue === 'focus' || actionValue === 'scroll' ? actionValue : 'auto',
            function: functionValue === 'grid' ? 'grid' : 'normal',
        };
    } catch {
        return {
            contain: 'auto',
            action: 'auto',
            function: 'normal',
        };
    }
}

/**
 * Get the navigation contain value for an element.
 * If 'contain', navigation should not exit this element's subtree.
 */
export function getCSSNavContain(element: Element, config: SpatialNavConfig = getConfig()): NavContain {
    return getCSSNavProperties(element, config).contain;
}

/**
 * Get the navigation action for an element.
 * - 'focus': only focus navigation
 * - 'scroll': scroll instead of focusing
 * - 'auto': default behavior
 */
export function getCSSNavAction(element: Element, config: SpatialNavConfig = getConfig()): NavAction {
    return getCSSNavProperties(element, config).action;
}

/**
 * Get the navigation function for an element.
 * - 'grid': use grid-aligned navigation
 * - 'normal': use standard geometric navigation
 */
export function getCSSNavFunction(element: Element, config: SpatialNavConfig = getConfig()): NavFunction {
    return getCSSNavProperties(element, config).function;
}

/**
 * Find the navigation container for an element.
 * A container is an element with --spatial-navigation-contain: contain.
 *
 * CSS custom properties INHERIT: an author who sets
 * `--spatial-navigation-contain: contain` on a carousel causes every
 * descendant in that subtree to compute `contain` as well. Returning the
 * NEAREST matching ancestor therefore misidentifies the container as the
 * focusable item's own wrapper — focus becomes trapped inside the smallest
 * nested box and can never reach sibling items (a carousel whose items are
 * individually wrapped, i.e. essentially all real carousels, navigates
 * nowhere). The region root is instead the OUTERMOST element of the
 * contiguous inheritance run: the walk continues past every `contain`
 * ancestor until the value changes, and the last `contain` element before
 * the break is where the author actually established the boundary.
 *
 * Documented trade-off: when a nested inner element explicitly RE-specifies
 * `contain` inside an outer containment region, it is indistinguishable
 * from inheritance through CSSOM (parent and child compute identically),
 * so the outer region root wins. This fails loose — focus roams the outer
 * region rather than being confined to the inner one — which is strictly
 * better than the alternative failure direction (focus trapped in a
 * wrapper, navigation dead). Note `--spatial-navigation-contain: auto` on
 * an inner subtree does NOT carve an escape hatch out of an outer region:
 * containment is a one-way constraint keyed to physical tree containment,
 * and descendants of a region root remain inside its subtree regardless of
 * intermediate overrides — `auto` merely establishes no NEW boundary.
 */
export function findNavigationContainer(
    element: Element,
    config: SpatialNavConfig = getConfig()
): Element | null {
    // Skip if CSS properties disabled
    if (!config.useCSSProperties) {
        return null;
    }

    let current: Element | null = getShadowAwareParent(element);
    const MAX_CSS_ANCESTORS = 64;
    let outermost: Element | null = null;

    for (
        let depth = 0;
        current && current !== document.documentElement && depth < MAX_CSS_ANCESTORS;
        depth++
    ) {
        if (getCSSNavContain(current, config) === 'contain') {
            outermost = current;
        } else if (outermost) {
            // The contiguous run is broken — `outermost` is the region root.
            break;
        }
        current = getShadowAwareParent(current);
    }

    return outermost;
}

/**
 * Get effective scoring mode for an element.
 * Combines config setting with CSS --spatial-navigation-function.
 */
export function getEffectiveScoringMode(
    element: Element,
    config: SpatialNavConfig = getConfig()
): ScoringMode {
    // Config override takes precedence
    if (config.scoringMode === 'grid') {
        return 'grid';
    }

    // Check CSS property if enabled
    if (config.useCSSProperties) {
        const cssFunction = getCSSNavFunction(element, config);
        if (cssFunction === 'grid') {
            return 'grid';
        }
    }

    return 'geometric';
}

/**
 * Check if navigation should be contained within an element's subtree.
 */
export function isNavigationContained(element: Element, config: SpatialNavConfig = getConfig()): boolean {
    return getCSSNavContain(element, config) === 'contain';
}

/**
 * Check if an element or its ancestors have containment.
 */
export function hasNavigationContainment(
    element: Element,
    config: SpatialNavConfig = getConfig()
): {
    contained: boolean;
    container: Element | null;
} {
    const container = findNavigationContainer(element, config);
    return {
        contained: container !== null,
        container,
    };
}

// =============================================================================
// CSS Scroll Snap Integration
// =============================================================================

/**
 * Scroll snap axis type.
 */
export type ScrollSnapAxis = 'x' | 'y' | 'block' | 'inline' | 'both' | 'none';

/**
 * Scroll snap strictness.
 */
export type ScrollSnapStrictness = 'mandatory' | 'proximity' | 'none';

/**
 * Scroll snap alignment.
 */
export type ScrollSnapAlign = 'none' | 'start' | 'end' | 'center';

/**
 * Scroll snap container information.
 */
export interface ScrollSnapInfo {
    /** Whether this element is a scroll snap container */
    isSnapContainer: boolean;
    /** Snap axis (x, y, block, inline, both) */
    axis: ScrollSnapAxis;
    /** Snap strictness (mandatory or proximity) */
    strictness: ScrollSnapStrictness;
    /** Whether container uses mandatory snapping */
    isMandatory: boolean;
    /** Whether snapping is horizontal */
    isHorizontal: boolean;
    /** Whether snapping is vertical */
    isVertical: boolean;
}

/**
 * Scroll snap child alignment information.
 */
export interface ScrollSnapAlignInfo {
    /** Whether this element has snap alignment */
    hasSnapAlign: boolean;
    /** Block (vertical) alignment */
    blockAlign: ScrollSnapAlign;
    /** Inline (horizontal) alignment */
    inlineAlign: ScrollSnapAlign;
}

/**
 * Parse scroll-snap-type CSS value.
 *
 * @param value - CSS scroll-snap-type value (e.g., "y mandatory", "both proximity")
 * @returns Parsed axis and strictness
 */
function parseScrollSnapType(value: string): { axis: ScrollSnapAxis; strictness: ScrollSnapStrictness } {
    const normalized = value.toLowerCase().trim();

    if (!normalized || normalized === 'none') {
        return { axis: 'none', strictness: 'none' };
    }

    const parts = normalized.split(/\s+/);

    let axis: ScrollSnapAxis = 'none';
    let strictness: ScrollSnapStrictness = 'proximity'; // Default per spec

    for (const part of parts) {
        switch (part) {
            case 'x':
            case 'y':
            case 'block':
            case 'inline':
            case 'both':
                axis = part;
                break;
            case 'mandatory':
            case 'proximity':
                strictness = part;
                break;
        }
    }

    return { axis, strictness };
}

/**
 * Parse scroll-snap-align CSS value.
 *
 * @param value - CSS scroll-snap-align value (e.g., "start", "center end")
 * @returns Parsed block and inline alignment
 */
export function parseScrollSnapAlign(value: string): {
    blockAlign: ScrollSnapAlign;
    inlineAlign: ScrollSnapAlign;
} {
    const normalized = value.toLowerCase().trim();

    if (!normalized || normalized === 'none') {
        return { blockAlign: 'none', inlineAlign: 'none' };
    }

    const parts = normalized.split(/\s+/);

    const valid = new Set<ScrollSnapAlign>(['none', 'start', 'end', 'center']);
    const parsePart = (part: string | undefined): ScrollSnapAlign =>
        valid.has(part as ScrollSnapAlign) ? (part as ScrollSnapAlign) : 'none';

    // Single value applies to both axes
    if (parts.length === 1) {
        const align = parsePart(parts[0]);
        return { blockAlign: align, inlineAlign: align };
    }

    // Two values: block (first) and inline (second)
    return {
        blockAlign: parsePart(parts[0]),
        inlineAlign: parsePart(parts[1]),
    };
}

/**
 * Get scroll snap container information for an element.
 *
 * @param element - Element to check
 * @returns Scroll snap information
 */
export function getScrollSnapInfo(element: Element): ScrollSnapInfo {
    try {
        const style = getComputedStyle(element);
        const snapType = style.scrollSnapType || style.getPropertyValue('scroll-snap-type');

        const { axis, strictness } = parseScrollSnapType(snapType);

        const isSnapContainer = axis !== 'none';
        const isMandatory = strictness === 'mandatory';
        const isHorizontal = axis === 'x' || axis === 'inline' || axis === 'both';
        const isVertical = axis === 'y' || axis === 'block' || axis === 'both';

        return {
            isSnapContainer,
            axis,
            strictness,
            isMandatory,
            isHorizontal,
            isVertical,
        };
    } catch {
        return {
            isSnapContainer: false,
            axis: 'none',
            strictness: 'none',
            isMandatory: false,
            isHorizontal: false,
            isVertical: false,
        };
    }
}

/**
 * Get scroll snap alignment for an element (as a snap child).
 *
 * @param element - Element to check
 * @returns Scroll snap alignment information
 */
export function getScrollSnapAlign(element: Element): ScrollSnapAlignInfo {
    try {
        const style = getComputedStyle(element);
        const snapAlign = style.scrollSnapAlign || style.getPropertyValue('scroll-snap-align');

        const { blockAlign, inlineAlign } = parseScrollSnapAlign(snapAlign);

        return {
            hasSnapAlign: blockAlign !== 'none' || inlineAlign !== 'none',
            blockAlign,
            inlineAlign,
        };
    } catch {
        return {
            hasSnapAlign: false,
            blockAlign: 'none',
            inlineAlign: 'none',
        };
    }
}

/**
 * Find the nearest scroll snap container for an element.
 *
 * @param element - Element to start from
 * @returns Scroll snap container or null
 */
export function findScrollSnapContainer(element: Element): Element | null {
    let current: Element | null = getShadowAwareParent(element);
    const MAX_SNAP_ANCESTORS = 64;

    for (
        let depth = 0;
        current && current !== document.documentElement && depth < MAX_SNAP_ANCESTORS;
        depth++
    ) {
        const info = getScrollSnapInfo(current);
        if (info.isSnapContainer) {
            return current;
        }
        current = getShadowAwareParent(current);
    }

    return null;
}

/**
 * Upper bound on descendants scanned for snap points. Each element incurs a
 * `getComputedStyle` call, so an unbounded scan on a pathologically large
 * container would be a DoS vector.
 */
const MAX_SNAP_SCAN_NODES = 20_000;

/**
 * Get all snap points within a scroll snap container.
 *
 * @param container - Scroll snap container element
 * @returns Array of elements with scroll-snap-align set
 */
export function getSnapPoints(container: Element): Element[] {
    const snapPoints: Element[] = [];

    // Iterative pre-order walk over `.children`, indexing one node at a time and
    // stopping at the cap. Unlike querySelectorAll('*'), this never materializes
    // the full descendant list, so a pathologically large container cannot force
    // a complete DOM enumeration before the cap applies — each visit also incurs
    // a getComputedStyle, the dominant per-node cost we are bounding. Iterative
    // (not recursive) so a deeply nested DOM cannot overflow the stack.
    const stack: Array<{ el: Element; i: number }> = [{ el: container, i: 0 }];
    let scanned = 0;
    while (stack.length > 0 && scanned < MAX_SNAP_SCAN_NODES) {
        const frame = stack[stack.length - 1];
        if (!frame) {
            break;
        }
        const kids = frame.el.children;
        if (frame.i >= kids.length) {
            stack.pop();
            continue;
        }
        const child = kids[frame.i];
        frame.i++;
        scanned++;
        if (!child) {
            continue;
        }
        if (getScrollSnapAlign(child).hasSnapAlign) {
            snapPoints.push(child);
        }
        stack.push({ el: child, i: 0 });
    }

    return snapPoints;
}

/**
 * Check if navigation should use grid mode based on scroll snap container.
 *
 * When an element is inside a scroll-snap container with mandatory snapping,
 * grid-mode navigation often provides better UX as items are typically
 * laid out in a grid pattern.
 *
 * @param element - Element to check
 * @returns Whether to prefer grid mode
 */
export function shouldUseGridForScrollSnap(
    element: Element,
    config: SpatialNavConfig = getConfig()
): boolean {
    // Respect explicit config setting
    if (config.scoringMode === 'grid') {
        return true;
    }

    // Check if inside a scroll snap container
    const container = findScrollSnapContainer(element);
    if (!container) {
        return false;
    }

    const snapInfo = getScrollSnapInfo(container);

    // Use grid mode for mandatory snap containers (typically carousels, grids)
    return snapInfo.isMandatory;
}

/**
 * Get optimal scroll behavior for an element based on its snap alignment.
 *
 * @param element - Element to scroll to
 * @returns ScrollIntoViewOptions
 */
export function getScrollOptionsForSnapElement(element: Element): ScrollIntoViewOptions {
    const alignInfo = getScrollSnapAlign(element);

    const options: ScrollIntoViewOptions = {
        behavior: 'smooth',
    };

    // Map snap alignment to scrollIntoView options
    switch (alignInfo.blockAlign) {
        case 'start':
            options.block = 'start';
            break;
        case 'end':
            options.block = 'end';
            break;
        case 'center':
            options.block = 'center';
            break;
        default:
            options.block = 'nearest';
    }

    switch (alignInfo.inlineAlign) {
        case 'start':
            options.inline = 'start';
            break;
        case 'end':
            options.inline = 'end';
            break;
        case 'center':
            options.inline = 'center';
            break;
        default:
            options.inline = 'nearest';
    }

    return options;
}
