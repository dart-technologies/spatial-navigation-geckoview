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
type ShadowRootGet = (this: Element) => ShadowRoot | null;
type ShadowHitTest = (this: ShadowRoot, x: number, y: number) => Element | null;
type DocumentHitTest = (this: Document, x: number, y: number) => Element | null;
type NodeContains = (this: Node, other: Node | null) => boolean;
type ShadowActiveGet = (this: ShadowRoot) => Element | null;
type ElementMatches = (this: Element, selector: string) => boolean;

const moduleLoadTagNameGet: TagNameGet | undefined =
    typeof Element !== 'undefined' ? captureAtLoad<TagNameGet>(Element, 'tagName') : undefined;
const moduleLoadIsConnectedGet: IsConnectedGet | undefined =
    typeof Node !== 'undefined' ? captureAtLoad<IsConnectedGet>(Node, 'isConnected') : undefined;
const moduleLoadShadowRootGet: ShadowRootGet | undefined =
    typeof Element !== 'undefined' ? captureAtLoad<ShadowRootGet>(Element, 'shadowRoot') : undefined;
// elementFromPoint lives on the DocumentOrShadowRoot mixin — on
// ShadowRoot.prototype in browsers. Captured as an own/prototype method
// rather than an accessor.
const captureMethodAtLoad = <T>(ctor: unknown, key: string): T | undefined => {
    if (typeof ctor !== 'function') return undefined;
    try {
        const v = (ctor as { prototype: Record<string, unknown> }).prototype[key];
        return typeof v === 'function' ? (v as T) : undefined;
    } catch {
        return undefined;
    }
};
const moduleLoadShadowHitTest: ShadowHitTest | undefined =
    typeof ShadowRoot !== 'undefined'
        ? captureMethodAtLoad<ShadowHitTest>(ShadowRoot, 'elementFromPoint')
        : undefined;
const moduleLoadDocumentHitTest: DocumentHitTest | undefined =
    typeof Document !== 'undefined'
        ? captureMethodAtLoad<DocumentHitTest>(Document, 'elementFromPoint')
        : undefined;
const moduleLoadNodeContains: NodeContains | undefined =
    typeof Node !== 'undefined' ? captureMethodAtLoad<NodeContains>(Node, 'contains') : undefined;
const moduleLoadShadowActiveGet: ShadowActiveGet | undefined =
    typeof ShadowRoot !== 'undefined'
        ? (Object.getOwnPropertyDescriptor(ShadowRoot.prototype, 'activeElement')?.get as
              ShadowActiveGet | undefined)
        : undefined;
const moduleLoadElementMatches: ElementMatches | undefined =
    typeof Element !== 'undefined' ? captureMethodAtLoad<ElementMatches>(Element, 'matches') : undefined;

let lazyTagNameGet: TagNameGet | null | undefined = null;
let lazyIsConnectedGet: IsConnectedGet | null | undefined = null;
let lazyShadowRootGet: ShadowRootGet | null | undefined = null;
let lazyShadowHitTest: ShadowHitTest | null | undefined = null;
let lazyDocumentHitTest: DocumentHitTest | null | undefined = null;
let lazyNodeContains: NodeContains | null | undefined = null;
let lazyShadowActiveGet: ShadowActiveGet | null | undefined = null;
let lazyElementMatches: ElementMatches | null | undefined = null;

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

/** Intrinsic shadowRoot getter — see module comment for the capture ordering. */
export function intrinsicShadowRootGet(): ShadowRootGet | undefined {
    if (moduleLoadShadowRootGet) return moduleLoadShadowRootGet;
    if (lazyShadowRootGet == null) {
        lazyShadowRootGet =
            typeof Element !== 'undefined'
                ? (captureAtLoad<ShadowRootGet>(Element, 'shadowRoot') ?? null)
                : null;
    }
    return lazyShadowRootGet ?? undefined;
}

/** Intrinsic ShadowRoot.elementFromPoint — see module comment for the capture ordering. */
export function intrinsicShadowHitTest(): ShadowHitTest | undefined {
    if (moduleLoadShadowHitTest) return moduleLoadShadowHitTest;
    if (lazyShadowHitTest == null) {
        lazyShadowHitTest =
            typeof ShadowRoot !== 'undefined'
                ? (captureMethodAtLoad<ShadowHitTest>(ShadowRoot, 'elementFromPoint') ?? null)
                : null;
    }
    return lazyShadowHitTest ?? undefined;
}

/** Intrinsic Document.elementFromPoint — see module comment for the capture ordering. */
export function intrinsicDocumentHitTest(): DocumentHitTest | undefined {
    if (moduleLoadDocumentHitTest) return moduleLoadDocumentHitTest;
    if (lazyDocumentHitTest == null) {
        lazyDocumentHitTest =
            typeof Document !== 'undefined'
                ? (captureMethodAtLoad<DocumentHitTest>(Document, 'elementFromPoint') ?? null)
                : null;
    }
    return lazyDocumentHitTest ?? undefined;
}

/** Intrinsic Node.prototype.contains — see module comment for the capture ordering. */
export function intrinsicNodeContains(): NodeContains | undefined {
    if (moduleLoadNodeContains) return moduleLoadNodeContains;
    if (lazyNodeContains == null) {
        lazyNodeContains =
            typeof Node !== 'undefined'
                ? (captureMethodAtLoad<NodeContains>(Node, 'contains') ?? null)
                : null;
    }
    return lazyNodeContains ?? undefined;
}

/** Intrinsic ShadowRoot.activeElement getter — see module comment for the capture ordering. */
export function intrinsicShadowActiveGet(): ShadowActiveGet | undefined {
    if (moduleLoadShadowActiveGet) return moduleLoadShadowActiveGet;
    if (lazyShadowActiveGet == null) {
        lazyShadowActiveGet =
            typeof ShadowRoot !== 'undefined'
                ? ((Object.getOwnPropertyDescriptor(ShadowRoot.prototype, 'activeElement')?.get as
                      ShadowActiveGet | undefined) ?? null)
                : null;
    }
    return lazyShadowActiveGet ?? undefined;
}

/** Intrinsic Element.prototype.matches — see module comment for the capture ordering. */
export function intrinsicElementMatches(): ElementMatches | undefined {
    if (moduleLoadElementMatches) return moduleLoadElementMatches;
    if (lazyElementMatches == null) {
        lazyElementMatches =
            typeof Element !== 'undefined'
                ? (captureMethodAtLoad<ElementMatches>(Element, 'matches') ?? null)
                : null;
    }
    return lazyElementMatches ?? undefined;
}

/**
 * Intrinsic matches invocation for SECURITY-GATE classification (menu-toggle
 * escalation, scan eligibility proofs). Returns tri-state: true/false ground
 * truth, or null when unverifiable — callers decide the fail direction for
 * their gate. Falls back to the own read only when no intrinsic exists.
 */
export function intrinsicMatches(el: Element, selector: string): boolean | null {
    const intrinsic = intrinsicElementMatches();
    try {
        if (typeof intrinsic === 'function') {
            return intrinsic.call(el, selector) === true;
        }
        return el.matches(selector) === true;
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
