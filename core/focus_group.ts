/**
 * Focus Group logic for GeckoView Spatial Navigation System
 *
 * Manages navigation regions (Focus Groups) defined by data-focus-group attributes.
 *
 * Features:
 * - Flat focus groups: data-focus-group="sidebar"
 * - Nested hierarchies: data-focus-group="sidebar.menu" (child of sidebar)
 * - Boundary modes: exit, contain, wrap, stop
 * - Enter modes: default, first, last
 * - Last-focused memory for enter-mode="last"
 *
 * Hierarchy Example:
 *   <nav data-focus-group="sidebar">
 *     <div data-focus-group="sidebar.header">...</div>
 *     <ul data-focus-group="sidebar.menu;boundary=contain">
 *       <li data-focus-group="sidebar.menu.item1">...</li>
 *       <li data-focus-group="sidebar.menu.item2">...</li>
 *     </ul>
 *     <div data-focus-group="sidebar.footer">...</div>
 *   </nav>
 */

import type { FocusableEntry } from './state';
import { safeIsConnected } from '../utils/intrinsic';
import { containsShadowAware, getShadowAwareParent } from '../utils/dom-walk';

export type BoundaryMode = 'exit' | 'contain' | 'contain-x' | 'contain-y' | 'wrap' | 'stop';

/**
 * Axis-aware boundary resolution (v3.3.0 R3 mini-RFC). `contain` confines
 * every direction; `contain-x` confines only horizontal movement while
 * vertical escape stays free — the rail ergonomics contract "contain
 * horizontally, free vertically" — and `contain-y` is the inverse. `stop`
 * and `wrap` remain direction-agnostic. The lists are direction-dependent so
 * a scope that does not confine the movement axis is never even found.
 */
export function boundaryModesForAxis(axis: 'x' | 'y', includeWrap: boolean): readonly BoundaryMode[] {
    const axisMode: BoundaryMode = axis === 'x' ? 'contain-x' : 'contain-y';
    return includeWrap ? ['contain', axisMode, 'stop', 'wrap'] : ['contain', axisMode, 'stop'];
}

/** True when this boundary mode confines movement on the given axis. */
export function boundaryConfinesAxis(mode: BoundaryMode, axis: 'x' | 'y'): boolean {
    if (mode === 'contain' || mode === 'stop' || mode === 'wrap') return true;
    return axis === 'x' ? mode === 'contain-x' : mode === 'contain-y';
}
export type EnterMode = 'default' | 'last' | 'first';

export interface FocusGroupOptions {
    boundary: BoundaryMode;
    rememberLast: boolean;
    enterMode: EnterMode;
    /** Priority for navigation (higher = preferred) */
    priority: number;
    /** Whether to inherit options from parent */
    inheritOptions: boolean;
    [key: string]: unknown;
}

export interface ParsedFocusGroup {
    id: string;
    options: Partial<FocusGroupOptions>;
}

/**
 * Path utilities for hierarchical group IDs.
 */
export const GroupPath = {
    /**
     * Get the parent path of a group ID.
     * e.g., "sidebar.menu.item1" -> "sidebar.menu"
     */
    parent(id: string): string | null {
        const lastDot = id.lastIndexOf('.');
        return lastDot > 0 ? id.substring(0, lastDot) : null;
    },

    /**
     * Get the depth of a group ID.
     * e.g., "sidebar" -> 1, "sidebar.menu" -> 2, "sidebar.menu.item1" -> 3
     */
    depth(id: string): number {
        return id.split('.').length;
    },

    /**
     * Check if `childId` is a descendant of `parentId`.
     * e.g., isDescendant("sidebar.menu.item1", "sidebar") -> true
     */
    isDescendant(childId: string, parentId: string): boolean {
        return childId.startsWith(parentId + '.');
    },

    /**
     * Check if two IDs are siblings (same parent).
     */
    areSiblings(id1: string, id2: string): boolean {
        const parent1 = GroupPath.parent(id1);
        const parent2 = GroupPath.parent(id2);
        return parent1 === parent2;
    },

    /**
     * Get all ancestor IDs for a group.
     * e.g., "sidebar.menu.item1" -> ["sidebar.menu", "sidebar"]
     */
    ancestors(id: string): string[] {
        const result: string[] = [];
        let current = GroupPath.parent(id);
        while (current) {
            result.push(current);
            current = GroupPath.parent(current);
        }
        return result;
    },

    /**
     * Get the root ID (first segment).
     * e.g., "sidebar.menu.item1" -> "sidebar"
     */
    root(id: string): string {
        const firstDot = id.indexOf('.');
        return firstDot > 0 ? id.substring(0, firstDot) : id;
    },

    /**
     * Get the leaf name (last segment).
     * e.g., "sidebar.menu.item1" -> "item1"
     */
    leaf(id: string): string {
        const lastDot = id.lastIndexOf('.');
        return lastDot > 0 ? id.substring(lastDot + 1) : id;
    },
};

/**
 * Represents a logical group of focusable elements.
 * Supports hierarchical nesting via dot-notation IDs.
 */
export class FocusGroup {
    id: string;
    element: HTMLElement;
    members: FocusableEntry[];
    options: FocusGroupOptions;
    lastFocused: FocusableEntry | null;

    /** Parent group (if nested) */
    parent: FocusGroup | null = null;

    /** Child groups */
    children: Map<string, FocusGroup> = new Map();

    /**
     * Options explicitly supplied for this group, after constructor validation.
     * The public `options` object is fully defaulted, so it cannot distinguish
     * "not specified" from an explicit local default. Inheritance must use
     * this sparse copy: parent values fill gaps, while explicit child values win.
     */
    private readonly specifiedOptions: Partial<FocusGroupOptions>;

    /** Cached depth for performance */
    private _depth: number;

    /**
     * Element-keyed membership index mirroring `members`. The array keeps
     * document order for enterMode/tie-break semantics; this set makes the
     * duplicate guard O(1). Without it the includes() scan was O(members) per
     * add — quadratic per scan for one large group (the same class as the
     * round-5 IntersectionObserver fix), and it could never even fire for
     * scan-built groups because entries are fresh objects every scan.
     */
    private readonly memberElements: Set<Element> = new Set();

    constructor(id: string, element: HTMLElement, options: Partial<FocusGroupOptions> = {}) {
        this.id = id;
        this.element = element;
        this.members = [];
        const boundary =
            options.boundary === 'exit' ||
            options.boundary === 'contain' ||
            options.boundary === 'contain-x' ||
            options.boundary === 'contain-y' ||
            options.boundary === 'wrap' ||
            options.boundary === 'stop'
                ? options.boundary
                : 'exit';
        const enterMode =
            options.enterMode === 'default' || options.enterMode === 'last' || options.enterMode === 'first'
                ? options.enterMode
                : 'default';
        const priority =
            typeof options.priority === 'number' && Number.isFinite(options.priority)
                ? Math.max(-1000, Math.min(1000, options.priority))
                : 0;
        this.options = {
            ...options,
            boundary,
            rememberLast: options.rememberLast !== false,
            enterMode,
            priority,
            inheritOptions: options.inheritOptions !== false,
        };
        const specified = Object.create(null) as Partial<FocusGroupOptions>;
        for (const key of Object.keys(options) as Array<keyof FocusGroupOptions>) {
            const raw = options[key];
            if (raw === undefined) continue;

            // Invalid standard values fall back to local defaults but must not
            // masquerade as explicit local choices that block inheritance.
            if (key === 'boundary') {
                if (
                    raw === 'exit' ||
                    raw === 'contain' ||
                    raw === 'contain-x' ||
                    raw === 'contain-y' ||
                    raw === 'wrap' ||
                    raw === 'stop'
                ) {
                    specified.boundary = boundary;
                }
                continue;
            }
            if (key === 'enterMode') {
                if (raw === 'default' || raw === 'last' || raw === 'first') {
                    specified.enterMode = enterMode;
                }
                continue;
            }
            if (key === 'rememberLast') {
                if (typeof raw === 'boolean') specified.rememberLast = raw;
                continue;
            }
            if (key === 'priority') {
                if (typeof raw === 'number' && Number.isFinite(raw)) specified.priority = priority;
                continue;
            }
            if (key === 'inheritOptions') {
                if (typeof raw === 'boolean') specified.inheritOptions = raw;
                continue;
            }

            // Free-form extras have no schema; copy them verbatim for inheritance.
            (specified as Record<string, unknown>)[key] = raw;
        }
        this.specifiedOptions = specified;
        this.lastFocused = null;
        this._depth = GroupPath.depth(id);
    }

    /**
     * Get the depth of this group in the hierarchy.
     */
    get depth(): number {
        return this._depth;
    }

    /**
     * Get the parent group ID (or null if root).
     */
    get parentId(): string | null {
        return GroupPath.parent(this.id);
    }

    /**
     * Check if this is a root-level group.
     */
    get isRoot(): boolean {
        return this._depth === 1;
    }

    /**
     * Get effective options, inheriting from parent if enabled.
     */
    getEffectiveOptions(): FocusGroupOptions {
        if (!this.options.inheritOptions || !this.parent) {
            return this.options;
        }

        // Iterative root→leaf merge with a cycle guard. The recursive form can
        // overflow/loop forever if a consumer manually wires a bad parent chain.
        const chain: FocusGroup[] = [];
        const seen = new Set<FocusGroup>([this]);
        let current: FocusGroup | null = this.parent;
        let cycleDetected = false;
        while (current) {
            if (seen.has(current)) {
                cycleDetected = true;
                break;
            }
            seen.add(current);
            chain.unshift(current);
            if (!current.options.inheritOptions) break;
            current = current.parent;
        }
        if (cycleDetected) {
            return this.options; // fail closed to local options
        }

        const merged = Object.create(null) as FocusGroupOptions;
        Object.assign(merged, {
            boundary: 'exit',
            rememberLast: true,
            enterMode: 'default',
            priority: 0,
            inheritOptions: true,
        });
        // Parent values fill gaps; nearer groups override farther ancestors;
        // explicit local options override everything inherited. Using sparse
        // specified-options is essential because `options` contains constructor
        // defaults for every standard key.
        for (const ancestor of chain) {
            Object.assign(merged, ancestor.specifiedOptions);
        }
        Object.assign(merged, this.specifiedOptions);

        // Identity/scoping options are never inherited.
        merged.priority = this.options.priority;
        merged.inheritOptions = this.options.inheritOptions;
        return merged;
    }

    /**
     * Set the parent group reference.
     */
    setParent(parent: FocusGroup): void {
        // Parents must be strictly shallower. Besides being the hierarchy
        // invariant, this prevents cycles in consumers that manually wire groups.
        if (parent === this || parent.depth >= this.depth) return;
        if (this.parent === parent) return;
        this.removeFromParent();
        this.parent = parent;
        parent.children.set(this.id, this);
    }

    /**
     * Remove this group from its parent.
     */
    removeFromParent(): void {
        if (this.parent) {
            this.parent.children.delete(this.id);
            this.parent = null;
        }
    }

    addMember(entry: FocusableEntry): void {
        if (!this.memberElements.has(entry.element)) {
            // Members represent document/composed-tree order because enterMode=first
            // and deterministic tie-breaks depend on scan order. Incremental
            // insertion used to append late-arriving elements even when they were
            // earlier in the document.
            let insertAt = this.members.length;
            let orderedAppend = false;
            const lastMember = this.members[this.members.length - 1];
            if (lastMember) {
                try {
                    // Full scans visit members in document/composed-tree order.
                    // DOCUMENT_POSITION_PRECEDING (2) means the existing last
                    // member precedes the new entry, so the common path is O(1)
                    // rather than quadratic for large groups.
                    orderedAppend = (entry.element.compareDocumentPosition(lastMember.element) & 2) !== 0;
                } catch {
                    orderedAppend = false;
                }
            }
            if (!orderedAppend) {
                for (let i = 0; i < this.members.length; i++) {
                    const existing = this.members[i];
                    if (!existing) continue;
                    try {
                        // DOCUMENT_POSITION_FOLLOWING (4) means `existing` follows
                        // `entry.element`, so the new entry belongs before it.
                        if ((entry.element.compareDocumentPosition(existing.element) & 4) !== 0) {
                            insertAt = i;
                            break;
                        }
                    } catch {
                        // Detached/cross-document mock nodes fall back to append order.
                    }
                }
            }
            this.members.splice(insertAt, 0, entry);
            this.memberElements.add(entry.element);
            entry.groupId = this.id;
        }
    }

    removeMember(entry: FocusableEntry): void {
        const index = this.members.indexOf(entry);
        if (index > -1) {
            this.members.splice(index, 1);
        }
        this.memberElements.delete(entry.element);
        if (this.lastFocused === entry) {
            // A member removed because it became hidden/ineligible must not
            // remain the enterMode=last target merely because it is still
            // connected to the document.
            this.lastFocused = null;
        }
        if (entry.groupId === this.id) {
            entry.groupId = null;
        }
    }

    updateLastFocused(entry: FocusableEntry): void {
        // Set membership, not array scan — memberElements is maintained in
        // lockstep with members by addMember/removeMember, and this runs on
        // every successful move into the group.
        if (this.memberElements.has(entry.element)) {
            // rememberLast=false means this group deliberately has no memory:
            // enterMode=last falls back to the first member on the next entry.
            if (this.getEffectiveOptions().rememberLast) {
                this.lastFocused = entry;
            }

            // Also update ancestors' lastFocused if they don't have their own
            let ancestor = this.parent;
            const seenAncestors = new Set<FocusGroup>();
            while (ancestor && !seenAncestors.has(ancestor)) {
                seenAncestors.add(ancestor);
                if (!ancestor.lastFocused || !safeIsConnected(ancestor.lastFocused.element)) {
                    // Find the member in ancestor that contains this entry
                    const memberInAncestor = ancestor.members.find((m) =>
                        containsShadowAware(m.element, entry.element)
                    );
                    if (memberInAncestor) {
                        ancestor.lastFocused = memberInAncestor;
                    }
                }
                ancestor = ancestor.parent;
            }
        }
    }

    getPreferredEntry(): FocusableEntry | undefined {
        const effectiveOptions = this.getEffectiveOptions();

        if (
            effectiveOptions.enterMode === 'last' &&
            effectiveOptions.rememberLast &&
            this.lastFocused &&
            safeIsConnected(this.lastFocused.element)
        ) {
            return this.lastFocused;
        }

        if (effectiveOptions.enterMode === 'first' || effectiveOptions.enterMode === 'default') {
            return this.members[0];
        }

        return this.members[0];
    }

    /**
     * Get all descendant groups (recursive).
     */
    getAllDescendants(): FocusGroup[] {
        const result: FocusGroup[] = [];
        const seen = new Set<FocusGroup>();
        const pending = [...this.children.values()];
        while (pending.length > 0) {
            const child = pending.pop() as FocusGroup;
            if (seen.has(child)) continue;
            seen.add(child);
            result.push(child);
            pending.push(...child.children.values());
        }
        return result;
    }

    /**
     * Get all member elements including those in descendant groups.
     */
    getAllMembers(): FocusableEntry[] {
        const result = [...this.members];
        for (const descendant of this.getAllDescendants()) {
            result.push(...descendant.members);
        }
        return result;
    }

    /**
     * Find a child group by relative path.
     * e.g., for group "sidebar", findChild("menu.item1") returns "sidebar.menu.item1"
     */
    findChild(relativePath: string): FocusGroup | null {
        const fullId = this.id + '.' + relativePath;
        return this.children.get(fullId) ?? null;
    }

    /**
     * Check if navigation can exit this group in a given direction.
     */
    canExit(axis?: 'x' | 'y'): boolean {
        // A contain/stop declaration anywhere in the ancestor chain is a hard
        // scoped boundary. Wrap is still exit-compatible because it provides
        // a recovery path when wrapping is impossible (for example a
        // one-member group). Axis-scoped containment (v3.3.0 R3) confines
        // only its own axis: when an axis is supplied, a scope that leaves
        // that axis free is not a boundary for it at all.
        const modes: readonly BoundaryMode[] = axis
            ? boundaryModesForAxis(axis, false)
            : ['contain', 'contain-x', 'contain-y', 'stop'];
        return findBoundaryScopedGroup(this, modes) === null;
    }

    /**
     * Check if navigation should wrap within this group.
     */
    shouldWrap(): boolean {
        const effectiveOptions = this.getEffectiveOptions();
        return effectiveOptions.boundary === 'wrap';
    }
}

/**
 * Find the nearest group in this group's ancestor chain that locally declares
 * one of the requested boundary modes.
 *
 * Boundary modes are DOM-scoping rules, not ordinary inheritable preferences:
 * when an outer group says `boundary=contain`, descendants must be confined to
 * the outer group's element even if their nearest child group did not repeat
 * the option. Looking at the child's *inherited* effective boundary instead
 * would incorrectly shrink the scope to the child container. Cycle-guarded
 * because consumers can manually wire pathological hierarchies.
 */
export function findBoundaryScopedGroup(
    group: FocusGroup | null | undefined,
    modes: readonly BoundaryMode[]
): FocusGroup | null {
    const seen = new Set<FocusGroup>();
    let current: FocusGroup | null | undefined = group;
    while (current && !seen.has(current)) {
        seen.add(current);
        if (modes.includes(current.options.boundary)) return current;
        current = current.parent;
    }
    return null;
}

/**
 * Build parent-child relationships for a set of focus groups.
 * Call this after all groups have been created.
 */
export function buildGroupHierarchy(groups: Record<string, FocusGroup>): void {
    // Sort by depth (shallow first) to ensure parents exist before children
    const sortedGroups = Object.values(groups).sort((a, b) => a.depth - b.depth);

    for (const group of sortedGroups) {
        const parentId = group.parentId;
        if (parentId && groups[parentId]) {
            group.setParent(groups[parentId]);
        }
    }
}

function hasControlCharacter(value: string): boolean {
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
    }
    return false;
}

/**
 * Parse focus group options from data-focus-group attribute.
 * Format: "id;options" or just "id"
 * Options: boundary=contain,remember=true
 */
export function parseFocusGroupAttribute(attrValue: string | null): ParsedFocusGroup | null {
    if (!attrValue) return null;

    // data-* attributes are page-controlled. Bounding total length, depth, and
    // option count prevents pathological attributes from becoming memory/CPU
    // amplification on every focusable refresh.
    const MAX_ATTR_LENGTH = 512;
    const MAX_ID_LENGTH = 128;
    const MAX_DEPTH = 8;
    const MAX_OPTIONS = 8;
    if (attrValue.length > MAX_ATTR_LENGTH) return null;

    const parts = attrValue.split(';');
    const id = parts[0]?.trim() ?? '';
    if (!id || id.length > MAX_ID_LENGTH) return null;
    const segments = id.split('.');
    if (
        segments.length > MAX_DEPTH ||
        segments.some((segment) => segment.length === 0 || /\s/.test(segment) || hasControlCharacter(segment))
    ) {
        return null;
    }

    const options: Record<string, unknown> = Object.create(null) as Record<string, unknown>;

    if (parts.length > 1) {
        parts.slice(1, MAX_OPTIONS + 1).forEach((part) => {
            const [key, value] = part.split('=').map((s) => s.trim());
            if (key && value && key.length <= 32 && value.length <= 64) {
                if (value === 'true') options[key] = true;
                else if (value === 'false') options[key] = false;
                else options[key] = value;
            }
        });
    }

    // Map attribute keys to internal options, validating enums instead of
    // casting attacker-controlled strings into the FocusGroupOptions type.
    const mappedOptions: Partial<FocusGroupOptions> = {};
    if (
        options.boundary === 'exit' ||
        options.boundary === 'contain' ||
        options.boundary === 'wrap' ||
        options.boundary === 'stop'
    ) {
        mappedOptions.boundary = options.boundary;
    }
    if (typeof options.remember === 'boolean') {
        mappedOptions.rememberLast = options.remember;
    }
    if (typeof options.inheritOptions === 'boolean') {
        mappedOptions.inheritOptions = options.inheritOptions;
    }
    const enterOption = options.enter ?? options.enterMode;
    if (enterOption === 'default' || enterOption === 'last' || enterOption === 'first') {
        mappedOptions.enterMode = enterOption;
    }
    if (typeof options.priority === 'string') {
        const priority = Number(options.priority);
        if (Number.isFinite(priority)) mappedOptions.priority = priority;
    }

    return { id, options: mappedOptions };
}

/**
 * Find the nearest focus group container for an element.
 *
 * Used only for incremental (mutation-observer) insertion: full scans resolve
 * membership exactly at scan time via depth-aware container tracking in
 * utils/dom, with no depth limit. The ancestor walk here is capped because a
 * burst of mutation insertions is unbounded in depth — but only one walk is
 * ever performed per inserted element, so 256 trivial parent hops is trivial
 * cost, and real-world component trees rarely exceed ~30 deep. Elements nested
 * deeper than the cap on mutation-insertion-only paths resolve ungrouped until
 * the next full scan; accepting that residual is inherent to ANY cap, and the
 * alternative (an unbounded walk) lets a hostile deep DOM multiply insertion
 * cost without limit.
 */
export function findFocusGroupContainer(element: HTMLElement): HTMLElement | null {
    let current: Element | null = element;
    const MAX_ANCESTORS = 256;
    for (let depth = 0; current && depth < MAX_ANCESTORS; depth++) {
        if (current.hasAttribute('data-focus-group')) {
            return current as HTMLElement;
        }
        // body is checked BEFORE the climb stops — a page-level group declared
        // on body is a legitimate container. Nothing above body participates.
        // This termination must match the full-scan membership resolver
        // exactly: one ancestry definition, one bound, everywhere.
        if (current === document.body) break;
        current = getShadowAwareParent(current);
    }
    return null;
}
