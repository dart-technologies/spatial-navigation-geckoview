/**
 * Configuration management for GeckoView Spatial Navigation.
 *
 * Reads from `window.spatialNavConfig` (or the legacy `window.flutterSpatialNavConfig`),
 * validates user input against a schema, and merges with defaults.
 *
 * Public surface:
 *   - {@link getConfig} — get the merged effective config
 *   - {@link updateConfig} — patch config at runtime
 *   - {@link validateUserConfig} — sanitize an arbitrary input record
 *   - {@link CONFIG_PRESETS} / {@link applyPreset} — TV / phone / tablet / kiosk profiles
 *   - {@link SCORING_CONSTANTS} — score weights used by the scoring algorithm
 */

import { createLogger, infoLog } from '../utils/logger';

const log = createLogger('Config');

// =============================================================================
// Types
// =============================================================================

export type ScoringMode = 'geometric' | 'grid';
export type DistanceFunction = 'euclidean' | 'manhattan' | 'projected';
export type RefocusStrategy = 'closest' | 'first';
export type BoundaryBehavior = 'wrap' | 'stop' | 'exit';
export type FocusMethod = 'element' | 'contentWindow';
export type DirectionName = 'up' | 'down' | 'left' | 'right';
export type DirectionAxis = 'x' | 'y';
export type OverlayTheme = 'default' | 'high-contrast';
export type PresetName = 'tv' | 'phone' | 'tablet' | 'kiosk';

export interface Direction {
    axis: DirectionAxis;
    sign: 1 | -1;
    name: DirectionName;
}

export type DirectionMap = Record<DirectionName, Direction>;

export interface IframeSupportConfig {
    enabled: boolean;
    selector: string;
    focusMethod: FocusMethod;
}

export interface FocusGroupsConfig {
    enabled: boolean;
    defaultRules: Record<string, unknown>;
    boundaryBehavior: BoundaryBehavior;
}

/**
 * Controls when the focus ring (and the rest of the shadow subtree —
 * preview chevrons, label, debug HUD) is visible.
 *
 * - `always`: opt-in. The overlay is visible whenever the extension
 *   renders it. Suitable for kiosks / leanback / fixed hardware-nav
 *   devices (dpad surfaces) that never receive touch input.
 * - `hardware-nav-only`: the extension stamps `data-modality` /
 *   `data-ring` attributes on the shadow host (`#spatnav-focus-host`);
 *   the overlay is hidden unless modality is `hardware-nav` AND ring is
 *   `visible`.
 *   This is the right default for any host that wants touch-aware
 *   focus rings (browser-style apps).
 */
export type OverlayVisibilityMode = 'always' | 'hardware-nav-only';

/**
 * Behaviour when a directional press reaches a boundary (no in-DOM
 * focusable target in that direction).
 *
 * - `exit`: legacy default. Dispatch `spatialNavigationExit` on
 *   `document` and post `focusExit` to the native host. The host
 *   decides what to do (e.g. forward focus to a Flutter widget).
 * - `scroll`: scroll the page by half a viewport in the direction
 *   (only vertical — horizontal page scroll is rare and would feel
 *   wrong). Then suppress the exit notification. After the scroll
 *   settles, the user's next press has new focusables to land on.
 * - `none`: silent. No exit dispatch, no scroll. Suitable for hosts
 *   that handle boundary recovery themselves.
 */
export type BoundaryScrollBehavior = 'exit' | 'scroll' | 'none';

export interface SpatialNavConfig {
    // Visual styling
    color: string;
    outlineWidth: number;
    outlineOffset: number;
    overlayZIndex: number;
    arrowScale: number;
    disabledColor: string;
    overlayTheme: OverlayTheme;
    safeAreaMargin: number;
    overlayScrimOpacity: number;
    overlayGlowOpacity: number;
    overlayGlowBlur: number;
    /**
     * Opacity of the inset 1px highlight rendered inside the focus
     * outline (`--sn-inner-glow-alpha`). Set to `0` to drop the inset
     * highlight entirely — useful for hosts that want a pure outline
     * without decorative chrome.
     *
     * Range `[0, 1]`, default `0.16`.
     */
    overlayInnerGlowOpacity: number;
    /**
     * Controls when the focus ring + previews are rendered. See
     * [OverlayVisibilityMode]. Default `hardware-nav-only` since 3.3.0
     * (fail-safe polarity — the ring can never paint from touch unless a
     * host opts in); dpad/leanback hosts set `always` explicitly.
     */
    visibilityMode: OverlayVisibilityMode;
    /**
     * Enable the legacy `.pulse` keyframe animation on the focus ring
     * (a small expanding box-shadow ripple in the configured focus color).
     * Default `false` because the extra motion is decorative and can be
     * distracting on TV/UI surfaces. Enable only if your host wants the pulse.
     */
    enableFocusPulse: boolean;
    /**
     * Prefer the direct session-level native transport
     * (content-script `sendNativeMessage` / `connectNative`, which reach the
     * host's SESSION-level message delegate with positive `sender.session`
     * attribution) over the extension background relay for outbound messages.
     *
     * SECURITY: this is the transport that makes per-session input routing
     * possible — relayed messages arrive at the extension-level delegate
     * with no session attribution, so a multi-view host cannot tell which
     * view they belong to and must drop them. Hosts that register a
     * session-level delegate should set this via the trusted native runtime
     * config patch (the `configUpdate` channel); it must NOT be enabled for
     * hosts that only register the extension-level delegate — direct sends
     * can then stay pending indefinitely with no rejection.
     *
     * Default `false` (relay-first) because the documented integration
     * registers the extension-level delegate only.
     */
    preferDirectNativeTransport: boolean;
    /**
     * Behaviour when a directional press reaches a boundary. See
     * [BoundaryScrollBehavior]. Defaults to `'scroll'` as of v3.1.0 so a
     * directional press at the viewport edge of a long page scrolls into
     * view instead of dropping the keystroke; set `'exit'` to keep the
     * legacy 3.0.x focus-exit-on-boundary behaviour.
     */
    boundaryScrollBehavior: BoundaryScrollBehavior;
    /**
     * Long-press detection threshold for activation keys, in milliseconds.
     * `0` (default) disables the gesture surface entirely and preserves
     * keydown activation exactly as v3.2.x. Any positive value enables
     * keyup-migration mode: activation moves from keydown to keyup so a hold
     * can be measured, values in (0, 200) clamp up to 200, and the ceiling
     * is 3000. See PRD 0001 R2 for the activation-timing decision record.
     */
    longPressThresholdMs: number;
    /**
     * Selector for the element where focus rests when nothing else is valid
     * (v3.3.0 R4 — e.g. the playback surface root). Empty string (default)
     * disables. Validation rules per the hostile-config discipline: 128-char
     * cap, extension-chrome selectors rejected, complexity-capped, and an
     * eligibility check at use time — a resting element that is itself
     * ineligible degrades to ordinary recovery rather than stranding focus.
     */
    focusRestingElement: string;

    // Dynamic content observation
    observeMutations: boolean;
    observeScroll: boolean;
    mutationDebounce: number;
    scrollThreshold: number;

    // Intersection observer
    observeIntersection: boolean;
    intersectionRootMargin: string;
    intersectionThreshold: number;

    // Recovery / refocus
    autoRefocus: boolean;
    refocusStrategy: RefocusStrategy;

    // iframe handling
    iframeSupport: IframeSupportConfig;
    focusGroups: FocusGroupsConfig;

    // Shadow DOM
    traverseShadowDom: boolean;

    // Virtual scroll
    observeVirtualContainers: boolean;
    virtualContainerSelectors: string[];
    virtualScrollDebounce: number;

    // Accessibility
    enableAria: boolean;
    announceNavigation: boolean;
    announceBoundaries: boolean;
    verboseDescriptions: boolean;

    // Focus trap detection
    focusTrapDetection: boolean;

    // Framework-aware refresh
    frameworkAwareRefresh: boolean;

    // Candidate pre-computation
    precomputeCandidates: boolean;
    precomputeCacheTimeout: number;

    // Scoring
    scoringMode: ScoringMode;
    distanceFunction: DistanceFunction;
    overlapThreshold: number;
    gridAlignmentTolerance: number;
    wrapNavigation: boolean;
    useCSSProperties: boolean;

    // Element filtering
    minElementSize: number;
}

export type PartialSpatialNavConfig = Omit<Partial<SpatialNavConfig>, 'iframeSupport' | 'focusGroups'> & {
    iframeSupport?: Partial<IframeSupportConfig>;
    focusGroups?: Partial<FocusGroupsConfig>;
};

// =============================================================================
// Scoring constants
// =============================================================================

/**
 * Score-weight constants used by the scoring algorithm.
 *
 * The implicit hierarchy is intentional:
 *
 *   SAME_GROUP_BONUS (2000)
 *     > GROUP_ENTER_LAST_BONUS (1000)
 *     > GRID_BONUS (500)
 *     > SAME_SCROLL_BONUS (150)
 *     > OFFSCREEN_PENALTY (120)
 *     > DIFFERENT_SCROLL_PENALTY (75)
 *
 * "Stay in the same focus group" outranks every other consideration so users
 * don't spuriously jump out of a logical region (sidebar, modal, list). Inside
 * the same group, grid alignment beats scroll-container co-location, and the
 * smaller scroll-related nudges only act as tiebreakers between otherwise
 * equivalent candidates.
 *
 * If you tune these, the test suite in `__tests__/scoring.test.ts` exercises
 * the boundaries — keep that suite green.
 */
export const SCORING_CONSTANTS = {
    /** Tiny epsilon for float comparisons (px). */
    EPSILON: 1,

    /** Allowed overlap when checking strict-edge containment (px, before adding overlapThreshold). */
    EDGE_EPS_BASE: 4,

    /**
     * When `allowOverlap` is true, candidates may overlap the current element by this many
     * pixels in the navigation axis (before adding overlapThreshold).
     */
    FORWARD_OVERLAP_TOLERANCE_PX: 12,

    /** Off-axis spread allowed inside the navigation cone, base value (px). */
    CONE_TOLERANCE_BASE_PX: 4,

    /** Off-axis spread is also bounded by `primary * CONE_TOLERANCE_RATIO`. */
    CONE_TOLERANCE_RATIO: 3,

    /** Alignment baseline — perfect alignment scores this. */
    ALIGNMENT_BASE: 10,

    /** Alignment decay rate (px). Larger = more forgiving. */
    ALIGNMENT_DECAY_PX: 50,

    /** Projected-distance secondary axis weight (lower = strongly prefer aligned candidates). */
    PROJECTED_SECONDARY_WEIGHT: 0.5,

    /** Score weight applied to primary-axis distance — dominant factor in the linear score. */
    PRIMARY_WEIGHT: 1000,

    /** Bonus (subtracted from score) when a grid-aligned candidate is found in grid mode. */
    GRID_BONUS: 500,

    /** Bonus (subtracted) when candidate is in the same focus group as the current element. */
    SAME_GROUP_BONUS: 2000,

    /** Bonus (subtracted) when entering a group via its remembered last-focused element. */
    GROUP_ENTER_LAST_BONUS: 1000,

    /** Bonus (subtracted) when candidate shares the current element's scroll container. */
    SAME_SCROLL_BONUS: 150,

    /** Penalty (added) when candidate is in a different scroll container. */
    DIFFERENT_SCROLL_PENALTY: 75,

    /** Penalty (added) when candidate is off-screen. */
    OFFSCREEN_PENALTY: 120,
} as const;

// =============================================================================
// Defaults + accessors
// =============================================================================

declare global {
    interface Window {
        spatialNavConfig?: PartialSpatialNavConfig | undefined;
        flutterSpatialNavConfig?: PartialSpatialNavConfig | undefined;
    }
}

const globalScope: typeof globalThis & {
    spatialNavConfig?: PartialSpatialNavConfig | undefined;
    flutterSpatialNavConfig?: PartialSpatialNavConfig | undefined;
} = typeof window !== 'undefined' ? window : globalThis;

type ConfigScope = typeof globalScope;

/**
 * Trusted native runtime patch layer. Module memory is required because Gecko
 * page config slots are page-controlled through `wrappedJSObject`; folding this
 * into `getConfig()` preserves host patches across same-module reinitialization.
 */
let nativeRuntimeConfigPatch: PartialSpatialNavConfig = {};

/**
 * Resolve where page-provided configuration is visible. Gecko Xray hides page
 * expandos from the content-script global; `wrappedJSObject` is the page object.
 * Outside Xray the plain global already is that object.
 */
function pageConfigScope(): ConfigScope {
    const xray = globalScope as ConfigScope & { wrappedJSObject?: ConfigScope };
    return xray.wrappedJSObject ?? globalScope;
}

function writeConfigSlots(merged: PartialSpatialNavConfig): void {
    const scope = pageConfigScope();
    scope.spatialNavConfig = merged;
    scope.flutterSpatialNavConfig = merged;
    if (scope !== globalScope) {
        globalScope.spatialNavConfig = merged;
        globalScope.flutterSpatialNavConfig = merged;
    }
}

/**
 * Default focus indicator color.
 *
 * `#1565C0` — blue 800 — gives ~5.4:1 contrast against white and ~3.2:1
 * against black, both clearing the WCAG 2.1 non-text contrast minimum (3:1).
 * The previous default of `#FFC107` (amber) only achieved ~1.6:1 on white.
 */
export const DEFAULT_FOCUS_COLOR = '#1565C0';

/**
 * Clamp a validated-finite numeric config value into an allowed range,
 * falling back to the default when the user didn't supply one.
 *
 * Used to bound visual-layer values so a malicious page setting e.g.
 * `overlayZIndex: -1` (hides overlay behind page content) or
 * `arrowScale: 1e6` (paint-thread DoS via gigantic borders) cannot
 * produce pathological output.
 */
function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    return Math.min(Math.max(value, min), max);
}

/**
 * Get the current spatial navigation configuration.
 * Merges user-provided config with defaults.
 */
export function getConfig(): SpatialNavConfig {
    const scope = pageConfigScope();
    const rawUserConfig = scope.spatialNavConfig || scope.flutterSpatialNavConfig || {};
    const userConfig = mergeValidatedConfig(
        validateUserConfig(rawUserConfig as Record<string, unknown>),
        nativeRuntimeConfigPatch
    );

    return {
        // Visual styling — numeric values are clamped so malicious config
        // can't produce invisible overlays (negative z-index), paint-thread
        // DoS (huge blur/arrow scale), or off-screen overlays (huge margin).
        color: userConfig.color || DEFAULT_FOCUS_COLOR,
        outlineWidth: clampNumber(userConfig.outlineWidth, 1, 20, 3),
        outlineOffset: clampNumber(userConfig.outlineOffset, 0, 50, 3),
        overlayZIndex: clampNumber(userConfig.overlayZIndex, 1, 2147483644, 2147483644),
        arrowScale: clampNumber(userConfig.arrowScale, 0.1, 4, 1.0),
        disabledColor: userConfig.disabledColor || '128, 128, 128',
        overlayTheme: userConfig.overlayTheme === 'high-contrast' ? 'high-contrast' : 'default',
        safeAreaMargin: clampNumber(userConfig.safeAreaMargin, 0, 200, 12),
        overlayScrimOpacity: clampNumber(userConfig.overlayScrimOpacity, 0, 1, 0.06),
        overlayGlowOpacity: clampNumber(userConfig.overlayGlowOpacity, 0, 1, 0.35),
        overlayGlowBlur: clampNumber(userConfig.overlayGlowBlur, 0, 64, 14),
        overlayInnerGlowOpacity: clampNumber(userConfig.overlayInnerGlowOpacity, 0, 1, 0.16),
        // Fail-safe polarity (v3.3.0): default to 'hardware-nav-only' so the
        // ring/chevron overlay never paints from touch interaction unless a
        // host explicitly opts into 'always' (leanback/dpad surfaces). The
        // old 'always' default meant hybrid/touch hosts depended entirely on
        // a wrapper-injected CSS gate delivered over `javascript:` URLs —
        // which page CSP (YouTube Trusted-Types) blocks, leaving the overlay
        // ungated and visible on every tap-to-focus.
        visibilityMode: userConfig.visibilityMode === 'always' ? 'always' : 'hardware-nav-only',
        enableFocusPulse: userConfig.enableFocusPulse === true,
        // Transport-attribution flag. A malicious page flipping it either way
        // cannot weaken input security: enabling only adds attribution, and
        // disabling degrades the page's own input to refused-unattributed at
        // a strict host. The trusted native patch merges over page config,
        // so a host-set value wins regardless.
        preferDirectNativeTransport: userConfig.preferDirectNativeTransport === true,
        // Default to `'scroll'` so a directional press at a viewport
        // boundary on a long page scrolls into view instead of silently
        // dropping the keystroke. Hosts that want the legacy
        // exit-to-native behaviour can set `'exit'`.
        boundaryScrollBehavior:
            userConfig.boundaryScrollBehavior === 'exit'
                ? 'exit'
                : userConfig.boundaryScrollBehavior === 'none'
                  ? 'none'
                  : 'scroll',

        // Dynamic content observation
        observeMutations: userConfig.observeMutations !== false,
        observeScroll: userConfig.observeScroll !== false,
        mutationDebounce: userConfig.mutationDebounce ?? 100,
        longPressThresholdMs: userConfig.longPressThresholdMs ?? 0,
        focusRestingElement: userConfig.focusRestingElement ?? '',
        scrollThreshold: userConfig.scrollThreshold ?? 8,

        // Intersection observer (lazy-load support)
        observeIntersection: userConfig.observeIntersection === true,
        intersectionRootMargin: userConfig.intersectionRootMargin || '200px',
        intersectionThreshold:
            typeof userConfig.intersectionThreshold === 'number'
                ? Math.min(Math.max(userConfig.intersectionThreshold, 0), 1)
                : 0,

        // Recovery / refocus
        autoRefocus: userConfig.autoRefocus !== false,
        refocusStrategy: userConfig.refocusStrategy || 'closest',

        // iframe handling
        iframeSupport: {
            enabled: userConfig.iframeSupport?.enabled === true,
            selector: userConfig.iframeSupport?.selector || 'iframe',
            focusMethod: userConfig.iframeSupport?.focusMethod || 'element',
        },

        focusGroups: {
            enabled: userConfig.focusGroups?.enabled ?? true,
            defaultRules: userConfig.focusGroups?.defaultRules ?? {},
            boundaryBehavior: userConfig.focusGroups?.boundaryBehavior ?? 'exit',
        },

        // Shadow DOM traversal
        traverseShadowDom: userConfig.traverseShadowDom === true,

        // Virtual scroll / infinite list support
        observeVirtualContainers: userConfig.observeVirtualContainers !== false,
        virtualContainerSelectors: userConfig.virtualContainerSelectors || [
            '[data-virtualized]',
            '.ReactVirtualized__Grid',
            '.ReactVirtualized__List',
            '[data-testid="virtuoso-item-list"]',
            '.infinite-scroll-component',
            '[data-infinite-scroll]',
            'ytd-rich-grid-renderer',
            '[data-testid="primaryColumn"]',
        ],
        virtualScrollDebounce: userConfig.virtualScrollDebounce ?? 150,

        // Accessibility / ARIA announcements
        enableAria: userConfig.enableAria === true,
        announceNavigation: userConfig.announceNavigation === true,
        announceBoundaries: userConfig.announceBoundaries === true,
        verboseDescriptions: userConfig.verboseDescriptions === true,

        // Focus trap detection
        focusTrapDetection: userConfig.focusTrapDetection === true,

        // Framework-aware refresh
        frameworkAwareRefresh: userConfig.frameworkAwareRefresh !== false,

        // Candidate pre-computation
        precomputeCandidates: userConfig.precomputeCandidates !== false,
        precomputeCacheTimeout: userConfig.precomputeCacheTimeout ?? 500,

        // Scoring algorithm mode
        scoringMode: userConfig.scoringMode || 'geometric',
        distanceFunction: userConfig.distanceFunction || 'euclidean',

        // Overlap threshold
        overlapThreshold: typeof userConfig.overlapThreshold === 'number' ? userConfig.overlapThreshold : 0,

        // Grid mode settings
        gridAlignmentTolerance:
            typeof userConfig.gridAlignmentTolerance === 'number' ? userConfig.gridAlignmentTolerance : 20,

        // Wrap navigation
        wrapNavigation: userConfig.wrapNavigation === true,

        // CSS custom property integration
        useCSSProperties: userConfig.useCSSProperties !== false,

        // Element filtering
        minElementSize: typeof userConfig.minElementSize === 'number' ? userConfig.minElementSize : 1,
    };
}

/**
 * Validate and merge a config patch into the global config slot.
 *
 * This is primarily a pre-initialization/library-configuration primitive.
 * Already-initialized extension instances treat their validated state config
 * as authoritative; runtime host-driven changes should use the native
 * `configUpdate` channel, which additionally refreshes state, overlay styles,
 * and focusable scan membership.
 *
 * Invalid keys are dropped (with a warning) rather than silently corrupting state.
 */
export function updateConfig(newConfig: PartialSpatialNavConfig): PartialSpatialNavConfig {
    const validated = validateUserConfig(newConfig as Record<string, unknown>);
    const existing = pageConfigScope().spatialNavConfig || pageConfigScope().flutterSpatialNavConfig || {};
    // Nested objects merge one level deep. This matters for runtime native
    // patches such as { focusGroups: { enabled: true } }: replacing the whole
    // focusGroups object would erase sibling user/default rules.
    const merged: PartialSpatialNavConfig = mergeValidatedConfig(
        { ...existing } as PartialSpatialNavConfig,
        validated
    );
    writeConfigSlots(merged);
    return validated;
}

/**
 * Merge an already-validated partial config into a complete runtime config.
 *
 * Nested config objects are merged one level deep. A runtime/native patch such
 * as `{ focusGroups: { enabled: true } }` must not discard the sibling
 * `defaultRules`/`boundaryBehavior` defaults — `validateUserConfig`
 * intentionally emits only the fields present in the patch.
 */
export function mergeValidatedConfig<T extends PartialSpatialNavConfig>(
    target: T,
    patch: PartialSpatialNavConfig
): T {
    for (const key of Object.keys(patch)) {
        const value = (patch as Record<string, unknown>)[key];
        if ((key === 'iframeSupport' || key === 'focusGroups') && value && typeof value === 'object') {
            (target as unknown as Record<string, unknown>)[key] = {
                ...(target as unknown as Record<string, Record<string, unknown>>)[key],
                ...(value as Record<string, unknown>),
            };
        } else {
            (target as unknown as Record<string, unknown>)[key] = value;
        }
    }
    return target;
}

/**
 * Validate and retain a trusted native patch in extension-owned memory.
 * @internal for the content-script orchestrator and tests.
 */
export function applyNativeRuntimeConfigPatch(config: unknown): PartialSpatialNavConfig {
    const validated = validateUserConfig(config, { includeHostOnlyKeys: true });
    nativeRuntimeConfigPatch = mergeValidatedConfig({ ...nativeRuntimeConfigPatch }, validated);
    return validated;
}

/** Reset module-resident native patches between isolated test environments. */
export function resetNativeRuntimeConfigPatchForTests(): void {
    nativeRuntimeConfigPatch = {};
}

/**
 * Read a boolean host patch flag straight from extension-owned memory —
 * NEVER through the merged `getConfig()` view. The merged view reads
 * page-controlled config first, and a hostile page object (throwing getter,
 * throwing Proxy) can make that read throw; a transport probe built on the
 * merged view would then fail open to the unattributed relay even when the
 * host explicitly opted in — a page-controlled loss of session attribution
 * (PR #84 review, second-round SEC finding). The patch layer lives in
 * module memory the page cannot reach, so this read cannot be corrupted.
 *
 * @internal for the messaging composition root in main.ts and tests.
 */
export function isHostPatchFlagEnabled(key: 'preferDirectNativeTransport'): boolean {
    return nativeRuntimeConfigPatch[key] === true;
}

// =============================================================================
// Validation
// =============================================================================

const STRING_KEYS = new Set(['color', 'disabledColor', 'intersectionRootMargin', 'focusRestingElement']);
const STRING_MAX_LENGTH = 512;
function hasConfigControlCharacters(value: string): boolean {
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
    }
    return false;
}
const NUMBER_KEYS = new Set([
    'outlineWidth',
    'outlineOffset',
    'overlayZIndex',
    'arrowScale',
    'safeAreaMargin',
    'overlayScrimOpacity',
    'overlayGlowOpacity',
    'overlayGlowBlur',
    'overlayInnerGlowOpacity',
    'mutationDebounce',
    'scrollThreshold',
    'intersectionThreshold',
    'virtualScrollDebounce',
    'precomputeCacheTimeout',
    'overlapThreshold',
    'gridAlignmentTolerance',
    'minElementSize',
    'longPressThresholdMs',
]);
const BOOLEAN_KEYS = new Set([
    'observeMutations',
    'observeScroll',
    'observeIntersection',
    'autoRefocus',
    'traverseShadowDom',
    'observeVirtualContainers',
    'enableAria',
    'announceNavigation',
    'announceBoundaries',
    'verboseDescriptions',
    'focusTrapDetection',
    'frameworkAwareRefresh',
    'precomputeCandidates',
    'wrapNavigation',
    'useCSSProperties',
    'enableFocusPulse',
    'preferDirectNativeTransport',
]);
// Null-prototype lookup so attacker keys like `toString` / `hasOwnProperty`
// don't resolve to Object.prototype methods via the prototype chain — that
// would make `ENUM_KEYS[key].has(value)` throw TypeError, propagate uncaught
// out of getConfig(), and abort initSpatialNavigation entirely.
const ENUM_KEYS: Record<string, ReadonlySet<string>> = Object.assign(
    Object.create(null) as Record<string, ReadonlySet<string>>,
    {
        overlayTheme: new Set(['default', 'high-contrast']),
        refocusStrategy: new Set(['closest', 'first']),
        scoringMode: new Set(['geometric', 'grid']),
        distanceFunction: new Set(['euclidean', 'manhattan', 'projected']),
        visibilityMode: new Set(['always', 'hardware-nav-only']),
        boundaryScrollBehavior: new Set(['exit', 'scroll', 'none']),
    }
);
const ARRAY_KEYS = new Set(['virtualContainerSelectors']);
const OBJECT_KEYS = new Set(['iframeSupport', 'focusGroups']);

/**
 * Per-array caps applied during validation.
 *
 * A page setting virtualContainerSelectors to, say, 10,000 complex
 * selectors would make every DOM mutation trigger a re-scan under each
 * selector — a CPU DoS vector. Caps chosen generously enough to cover
 * every legitimate use (the default list is 8 selectors).
 */
const ARRAY_MAX_ITEMS = 32;
const ARRAY_ITEM_MAX_LENGTH = 256;

/**
 * Per-key numeric ranges enforced at validation time.
 *
 * The clamps live here (not just in getConfig) so every entry point —
 * getConfig(), updateConfig(), and the native `configUpdate` handler —
 * gets uniform schema enforcement. Otherwise a native push of e.g.
 * `{ safeAreaMargin: 99999 }` would slip through `validateUserConfig`'s
 * type-only check and land in `state.config` unclamped.
 */
const NUMBER_RANGES: Record<string, { min: number; max: number }> = Object.assign(
    Object.create(null) as Record<string, { min: number; max: number }>,
    {
        // Visual styling
        outlineWidth: { min: 1, max: 20 },
        outlineOffset: { min: 0, max: 50 },
        overlayZIndex: { min: 1, max: 2147483644 },
        arrowScale: { min: 0.1, max: 4 },
        safeAreaMargin: { min: 0, max: 200 },
        overlayScrimOpacity: { min: 0, max: 1 },
        overlayGlowOpacity: { min: 0, max: 1 },
        overlayGlowBlur: { min: 0, max: 64 },
        overlayInnerGlowOpacity: { min: 0, max: 1 },
        // Observers and timers (DoS guard — caps at 5s except cache timeout at 1min)
        mutationDebounce: { min: 0, max: 5_000 },
        // 0 is meaningful (disabled) and must survive validation; the
        // enabled-range floor of 200 is applied in the merge step below.
        longPressThresholdMs: { min: 0, max: 3_000 },
        scrollThreshold: { min: 0, max: 1_000 },
        virtualScrollDebounce: { min: 0, max: 5_000 },
        precomputeCacheTimeout: { min: 0, max: 60_000 },
        intersectionThreshold: { min: 0, max: 1 },
        // Scoring thresholds (geometric — capped at 4096px which is well above
        // any plausible viewport edge)
        overlapThreshold: { min: 0, max: 4_096 },
        gridAlignmentTolerance: { min: 0, max: 4_096 },
        minElementSize: { min: 0, max: 4_096 },
    }
);

/**
 * Copy a bounded JSON-like value for freeform nested config maps. Class
 * instances, functions, cycles, and deep/oversized structures are rejected;
 * object copies use null prototypes so page-controlled `__proto__` keys cannot
 * mutate the copy's prototype.
 */
const CONFIG_UNSUPPORTED = Symbol('unsupported-config-value');
const MAX_CONFIG_DEPTH = 3;
const MAX_CONFIG_KEYS = 32;
const MAX_CONFIG_ARRAY_ITEMS = 32;
const MAX_CONFIG_STRING_LENGTH = 256;

function boundedConfigValue(value: unknown, depth: number, seen: Set<unknown>): unknown {
    if (value === null || typeof value === 'boolean') return value;
    if (typeof value === 'number') return Number.isFinite(value) ? value : CONFIG_UNSUPPORTED;
    if (typeof value === 'string') {
        return value.length <= MAX_CONFIG_STRING_LENGTH && !hasConfigControlCharacters(value)
            ? value
            : CONFIG_UNSUPPORTED;
    }
    if (depth >= MAX_CONFIG_DEPTH || seen.has(value)) return CONFIG_UNSUPPORTED;

    if (Array.isArray(value)) {
        if (value.length > MAX_CONFIG_ARRAY_ITEMS) return CONFIG_UNSUPPORTED;
        seen.add(value);
        const copy: unknown[] = [];
        for (const item of value) {
            const copied = boundedConfigValue(item, depth + 1, seen);
            if (copied === CONFIG_UNSUPPORTED) {
                seen.delete(value);
                return CONFIG_UNSUPPORTED;
            }
            copy.push(copied);
        }
        seen.delete(value);
        return copy;
    }

    // null cannot reach here — it returns at the primitive guard above —
    // so the null disjunct CodeQL flagged as inconvertible is gone.
    if (typeof value !== 'object') return CONFIG_UNSUPPORTED;
    const keys = Object.keys(value as Record<string, unknown>);
    if (keys.length > MAX_CONFIG_KEYS) return CONFIG_UNSUPPORTED;
    seen.add(value);
    const copy = Object.create(null) as Record<string, unknown>;
    for (const key of keys) {
        if (key.length > MAX_CONFIG_STRING_LENGTH || hasConfigControlCharacters(key)) {
            seen.delete(value);
            return CONFIG_UNSUPPORTED;
        }
        const copied = boundedConfigValue((value as Record<string, unknown>)[key], depth + 1, seen);
        if (copied === CONFIG_UNSUPPORTED) {
            seen.delete(value);
            return CONFIG_UNSUPPORTED;
        }
        copy[key] = copied;
    }
    seen.delete(value);
    return copy;
}

/**
 * Per-key schemas for nested-object config values. Each validator strips
 * unknown fields and clamps each known field to its declared type/enum.
 *
 * Without this, a page could ship e.g.
 * `{ iframeSupport: { __proto__: { polluted: true } } }` and the un-checked
 * object would land verbatim in `state.config`. The shallow object-shape
 * check in OBJECT_KEYS handling is not enough.
 */
/**
 * Relational/structural pseudo-classes turn per-element matches() into
 * subtree evaluation: a selector like `*:has(>*)` makes a 100k-node scan
 * effectively superlinear at every refresh (R11-04). Length caps alone do
 * not price this — reject the complexity outright.
 *
 * Hardening history:
 * - R12-01: CSS identifier escapes (`:h\61s(>*)` IS `:has(>*)` to the
 *   engine) and nested functional parens evaded literal spelling checks.
 *   Backslashes and comments are rejected outright — nothing legitimate
 *   needs either in these configs.
 * - R13-01: `[^)]*` regex classes terminate at the first `)` even inside a
 *   quoted attribute string (`:is(div[title=")"] span)`), and whitespace
 *   inside quoted strings is not a combinator. Solved by masking every
 *   quoted character to an inert alphanumeric BEFORE any scan — after
 *   masking, paren depth, pseudo names, and combinators are exactly the
 *   structural ones. Backslashes are already rejected, so escapes cannot
 *   smuggle quote boundaries.
 * - R13-02: `:nth-child(2 of div span)` — the Selectors-4 `of` clause
 *   re-evaluates a selector list across the sibling set per matches() call,
 *   quadratic on flat sibling lists. No legitimate iframe/virtual-container
 *   selector needs the of-form: rejected outright.
 */
function maskQuotedSegments(selector: string): string {
    let out = '';
    let quote: string | null = null;
    for (const ch of selector) {
        if (quote) {
            if (ch === quote) quote = null;
            out += '0';
        } else if (ch === '"' || ch === "'") {
            quote = ch;
            out += '0';
        } else {
            out += ch;
        }
    }
    return out;
}

function hasHighComplexitySelector(selector: string): boolean {
    if (selector.includes('\\')) return true;
    if (selector.includes('/*')) return true;
    const masked = maskQuotedSegments(selector);
    if (/:has\s*\(/i.test(masked)) return true;
    let depth = 0;
    for (const ch of masked) {
        if (ch === '(') {
            depth++;
            if (depth > 1) return true;
        } else if (ch === ')') {
            depth = Math.max(0, depth - 1);
        }
    }
    // Comma-adjacent whitespace is list-delimiter noise, not a combinator —
    // `:is(#a, #b)` is a cheap selector list while `:is(#a #b)` carries a real
    // descendant combinator. Normalize before probing so legitimate comma
    // lists are not false-rejected (spec: whitespace around separators is
    // insignificant). Combinators inside list items survive normalization.
    const listNormalized = masked.replace(/\s*,\s*/g, ',');
    // On the masked string, `[^)]*` spans exactly one full argument list —
    // quoted parens/whitespace can neither truncate nor inject combinators.
    if (/:is\s*\([^)]*[\s>+~][^)]*\)/i.test(listNormalized)) return true;
    if (/:not\s*\([^)]*[\s>+~][^)]*\)/i.test(listNormalized)) return true;
    if (/:where\s*\([^)]*[\s>+~][^)]*\)/i.test(listNormalized)) return true;
    if (/:nth(?:-last)?-(?:child|of-type)\s*\([^)]*\sof\s/i.test(masked)) return true;
    return false;
}

const NESTED_VALIDATORS: Record<string, (raw: Record<string, unknown>) => Record<string, unknown>> =
    Object.assign(Object.create(null) as Record<string, never>, {
        iframeSupport: (raw: Record<string, unknown>) => {
            const allowedFocusMethods = new Set(['element', 'contentWindow']);
            const cleaned: Record<string, unknown> = {};
            if (typeof raw.enabled === 'boolean') cleaned.enabled = raw.enabled;
            if (
                typeof raw.selector === 'string' &&
                raw.selector.length <= ARRAY_ITEM_MAX_LENGTH &&
                !hasConfigControlCharacters(raw.selector) &&
                !hasHighComplexitySelector(raw.selector)
            ) {
                cleaned.selector = raw.selector;
            }
            if (typeof raw.focusMethod === 'string' && allowedFocusMethods.has(raw.focusMethod)) {
                cleaned.focusMethod = raw.focusMethod;
            }
            return cleaned;
        },
        focusGroups: (raw: Record<string, unknown>) => {
            const allowedBoundary = new Set(['wrap', 'stop', 'exit']);
            const cleaned: Record<string, unknown> = {};
            if (typeof raw.enabled === 'boolean') cleaned.enabled = raw.enabled;
            if (typeof raw.boundaryBehavior === 'string' && allowedBoundary.has(raw.boundaryBehavior)) {
                cleaned.boundaryBehavior = raw.boundaryBehavior;
            }
            // defaultRules is a freeform map, but it still crosses the
            // page/native → extension boundary. Copy bounded JSON-like data
            // rather than retaining attacker object identity/prototypes.
            if (
                raw.defaultRules &&
                typeof raw.defaultRules === 'object' &&
                !Array.isArray(raw.defaultRules)
            ) {
                const copied = boundedConfigValue(raw.defaultRules, 0, new Set());
                if (
                    copied !== CONFIG_UNSUPPORTED &&
                    copied &&
                    typeof copied === 'object' &&
                    !Array.isArray(copied)
                ) {
                    cleaned.defaultRules = copied;
                }
            }
            return cleaned;
        },
    });

function boundedLogPreview(value: unknown): string {
    let text: string;
    try {
        text = JSON.stringify(value) ?? String(value);
    } catch {
        text = '[unserializable]';
    }
    let clean = '';
    const bounded = text.slice(0, 128);
    for (let i = 0; i < bounded.length; i++) {
        const code = bounded.charCodeAt(i);
        clean += code <= 0x1f || (code >= 0x7f && code <= 0x9f) ? ' ' : bounded[i];
    }
    return clean;
}

function boundedLogKey(key: string): string {
    let clean = '';
    const bounded = key.slice(0, 64);
    for (let i = 0; i < bounded.length; i++) {
        const code = bounded.charCodeAt(i);
        clean += code <= 0x1f || (code >= 0x7f && code <= 0x9f) ? ' ' : bounded[i];
    }
    return clean;
}

/**
 * Sanitize an arbitrary user-provided config object.
 *
 * Each key is checked against its expected type; mismatched values are
 * dropped with a logger warning so the caller knows something they wrote was
 * ignored. Unknown keys are also dropped (defends against typos and stale
 * docs).
 */
/**
 * Resting-element selector rules (v3.3.0 R4): 128-char cap (stricter than the
 * generic string bound — a resting target is a simple locator, not a query
 * program), combinator/complexity cap, and extension-chrome exclusion so the
 * recovery path can never strand focus inside the extension's own overlay.
 */
function isValidRestingSelector(value: string): boolean {
    if (value.length > 128) return false;
    // Chrome exclusion — the extension's own nodes must never be the resting
    // target: focus resting on invisible chrome is focus stranded. NOTE: this
    // regex is bypassable via CSS escapes/structural selectors; the load-bearing
    // chrome safety actually comes transitively from the use-time eligibility
    // check in ensureValidFocus (the resting element must already be a tracked
    // focusable). Do not rely on this regex alone in future edits.
    if (/spatnav|spatial-navigation|flutter-focus/i.test(value)) return false;
    // Complexity cap: reuse the hardened scanner (quote-masking, escape/comment
    // rejection, nesting depth) rather than a regex approximation — the cheap
    // proxy both false-rejected legitimate quoted spaces and false-accepted
    // :has()/escape/comment attacks already defeated elsewhere in this file.
    return !hasHighComplexitySelector(value);
}

/**
 * Keys honored ONLY from the trusted native runtime patch layer
 * (`applyNativeRuntimeConfigPatch`), never from page-supplied config.
 *
 * `preferDirectNativeTransport` selects which native delegate surface
 * receives page-originated input. A host with only extension-level
 * delegates has no session transport: direct sends can stay pending
 * indefinitely with no rejection, so a page able to flip the preference
 * could black-hole every `focusExit`/`simulateClick` the host would
 * otherwise receive through the working relay — a degradation primitive
 * the page does not otherwise possess (input generation is driven by the
 * extension's own trusted logic, not page handlers). Transport selection
 * is therefore host trust-domain configuration, exactly like the native
 * patch channel itself.
 */
const HOST_ONLY_KEYS = new Set(['preferDirectNativeTransport']);

export function validateUserConfig(
    input: unknown,
    options: { includeHostOnlyKeys?: boolean } = {}
): PartialSpatialNavConfig {
    const out: PartialSpatialNavConfig = {};
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        return out;
    }

    const obj = input as Record<string, unknown>;
    // The schema has only a few dozen legitimate keys. Bound both iteration
    // and per-key logging so a hostile config object cannot turn validation
    // into a console/log amplification primitive.
    const MAX_TOP_LEVEL_KEYS = 64;
    const keys = Object.keys(obj);
    if (keys.length > MAX_TOP_LEVEL_KEYS) {
        log.warn(
            `config: ignoring ${keys.length - MAX_TOP_LEVEL_KEYS} keys beyond the ${MAX_TOP_LEVEL_KEYS}-key cap`
        );
    }
    for (const key of keys.slice(0, MAX_TOP_LEVEL_KEYS)) {
        const value = obj[key];
        const logKey = boundedLogKey(key);

        if (HOST_ONLY_KEYS.has(key) && options.includeHostOnlyKeys !== true) {
            if (key in obj) {
                log.warn(`config.${logKey}: host-only key in untrusted config — ignored`);
            }
            continue;
        }

        if (STRING_KEYS.has(key)) {
            if (
                typeof value === 'string' &&
                value.length <= STRING_MAX_LENGTH &&
                !hasConfigControlCharacters(value)
            ) {
                if (key === 'focusRestingElement' && !isValidRestingSelector(value)) {
                    log.warn(`config.${logKey}: rejected resting-element selector — ignored`);
                } else {
                    (out as Record<string, unknown>)[key] = value;
                }
            } else {
                log.warn(`config.${logKey}: expected bounded control-free string — ignored`);
            }
            continue;
        }

        if (NUMBER_KEYS.has(key)) {
            if (typeof value === 'number' && Number.isFinite(value)) {
                const range = NUMBER_RANGES[key];
                let n = range ? Math.min(Math.max(value, range.min), range.max) : value;
                // longPressThresholdMs enabled-range floor, single-sourced here
                // so every merge path (init-time and runtime-patch) inherits it:
                // positive values below 200ms would make every brush of a key a
                // long-press; 0 means disabled and passes through untouched.
                if (key === 'longPressThresholdMs' && n > 0 && n < 200) n = 200;
                (out as Record<string, unknown>)[key] = n;
            } else {
                log.warn(`config.${logKey}: expected finite number, got ${typeof value} — ignored`);
            }
            continue;
        }

        if (BOOLEAN_KEYS.has(key)) {
            if (typeof value === 'boolean') {
                (out as Record<string, unknown>)[key] = value;
            } else {
                log.warn(`config.${logKey}: expected boolean, got ${typeof value} — ignored`);
            }
            continue;
        }

        if (key in ENUM_KEYS) {
            const enumValues = ENUM_KEYS[key];
            if (!enumValues) continue;
            if (typeof value === 'string' && enumValues.has(value)) {
                (out as Record<string, unknown>)[key] = value;
            } else {
                const allowed = Array.from(enumValues).join(', ');
                log.warn(
                    `config.${logKey}: must be one of [${allowed}] — got ${boundedLogPreview(value)}, ignored`
                );
            }
            continue;
        }

        if (ARRAY_KEYS.has(key)) {
            if (Array.isArray(value) && value.every((v) => typeof v === 'string')) {
                // Cap the array to prevent a malicious page from shipping a
                // thousand CSS selectors that get re-run on every mutation;
                // and cap each selector length to prevent catastrophic regex
                // / complex-selector perf attacks via querySelectorAll.
                const capped = (value as string[])
                    .slice(0, ARRAY_MAX_ITEMS)
                    .filter((s) => s.length <= ARRAY_ITEM_MAX_LENGTH && !hasHighComplexitySelector(s));
                if (capped.length !== value.length) {
                    log.warn(
                        `config.${logKey}: truncated from ${value.length} to ${capped.length} items (caps: ${ARRAY_MAX_ITEMS} items, ${ARRAY_ITEM_MAX_LENGTH} chars each)`
                    );
                }
                (out as Record<string, unknown>)[key] = capped;
            } else {
                log.warn(`config.${logKey}: expected string[], got ${typeof value} — ignored`);
            }
            continue;
        }

        if (OBJECT_KEYS.has(key)) {
            if (value && typeof value === 'object' && !Array.isArray(value)) {
                const validator = NESTED_VALIDATORS[key];
                if (validator) {
                    (out as Record<string, unknown>)[key] = validator(value as Record<string, unknown>);
                } else {
                    // OBJECT_KEYS and NESTED_VALIDATORS are expected to stay in
                    // lockstep. If a future key is added without a schema, fail
                    // closed rather than copying attacker-controlled object identity.
                    log.warn(`config.${logKey}: no nested validator registered — ignored`);
                }
            } else {
                log.warn(`config.${logKey}: expected object, got ${typeof value} — ignored`);
            }
            continue;
        }

        log.warn(`config.${logKey}: unknown key — ignored`);
    }

    return out;
}

// =============================================================================
// Presets
// =============================================================================

/**
 * Built-in config presets for common form factors.
 *
 *   tv      — D-pad on Android TV / set-top boxes. Generous overlap, grid mode,
 *             larger overlay; ARIA announcements off (TV remotes don't drive AT).
 *   phone   — Touch-first phone with optional D-pad (e.g., AAOS gear-shift mode).
 *             Strict edges, geometric scoring, smaller overlay.
 *   tablet  — Mid-density tablet; balanced settings.
 *   kiosk   — Locked-down kiosk: wraps at boundaries, ARIA on, no exit events.
 */
const freezePreset = <T extends PartialSpatialNavConfig>(preset: T): Readonly<T> => Object.freeze(preset);

export const CONFIG_PRESETS: Record<PresetName, Readonly<PartialSpatialNavConfig>> = Object.freeze(
    Object.assign(Object.create(null) as Record<PresetName, Readonly<PartialSpatialNavConfig>>, {
        tv: freezePreset({
            scoringMode: 'grid',
            gridAlignmentTolerance: 40,
            overlapThreshold: 8,
            outlineWidth: 4,
            outlineOffset: 4,
            arrowScale: 1.25,
            safeAreaMargin: 24,
            observeVirtualContainers: true,
            focusTrapDetection: true,
        }),
        phone: freezePreset({
            scoringMode: 'geometric',
            gridAlignmentTolerance: 12,
            overlapThreshold: 0,
            outlineWidth: 2,
            outlineOffset: 2,
            arrowScale: 0.85,
            safeAreaMargin: 8,
        }),
        tablet: freezePreset({
            scoringMode: 'geometric',
            gridAlignmentTolerance: 24,
            overlapThreshold: 4,
            outlineWidth: 3,
            outlineOffset: 3,
            arrowScale: 1.0,
            safeAreaMargin: 16,
        }),
        kiosk: freezePreset({
            scoringMode: 'grid',
            gridAlignmentTolerance: 32,
            wrapNavigation: true,
            enableAria: true,
            announceNavigation: true,
            announceBoundaries: true,
            outlineWidth: 4,
            outlineOffset: 4,
            arrowScale: 1.15,
            safeAreaMargin: 20,
        }),
    })
);

/**
 * Apply a named preset to the global config slot.
 *
 * Existing user-set values win — the preset only fills in fields the user
 * hasn't already specified. Call before the first authoritative config snapshot;
 * browser/module initialization is deferred one task so following inline or
 * top-level caller code can still apply a preset.
 */
export function applyPreset(name: PresetName, overrides: PartialSpatialNavConfig = {}): void {
    const preset = CONFIG_PRESETS[name];
    if (!preset) {
        log.warn(
            `applyPreset: unknown preset "${boundedLogPreview(name)}" — must be one of ${Object.keys(CONFIG_PRESETS).join(', ')}`
        );
        return;
    }
    const existing = pageConfigScope().spatialNavConfig || pageConfigScope().flutterSpatialNavConfig || {};
    const merged = { ...preset, ...existing, ...overrides } as PartialSpatialNavConfig;
    writeConfigSlots(merged);
    infoLog(log, `applied preset "${name}"`, merged);
}

// =============================================================================
// Direction maps
// =============================================================================

// Null-prototype + frozen lookup tables. A null prototype means that a
// page- or native-host-supplied key like `__proto__` or `constructor`
// yields `undefined` rather than walking up to `Object.prototype` — the
// caller's `if (map[dir])` guard then correctly short-circuits instead of
// silently passing a function object into downstream handlers.
const DOWN_DIRECTION: Direction = Object.freeze({ axis: 'y', sign: 1, name: 'down' });
const UP_DIRECTION: Direction = Object.freeze({ axis: 'y', sign: -1, name: 'up' });
const RIGHT_DIRECTION: Direction = Object.freeze({ axis: 'x', sign: 1, name: 'right' });
const LEFT_DIRECTION: Direction = Object.freeze({ axis: 'x', sign: -1, name: 'left' });

export const directionByKey: Readonly<Record<string, Direction | undefined>> = Object.freeze(
    Object.assign(Object.create(null) as Record<string, Direction | undefined>, {
        ArrowDown: DOWN_DIRECTION,
        ArrowUp: UP_DIRECTION,
        ArrowRight: RIGHT_DIRECTION,
        ArrowLeft: LEFT_DIRECTION,
    })
);

export const directionByName: DirectionMap = Object.freeze(
    Object.assign(Object.create(null) as DirectionMap, {
        down: DOWN_DIRECTION,
        up: UP_DIRECTION,
        right: RIGHT_DIRECTION,
        left: LEFT_DIRECTION,
    })
);

export const directionKeys: DirectionName[] = ['down', 'up', 'right', 'left'];
