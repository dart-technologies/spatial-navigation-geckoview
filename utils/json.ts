/**
 * JSON utilities for Spatial Navigation System
 *
 * Provides safe JSON serialization shared across all modules.
 */

/**
 * Safely serialize any value to JSON, handling Error objects and circular references.
 * This is used for logging and debugging across the entire spatial navigation system.
 *
 * @param value - The value to serialize
 * @returns JSON string representation
 */
export function safeJson(value: unknown): string {
    if (value instanceof Error) {
        return JSON.stringify({
            name: value.name,
            message: value.message,
            stack: value.stack,
        });
    }

    if (
        value &&
        typeof value === 'object' &&
        'message' in (value as object) &&
        typeof (value as { message: unknown }).message === 'string'
    ) {
        try {
            return JSON.stringify({
                ...(value as object),
                message: (value as { message: string }).message,
            });
        } catch {
            // Fall through to best-effort stringify below.
        }
    }

    try {
        return JSON.stringify(value);
    } catch {
        return String(value);
    }
}

/**
 * Safely get an attribute from an element, handling any exceptions.
 *
 * @param el - The element to get the attribute from
 * @param attr - The attribute name
 * @returns The attribute value or null
 */
export function safeGetAttr(el: Element, attr: string): string | null {
    try {
        // Type-check the result (R18-05): a hostile getAttribute override need
        // not throw — returning a non-string object breaks every downstream
        // .toLowerCase/.split consumer. Non-strings degrade to absent.
        const v: unknown = el.getAttribute(attr);
        return typeof v === 'string' ? v : null;
    } catch {
        return null;
    }
}

/**
 * Fail-soft tagName read for diagnostic/log paths (R20-03/04/08): template
 * strings in prod-retained log calls are constructed before level checks, so
 * a throwing or non-string own tagName escapes the keydown/scroll/overlay
 * paths even when logging is silent. Degrades to '(unknown)'. Security gates
 * use the intrinsic capture instead — this is for availability-only reads.
 */
export function safeTagName(el: Element | null | undefined): string {
    if (!el) return '(null)';
    try {
        const t: unknown = el.tagName;
        return typeof t === 'string' ? t.toLowerCase() : '(unknown)';
    } catch {
        return '(unknown)';
    }
}

/**
 * `safeTagName` plus a bounded `#id` suffix — the composition diagnostic
 * templates actually want. The id read is equally attacker-overridable.
 */
export function safeTagWithId(el: Element | null | undefined): string {
    const tag = safeTagName(el);
    if (!el) return tag;
    try {
        const id: unknown = el.id;
        if (typeof id === 'string' && id) return `${tag}#${id.slice(0, 64)}`;
    } catch {
        // fall through — tag only
    }
    return tag;
}
