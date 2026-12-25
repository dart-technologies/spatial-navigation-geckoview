/**
 * Bounded DOM-walk primitive.
 *
 * Factored out of `utils/dom` so low-level modules (e.g. `core/geometry`) can
 * reuse the lazy, budget-bounded walk without creating an import cycle:
 * `utils/dom` imports from `core/geometry`, so `core/geometry` must not import
 * from `utils/dom`. This module imports only the logger and the leaf intrinsic captures, so it stays a leaf and
 * is safe to depend on from anywhere.
 */

import { createLogger, warnThrottled } from './logger';
import {
    intrinsicShadowRootGet,
    intrinsicTagNameGet,
    intrinsicFirstElementChild,
    intrinsicNextElementSibling,
    intrinsicParentElementGet,
    intrinsicShadowHostGet,
    intrinsicGetRootNode,
    intrinsicChildNodesGet,
    intrinsicAssignedSlotGet,
    intrinsicAssignedNodes,
    intrinsicMatches,
} from './intrinsic';

const log = createLogger('DOM');

/**
 * Upper bound on elements *visited* during a single scan. Every discovery walks
 * the tree lazily and stops here, so a hostile/pathological page (millions of
 * nodes, deeply nested shadow roots) can never force a full DOM enumeration.
 * Shared across recursion via a budget object. Set far above any realistic page.
 */
export const MAX_SCAN_NODES = 100_000;

/**
 * Traversal accessors guarded against per-element tampering (R15-01): a
 * hostile page can define own throwing `firstElementChild`/`nextElementSibling`
 * getters, which otherwise abort the walk itself — outside the reach of any
 * visitor-level isolation. A throwing node is treated as a leaf / end of
 * siblings; it can only degrade its own page.
 */
function safeFirstChild(node: ParentNode): Element | null {
    // Intrinsic-first (R23-02): this walk backs security proofs (menu-toggle
    // escalation scanning for interactive descendants, composed-hit subtree
    // inspection), and an own firstElementChild getter LYING null hides an
    // entire subtree from those proofs — the non-throwing successor to the
    // R15-01 throwing getter. Intrinsic reads are ground truth in every
    // production embedding; the guarded own read is the harness-only fallback
    // where no capture exists.
    const intrinsic = intrinsicFirstElementChild(node);
    if (intrinsic !== undefined) return intrinsic;
    try {
        return node.firstElementChild;
    } catch {
        return null;
    }
}

function safeNextSibling(node: Element): Element | null {
    // Intrinsic-first — see safeFirstChild (R23-02).
    const intrinsic = intrinsicNextElementSibling(node);
    if (intrinsic !== undefined) return intrinsic;
    try {
        return node.nextElementSibling;
    } catch {
        return null;
    }
}

/**
 * Walk elements under `root` in document (pre-order) order via
 * firstElementChild/nextElementSibling, invoking `visit` for each, until the
 * shared `budget` is exhausted (then truncate with a warning). A lazy, bounded
 * alternative to `querySelectorAll`: it never materializes a full NodeList, so a
 * hostile, very large DOM cannot force a complete enumeration before any cap
 * applies. (TreeWalker would be cleaner but is unreliable under happy-dom.)
 */
export function walkElementsBounded(
    root: ParentNode,
    budget: { nodes: number },
    visit: (el: Element, depth: number) => unknown
): void {
    const pending: Element[] = [];
    // Parallel depth stack for `pending` — each pushed sibling sits at the
    // depth of the node it follows, so exact pre-order depth can be restored
    // when the walk ascends. Depth 1 is a direct child of `root`. Visitors
    // that resolve ancestor-dependent state (e.g. focus-group membership)
    // need exact depth to know which enclosing scopes close at each step.
    const pendingDepths: number[] = [];
    let node: Element | null = safeFirstChild(root);
    let depth = 1;
    while (node) {
        if (budget.nodes <= 0) {
            warnThrottled(log, 'dom-scan-node-budget', 10_000, 'DOM scan hit node budget; truncating');
            break;
        }
        budget.nodes--;
        // A visitor may stop the entire scan by returning exactly false. Any
        // other value (including undefined) preserves the historical walk.
        if (visit(node, depth) === false) break;
        const sibling = safeNextSibling(node);
        if (sibling) {
            pending.push(sibling);
            pendingDepths.push(depth);
        }
        const child = safeFirstChild(node);
        if (child) {
            node = child;
            depth++;
        } else {
            node = pending.pop() ?? null;
            depth = pendingDepths.pop() ?? 0;
        }
    }
}

/**
 * Composed-tree variant of `walkElementsBounded` that also descends into OPEN
 * shadow roots. Needed when a proof must inspect everything a click can hit:
 * hit-testing retargets shadow content to the host, but the physical event
 * pierces into the shadow tree — a light-DOM-only walk cannot prove a subtree
 * is free of independent controls. Light children are still walked even when
 * a shadow root suppresses their rendering; over-inspection only ever fails
 * closed. Iterative with per-level lazy frames, so wide/deep hostile trees
 * cost at most the shared budget. Closed shadow roots are undetectable from
 * outside — callers needing a strict proof must treat potential hosts
 * (custom elements) as disqualifying on their own.
 */
export function walkComposedElementsBounded(
    root: ParentNode,
    budget: { nodes: number },
    visit: (el: Element, depth: number) => unknown
): void {
    interface Frame {
        nextChild: Element | null;
    }
    const frames: Frame[] = [{ nextChild: safeFirstChild(root) }];
    // The root's own shadow tree is part of what a click on it can hit —
    // seed it alongside the light children. (For descendant-only proofs the
    // root element itself is never visited, so without this its shadow
    // content would be invisible to the walk.)
    // Intrinsic shadow reads throughout (R22-01): a lying own shadowRoot
    // getter returning null would hide shadow subtrees from security-proof
    // consumers of this walk (menu-toggle escalation scanning for interactive
    // descendants). The intrinsic read is immune — the true shadow structure
    // is always descended in production embeddings.
    try {
        const get = intrinsicShadowRootGet();
        const rootShadow =
            typeof get === 'function' ? get.call(root as Element) : (root as HTMLElement).shadowRoot;
        const shadowChild = rootShadow ? safeFirstChild(rootShadow) : null;
        if (shadowChild) {
            frames.push({ nextChild: shadowChild });
        }
    } catch {
        // Non-element roots (document fragments etc.) have no shadowRoot.
    }
    while (frames.length > 0) {
        if (budget.nodes <= 0) {
            warnThrottled(log, 'dom-scan-node-budget', 10_000, 'DOM scan hit node budget; truncating');
            return;
        }
        const frame = frames[frames.length - 1];
        if (!frame) break;
        const node = frame.nextChild;
        if (!node) {
            frames.pop();
            continue;
        }
        frame.nextChild = safeNextSibling(node);
        budget.nodes--;
        // Depth is the frame count: shadow frames are always fully popped
        // before light processing resumes at a level, so for light-DOM
        // elements this equals exact light-ancestry depth — the semantics
        // depth-aware scan trackers rely on.
        // A visitor may stop the entire walk by returning exactly false.
        if (visit(node, frames.length) === false) return;
        const lightChild = safeFirstChild(node);
        if (lightChild) {
            frames.push({ nextChild: lightChild });
        }
        try {
            const get = intrinsicShadowRootGet();
            const shadow = typeof get === 'function' ? get.call(node) : (node as HTMLElement).shadowRoot;
            const shadowChild = shadow ? safeFirstChild(shadow) : null;
            if (shadowChild) {
                frames.push({ nextChild: shadowChild });
            }
        } catch {
            // Detached/mock nodes may throw on shadowRoot access; skip.
        }
    }
}

/**
 * Read at most `maxChars` of concatenated descendant text in document order,
 * visiting at most `maxNodes` nodes. Direct `textContent` concatenates an
 * unbounded attacker-controlled subtree; focus overlays/descriptions only need
 * a short prefix, so use this in hot paths instead.
 */
export function getBoundedTextContent(root: Node, maxChars = 256, maxNodes = 1000): string {
    let text = '';
    let visited = 0;
    const stack: Array<{ node: Node; nextChild: number }> = [{ node: root, nextChild: 0 }];

    while (stack.length > 0 && visited < maxNodes && text.length < maxChars) {
        // R24-02: the iteration budget counts EVERY loop iteration, not just
        // non-null children — a lying childNodes (huge/Infinity length with
        // undefined slots) otherwise never increments visited, never reaches
        // the length bound, and never terminates (verified hang). Stack pops
        // count too: total iterations are strictly bounded by maxNodes.
        visited++;
        const frame = stack[stack.length - 1];
        if (!frame) break;
        let child: Node | undefined;
        try {
            // Intrinsic childNodes read: a lying own childNodes accessor is
            // the same tampering class as the traversal getters — bypass it
            // where the capture exists. The iteration cap above is the
            // primary termination guarantee regardless.
            const childNodesGet = intrinsicChildNodesGet();
            const children =
                typeof childNodesGet === 'function' ? childNodesGet.call(frame.node) : frame.node.childNodes;
            if (frame.nextChild >= children.length) {
                stack.pop();
                continue;
            }
            child = children[frame.nextChild];
            frame.nextChild++;
        } catch {
            // Own throwing childNodes accessors (R15-01 class): a tampered
            // node contributes no text rather than aborting the extraction.
            stack.pop();
            continue;
        }
        if (!child) continue;
        try {
            if (child.nodeType === 3) {
                text += (child.nodeValue || '').slice(0, maxChars - text.length);
                continue;
            }
            // R25-04: push every non-text child unconditionally — the descent
            // decision must not consult the child's own childNodes (a lying
            // length of 0 would starve genuine descendant text). Empty frames
            // cost one bounded iteration when popped, and the visited cap
            // already bounds total work.
            stack.push({ node: child, nextChild: 0 });
        } catch {
            // treat as leaf — see above
        }
    }

    return text;
}

/**
 * Parent traversal that crosses open shadow-root boundaries.
 *
 * `parentElement` stops at a shadow root, so visibility and containment checks
 * built on it incorrectly treat shadow descendants as outside `aria-hidden`
 * wrappers and focus-group containers on the host. The composed-tree parent of
 * a top-level shadow child is the shadow host.
 */
export function getShadowAwareParent(element: Element): Element | null {
    // Intrinsic reads throughout (R23-04): containment proofs built on this
    // primitive (modal implicit-inert filtering, focus-group and CSS
    // containment in scoring) are SECURITY gates — an own parentElement getter
    // can point INTO the modal/group and falsely claim containment, and an own
    // getRootNode can fabricate a shadow hop. Intrinsic reads return ground
    // truth, so a verified hop needs no cross-check; where no capture exists
    // (harness embeddings) the guarded own reads are the documented fallback.
    // An unreadable hop ends the chain — ancestry that cannot be verified is
    // no ancestry, which fails CLOSED for the containment consumers (treated
    // as not-within).
    //
    // Slot assignment first: the consumers care about RENDERING ancestry
    // (browser inertness and focus confinement are flat-tree concepts). A
    // slotted element renders inside its slot's shadow tree even though its
    // light-DOM parent chain never enters it — modal controls slotted into a
    // shadow dialog are unreachable when the walk ignores the assignment.
    // Nested slots chain naturally: the slot itself is an Element whose own
    // assignment is resolved on the next iteration.
    try {
        const slotGet = intrinsicAssignedSlotGet();
        const assigned =
            typeof slotGet === 'function'
                ? slotGet.call(element)
                : ((element as Element & { assignedSlot?: HTMLSlotElement | null }).assignedSlot ?? null);
        if (assigned) return assigned;
    } catch {
        return null; // unreadable hop — fail closed for containment consumers
    }
    let parent: Element | null;
    const parentGet = intrinsicParentElementGet();
    try {
        parent =
            typeof parentGet === 'function'
                ? (parentGet.call(element) ?? null)
                : (element.parentElement ?? null);
    } catch {
        return null;
    }
    if (parent) return parent;
    try {
        const getRootNode = intrinsicGetRootNode();
        const root = typeof getRootNode === 'function' ? getRootNode.call(element) : element.getRootNode?.();
        if (root && root.nodeType === 11) {
            const hostGet = intrinsicShadowHostGet();
            return typeof hostGet === 'function'
                ? (hostGet.call(root as ShadowRoot) ?? null)
                : (((root as ShadowRoot).host as Element | null) ?? null);
        }
    } catch {
        // Detached/mock nodes may not support getRootNode.
    }
    return null;
}

/**
 * Flat-tree (rendered-descendant) variant of walkElementsBounded.
 *
 * The DOM-tree walk visits a <slot>'s fallback children — which are NOT
 * rendered when the slot has assigned nodes — and never visits the assigned
 * nodes, which ARE. Consumers searching for rendered content (the trap
 * close-button search being the load-bearing one) therefore find unrendered
 * fallback controls and miss the visible ones. This walk follows rendering
 * structure instead: slot-assigned nodes at the slot position, fallback
 * children only for unassigned slots, open shadow subtrees instead of the
 * host's light children (light children render only through slots and are
 * reached there). Same shared budget, same stop-on-false visitor contract.
 * Shadow access uses the intrinsic capture where present — a lying own
 * shadowRoot accessor ends that branch of the walk rather than steering it,
 * consistent with the containment consumers' fail direction.
 */
export function walkElementsFlatBounded(
    root: ParentNode,
    budget: { nodes: number },
    visit: (el: Element, depth: number) => unknown
): void {
    // Child-list materialization is capped at the remaining visit budget:
    // nodes beyond it could never be visited anyway (the walk truncates when
    // the budget empties), so the cap is semantics-preserving for every
    // in-budget tree while bounding the array a hostile single parent with
    // a six-figure child list can force into existence.
    const ownChildrenOf = (node: ParentNode): Element[] => {
        const kids: Element[] = [];
        for (let child = safeFirstChild(node); child && kids.length < budget.nodes;) {
            kids.push(child);
            child = safeNextSibling(child);
        }
        return kids;
    };
    const renderedChildrenOf = (node: Element): Element[] => {
        // Intrinsic tagName: an own tagName getter could steer the walk into
        // or out of slot semantics — nuisance-level here (the close-control
        // search feeds host convenience affordances, not trust decisions),
        // but the capture is cheap and the discipline is uniform. An
        // unreadable tag treats the node as a non-slot — the ordinary
        // children walk is the conservative continuation.
        let tag: string | null;
        try {
            const tnGet = intrinsicTagNameGet();
            const raw =
                typeof tnGet === 'function' ? tnGet.call(node) : ((node as HTMLElement).tagName ?? null);
            tag = typeof raw === 'string' ? raw : null;
        } catch {
            tag = null;
        }
        if (tag === 'SLOT') {
            // Slots distribute assigned light-DOM nodes; fallback children
            // render only when nothing is assigned. The intrinsic capture is
            // mandatory here: an own-patched assignedNodes could hide slotted
            // close controls from the trap search (or feed a hostile list).
            // Per-item isolation — one throwing nodeType read skips that item
            // rather than forfeiting the whole distribution into the
            // fallback-children branch, which would misreport unrendered
            // content as rendered.
            let assignedNodesList: Node[] = [];
            try {
                const anFn = intrinsicAssignedNodes();
                if (typeof anFn === 'function') {
                    const result = anFn.call(node as HTMLSlotElement);
                    if (Array.isArray(result)) assignedNodesList = result;
                }
            } catch {
                assignedNodesList = [];
            }
            const assigned: Element[] = [];
            for (const n of assignedNodesList) {
                if (assigned.length >= budget.nodes) break;
                try {
                    if (n && (n as Node).nodeType === 1) assigned.push(n as Element);
                } catch {
                    // unreadable node — skip the item, keep the rest
                }
            }
            if (assigned.length > 0) return assigned;
            return ownChildrenOf(node);
        }
        // Open shadow host: rendered content is the shadow tree, not the
        // light children (which render only through slots and are reached at
        // their slot positions).
        try {
            const srGet = intrinsicShadowRootGet();
            const shadow =
                typeof srGet === 'function' ? srGet.call(node) : ((node as HTMLElement).shadowRoot ?? null);
            if (shadow) {
                // A shadow host's light children render ONLY through slots in
                // its shadow tree. When the shadow root exists but has no
                // element children — or no slots anywhere within it — nothing
                // of the light DOM is rendered at all. Returning the shadow
                // children unconditionally (empty or not) is the flat-tree
                // truth; falling through to light children would misreport
                // unrendered nodes as rendered close-control candidates.
                return ownChildrenOf(shadow as unknown as ParentNode);
            }
        } catch {
            // unreadable shadow hop — treat as no shadow content
        }
        return ownChildrenOf(node);
    };

    // Iterative explicit-stack pre-order walk — recursion depth is bounded by
    // the node budget, but hostile deep trees must not multiply stack frames.
    // The root seeds through the same rendered-children logic as interior
    // nodes when it is an Element — a shadow-host trap container's rendered
    // content is its shadow tree, not its light children.
    const seed = root.nodeType === 1 ? renderedChildrenOf(root as unknown as Element) : ownChildrenOf(root);
    type Frame = { items: Element[]; index: number; depth: number };
    const stack: Frame[] = [{ items: seed, index: 0, depth: 1 }];
    while (stack.length > 0) {
        const frame = stack[stack.length - 1] as Frame;
        if (frame.index >= frame.items.length) {
            stack.pop();
            continue;
        }
        const current = frame.items[frame.index++] as Element;
        if (budget.nodes <= 0) {
            warnThrottled(log, 'dom-scan-node-budget', 10_000, 'flat DOM scan hit node budget; truncating');
            break;
        }
        budget.nodes--;
        if (visit(current, frame.depth) === false) break;
        const kids = renderedChildrenOf(current);
        if (kids.length > 0) {
            stack.push({ items: kids, index: 0, depth: frame.depth + 1 });
        }
    }
}

/**
 * Slot-aware flat-tree variant of `closest()` for a single selector.
 *
 * Native `closest()` walks DOM-tree parentage only — an element rendering
 * inside a matching container through slot assignment (light-DOM child of a
 * host, distributed into the container's shadow tree) never matches, even
 * though its RENDERING ancestry includes the container. Membership proofs
 * that gate behavior — focus-trap detection being the load-bearing one —
 * must measure the same flat tree the platform renders: a slotted member of
 * a dialog trap is inside the trap by every user-visible measure, and
 * treating it as outside silently drops trap semantics exactly where they
 * apply. Matching uses the intrinsic-matches security invocation per hop;
 * unreadable or unverifiable hops end the walk (fail closed — treated as
 * no match), consistent with every other containment consumer on this walk.
 */
export function closestShadowAware(element: Element, selector: string, maxAncestors = 128): Element | null {
    let current: Element | null = element;
    for (let depth = 0; current && depth < maxAncestors; depth++) {
        if (intrinsicMatches(current, selector) === true) return current;
        current = getShadowAwareParent(current);
    }
    return null;
}

/**
 * Shadow-inclusive containment check with a bounded ancestry walk.
 *
 * Native `contains()` is light-DOM-only: a container does not report nodes in
 * its descendants' open shadow roots. Navigation boundaries are visual/composed
 * tree concepts, so boundary enforcement must cross those roots. The depth cap
 * also prevents pathological/cyclic host arrangements from causing unbounded work.
 */
export function containsShadowAware(container: Element, node: Element, maxAncestors = 128): boolean {
    let current: Element | null = node;
    for (let depth = 0; current && depth < maxAncestors; depth++) {
        if (current === container) return true;
        current = getShadowAwareParent(current);
    }
    return false;
}
