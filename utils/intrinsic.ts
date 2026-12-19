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
type DocActiveGet = (this: Document) => Element | null;
type FirstChildGet = (this: ParentNode) => Element | null;
type NextSiblingGet = (this: Element) => Element | null;
type ParentElementGet = (this: Node) => Element | null;
type ShadowHostGet = (this: ShadowRoot) => Element | null;
type GetRootNodeFn = (this: Node) => Node;
type ChildNodesGet = (this: Node) => NodeListOf<ChildNode>;
type GetAttributeFn = (this: Element, name: string) => string | null;
type HasAttributeFn = (this: Element, name: string) => boolean;
type DprGet = (this: Window) => number;
type InnerWidthGet = (this: Window) => number;
type InnerHeightGet = (this: Window) => number;
type GetComputedStyleFn = (this: Window, el: Element, pseudo?: string | null) => CSSStyleDeclaration;
type CreateElementFn = (this: Document, tag: string) => Element;
type GetPropertyValueFn = (this: CSSStyleDeclaration, property: string) => string;
type PerformanceNowFn = (this: Performance) => number;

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

// firstElementChild is a ParentNode-mixin accessor: browsers install separate
// copies on Element/Document/DocumentFragment prototypes, each brand-checked
// to its host interface. Capture all three — the dispatch helper tries them in
// likelihood order. (happy-dom installs only the Element copy, brandless.)
const moduleLoadElemFirstChildGet: FirstChildGet | undefined =
    typeof Element !== 'undefined' ? captureAtLoad<FirstChildGet>(Element, 'firstElementChild') : undefined;
const moduleLoadFragFirstChildGet: FirstChildGet | undefined =
    typeof DocumentFragment !== 'undefined'
        ? captureAtLoad<FirstChildGet>(DocumentFragment, 'firstElementChild')
        : undefined;
const moduleLoadDocFirstChildGet: FirstChildGet | undefined =
    typeof Document !== 'undefined' ? captureAtLoad<FirstChildGet>(Document, 'firstElementChild') : undefined;
const moduleLoadNextSiblingGet: NextSiblingGet | undefined =
    typeof Element !== 'undefined' ? captureAtLoad<NextSiblingGet>(Element, 'nextElementSibling') : undefined;
const moduleLoadParentElementGet: ParentElementGet | undefined =
    typeof Node !== 'undefined' ? captureAtLoad<ParentElementGet>(Node, 'parentElement') : undefined;
const moduleLoadDocActiveGet: DocActiveGet | undefined =
    typeof Document !== 'undefined' ? captureAtLoad<DocActiveGet>(Document, 'activeElement') : undefined;
const moduleLoadShadowHostGet: ShadowHostGet | undefined =
    typeof ShadowRoot !== 'undefined' ? captureAtLoad<ShadowHostGet>(ShadowRoot, 'host') : undefined;
const moduleLoadGetRootNode: GetRootNodeFn | undefined =
    typeof Node !== 'undefined' ? captureMethodAtLoad<GetRootNodeFn>(Node, 'getRootNode') : undefined;
const moduleLoadChildNodesGet: ChildNodesGet | undefined =
    typeof Node !== 'undefined' ? captureAtLoad<ChildNodesGet>(Node, 'childNodes') : undefined;
const moduleLoadGetAttribute: GetAttributeFn | undefined =
    typeof Element !== 'undefined' ? captureMethodAtLoad<GetAttributeFn>(Element, 'getAttribute') : undefined;
const moduleLoadHasAttribute: HasAttributeFn | undefined =
    typeof Element !== 'undefined' ? captureMethodAtLoad<HasAttributeFn>(Element, 'hasAttribute') : undefined;
// R25-01/R25-03: window-level captures. Engine reality differs by family:
// spec-compliant engines (Gecko) expose devicePixelRatio/innerWidth/
// innerHeight as readonly accessors on Window.prototype and getComputedStyle
// as a prototype method — but Chromium exposes them as OWN properties of the
// window instance itself (verified empirically: own accessor with get+set for
// the scalars, own writable function for getComputedStyle). Capture therefore
// prefers the prototype (cross-instance correct where present) and falls back
// to the window instance's own descriptor. Either way the capture happens at
// module load — before any page tampering — so the captured getter/function
// is the genuine platform implementation in every real deployment.
interface WindowCapture<T> {
    fn: T;
    // R26-02/R27-01: resolution provenance. A prototype-sourced capture
    // defeats own-instance SHADOWING — the page cannot reach the prototype
    // getter by defining instance properties, in either engine family, and
    // in Chromium-layout engines (where no native prototype accessor exists)
    // the absence of a prototype capture fails the trusted gate closed.
    // Provenance does NOT defeat pre-bundle prototype REDEFINITION: the
    // WebIDL accessors are configurable, and a hostile script that executes
    // before the bundle could replace even the genuine prototype getter.
    // That precondition defeats every module-load capture in this file
    // identically and is the stated residual of the entire capture model —
    // the architecture assumes evaluation-before-tampering, which holds for
    // the GeckoView content-script deployment and is documented in
    // SECURITY.md. The provenance flag therefore means exactly one thing:
    // immune to instance-level shadowing, not to pre-bundle injection.
    prototypeSourced: boolean;
}
const captureWindowAccessor = <T>(key: string): WindowCapture<T> | undefined => {
    try {
        if (typeof Window !== 'undefined') {
            const protoGet = Object.getOwnPropertyDescriptor(
                (Window as unknown as { prototype: object }).prototype,
                key
            )?.get;
            if (typeof protoGet === 'function') return { fn: protoGet as T, prototypeSourced: true };
        }
        if (typeof window !== 'undefined') {
            const ownGet = Object.getOwnPropertyDescriptor(window, key)?.get;
            if (typeof ownGet === 'function') return { fn: ownGet as T, prototypeSourced: false };
        }
        return undefined;
    } catch {
        return undefined;
    }
};
const captureWindowMethod = <T>(key: string): WindowCapture<T> | undefined => {
    try {
        if (typeof Window !== 'undefined') {
            const protoFn = (Window as unknown as { prototype: Record<string, unknown> }).prototype[key];
            if (typeof protoFn === 'function') return { fn: protoFn as T, prototypeSourced: true };
        }
        if (typeof window !== 'undefined') {
            const ownFn = (window as unknown as Record<string, unknown>)[key];
            if (typeof ownFn === 'function') return { fn: ownFn as T, prototypeSourced: false };
        }
        return undefined;
    } catch {
        return undefined;
    }
};
const moduleLoadDprCapture: WindowCapture<DprGet> | undefined =
    captureWindowAccessor<DprGet>('devicePixelRatio');
const moduleLoadInnerWidthCapture: WindowCapture<InnerWidthGet> | undefined =
    captureWindowAccessor<InnerWidthGet>('innerWidth');
const moduleLoadInnerHeightCapture: WindowCapture<InnerHeightGet> | undefined =
    captureWindowAccessor<InnerHeightGet>('innerHeight');
const moduleLoadGcsCapture: WindowCapture<GetComputedStyleFn> | undefined =
    captureWindowMethod<GetComputedStyleFn>('getComputedStyle');
// Capture is keyed on the window instance existing: in browsers
// window.performance.constructor IS the realm's Performance (same object as
// the global), while in Node-based test harnesses a global Performance
// constructor exists at module-eval time that belongs to NODE's realm, not
// the harness window's — capturing it would latch the wrong clock
// implementation permanently. The lazy resolver reads the performance
// instance's own constructor, correct in both environments.
const moduleLoadPerformanceNow: PerformanceNowFn | undefined =
    typeof window !== 'undefined' && typeof Performance !== 'undefined'
        ? captureMethodAtLoad<PerformanceNowFn>(Performance, 'now')
        : undefined;
const moduleLoadGetPropertyValue: GetPropertyValueFn | undefined =
    typeof CSSStyleDeclaration !== 'undefined'
        ? captureMethodAtLoad<GetPropertyValueFn>(CSSStyleDeclaration, 'getPropertyValue')
        : undefined;
const moduleLoadCreateElement: CreateElementFn | undefined =
    typeof Document !== 'undefined'
        ? captureMethodAtLoad<CreateElementFn>(Document, 'createElement')
        : undefined;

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

/** Intrinsic Document.activeElement getter (R23-01) — the root nomination of
 * the activation-target descent. Falls back to a lazy capture only where the
 * constructor was undefined at module load. */
export function intrinsicDocumentActiveGet(): DocActiveGet | undefined {
    if (moduleLoadDocActiveGet) return moduleLoadDocActiveGet;
    if (lazyDocActiveGet == null) {
        lazyDocActiveGet =
            typeof Document !== 'undefined'
                ? (captureAtLoad<DocActiveGet>(Document, 'activeElement') ?? null)
                : null;
    }
    return lazyDocActiveGet ?? undefined;
}
let lazyDocActiveGet: DocActiveGet | null | undefined = null;

function elemFirstChildGet(): FirstChildGet | undefined {
    if (moduleLoadElemFirstChildGet) return moduleLoadElemFirstChildGet;
    if (lazyElemFirstChildGet == null) {
        lazyElemFirstChildGet =
            typeof Element !== 'undefined'
                ? (captureAtLoad<FirstChildGet>(Element, 'firstElementChild') ?? null)
                : null;
    }
    return lazyElemFirstChildGet ?? undefined;
}
let lazyElemFirstChildGet: FirstChildGet | null | undefined = null;

function fragFirstChildGet(): FirstChildGet | undefined {
    if (moduleLoadFragFirstChildGet) return moduleLoadFragFirstChildGet;
    if (lazyFragFirstChildGet == null) {
        lazyFragFirstChildGet =
            typeof DocumentFragment !== 'undefined'
                ? (captureAtLoad<FirstChildGet>(DocumentFragment, 'firstElementChild') ?? null)
                : null;
    }
    return lazyFragFirstChildGet ?? undefined;
}
let lazyFragFirstChildGet: FirstChildGet | null | undefined = null;

function docFirstChildGet(): FirstChildGet | undefined {
    if (moduleLoadDocFirstChildGet) return moduleLoadDocFirstChildGet;
    if (lazyDocFirstChildGet == null) {
        lazyDocFirstChildGet =
            typeof Document !== 'undefined'
                ? (captureAtLoad<FirstChildGet>(Document, 'firstElementChild') ?? null)
                : null;
    }
    return lazyDocFirstChildGet ?? undefined;
}
let lazyDocFirstChildGet: FirstChildGet | null | undefined = null;

/**
 * Intrinsic firstElementChild read with prototype-dispatch (R23-02). The
 * ParentNode-mixin copies brand-check their host interface in real engines,
 * so the Element copy is tried first (most nodes are elements) and a brand
 * mismatch falls through to the fragment/document copies. Tri-state:
 * Element/null ground truth, or undefined when NO capture exists in this
 * embedding — the caller then falls back to guarded own reads (harness-only
 * path). A genuine ParentNode always matches one of the three copies, so
 * all-throwing is treated as a leaf: no children is the safe answer for
 * traversal, and in security-proof consumers the intrinsic captures never
 * lie in the first place.
 */
export function intrinsicFirstElementChild(node: ParentNode): Element | null | undefined {
    let sawCapture = false;
    for (const get of [elemFirstChildGet(), fragFirstChildGet(), docFirstChildGet()]) {
        if (typeof get !== 'function') continue;
        sawCapture = true;
        try {
            return get.call(node) ?? null;
        } catch {
            continue;
        }
    }
    return sawCapture ? null : undefined;
}

/** Intrinsic nextElementSibling read (R23-02). Same tri-state contract. Only
 * read on Elements by the walks, so the single Element-prototype copy (which
 * browsers share with CharacterData via the mixin — element receivers always
 * brand-match) suffices. */
export function intrinsicNextElementSibling(node: Element): Element | null | undefined {
    const get = moduleLoadNextSiblingGet ?? lazyNextSibling();
    if (typeof get !== 'function') return undefined;
    try {
        return get.call(node) ?? null;
    } catch {
        return null;
    }
}
function lazyNextSibling(): NextSiblingGet | undefined {
    if (lazyNextSiblingGet == null) {
        lazyNextSiblingGet =
            typeof Element !== 'undefined'
                ? (captureAtLoad<NextSiblingGet>(Element, 'nextElementSibling') ?? null)
                : null;
    }
    return lazyNextSiblingGet ?? undefined;
}
let lazyNextSiblingGet: NextSiblingGet | null | undefined = null;

/** Intrinsic Node.parentElement getter (R23-04) — ancestry proof links. */
export function intrinsicParentElementGet(): ParentElementGet | undefined {
    if (moduleLoadParentElementGet) return moduleLoadParentElementGet;
    if (lazyParentElementGet == null) {
        lazyParentElementGet =
            typeof Node !== 'undefined'
                ? (captureAtLoad<ParentElementGet>(Node, 'parentElement') ?? null)
                : null;
    }
    return lazyParentElementGet ?? undefined;
}
let lazyParentElementGet: ParentElementGet | null | undefined = null;

/** Intrinsic ShadowRoot.host getter (R23-04) — the shadow ancestry hop. */
export function intrinsicShadowHostGet(): ShadowHostGet | undefined {
    if (moduleLoadShadowHostGet) return moduleLoadShadowHostGet;
    if (lazyShadowHostGet == null) {
        lazyShadowHostGet =
            typeof ShadowRoot !== 'undefined'
                ? (captureAtLoad<ShadowHostGet>(ShadowRoot, 'host') ?? null)
                : null;
    }
    return lazyShadowHostGet ?? undefined;
}
let lazyShadowHostGet: ShadowHostGet | null | undefined = null;

/** Intrinsic Node.getRootNode method (R23-04). */
export function intrinsicGetRootNode(): GetRootNodeFn | undefined {
    if (moduleLoadGetRootNode) return moduleLoadGetRootNode;
    if (lazyGetRootNode == null) {
        lazyGetRootNode =
            typeof Node !== 'undefined'
                ? (captureMethodAtLoad<GetRootNodeFn>(Node, 'getRootNode') ?? null)
                : null;
    }
    return lazyGetRootNode ?? undefined;
}
let lazyGetRootNode: GetRootNodeFn | null | undefined = null;

/** Intrinsic Node.childNodes getter (R24-02) — bounded text extraction. */
export function intrinsicChildNodesGet(): ChildNodesGet | undefined {
    if (moduleLoadChildNodesGet) return moduleLoadChildNodesGet;
    if (lazyChildNodesGet == null) {
        lazyChildNodesGet =
            typeof Node !== 'undefined' ? (captureAtLoad<ChildNodesGet>(Node, 'childNodes') ?? null) : null;
    }
    return lazyChildNodesGet ?? undefined;
}
let lazyChildNodesGet: ChildNodesGet | null | undefined = null;

/** Intrinsic Element.getAttribute (R24-05) — eligibility classification. */
export function intrinsicGetAttribute(): GetAttributeFn | undefined {
    if (moduleLoadGetAttribute) return moduleLoadGetAttribute;
    if (lazyGetAttribute == null) {
        lazyGetAttribute =
            typeof Element !== 'undefined'
                ? (captureMethodAtLoad<GetAttributeFn>(Element, 'getAttribute') ?? null)
                : null;
    }
    return lazyGetAttribute ?? undefined;
}
let lazyGetAttribute: GetAttributeFn | null | undefined = null;

/** Intrinsic Element.hasAttribute (R24-05) — eligibility classification. */
export function intrinsicHasAttribute(): HasAttributeFn | undefined {
    if (moduleLoadHasAttribute) return moduleLoadHasAttribute;
    if (lazyHasAttribute == null) {
        lazyHasAttribute =
            typeof Element !== 'undefined'
                ? (captureMethodAtLoad<HasAttributeFn>(Element, 'hasAttribute') ?? null)
                : null;
    }
    return lazyHasAttribute ?? undefined;
}
let lazyHasAttribute: HasAttributeFn | null | undefined = null;

/**
 * Tri-state intrinsic attribute read for security-relevant classification:
 * the string value, null for genuine absence, or undefined when unverifiable
 * (no capture in this embedding AND the own read threw) — callers pick their
 * fail direction. Non-string hostile returns are normalized to null.
 */
export function intrinsicAttr(el: Element, name: string): string | null | undefined {
    const getAttr = intrinsicGetAttribute();
    try {
        const value = typeof getAttr === 'function' ? getAttr.call(el, name) : el.getAttribute(name);
        return typeof value === 'string' ? value : null;
    } catch {
        return undefined;
    }
}

/** Tri-state intrinsic hasAttribute — same contract as intrinsicAttr. */
export function intrinsicHasAttr(el: Element, name: string): boolean | undefined {
    const hasAttr = intrinsicHasAttribute();
    try {
        return typeof hasAttr === 'function'
            ? hasAttr.call(el, name) === true
            : el.hasAttribute(name) === true;
    } catch {
        return undefined;
    }
}
// ---------------------------------------------------------------------------
// R25-01/R25-03: window-intrinsic resolvers.
// ---------------------------------------------------------------------------

let lazyDprCapture: WindowCapture<DprGet> | null | undefined = null;
function dprCapture(): WindowCapture<DprGet> | undefined {
    if (moduleLoadDprCapture) return moduleLoadDprCapture;
    if (lazyDprCapture == null) {
        lazyDprCapture = captureWindowAccessor<DprGet>('devicePixelRatio') ?? null;
    }
    return lazyDprCapture ?? undefined;
}

/**
 * Intrinsic devicePixelRatio read for trusted-click coordinate scaling
 * (R25-01). Returns a finite positive number only when the genuine platform
 * getter produces one — own overrides, throwing replacements, and missing
 * intrinsics all yield null, and callers MUST fail closed (untrusted JS
 * activation) rather than substitute an arbitrary scale: the proved CSS
 * point and the physically delivered MotionEvent point diverge under any
 * attacker-influenced scale, re-opening the cross-principal delivery bypass.
 */
export function intrinsicDevicePixelRatio(): number | null {
    const capture = dprCapture();
    // R26-02: only a prototype-sourced capture is tamper-immune against
    // pre-bundle poisoning — own-sourced captures (Chromium-layout engines)
    // are unverifiable for the trusted gate and fail closed. The trusted
    // native-delivery feature targets the GeckoView deployment, whose
    // spec-compliant prototype layout always satisfies this.
    if (!capture || !capture.prototypeSourced) return null;
    const get = capture.fn;
    try {
        const v = get.call(window);
        if (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 10) return v;
        return null;
    } catch {
        return null;
    }
}

let lazyInnerWidthCapture: WindowCapture<InnerWidthGet> | null | undefined = null;
function innerWidthCapture(): WindowCapture<InnerWidthGet> | undefined {
    if (moduleLoadInnerWidthCapture) return moduleLoadInnerWidthCapture;
    if (lazyInnerWidthCapture == null) {
        lazyInnerWidthCapture = captureWindowAccessor<InnerWidthGet>('innerWidth') ?? null;
    }
    return lazyInnerWidthCapture ?? undefined;
}

let lazyInnerHeightCapture: WindowCapture<InnerHeightGet> | null | undefined = null;
function innerHeightCapture(): WindowCapture<InnerHeightGet> | undefined {
    if (moduleLoadInnerHeightCapture) return moduleLoadInnerHeightCapture;
    if (lazyInnerHeightCapture == null) {
        lazyInnerHeightCapture = captureWindowAccessor<InnerHeightGet>('innerHeight') ?? null;
    }
    return lazyInnerHeightCapture ?? undefined;
}

/**
 * Intrinsic viewport dimensions in CSS pixels (R25-01) — null when
 * unverifiable. Used to validate physical delivery coordinates against the
 * genuine viewport before spending the trusted click.
 */
export function intrinsicViewportSize(): { width: number; height: number } | null {
    const wCapture = innerWidthCapture();
    const hCapture = innerHeightCapture();
    // Same provenance requirement as the DPR scale (R26-02) — viewport
    // dimensions validate trusted-delivery coordinates, so own-sourced
    // captures are unverifiable.
    if (!wCapture || !hCapture || !wCapture.prototypeSourced || !hCapture.prototypeSourced) return null;
    try {
        const width = wCapture.fn.call(window);
        const height = hCapture.fn.call(window);
        if (
            typeof width === 'number' &&
            Number.isFinite(width) &&
            width >= 0 &&
            typeof height === 'number' &&
            Number.isFinite(height) &&
            height >= 0
        ) {
            return { width, height };
        }
        return null;
    } catch {
        return null;
    }
}

let lazyGcsCapture: WindowCapture<GetComputedStyleFn> | null | undefined = null;
function gcsCapture(): WindowCapture<GetComputedStyleFn> | undefined {
    if (moduleLoadGcsCapture) return moduleLoadGcsCapture;
    if (lazyGcsCapture == null) {
        lazyGcsCapture = captureWindowMethod<GetComputedStyleFn>('getComputedStyle') ?? null;
    }
    return lazyGcsCapture ?? undefined;
}

/**
 * Intrinsic getComputedStyle invocation for eligibility visibility
 * classification (R25-03). Returns the genuine declaration, or null when
 * the intrinsic function is missing or itself throws — callers decide the
 * fail direction (eligibility fails closed). A replaced global
 * getComputedStyle never participates.
 */
export function intrinsicComputedStyle(el: Element): CSSStyleDeclaration | null {
    // Availability tradeoff documented for R26-02: unlike the trusted-click
    // gate, eligibility accepts own-sourced captures — failing closed here
    // would disable navigation entirely in Chromium-layout embeddings, and
    // pre-bundle poisoning of getComputedStyle only re-admits decoys the
    // shared-realm attacker's own page contained anyway (a self-affecting
    // availability edge, not a cross-principal escalation).
    const capture = gcsCapture();
    if (!capture) return null;
    try {
        const style = capture.fn.call(window, el);
        if (style === null || typeof style !== 'object') return null;
        return style;
    } catch {
        return null;
    }
}

let lazyCreateElement: CreateElementFn | null | undefined = null;
/**
 * Intrinsic Document.createElement (R25-02) — probe elements for pseudo
 * support detection must be genuine platform elements; a page-controlled
 * createElement returning a fake receiver poisons the support cache.
 */
export function intrinsicCreateElement(doc: Document, tag: string): Element | null {
    const fn = moduleLoadCreateElement ?? lazyCreateElementResolve();
    if (typeof fn !== 'function') return null;
    try {
        const el = fn.call(doc, tag);
        if (el === null || typeof el !== 'object') return null;
        return el;
    } catch {
        return null;
    }
}
function lazyCreateElementResolve(): CreateElementFn | undefined {
    if (lazyCreateElement == null) {
        lazyCreateElement =
            typeof Document !== 'undefined'
                ? (captureMethodAtLoad<CreateElementFn>(Document, 'createElement') ?? null)
                : null;
    }
    return lazyCreateElement ?? undefined;
}

let lazyGetPropertyValue: GetPropertyValueFn | null | undefined = null;
/**
 * Intrinsic CSSStyleDeclaration.prototype.getPropertyValue (R26-01). The
 * declaration object returned by the genuine getComputedStyle is platform-
 * real, but direct property reads (style.visibility) resolve through its
 * ordinary prototype accessors — which shared-realm tampering can redefine
 * AFTER bundle load. getPropertyValue is a capture-proof channel: the
 * captured method reads the genuine declaration state regardless of what
 * happens to the prototype's property accessors. Tri-state string|null.
 */
export function intrinsicStyleProperty(style: CSSStyleDeclaration, property: string): string | null {
    const fn = moduleLoadGetPropertyValue ?? lazyGetPropertyValueResolve();
    if (typeof fn !== 'function') {
        // No capture — fall back to the direct read only where nothing better
        // exists (non-DOM embeddings); security-gate callers treat empty
        // strings per their own fail direction regardless.
        try {
            const v = (style as unknown as Record<string, unknown>)[property];
            return typeof v === 'string' ? v : null;
        } catch {
            return null;
        }
    }
    try {
        const v = fn.call(style, property);
        return typeof v === 'string' ? v : '';
    } catch {
        return null;
    }
}
function lazyGetPropertyValueResolve(): GetPropertyValueFn | undefined {
    if (lazyGetPropertyValue == null) {
        lazyGetPropertyValue =
            typeof CSSStyleDeclaration !== 'undefined'
                ? (captureMethodAtLoad<GetPropertyValueFn>(CSSStyleDeclaration, 'getPropertyValue') ?? null)
                : null;
    }
    return lazyGetPropertyValue ?? undefined;
}

let lazyPerformanceNow: PerformanceNowFn | null | undefined = null;
/**
 * Intrinsic Performance.now (R27-02) — TTL bookkeeping for security-relevant
 * caches must not consult a page-redefinable clock. Returns a finite
 * monotonic timestamp, or null when the intrinsic method is missing or its
 * reading is non-finite — callers treat null as expired-but-bounded.
 */
export function intrinsicNow(): number | null {
    const fn = moduleLoadPerformanceNow ?? lazyPerformanceNowResolve();
    if (typeof fn !== 'function') {
        // R28-05: no capture — return null rather than reading the direct
        // clock. A page-installed own performance.now would otherwise
        // recreate exactly the clock-control problem this function exists to
        // close; security TTL callers keep cached verdicts in place on null,
        // which is strictly safer than trusting a replaceable clock. Non-DOM
        // embeddings that genuinely lack performance capture must shim the
        // Performance constructor, not rely on a fallible fallback.
        return null;
    }
    try {
        const v = fn.call(performance);
        if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v;
    } catch {
        // fall through to null
    }
    return null;
}
function lazyPerformanceNowResolve(): PerformanceNowFn | undefined {
    if (lazyPerformanceNow == null) {
        let captured: PerformanceNowFn | undefined;
        try {
            if (typeof performance !== 'undefined') {
                const ctor = (performance as { constructor?: unknown }).constructor;
                if (typeof ctor === 'function') {
                    captured = captureMethodAtLoad<PerformanceNowFn>(ctor as { prototype: object }, 'now');
                }
            }
        } catch {
            captured = undefined;
        }
        if (!captured && typeof window !== 'undefined' && typeof Performance !== 'undefined') {
            captured = captureMethodAtLoad<PerformanceNowFn>(Performance, 'now');
        }
        lazyPerformanceNow = captured ?? null;
    }
    return lazyPerformanceNow ?? undefined;
}
