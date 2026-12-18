/**
 * Intrinsic platform accessor captures (R17-01/R18-01/R18-06/R19-*).
 *
 * In the shared-realm threat model the page can override own properties and
 * even prototype descriptors AFTER the bundle evaluates — but it cannot reach
 * references captured before its tampering began. Capturing eagerly at module
 * load is therefore the strongest available position: production evaluation
 * always has the DOM constructors defined, so the captures below are the
 * genuine platform getters in every real deployment. The lazy fallback in
 * each resolver exists only for non-DOM-at-load embeddings (test harnesses
 * that import modules before installing DOM globals).
 *
 * Use intrinsic reads where a security gate or cost-defense invariant depends
 * on ground truth — elsewhere fail-soft type checks are sufficient and
 * simpler.
 */

const captureAtLoad = <T>(ctor: unknown, proto_key: string): T | undefined => {
    if (typeof ctor !== 'function') return undefined;
    try {
        return Object.getOwnPropertyDescriptor((ctor as { prototype: object }).prototype, proto_key)?.get as
            T | undefined;
    } catch {
        return undefined;
    }
};

type TagNameGet = (this: Element) => string;
type IsConnectedGet = (this: Node) => boolean;

const moduleLoadTagNameGet: TagNameGet | undefined =
    typeof Element !== 'undefined' ? captureAtLoad<TagNameGet>(Element, 'tagName') : undefined;
const moduleLoadIsConnectedGet: IsConnectedGet | undefined =
    typeof Node !== 'undefined' ? captureAtLoad<IsConnectedGet>(Node, 'isConnected') : undefined;

let lazyTagNameGet: TagNameGet | null | undefined = null;
let lazyIsConnectedGet: IsConnectedGet | null | undefined = null;

/** Intrinsic tagName getter — see module comment for the capture ordering. */
export function intrinsicTagNameGet(): TagNameGet | undefined {
    if (moduleLoadTagNameGet) return moduleLoadTagNameGet;
    if (lazyTagNameGet == null) {
        lazyTagNameGet =
            typeof Element !== 'undefined' ? (captureAtLoad<TagNameGet>(Element, 'tagName') ?? null) : null;
    }
    return lazyTagNameGet ?? undefined;
}

/** Intrinsic isConnected getter — see module comment for the capture ordering. */
export function intrinsicIsConnectedGet(): IsConnectedGet | undefined {
    if (moduleLoadIsConnectedGet) return moduleLoadIsConnectedGet;
    if (lazyIsConnectedGet == null) {
        lazyIsConnectedGet =
            typeof Node !== 'undefined' ? (captureAtLoad<IsConnectedGet>(Node, 'isConnected') ?? null) : null;
    }
    return lazyIsConnectedGet ?? undefined;
}

/**
 * Intrinsic connection read with availability signaling: true/false ground
 * truth, or null when the intrinsic getter is unavailable or itself throws.
 * Own overrides — throwing or lying — never participate.
 */
export function intrinsicIsConnected(el: Element): boolean | null {
    const get = intrinsicIsConnectedGet();
    if (typeof get !== 'function') return null;
    try {
        return get.call(el);
    } catch {
        return null;
    }
}

/**
 * Best-effort connection check for AVAILABILITY paths (as opposed to the
 * security/cost-invariant callers that need the raw intrinsic signal).
 * Intrinsic truth when available; guarded own-read fallback otherwise;
 * false when nothing can be verified — the conservative answer for
 * remembered-element validity, since callers fall back to freshly scanned
 * members.
 */
export function safeIsConnected(el: Element): boolean {
    const intrinsic = intrinsicIsConnected(el);
    if (intrinsic !== null) return intrinsic;
    try {
        return el.isConnected === true;
    } catch {
        return false;
    }
}
