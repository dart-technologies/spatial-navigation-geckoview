var SpatialNavigation = (function (exports) {
    'use strict';

    /**
     * Intrinsic monotonic clock (split from intrinsic.ts).
     *
     * This module is deliberately standalone and tiny: warnThrottled lives in
     * logger.ts, which peripheral bundles (extension background, messaging)
     * include — importing the full capture module would drag the DOM capture
     * machinery into bundles that never walk the DOM, because the eager
     * module-load captures defeat tree-shaking. The clock capture stands alone
     * so those bundles pay only for what they use.
     *
     * Capture is keyed on the window instance existing: in browsers
     * window.performance.constructor IS the realm's Performance (same object as
     * the global), while in Node-based test harnesses a global Performance
     * constructor exists at module-eval time that belongs to NODE's realm, not
     * the harness window's — capturing it would latch the wrong clock
     * implementation permanently. The lazy resolver reads the performance
     * instance's own constructor, correct in both environments.
     */
    const captureMethodAtLoad$1 = (ctor, key) => {
        if (typeof ctor !== 'function')
            return undefined;
        try {
            const v = ctor.prototype[key];
            return typeof v === 'function' ? v : undefined;
        }
        catch {
            return undefined;
        }
    };
    const moduleLoadPerformanceNow = typeof window !== 'undefined' && typeof Performance !== 'undefined'
        ? captureMethodAtLoad$1(Performance, 'now')
        : undefined;
    let lazyPerformanceNow = null;
    /**
     * Intrinsic Performance.now (R27-02) — TTL bookkeeping for security-relevant
     * caches must not consult a page-redefinable clock. Returns a finite
     * monotonic timestamp, or null when the intrinsic method is missing or its
     * reading is non-finite — callers treat null as expired-but-bounded.
     */
    function intrinsicNow() {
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
            if (typeof v === 'number' && Number.isFinite(v) && v >= 0)
                return v;
        }
        catch {
            // fall through to null
        }
        return null;
    }
    function lazyPerformanceNowResolve() {
        if (lazyPerformanceNow == null) {
            let captured;
            try {
                if (typeof performance !== 'undefined') {
                    const ctor = performance.constructor;
                    if (typeof ctor === 'function') {
                        captured = captureMethodAtLoad$1(ctor, 'now');
                    }
                }
            }
            catch {
                captured = undefined;
            }
            if (!captured && typeof window !== 'undefined' && typeof Performance !== 'undefined') {
                captured = captureMethodAtLoad$1(Performance, 'now');
            }
            lazyPerformanceNow = captured ?? null;
        }
        return lazyPerformanceNow ?? undefined;
    }

    /**
     * Tree-shakeable Logging System for Spatial Navigation
     *
     * Provides structured logging with:
     * - Build-time DEBUG constant for tree-shaking (replaced by Rollup)
     * - Debug-bundle-only runtime opt-in via window.SPATIAL_NAV_DEBUG /
     *   flutterSpatialNavDebug (gated on DEBUG so a malicious page can't
     *   re-enable verbose logs in a production build)
     * - Namespaced loggers for subsystems
     * - Performance timing utilities
     *
     * Usage:
     *   import { createLogger, DEBUG } from './logger';
     *   const log = createLogger('Movement');
     *   log.debug('Moving focus', { direction: 'down' });
     *
     * Build-time: Rollup replaces `"development"` with "production" or "development".
     * Production bundles tree-shake debug calls and the runtime opt-in; only
     * the debug bundle honours window.SPATIAL_NAV_DEBUG.
     */
    /**
     * Build-time debug flag.
     *
     * Replaced by Rollup's @rollup/plugin-replace at build time. The substitution
     * targets the LITERAL `"development"` token; aliasing the access (e.g.
     * `const env = process.env; env?.NODE_ENV`) defeats the replacement and lets
     * the IIFE run unchanged in browsers — where `typeof process === 'undefined'`
     * is **false** under Webpack-style globals but **true** under content-script
     * isolation, so the original aliased form unintentionally returned `true`
     * (debug enabled) in production extension bundles. The direct comparison
     * below is folded to a literal `false` by Terser in production builds and to
     * `true` in development builds.
     *
     * In production builds this is `false`, allowing Terser to eliminate
     * debug-only code via dead-code elimination.
     */
    /**
     * Runtime debug flag — checked on every log call, but ONLY in debug builds.
     *
     * In debug bundles (`DEBUG === true`) a developer can set
     * `window.SPATIAL_NAV_DEBUG = true` (or the legacy `flutterSpatialNavDebug`)
     * to turn on verbose logging. In production bundles the build-time
     * `DEBUG` constant is `false`, so this function unconditionally returns
     * false and the call is dead-code-eliminated by Terser along with the
     * surrounding `console.log` — pages cannot re-enable verbose logging by
     * poking a page-visible global.
     */
    function isRuntimeDebugEnabled() {
        if (typeof window === 'undefined')
            return false;
        const w = window;
        return w.SPATIAL_NAV_DEBUG === true || w.flutterSpatialNavDebug === true;
    }
    const LOG_LEVEL_ORDER = {
        debug: 0,
        info: 1,
        warn: 2,
        error: 3,
        silent: 4,
    };
    // Default to warning-level output even in debug bundles. Verbose debug/info
    // output is enabled either explicitly through setLogLevel('debug') or, in
    // debug builds only, through the runtime SPATIAL_NAV_DEBUG opt-in.
    let currentLevel = 'warn';
    function shouldLog(level) {
        const effectiveLevel = isRuntimeDebugEnabled() ? 'debug' : currentLevel;
        return LOG_LEVEL_ORDER[level] >= LOG_LEVEL_ORDER[effectiveLevel];
    }
    function formatMessage(namespace, message) {
        return `[SpatialNav:${namespace}] ${message}`;
    }
    /**
     * Create a namespaced logger.
     *
     * @param namespace - Logger namespace (e.g., 'Movement', 'Scoring', 'DOM')
     */
    function createLogger(namespace) {
        const timers = new Map();
        return {
            debug(message, data) {
                if (!shouldLog('debug'))
                    return;
                if (data !== undefined) {
                    console.log(formatMessage(namespace, message), data);
                }
                else {
                    console.log(formatMessage(namespace, message));
                }
            },
            info(message, data) {
                if (!shouldLog('info'))
                    return;
                if (data !== undefined) {
                    console.info(formatMessage(namespace, message), data);
                }
                else {
                    console.info(formatMessage(namespace, message));
                }
            },
            warn(message, data) {
                if (!shouldLog('warn'))
                    return;
                if (data !== undefined) {
                    console.warn(formatMessage(namespace, message), data);
                }
                else {
                    console.warn(formatMessage(namespace, message));
                }
            },
            error(message, data) {
                if (!shouldLog('error'))
                    return;
                if (data !== undefined) {
                    console.error(formatMessage(namespace, message), data);
                }
                else {
                    console.error(formatMessage(namespace, message));
                }
            },
            time(label) {
                timers.set(label, performance.now());
            },
            timeEnd(label) {
                const start = timers.get(label);
                if (start !== undefined) {
                    const duration = performance.now() - start;
                    timers.delete(label);
                    this.debug(`${label}: ${duration.toFixed(2)}ms`);
                }
            },
            group(label) {
                if (!shouldLog('debug'))
                    return;
                console.group(formatMessage(namespace, label));
            },
            groupEnd() {
                if (!shouldLog('debug'))
                    return;
                console.groupEnd();
            },
        };
    }
    /**
     * Indirection used for compile-time removal of verbose logging in production.
     *
     * Terser cannot prove that `log.debug(...)` method calls are side-effect-free,
     * so their arguments (including template strings and element descriptors) were
     * still evaluated in release bundles even though console output was suppressed.
     * Build config marks these two free functions as pure; a statement such as
     * `debugLog(log, expensive())` is therefore removed before `expensive()` can
     * run. Debug/development bundles do not run that production Terser pass and
     * retain normal logging behavior.
     */
    function debugLog(log, message, data) {
        log.debug(message, data);
    }
    /** Compile-time-removable counterpart for verbose informational logging. */
    function infoLog(log, message, data) {
        log.info(message, data);
    }
    const throttledWarningAt = new Map();
    /**
     * Rate-limit a production-retained warning by a fixed callsite key.
     *
     * Several warnings sit inside attacker-influenced scan/observer paths. Without
     * throttling, a hostile page can combine a pathological DOM with mutation
     * traffic to turn those diagnostics into continuous console I/O. Keys must be
     * fixed literals chosen by the caller, never page-controlled values.
     */
    function warnThrottled(log, key, minIntervalMs, message, data) {
        // R29-04: warning throttles are security-relevant interval arithmetic —
        // they exist specifically to stop a hostile page turning diagnostics into
        // console-I/O flooding, so they cannot run on the page-redefinable wall
        // clock. Null clock: stay throttled (suppress), consistent with the
        // round-28/29 null policy.
        const now = intrinsicNow();
        if (now === null)
            return;
        // Monotonic clocks start near zero at time origin, so a missing entry
        // must mean never-warned — reading it as warns-at-zero would suppress
        // every first warning issued in the first seconds of process time.
        const last = throttledWarningAt.get(key);
        if (last !== undefined && now - last < minIntervalMs)
            return;
        throttledWarningAt.set(key, now);
        log.warn(message, data);
    }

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
    const log$h = createLogger('Config');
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
    const SCORING_CONSTANTS = {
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
    };
    const globalScope = typeof window !== 'undefined' ? window : globalThis;
    /**
     * Trusted native runtime patch layer. Module memory is required because Gecko
     * page config slots are page-controlled through `wrappedJSObject`; folding this
     * into `getConfig()` preserves host patches across same-module reinitialization.
     */
    let nativeRuntimeConfigPatch = {};
    /**
     * Resolve where page-provided configuration is visible. Gecko Xray hides page
     * expandos from the content-script global; `wrappedJSObject` is the page object.
     * Outside Xray the plain global already is that object.
     */
    function pageConfigScope() {
        const xray = globalScope;
        return xray.wrappedJSObject ?? globalScope;
    }
    function writeConfigSlots(merged) {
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
    const DEFAULT_FOCUS_COLOR = '#1565C0';
    /**
     * Clamp a validated-finite numeric config value into an allowed range,
     * falling back to the default when the user didn't supply one.
     *
     * Used to bound visual-layer values so a malicious page setting e.g.
     * `overlayZIndex: -1` (hides overlay behind page content) or
     * `arrowScale: 1e6` (paint-thread DoS via gigantic borders) cannot
     * produce pathological output.
     */
    function clampNumber(value, min, max, fallback) {
        if (typeof value !== 'number' || !Number.isFinite(value))
            return fallback;
        return Math.min(Math.max(value, min), max);
    }
    /**
     * Get the current spatial navigation configuration.
     * Merges user-provided config with defaults.
     */
    function getConfig() {
        const scope = pageConfigScope();
        const rawUserConfig = scope.spatialNavConfig || scope.flutterSpatialNavConfig || {};
        const userConfig = mergeValidatedConfig(validateUserConfig(rawUserConfig), nativeRuntimeConfigPatch);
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
            boundaryScrollBehavior: userConfig.boundaryScrollBehavior === 'exit'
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
            intersectionThreshold: typeof userConfig.intersectionThreshold === 'number'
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
            gridAlignmentTolerance: typeof userConfig.gridAlignmentTolerance === 'number' ? userConfig.gridAlignmentTolerance : 20,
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
    function updateConfig(newConfig) {
        const validated = validateUserConfig(newConfig);
        const existing = pageConfigScope().spatialNavConfig || pageConfigScope().flutterSpatialNavConfig || {};
        // Nested objects merge one level deep. This matters for runtime native
        // patches such as { focusGroups: { enabled: true } }: replacing the whole
        // focusGroups object would erase sibling user/default rules.
        const merged = mergeValidatedConfig({ ...existing }, validated);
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
    function mergeValidatedConfig(target, patch) {
        for (const key of Object.keys(patch)) {
            const value = patch[key];
            if ((key === 'iframeSupport' || key === 'focusGroups') && value && typeof value === 'object') {
                target[key] = {
                    ...target[key],
                    ...value,
                };
            }
            else {
                target[key] = value;
            }
        }
        return target;
    }
    /**
     * Validate and retain a trusted native patch in extension-owned memory.
     * @internal for the content-script orchestrator and tests.
     */
    function applyNativeRuntimeConfigPatch(config) {
        const validated = validateUserConfig(config, { includeHostOnlyKeys: true });
        nativeRuntimeConfigPatch = mergeValidatedConfig({ ...nativeRuntimeConfigPatch }, validated);
        return validated;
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
    function isHostPatchFlagEnabled(key) {
        return nativeRuntimeConfigPatch[key] === true;
    }
    // =============================================================================
    // Validation
    // =============================================================================
    const STRING_KEYS = new Set(['color', 'disabledColor', 'intersectionRootMargin', 'focusRestingElement']);
    const STRING_MAX_LENGTH = 512;
    function hasConfigControlCharacters(value) {
        for (let i = 0; i < value.length; i++) {
            const code = value.charCodeAt(i);
            if (code <= 0x1f || (code >= 0x7f && code <= 0x9f))
                return true;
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
    const ENUM_KEYS = Object.assign(Object.create(null), {
        overlayTheme: new Set(['default', 'high-contrast']),
        refocusStrategy: new Set(['closest', 'first']),
        scoringMode: new Set(['geometric', 'grid']),
        distanceFunction: new Set(['euclidean', 'manhattan', 'projected']),
        visibilityMode: new Set(['always', 'hardware-nav-only']),
        boundaryScrollBehavior: new Set(['exit', 'scroll', 'none']),
    });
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
    const NUMBER_RANGES = Object.assign(Object.create(null), {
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
        mutationDebounce: { min: 0, max: 5000 },
        // 0 is meaningful (disabled) and must survive validation; the
        // enabled-range floor of 200 is applied in the merge step below.
        longPressThresholdMs: { min: 0, max: 3000 },
        scrollThreshold: { min: 0, max: 1000 },
        virtualScrollDebounce: { min: 0, max: 5000 },
        precomputeCacheTimeout: { min: 0, max: 60000 },
        intersectionThreshold: { min: 0, max: 1 },
        // Scoring thresholds (geometric — capped at 4096px which is well above
        // any plausible viewport edge)
        overlapThreshold: { min: 0, max: 4096 },
        gridAlignmentTolerance: { min: 0, max: 4096 },
        minElementSize: { min: 0, max: 4096 },
    });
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
    function boundedConfigValue(value, depth, seen) {
        if (value === null || typeof value === 'boolean')
            return value;
        if (typeof value === 'number')
            return Number.isFinite(value) ? value : CONFIG_UNSUPPORTED;
        if (typeof value === 'string') {
            return value.length <= MAX_CONFIG_STRING_LENGTH && !hasConfigControlCharacters(value)
                ? value
                : CONFIG_UNSUPPORTED;
        }
        if (depth >= MAX_CONFIG_DEPTH || seen.has(value))
            return CONFIG_UNSUPPORTED;
        if (Array.isArray(value)) {
            if (value.length > MAX_CONFIG_ARRAY_ITEMS)
                return CONFIG_UNSUPPORTED;
            seen.add(value);
            const copy = [];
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
        if (typeof value !== 'object')
            return CONFIG_UNSUPPORTED;
        const keys = Object.keys(value);
        if (keys.length > MAX_CONFIG_KEYS)
            return CONFIG_UNSUPPORTED;
        seen.add(value);
        const copy = Object.create(null);
        for (const key of keys) {
            if (key.length > MAX_CONFIG_STRING_LENGTH || hasConfigControlCharacters(key)) {
                seen.delete(value);
                return CONFIG_UNSUPPORTED;
            }
            const copied = boundedConfigValue(value[key], depth + 1, seen);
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
    function maskQuotedSegments(selector) {
        let out = '';
        let quote = null;
        for (const ch of selector) {
            if (quote) {
                if (ch === quote)
                    quote = null;
                out += '0';
            }
            else if (ch === '"' || ch === "'") {
                quote = ch;
                out += '0';
            }
            else {
                out += ch;
            }
        }
        return out;
    }
    function hasHighComplexitySelector(selector) {
        if (selector.includes('\\'))
            return true;
        if (selector.includes('/*'))
            return true;
        const masked = maskQuotedSegments(selector);
        if (/:has\s*\(/i.test(masked))
            return true;
        let depth = 0;
        for (const ch of masked) {
            if (ch === '(') {
                depth++;
                if (depth > 1)
                    return true;
            }
            else if (ch === ')') {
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
        if (/:is\s*\([^)]*[\s>+~][^)]*\)/i.test(listNormalized))
            return true;
        if (/:not\s*\([^)]*[\s>+~][^)]*\)/i.test(listNormalized))
            return true;
        if (/:where\s*\([^)]*[\s>+~][^)]*\)/i.test(listNormalized))
            return true;
        if (/:nth(?:-last)?-(?:child|of-type)\s*\([^)]*\sof\s/i.test(masked))
            return true;
        return false;
    }
    const NESTED_VALIDATORS = Object.assign(Object.create(null), {
        iframeSupport: (raw) => {
            const allowedFocusMethods = new Set(['element', 'contentWindow']);
            const cleaned = {};
            if (typeof raw.enabled === 'boolean')
                cleaned.enabled = raw.enabled;
            if (typeof raw.selector === 'string' &&
                raw.selector.length <= ARRAY_ITEM_MAX_LENGTH &&
                !hasConfigControlCharacters(raw.selector) &&
                !hasHighComplexitySelector(raw.selector)) {
                cleaned.selector = raw.selector;
            }
            if (typeof raw.focusMethod === 'string' && allowedFocusMethods.has(raw.focusMethod)) {
                cleaned.focusMethod = raw.focusMethod;
            }
            return cleaned;
        },
        focusGroups: (raw) => {
            const allowedBoundary = new Set(['wrap', 'stop', 'exit']);
            const cleaned = {};
            if (typeof raw.enabled === 'boolean')
                cleaned.enabled = raw.enabled;
            if (typeof raw.boundaryBehavior === 'string' && allowedBoundary.has(raw.boundaryBehavior)) {
                cleaned.boundaryBehavior = raw.boundaryBehavior;
            }
            // defaultRules is a freeform map, but it still crosses the
            // page/native → extension boundary. Copy bounded JSON-like data
            // rather than retaining attacker object identity/prototypes.
            if (raw.defaultRules &&
                typeof raw.defaultRules === 'object' &&
                !Array.isArray(raw.defaultRules)) {
                const copied = boundedConfigValue(raw.defaultRules, 0, new Set());
                if (copied !== CONFIG_UNSUPPORTED &&
                    copied &&
                    typeof copied === 'object' &&
                    !Array.isArray(copied)) {
                    cleaned.defaultRules = copied;
                }
            }
            return cleaned;
        },
    });
    function boundedLogPreview(value) {
        let text;
        try {
            text = JSON.stringify(value) ?? String(value);
        }
        catch {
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
    function boundedLogKey(key) {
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
    function isValidRestingSelector(value) {
        if (value.length > 128)
            return false;
        // Chrome exclusion — the extension's own nodes must never be the resting
        // target: focus resting on invisible chrome is focus stranded. NOTE: this
        // regex is bypassable via CSS escapes/structural selectors; the load-bearing
        // chrome safety actually comes transitively from the use-time eligibility
        // check in ensureValidFocus (the resting element must already be a tracked
        // focusable). Do not rely on this regex alone in future edits.
        if (/spatnav|spatial-navigation|flutter-focus/i.test(value))
            return false;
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
    function validateUserConfig(input, options = {}) {
        const out = {};
        if (!input || typeof input !== 'object' || Array.isArray(input)) {
            return out;
        }
        const obj = input;
        // The schema has only a few dozen legitimate keys. Bound both iteration
        // and per-key logging so a hostile config object cannot turn validation
        // into a console/log amplification primitive.
        const MAX_TOP_LEVEL_KEYS = 64;
        const keys = Object.keys(obj);
        if (keys.length > MAX_TOP_LEVEL_KEYS) {
            log$h.warn(`config: ignoring ${keys.length - MAX_TOP_LEVEL_KEYS} keys beyond the ${MAX_TOP_LEVEL_KEYS}-key cap`);
        }
        for (const key of keys.slice(0, MAX_TOP_LEVEL_KEYS)) {
            const value = obj[key];
            const logKey = boundedLogKey(key);
            if (HOST_ONLY_KEYS.has(key) && options.includeHostOnlyKeys !== true) {
                if (key in obj) {
                    log$h.warn(`config.${logKey}: host-only key in untrusted config — ignored`);
                }
                continue;
            }
            if (STRING_KEYS.has(key)) {
                if (typeof value === 'string' &&
                    value.length <= STRING_MAX_LENGTH &&
                    !hasConfigControlCharacters(value)) {
                    if (key === 'focusRestingElement' && !isValidRestingSelector(value)) {
                        log$h.warn(`config.${logKey}: rejected resting-element selector — ignored`);
                    }
                    else {
                        out[key] = value;
                    }
                }
                else {
                    log$h.warn(`config.${logKey}: expected bounded control-free string — ignored`);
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
                    if (key === 'longPressThresholdMs' && n > 0 && n < 200)
                        n = 200;
                    out[key] = n;
                }
                else {
                    log$h.warn(`config.${logKey}: expected finite number, got ${typeof value} — ignored`);
                }
                continue;
            }
            if (BOOLEAN_KEYS.has(key)) {
                if (typeof value === 'boolean') {
                    out[key] = value;
                }
                else {
                    log$h.warn(`config.${logKey}: expected boolean, got ${typeof value} — ignored`);
                }
                continue;
            }
            if (key in ENUM_KEYS) {
                const enumValues = ENUM_KEYS[key];
                if (!enumValues)
                    continue;
                if (typeof value === 'string' && enumValues.has(value)) {
                    out[key] = value;
                }
                else {
                    const allowed = Array.from(enumValues).join(', ');
                    log$h.warn(`config.${logKey}: must be one of [${allowed}] — got ${boundedLogPreview(value)}, ignored`);
                }
                continue;
            }
            if (ARRAY_KEYS.has(key)) {
                if (Array.isArray(value) && value.every((v) => typeof v === 'string')) {
                    // Cap the array to prevent a malicious page from shipping a
                    // thousand CSS selectors that get re-run on every mutation;
                    // and cap each selector length to prevent catastrophic regex
                    // / complex-selector perf attacks via querySelectorAll.
                    const capped = value
                        .slice(0, ARRAY_MAX_ITEMS)
                        .filter((s) => s.length <= ARRAY_ITEM_MAX_LENGTH && !hasHighComplexitySelector(s));
                    if (capped.length !== value.length) {
                        log$h.warn(`config.${logKey}: truncated from ${value.length} to ${capped.length} items (caps: ${ARRAY_MAX_ITEMS} items, ${ARRAY_ITEM_MAX_LENGTH} chars each)`);
                    }
                    out[key] = capped;
                }
                else {
                    log$h.warn(`config.${logKey}: expected string[], got ${typeof value} — ignored`);
                }
                continue;
            }
            if (OBJECT_KEYS.has(key)) {
                if (value && typeof value === 'object' && !Array.isArray(value)) {
                    const validator = NESTED_VALIDATORS[key];
                    if (validator) {
                        out[key] = validator(value);
                    }
                    else {
                        // OBJECT_KEYS and NESTED_VALIDATORS are expected to stay in
                        // lockstep. If a future key is added without a schema, fail
                        // closed rather than copying attacker-controlled object identity.
                        log$h.warn(`config.${logKey}: no nested validator registered — ignored`);
                    }
                }
                else {
                    log$h.warn(`config.${logKey}: expected object, got ${typeof value} — ignored`);
                }
                continue;
            }
            log$h.warn(`config.${logKey}: unknown key — ignored`);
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
    const freezePreset = (preset) => Object.freeze(preset);
    const CONFIG_PRESETS = Object.freeze(Object.assign(Object.create(null), {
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
    }));
    /**
     * Apply a named preset to the global config slot.
     *
     * Existing user-set values win — the preset only fills in fields the user
     * hasn't already specified. Call before the first authoritative config snapshot;
     * browser/module initialization is deferred one task so following inline or
     * top-level caller code can still apply a preset.
     */
    function applyPreset(name, overrides = {}) {
        const preset = CONFIG_PRESETS[name];
        if (!preset) {
            log$h.warn(`applyPreset: unknown preset "${boundedLogPreview(name)}" — must be one of ${Object.keys(CONFIG_PRESETS).join(', ')}`);
            return;
        }
        const existing = pageConfigScope().spatialNavConfig || pageConfigScope().flutterSpatialNavConfig || {};
        const merged = { ...preset, ...existing, ...overrides };
        writeConfigSlots(merged);
        infoLog(log$h, `applied preset "${name}"`, merged);
    }
    // =============================================================================
    // Direction maps
    // =============================================================================
    // Null-prototype + frozen lookup tables. A null prototype means that a
    // page- or native-host-supplied key like `__proto__` or `constructor`
    // yields `undefined` rather than walking up to `Object.prototype` — the
    // caller's `if (map[dir])` guard then correctly short-circuits instead of
    // silently passing a function object into downstream handlers.
    const DOWN_DIRECTION = Object.freeze({ axis: 'y', sign: 1, name: 'down' });
    const UP_DIRECTION = Object.freeze({ axis: 'y', sign: -1, name: 'up' });
    const RIGHT_DIRECTION = Object.freeze({ axis: 'x', sign: 1, name: 'right' });
    const LEFT_DIRECTION = Object.freeze({ axis: 'x', sign: -1, name: 'left' });
    const directionByKey = Object.freeze(Object.assign(Object.create(null), {
        ArrowDown: DOWN_DIRECTION,
        ArrowUp: UP_DIRECTION,
        ArrowRight: RIGHT_DIRECTION,
        ArrowLeft: LEFT_DIRECTION,
    }));
    const directionByName = Object.freeze(Object.assign(Object.create(null), {
        down: DOWN_DIRECTION,
        up: UP_DIRECTION,
        right: RIGHT_DIRECTION,
        left: LEFT_DIRECTION,
    }));
    const directionKeys = ['down', 'up', 'right', 'left'];

    /**
     * Global state management for GeckoView Spatial Navigation System
     *
     * Maintains focus state across same-document SPA navigations via a
     * module-scoped cache. We also publish the state on `window.spatialNavState`
     * so consumer scripts (debuggers, tests, the legacy Flutter alias) can read
     * it, but — critically — we never read the window copy back. A malicious
     * page could otherwise pre-populate `window.spatialNavState` with a crafted
     * shape and hijack the overlay target, focusables list, or current index.
     */
    /**
     * Module-scoped state cache. Authoritative source of truth for state
     * re-entry — we deliberately do NOT read `window.spatialNavState` to
     * prevent a malicious page from pre-populating a trust-boundary-crossing
     * global and hijacking the overlay target / focusables.
     */
    let cachedState = null;
    /**
     * Initialize or retrieve the global spatial navigation state.
     * State persists across same-document SPA navigations via the module cache.
     */
    function getState(config) {
        const state = cachedState ?? {};
        cachedState = state;
        // Publish to window for consumer access (debug tools, legacy alias).
        // This is write-only from our perspective — we never read it back.
        window.spatialNavState = state;
        window.flutterFocusState = state;
        // Core navigation state
        state.config = config;
        state.version = '3.3.0';
        state.currentIndex = typeof state.currentIndex === 'number' ? state.currentIndex : -1;
        state.initialized = !!state.initialized;
        state.handlersAttached = !!state.handlersAttached;
        state.runtime = state.runtime || {
            mode: 'injected',
            hasBrowser: false,
            hasChrome: false,
            canConnect: false,
            canSendMessage: false,
        };
        // Focus tracking arrays
        state.focusables = Array.isArray(state.focusables) ? state.focusables : [];
        state.focusableElements = Array.isArray(state.focusableElements) ? state.focusableElements : [];
        state.focusableEntryByElement = state.focusableEntryByElement || new WeakMap();
        // Null-prototype map: focus-group ids come from the page's `data-focus-group`
        // attribute (attacker-controlled). A plain `{}` would resolve keys like
        // `__proto__`/`constructor` to inherited members, and the truthy result
        // would skip group creation and then throw on `group.addMember`, aborting
        // every keypress. A prototype-less map makes such keys resolve to undefined.
        state.focusGroups = state.focusGroups || Object.create(null);
        state.lastRefreshTime = state.lastRefreshTime || 0;
        state.lastRepeatKeyTime = state.lastRepeatKeyTime ?? null;
        state.lastRepeatKey = state.lastRepeatKey || '';
        state.longPressHold = state.longPressHold ?? null;
        state.focusableCount = state.focusableCount || 0;
        // Preview/animation state
        state.previewEnabled = state.previewEnabled !== undefined ? !!state.previewEnabled : true;
        state.previewElements = state.previewElements || null;
        state.previewLayer = state.previewLayer || null;
        state.overlay = state.overlay || null;
        state.overlayHost = state.overlayHost || null;
        state.activeResizeObserver = state.activeResizeObserver || null;
        state.updateTimer = state.updateTimer || null;
        state.overlaySuppressed = state.overlaySuppressed ?? false;
        state.suppressRecoveryTimer = state.suppressRecoveryTimer ?? null;
        state.nextTargets = state.nextTargets || { up: null, down: null, left: null, right: null };
        state.noTargetTimers = state.noTargetTimers || { up: null, down: null, left: null, right: null };
        state.lastFocusedElement = state.lastFocusedElement || null;
        state.lastFocusPosition = state.lastFocusPosition || null;
        state.lastMove = state.lastMove || null;
        state.lastBoundary = state.lastBoundary || null;
        // Performance caches
        state.scrollCache = state.scrollCache || new WeakMap();
        state.scrollListenerAttached = !!state.scrollListenerAttached;
        // Observers
        state.intersectionObserver = state.intersectionObserver || null;
        state.scanModalDialog = state.scanModalDialog || null;
        state.intersectionObserved = state.intersectionObserved || new Set();
        state.mutationObserver = state.mutationObserver || null;
        // Debugging/instrumentation
        state.emitTitleOnMismatch = !!state.emitTitleOnMismatch;
        state.instrumentation = state.instrumentation || {
            lastOverlay: '',
            lastActive: '',
            mismatchCount: 0,
            overlayIndex: -1,
            activeIndex: -1,
            lastMismatch: null,
            lastUpdate: 0,
            lastDirection: '',
        };
        // Performance monitoring
        state.perf = state.perf || {
            refreshCount: 0,
            totalRefreshTime: 0,
            averageRefreshTime: 0,
            lastRefreshTime: 0,
            slowRefreshCount: 0,
        };
        // Virtual scroll / infinite list state
        state.virtualContainers = state.virtualContainers || [];
        state.virtualSentinelObserver = state.virtualSentinelObserver || null;
        state.virtualScrollPending = false;
        // Candidate pre-computation cache
        state.precomputedTargets = state.precomputedTargets || null;
        state.precomputedForIndex = state.precomputedForIndex ?? -1;
        state.precomputedTimestamp = state.precomputedTimestamp ?? 0;
        state.dirty = state.dirty ?? false;
        // Accessibility announcer
        state.announcer = state.announcer || null;
        // Focus trap state
        state.currentTrap = state.currentTrap || null;
        // Framework detection cache
        state.detectedFramework = state.detectedFramework !== undefined ? state.detectedFramework : null;
        // Handler ID for stale handler detection (0 means not yet assigned)
        state.handlerId = state.handlerId || 0;
        // Default modality at boot: touch. The pointer watcher in `main.ts` and
        // the keydown handler in `handlers.ts` flip this on real input.
        state.lastReportedModality = state.lastReportedModality || 'touch';
        state.pendingNativeClick = state.pendingNativeClick ?? null;
        return state;
    }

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
    /**
     * Safely get an attribute from an element, handling any exceptions.
     *
     * @param el - The element to get the attribute from
     * @param attr - The attribute name
     * @returns The attribute value or null
     */
    function safeGetAttr(el, attr) {
        try {
            // Type-check the result (R18-05): a hostile getAttribute override need
            // not throw — returning a non-string object breaks every downstream
            // .toLowerCase/.split consumer. Non-strings degrade to absent.
            const v = el.getAttribute(attr);
            return typeof v === 'string' ? v : null;
        }
        catch {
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
    function safeTagName(el) {
        if (!el)
            return '(null)';
        try {
            const t = el.tagName;
            return typeof t === 'string' ? t.toLowerCase() : '(unknown)';
        }
        catch {
            return '(unknown)';
        }
    }
    /**
     * `safeTagName` plus a bounded `#id` suffix — the composition diagnostic
     * templates actually want. The id read is equally attacker-overridable.
     */
    function safeTagWithId(el) {
        const tag = safeTagName(el);
        if (!el)
            return tag;
        try {
            const id = el.id;
            if (typeof id === 'string' && id)
                return `${tag}#${id.slice(0, 64)}`;
        }
        catch {
            // fall through — tag only
        }
        return tag;
    }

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
    const captureAtLoad = (ctor, proto_key) => {
        if (typeof ctor !== 'function')
            return undefined;
        try {
            return Object.getOwnPropertyDescriptor(ctor.prototype, proto_key)?.get;
        }
        catch {
            return undefined;
        }
    };
    const moduleLoadTagNameGet = typeof Element !== 'undefined' ? captureAtLoad(Element, 'tagName') : undefined;
    const moduleLoadIsConnectedGet = typeof Node !== 'undefined' ? captureAtLoad(Node, 'isConnected') : undefined;
    const moduleLoadShadowRootGet = typeof Element !== 'undefined' ? captureAtLoad(Element, 'shadowRoot') : undefined;
    // elementFromPoint lives on the DocumentOrShadowRoot mixin — on
    // ShadowRoot.prototype in browsers. Captured as an own/prototype method
    // rather than an accessor.
    const captureMethodAtLoad = (ctor, key) => {
        if (typeof ctor !== 'function')
            return undefined;
        try {
            const v = ctor.prototype[key];
            return typeof v === 'function' ? v : undefined;
        }
        catch {
            return undefined;
        }
    };
    const moduleLoadShadowHitTest = typeof ShadowRoot !== 'undefined'
        ? captureMethodAtLoad(ShadowRoot, 'elementFromPoint')
        : undefined;
    const moduleLoadDocumentHitTest = typeof Document !== 'undefined'
        ? captureMethodAtLoad(Document, 'elementFromPoint')
        : undefined;
    const moduleLoadNodeContains = typeof Node !== 'undefined' ? captureMethodAtLoad(Node, 'contains') : undefined;
    const moduleLoadShadowActiveGet = typeof ShadowRoot !== 'undefined'
        ? Object.getOwnPropertyDescriptor(ShadowRoot.prototype, 'activeElement')?.get
        : undefined;
    const moduleLoadElementMatches = typeof Element !== 'undefined' ? captureMethodAtLoad(Element, 'matches') : undefined;
    // firstElementChild is a ParentNode-mixin accessor: browsers install separate
    // copies on Element/Document/DocumentFragment prototypes, each brand-checked
    // to its host interface. Capture all three — the dispatch helper tries them in
    // likelihood order. (happy-dom installs only the Element copy, brandless.)
    const moduleLoadElemFirstChildGet = typeof Element !== 'undefined' ? captureAtLoad(Element, 'firstElementChild') : undefined;
    const moduleLoadFragFirstChildGet = typeof DocumentFragment !== 'undefined'
        ? captureAtLoad(DocumentFragment, 'firstElementChild')
        : undefined;
    const moduleLoadDocFirstChildGet = typeof Document !== 'undefined' ? captureAtLoad(Document, 'firstElementChild') : undefined;
    const moduleLoadNextSiblingGet = typeof Element !== 'undefined' ? captureAtLoad(Element, 'nextElementSibling') : undefined;
    const moduleLoadParentElementGet = typeof Node !== 'undefined' ? captureAtLoad(Node, 'parentElement') : undefined;
    // assignedSlot is the flat-tree hop (slotted modal controls finding): a
    // slotted element's rendering ancestry passes through its slot, not its
    // light-DOM parent. Element.prototype in browsers.
    const moduleLoadAssignedSlotGet = typeof Element !== 'undefined' ? captureAtLoad(Element, 'assignedSlot') : undefined;
    // assignedNodes is the flat-tree distribution read for slot content — the
    // close-control search walks rendered content, and an own-patched method
    // could hide slotted controls or feed unbounded lists. HTMLSlotElement.prototype.
    const moduleLoadAssignedNodes = typeof HTMLSlotElement !== 'undefined'
        ? captureMethodAtLoad(HTMLSlotElement, 'assignedNodes')
        : undefined;
    const moduleLoadDocActiveGet = typeof Document !== 'undefined' ? captureAtLoad(Document, 'activeElement') : undefined;
    const moduleLoadShadowHostGet = typeof ShadowRoot !== 'undefined' ? captureAtLoad(ShadowRoot, 'host') : undefined;
    const moduleLoadGetRootNode = typeof Node !== 'undefined' ? captureMethodAtLoad(Node, 'getRootNode') : undefined;
    const moduleLoadChildNodesGet = typeof Node !== 'undefined' ? captureAtLoad(Node, 'childNodes') : undefined;
    const moduleLoadGetAttribute = typeof Element !== 'undefined' ? captureMethodAtLoad(Element, 'getAttribute') : undefined;
    const moduleLoadHasAttribute = typeof Element !== 'undefined' ? captureMethodAtLoad(Element, 'hasAttribute') : undefined;
    const captureWindowAccessor = (key) => {
        try {
            if (typeof Window !== 'undefined') {
                const protoGet = Object.getOwnPropertyDescriptor(Window.prototype, key)?.get;
                if (typeof protoGet === 'function')
                    return { fn: protoGet, prototypeSourced: true };
            }
            if (typeof window !== 'undefined') {
                const ownGet = Object.getOwnPropertyDescriptor(window, key)?.get;
                if (typeof ownGet === 'function')
                    return { fn: ownGet, prototypeSourced: false };
            }
            return undefined;
        }
        catch {
            return undefined;
        }
    };
    const captureWindowMethod = (key) => {
        try {
            if (typeof Window !== 'undefined') {
                const protoFn = Window.prototype[key];
                if (typeof protoFn === 'function')
                    return { fn: protoFn, prototypeSourced: true };
            }
            if (typeof window !== 'undefined') {
                const ownFn = window[key];
                if (typeof ownFn === 'function')
                    return { fn: ownFn, prototypeSourced: false };
            }
            return undefined;
        }
        catch {
            return undefined;
        }
    };
    const moduleLoadDprCapture = captureWindowAccessor('devicePixelRatio');
    const moduleLoadInnerWidthCapture = captureWindowAccessor('innerWidth');
    const moduleLoadInnerHeightCapture = captureWindowAccessor('innerHeight');
    const moduleLoadGcsCapture = captureWindowMethod('getComputedStyle');
    const moduleLoadGetPropertyValue = typeof CSSStyleDeclaration !== 'undefined'
        ? captureMethodAtLoad(CSSStyleDeclaration, 'getPropertyValue')
        : undefined;
    const moduleLoadCreateElement = typeof Document !== 'undefined'
        ? captureMethodAtLoad(Document, 'createElement')
        : undefined;
    let lazyTagNameGet = null;
    let lazyIsConnectedGet = null;
    let lazyShadowRootGet = null;
    let lazyShadowHitTest = null;
    let lazyDocumentHitTest = null;
    let lazyNodeContains = null;
    let lazyShadowActiveGet = null;
    let lazyElementMatches = null;
    /** Intrinsic tagName getter — see module comment for the capture ordering. */
    function intrinsicTagNameGet() {
        if (moduleLoadTagNameGet)
            return moduleLoadTagNameGet;
        if (lazyTagNameGet == null) {
            lazyTagNameGet =
                typeof Element !== 'undefined' ? (captureAtLoad(Element, 'tagName') ?? null) : null;
        }
        return lazyTagNameGet ?? undefined;
    }
    /** Intrinsic isConnected getter — see module comment for the capture ordering. */
    function intrinsicIsConnectedGet() {
        if (moduleLoadIsConnectedGet)
            return moduleLoadIsConnectedGet;
        if (lazyIsConnectedGet == null) {
            lazyIsConnectedGet =
                typeof Node !== 'undefined' ? (captureAtLoad(Node, 'isConnected') ?? null) : null;
        }
        return lazyIsConnectedGet ?? undefined;
    }
    /**
     * Intrinsic connection read with availability signaling: true/false ground
     * truth, or null when the intrinsic getter is unavailable or itself throws.
     * Own overrides — throwing or lying — never participate.
     */
    function intrinsicIsConnected(el) {
        const get = intrinsicIsConnectedGet();
        if (typeof get !== 'function')
            return null;
        try {
            return get.call(el);
        }
        catch {
            return null;
        }
    }
    /** Intrinsic shadowRoot getter — see module comment for the capture ordering. */
    function intrinsicShadowRootGet() {
        if (moduleLoadShadowRootGet)
            return moduleLoadShadowRootGet;
        if (lazyShadowRootGet == null) {
            lazyShadowRootGet =
                typeof Element !== 'undefined'
                    ? (captureAtLoad(Element, 'shadowRoot') ?? null)
                    : null;
        }
        return lazyShadowRootGet ?? undefined;
    }
    /** Intrinsic ShadowRoot.elementFromPoint — see module comment for the capture ordering. */
    function intrinsicShadowHitTest() {
        if (moduleLoadShadowHitTest)
            return moduleLoadShadowHitTest;
        if (lazyShadowHitTest == null) {
            lazyShadowHitTest =
                typeof ShadowRoot !== 'undefined'
                    ? (captureMethodAtLoad(ShadowRoot, 'elementFromPoint') ?? null)
                    : null;
        }
        return lazyShadowHitTest ?? undefined;
    }
    /** Intrinsic Document.elementFromPoint — see module comment for the capture ordering. */
    function intrinsicDocumentHitTest() {
        if (moduleLoadDocumentHitTest)
            return moduleLoadDocumentHitTest;
        if (lazyDocumentHitTest == null) {
            lazyDocumentHitTest =
                typeof Document !== 'undefined'
                    ? (captureMethodAtLoad(Document, 'elementFromPoint') ?? null)
                    : null;
        }
        return lazyDocumentHitTest ?? undefined;
    }
    /** Intrinsic Node.prototype.contains — see module comment for the capture ordering. */
    function intrinsicNodeContains() {
        if (moduleLoadNodeContains)
            return moduleLoadNodeContains;
        if (lazyNodeContains == null) {
            lazyNodeContains =
                typeof Node !== 'undefined'
                    ? (captureMethodAtLoad(Node, 'contains') ?? null)
                    : null;
        }
        return lazyNodeContains ?? undefined;
    }
    /** Intrinsic ShadowRoot.activeElement getter — see module comment for the capture ordering. */
    function intrinsicShadowActiveGet() {
        if (moduleLoadShadowActiveGet)
            return moduleLoadShadowActiveGet;
        if (lazyShadowActiveGet == null) {
            lazyShadowActiveGet =
                typeof ShadowRoot !== 'undefined'
                    ? (Object.getOwnPropertyDescriptor(ShadowRoot.prototype, 'activeElement')?.get ?? null)
                    : null;
        }
        return lazyShadowActiveGet ?? undefined;
    }
    /** Intrinsic Element.prototype.matches — see module comment for the capture ordering. */
    function intrinsicElementMatches() {
        if (moduleLoadElementMatches)
            return moduleLoadElementMatches;
        if (lazyElementMatches == null) {
            lazyElementMatches =
                typeof Element !== 'undefined'
                    ? (captureMethodAtLoad(Element, 'matches') ?? null)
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
    function intrinsicMatches(el, selector) {
        const intrinsic = intrinsicElementMatches();
        try {
            if (typeof intrinsic === 'function') {
                return intrinsic.call(el, selector) === true;
            }
            return el.matches(selector) === true;
        }
        catch {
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
    function safeIsConnected(el) {
        const intrinsic = intrinsicIsConnected(el);
        if (intrinsic !== null)
            return intrinsic;
        try {
            return el.isConnected === true;
        }
        catch {
            return false;
        }
    }
    /** Intrinsic Document.activeElement getter (R23-01) — the root nomination of
     * the activation-target descent. Falls back to a lazy capture only where the
     * constructor was undefined at module load. */
    function intrinsicDocumentActiveGet() {
        if (moduleLoadDocActiveGet)
            return moduleLoadDocActiveGet;
        if (lazyDocActiveGet == null) {
            lazyDocActiveGet =
                typeof Document !== 'undefined'
                    ? (captureAtLoad(Document, 'activeElement') ?? null)
                    : null;
        }
        return lazyDocActiveGet ?? undefined;
    }
    let lazyDocActiveGet = null;
    function elemFirstChildGet() {
        if (moduleLoadElemFirstChildGet)
            return moduleLoadElemFirstChildGet;
        if (lazyElemFirstChildGet == null) {
            lazyElemFirstChildGet =
                typeof Element !== 'undefined'
                    ? (captureAtLoad(Element, 'firstElementChild') ?? null)
                    : null;
        }
        return lazyElemFirstChildGet ?? undefined;
    }
    let lazyElemFirstChildGet = null;
    function fragFirstChildGet() {
        if (moduleLoadFragFirstChildGet)
            return moduleLoadFragFirstChildGet;
        if (lazyFragFirstChildGet == null) {
            lazyFragFirstChildGet =
                typeof DocumentFragment !== 'undefined'
                    ? (captureAtLoad(DocumentFragment, 'firstElementChild') ?? null)
                    : null;
        }
        return lazyFragFirstChildGet ?? undefined;
    }
    let lazyFragFirstChildGet = null;
    function docFirstChildGet() {
        if (moduleLoadDocFirstChildGet)
            return moduleLoadDocFirstChildGet;
        if (lazyDocFirstChildGet == null) {
            lazyDocFirstChildGet =
                typeof Document !== 'undefined'
                    ? (captureAtLoad(Document, 'firstElementChild') ?? null)
                    : null;
        }
        return lazyDocFirstChildGet ?? undefined;
    }
    let lazyDocFirstChildGet = null;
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
    function intrinsicFirstElementChild(node) {
        let sawCapture = false;
        for (const get of [elemFirstChildGet(), fragFirstChildGet(), docFirstChildGet()]) {
            if (typeof get !== 'function')
                continue;
            sawCapture = true;
            try {
                return get.call(node) ?? null;
            }
            catch {
                continue;
            }
        }
        return sawCapture ? null : undefined;
    }
    /** Intrinsic nextElementSibling read (R23-02). Same tri-state contract. Only
     * read on Elements by the walks, so the single Element-prototype copy (which
     * browsers share with CharacterData via the mixin — element receivers always
     * brand-match) suffices. */
    function intrinsicNextElementSibling(node) {
        const get = moduleLoadNextSiblingGet ?? lazyNextSibling();
        if (typeof get !== 'function')
            return undefined;
        try {
            return get.call(node) ?? null;
        }
        catch {
            return null;
        }
    }
    function lazyNextSibling() {
        if (lazyNextSiblingGet == null) {
            lazyNextSiblingGet =
                typeof Element !== 'undefined'
                    ? (captureAtLoad(Element, 'nextElementSibling') ?? null)
                    : null;
        }
        return lazyNextSiblingGet ?? undefined;
    }
    let lazyNextSiblingGet = null;
    /** Intrinsic Node.parentElement getter (R23-04) — ancestry proof links. */
    function intrinsicParentElementGet() {
        if (moduleLoadParentElementGet)
            return moduleLoadParentElementGet;
        if (lazyParentElementGet == null) {
            lazyParentElementGet =
                typeof Node !== 'undefined'
                    ? (captureAtLoad(Node, 'parentElement') ?? null)
                    : null;
        }
        return lazyParentElementGet ?? undefined;
    }
    let lazyParentElementGet = null;
    /** Intrinsic ShadowRoot.host getter (R23-04) — the shadow ancestry hop. */
    function intrinsicShadowHostGet() {
        if (moduleLoadShadowHostGet)
            return moduleLoadShadowHostGet;
        if (lazyShadowHostGet == null) {
            lazyShadowHostGet =
                typeof ShadowRoot !== 'undefined'
                    ? (captureAtLoad(ShadowRoot, 'host') ?? null)
                    : null;
        }
        return lazyShadowHostGet ?? undefined;
    }
    let lazyShadowHostGet = null;
    /**
     * Intrinsic Element.assignedSlot getter — the flat-tree slot hop. Modal
     * implicit-inert containment is a security gate that must follow RENDERING
     * ancestry: a slotted control renders inside the dialog even though its DOM
     * parent chain never enters the shadow tree, and an own assignedSlot getter
     * pointing into the modal would fail the proof open. Null when unassigned.
     */
    function intrinsicAssignedSlotGet() {
        if (moduleLoadAssignedSlotGet)
            return moduleLoadAssignedSlotGet;
        if (lazyAssignedSlotGet == null) {
            lazyAssignedSlotGet =
                typeof Element !== 'undefined'
                    ? (captureAtLoad(Element, 'assignedSlot') ?? null)
                    : null;
        }
        return lazyAssignedSlotGet ?? undefined;
    }
    let lazyAssignedSlotGet = null;
    let lazyAssignedNodes = null;
    /** Intrinsic HTMLSlotElement.assignedNodes method — flat-tree distribution read. */
    function intrinsicAssignedNodes() {
        if (moduleLoadAssignedNodes)
            return moduleLoadAssignedNodes;
        if (lazyAssignedNodes == null) {
            lazyAssignedNodes =
                typeof HTMLSlotElement !== 'undefined'
                    ? (captureMethodAtLoad(HTMLSlotElement, 'assignedNodes') ?? null)
                    : null;
        }
        return lazyAssignedNodes ?? undefined;
    }
    /** Intrinsic Node.getRootNode method (R23-04). */
    function intrinsicGetRootNode() {
        if (moduleLoadGetRootNode)
            return moduleLoadGetRootNode;
        if (lazyGetRootNode == null) {
            lazyGetRootNode =
                typeof Node !== 'undefined'
                    ? (captureMethodAtLoad(Node, 'getRootNode') ?? null)
                    : null;
        }
        return lazyGetRootNode ?? undefined;
    }
    let lazyGetRootNode = null;
    /** Intrinsic Node.childNodes getter (R24-02) — bounded text extraction. */
    function intrinsicChildNodesGet() {
        if (moduleLoadChildNodesGet)
            return moduleLoadChildNodesGet;
        if (lazyChildNodesGet == null) {
            lazyChildNodesGet =
                typeof Node !== 'undefined' ? (captureAtLoad(Node, 'childNodes') ?? null) : null;
        }
        return lazyChildNodesGet ?? undefined;
    }
    let lazyChildNodesGet = null;
    /** Intrinsic Element.getAttribute (R24-05) — eligibility classification. */
    function intrinsicGetAttribute() {
        if (moduleLoadGetAttribute)
            return moduleLoadGetAttribute;
        if (lazyGetAttribute == null) {
            lazyGetAttribute =
                typeof Element !== 'undefined'
                    ? (captureMethodAtLoad(Element, 'getAttribute') ?? null)
                    : null;
        }
        return lazyGetAttribute ?? undefined;
    }
    let lazyGetAttribute = null;
    /** Intrinsic Element.hasAttribute (R24-05) — eligibility classification. */
    function intrinsicHasAttribute() {
        if (moduleLoadHasAttribute)
            return moduleLoadHasAttribute;
        if (lazyHasAttribute == null) {
            lazyHasAttribute =
                typeof Element !== 'undefined'
                    ? (captureMethodAtLoad(Element, 'hasAttribute') ?? null)
                    : null;
        }
        return lazyHasAttribute ?? undefined;
    }
    let lazyHasAttribute = null;
    /**
     * Tri-state intrinsic attribute read for security-relevant classification:
     * the string value, null for genuine absence, or undefined when unverifiable
     * (no capture in this embedding AND the own read threw) — callers pick their
     * fail direction. Non-string hostile returns are normalized to null.
     */
    function intrinsicAttr(el, name) {
        const getAttr = intrinsicGetAttribute();
        try {
            const value = typeof getAttr === 'function' ? getAttr.call(el, name) : el.getAttribute(name);
            return typeof value === 'string' ? value : null;
        }
        catch {
            return undefined;
        }
    }
    /** Tri-state intrinsic hasAttribute — same contract as intrinsicAttr. */
    function intrinsicHasAttr(el, name) {
        const hasAttr = intrinsicHasAttribute();
        try {
            return typeof hasAttr === 'function'
                ? hasAttr.call(el, name) === true
                : el.hasAttribute(name) === true;
        }
        catch {
            return undefined;
        }
    }
    // ---------------------------------------------------------------------------
    // R25-01/R25-03: window-intrinsic resolvers.
    // ---------------------------------------------------------------------------
    let lazyDprCapture = null;
    function dprCapture() {
        if (moduleLoadDprCapture)
            return moduleLoadDprCapture;
        if (lazyDprCapture == null) {
            lazyDprCapture = captureWindowAccessor('devicePixelRatio') ?? null;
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
    function intrinsicDevicePixelRatio() {
        const capture = dprCapture();
        // R26-02: only a prototype-sourced capture is tamper-immune against
        // pre-bundle poisoning — own-sourced captures (Chromium-layout engines)
        // are unverifiable for the trusted gate and fail closed. The trusted
        // native-delivery feature targets the GeckoView deployment, whose
        // spec-compliant prototype layout always satisfies this.
        if (!capture || !capture.prototypeSourced)
            return null;
        const get = capture.fn;
        try {
            const v = get.call(window);
            if (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 10)
                return v;
            return null;
        }
        catch {
            return null;
        }
    }
    let lazyInnerWidthCapture = null;
    function innerWidthCapture() {
        if (moduleLoadInnerWidthCapture)
            return moduleLoadInnerWidthCapture;
        if (lazyInnerWidthCapture == null) {
            lazyInnerWidthCapture = captureWindowAccessor('innerWidth') ?? null;
        }
        return lazyInnerWidthCapture ?? undefined;
    }
    let lazyInnerHeightCapture = null;
    function innerHeightCapture() {
        if (moduleLoadInnerHeightCapture)
            return moduleLoadInnerHeightCapture;
        if (lazyInnerHeightCapture == null) {
            lazyInnerHeightCapture = captureWindowAccessor('innerHeight') ?? null;
        }
        return lazyInnerHeightCapture ?? undefined;
    }
    /**
     * Intrinsic viewport dimensions in CSS pixels (R25-01) — null when
     * unverifiable. Used to validate physical delivery coordinates against the
     * genuine viewport before spending the trusted click.
     */
    function intrinsicViewportSize() {
        const wCapture = innerWidthCapture();
        const hCapture = innerHeightCapture();
        // Same provenance requirement as the DPR scale (R26-02) — viewport
        // dimensions validate trusted-delivery coordinates, so own-sourced
        // captures are unverifiable.
        if (!wCapture || !hCapture || !wCapture.prototypeSourced || !hCapture.prototypeSourced)
            return null;
        try {
            const width = wCapture.fn.call(window);
            const height = hCapture.fn.call(window);
            if (typeof width === 'number' &&
                Number.isFinite(width) &&
                width >= 0 &&
                typeof height === 'number' &&
                Number.isFinite(height) &&
                height >= 0) {
                return { width, height };
            }
            return null;
        }
        catch {
            return null;
        }
    }
    let lazyGcsCapture = null;
    function gcsCapture() {
        if (moduleLoadGcsCapture)
            return moduleLoadGcsCapture;
        if (lazyGcsCapture == null) {
            lazyGcsCapture = captureWindowMethod('getComputedStyle') ?? null;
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
    function intrinsicComputedStyle(el) {
        // Availability tradeoff documented for R26-02: unlike the trusted-click
        // gate, eligibility accepts own-sourced captures — failing closed here
        // would disable navigation entirely in Chromium-layout embeddings, and
        // pre-bundle poisoning of getComputedStyle only re-admits decoys the
        // shared-realm attacker's own page contained anyway (a self-affecting
        // availability edge, not a cross-principal escalation).
        const capture = gcsCapture();
        if (!capture)
            return null;
        try {
            const style = capture.fn.call(window, el);
            if (style === null || typeof style !== 'object')
                return null;
            return style;
        }
        catch {
            return null;
        }
    }
    let lazyCreateElement = null;
    /**
     * Intrinsic Document.createElement (R25-02) — probe elements for pseudo
     * support detection must be genuine platform elements; a page-controlled
     * createElement returning a fake receiver poisons the support cache.
     */
    function intrinsicCreateElement(doc, tag) {
        const fn = moduleLoadCreateElement ?? lazyCreateElementResolve();
        if (typeof fn !== 'function')
            return null;
        try {
            const el = fn.call(doc, tag);
            if (el === null || typeof el !== 'object')
                return null;
            return el;
        }
        catch {
            return null;
        }
    }
    function lazyCreateElementResolve() {
        if (lazyCreateElement == null) {
            lazyCreateElement =
                typeof Document !== 'undefined'
                    ? (captureMethodAtLoad(Document, 'createElement') ?? null)
                    : null;
        }
        return lazyCreateElement ?? undefined;
    }
    let lazyGetPropertyValue = null;
    /**
     * Intrinsic CSSStyleDeclaration.prototype.getPropertyValue (R26-01). The
     * declaration object returned by the genuine getComputedStyle is platform-
     * real, but direct property reads (style.visibility) resolve through its
     * ordinary prototype accessors — which shared-realm tampering can redefine
     * AFTER bundle load. getPropertyValue is a capture-proof channel: the
     * captured method reads the genuine declaration state regardless of what
     * happens to the prototype's property accessors. Tri-state string|null.
     */
    function intrinsicStyleProperty(style, property) {
        const fn = moduleLoadGetPropertyValue ?? lazyGetPropertyValueResolve();
        if (typeof fn !== 'function') {
            // No capture — fall back to the direct read only where nothing better
            // exists (non-DOM embeddings); security-gate callers treat empty
            // strings per their own fail direction regardless.
            try {
                const v = style[property];
                return typeof v === 'string' ? v : null;
            }
            catch {
                return null;
            }
        }
        try {
            const v = fn.call(style, property);
            return typeof v === 'string' ? v : '';
        }
        catch {
            return null;
        }
    }
    function lazyGetPropertyValueResolve() {
        if (lazyGetPropertyValue == null) {
            lazyGetPropertyValue =
                typeof CSSStyleDeclaration !== 'undefined'
                    ? (captureMethodAtLoad(CSSStyleDeclaration, 'getPropertyValue') ?? null)
                    : null;
        }
        return lazyGetPropertyValue ?? undefined;
    }

    /**
     * Bounded DOM-walk primitive.
     *
     * Factored out of `utils/dom` so low-level modules (e.g. `core/geometry`) can
     * reuse the lazy, budget-bounded walk without creating an import cycle:
     * `utils/dom` imports from `core/geometry`, so `core/geometry` must not import
     * from `utils/dom`. This module imports only the logger and the leaf intrinsic captures, so it stays a leaf and
     * is safe to depend on from anywhere.
     */
    const log$g = createLogger('DOM');
    /**
     * Upper bound on elements *visited* during a single scan. Every discovery walks
     * the tree lazily and stops here, so a hostile/pathological page (millions of
     * nodes, deeply nested shadow roots) can never force a full DOM enumeration.
     * Shared across recursion via a budget object. Set far above any realistic page.
     */
    const MAX_SCAN_NODES = 100000;
    /**
     * Traversal accessors guarded against per-element tampering (R15-01): a
     * hostile page can define own throwing `firstElementChild`/`nextElementSibling`
     * getters, which otherwise abort the walk itself — outside the reach of any
     * visitor-level isolation. A throwing node is treated as a leaf / end of
     * siblings; it can only degrade its own page.
     */
    function safeFirstChild(node) {
        // Intrinsic-first (R23-02): this walk backs security proofs (menu-toggle
        // escalation scanning for interactive descendants, composed-hit subtree
        // inspection), and an own firstElementChild getter LYING null hides an
        // entire subtree from those proofs — the non-throwing successor to the
        // R15-01 throwing getter. Intrinsic reads are ground truth in every
        // production embedding; the guarded own read is the harness-only fallback
        // where no capture exists.
        const intrinsic = intrinsicFirstElementChild(node);
        if (intrinsic !== undefined)
            return intrinsic;
        try {
            return node.firstElementChild;
        }
        catch {
            return null;
        }
    }
    function safeNextSibling(node) {
        // Intrinsic-first — see safeFirstChild (R23-02).
        const intrinsic = intrinsicNextElementSibling(node);
        if (intrinsic !== undefined)
            return intrinsic;
        try {
            return node.nextElementSibling;
        }
        catch {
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
    function walkElementsBounded(root, budget, visit) {
        const pending = [];
        // Parallel depth stack for `pending` — each pushed sibling sits at the
        // depth of the node it follows, so exact pre-order depth can be restored
        // when the walk ascends. Depth 1 is a direct child of `root`. Visitors
        // that resolve ancestor-dependent state (e.g. focus-group membership)
        // need exact depth to know which enclosing scopes close at each step.
        const pendingDepths = [];
        let node = safeFirstChild(root);
        let depth = 1;
        while (node) {
            if (budget.nodes <= 0) {
                warnThrottled(log$g, 'dom-scan-node-budget', 10000, 'DOM scan hit node budget; truncating');
                break;
            }
            budget.nodes--;
            // A visitor may stop the entire scan by returning exactly false. Any
            // other value (including undefined) preserves the historical walk.
            if (visit(node, depth) === false)
                break;
            const sibling = safeNextSibling(node);
            if (sibling) {
                pending.push(sibling);
                pendingDepths.push(depth);
            }
            const child = safeFirstChild(node);
            if (child) {
                node = child;
                depth++;
            }
            else {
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
    function walkComposedElementsBounded(root, budget, visit) {
        const frames = [{ nextChild: safeFirstChild(root) }];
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
            const rootShadow = typeof get === 'function' ? get.call(root) : root.shadowRoot;
            const shadowChild = rootShadow ? safeFirstChild(rootShadow) : null;
            if (shadowChild) {
                frames.push({ nextChild: shadowChild });
            }
        }
        catch {
            // Non-element roots (document fragments etc.) have no shadowRoot.
        }
        while (frames.length > 0) {
            if (budget.nodes <= 0) {
                warnThrottled(log$g, 'dom-scan-node-budget', 10000, 'DOM scan hit node budget; truncating');
                return;
            }
            const frame = frames[frames.length - 1];
            if (!frame)
                break;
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
            if (visit(node, frames.length) === false)
                return;
            const lightChild = safeFirstChild(node);
            if (lightChild) {
                frames.push({ nextChild: lightChild });
            }
            try {
                const get = intrinsicShadowRootGet();
                const shadow = typeof get === 'function' ? get.call(node) : node.shadowRoot;
                const shadowChild = shadow ? safeFirstChild(shadow) : null;
                if (shadowChild) {
                    frames.push({ nextChild: shadowChild });
                }
            }
            catch {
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
    function getBoundedTextContent(root, maxChars = 256, maxNodes = 1000) {
        let text = '';
        let visited = 0;
        const stack = [{ node: root, nextChild: 0 }];
        while (stack.length > 0 && visited < maxNodes && text.length < maxChars) {
            // R24-02: the iteration budget counts EVERY loop iteration, not just
            // non-null children — a lying childNodes (huge/Infinity length with
            // undefined slots) otherwise never increments visited, never reaches
            // the length bound, and never terminates (verified hang). Stack pops
            // count too: total iterations are strictly bounded by maxNodes.
            visited++;
            const frame = stack[stack.length - 1];
            if (!frame)
                break;
            let child;
            try {
                // Intrinsic childNodes read: a lying own childNodes accessor is
                // the same tampering class as the traversal getters — bypass it
                // where the capture exists. The iteration cap above is the
                // primary termination guarantee regardless.
                const childNodesGet = intrinsicChildNodesGet();
                const children = typeof childNodesGet === 'function' ? childNodesGet.call(frame.node) : frame.node.childNodes;
                if (frame.nextChild >= children.length) {
                    stack.pop();
                    continue;
                }
                child = children[frame.nextChild];
                frame.nextChild++;
            }
            catch {
                // Own throwing childNodes accessors (R15-01 class): a tampered
                // node contributes no text rather than aborting the extraction.
                stack.pop();
                continue;
            }
            if (!child)
                continue;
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
            }
            catch {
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
    function getShadowAwareParent(element) {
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
            const assigned = typeof slotGet === 'function'
                ? slotGet.call(element)
                : (element.assignedSlot ?? null);
            if (assigned)
                return assigned;
        }
        catch {
            return null; // unreadable hop — fail closed for containment consumers
        }
        let parent;
        const parentGet = intrinsicParentElementGet();
        try {
            parent =
                typeof parentGet === 'function'
                    ? (parentGet.call(element) ?? null)
                    : (element.parentElement ?? null);
        }
        catch {
            return null;
        }
        if (parent)
            return parent;
        try {
            const getRootNode = intrinsicGetRootNode();
            const root = typeof getRootNode === 'function' ? getRootNode.call(element) : element.getRootNode?.();
            if (root && root.nodeType === 11) {
                const hostGet = intrinsicShadowHostGet();
                return typeof hostGet === 'function'
                    ? (hostGet.call(root) ?? null)
                    : (root.host ?? null);
            }
        }
        catch {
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
    function walkElementsFlatBounded(root, budget, visit) {
        // Child-list materialization is capped at the remaining visit budget:
        // nodes beyond it could never be visited anyway (the walk truncates when
        // the budget empties), so the cap is semantics-preserving for every
        // in-budget tree while bounding the array a hostile single parent with
        // a six-figure child list can force into existence.
        const ownChildrenOf = (node) => {
            const kids = [];
            for (let child = safeFirstChild(node); child && kids.length < budget.nodes;) {
                kids.push(child);
                child = safeNextSibling(child);
            }
            return kids;
        };
        const renderedChildrenOf = (node) => {
            // Intrinsic tagName: an own tagName getter could steer the walk into
            // or out of slot semantics — nuisance-level here (the close-control
            // search feeds host convenience affordances, not trust decisions),
            // but the capture is cheap and the discipline is uniform. An
            // unreadable tag treats the node as a non-slot — the ordinary
            // children walk is the conservative continuation.
            let tag;
            try {
                const tnGet = intrinsicTagNameGet();
                const raw = typeof tnGet === 'function' ? tnGet.call(node) : (node.tagName ?? null);
                tag = typeof raw === 'string' ? raw : null;
            }
            catch {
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
                let assignedNodesList = [];
                try {
                    const anFn = intrinsicAssignedNodes();
                    if (typeof anFn === 'function') {
                        const result = anFn.call(node);
                        if (Array.isArray(result))
                            assignedNodesList = result;
                    }
                }
                catch {
                    assignedNodesList = [];
                }
                const assigned = [];
                for (const n of assignedNodesList) {
                    if (assigned.length >= budget.nodes)
                        break;
                    try {
                        if (n && n.nodeType === 1)
                            assigned.push(n);
                    }
                    catch {
                        // unreadable node — skip the item, keep the rest
                    }
                }
                if (assigned.length > 0)
                    return assigned;
                return ownChildrenOf(node);
            }
            // Open shadow host: rendered content is the shadow tree, not the
            // light children (which render only through slots and are reached at
            // their slot positions).
            try {
                const srGet = intrinsicShadowRootGet();
                const shadow = typeof srGet === 'function' ? srGet.call(node) : (node.shadowRoot ?? null);
                if (shadow) {
                    // A shadow host's light children render ONLY through slots in
                    // its shadow tree. When the shadow root exists but has no
                    // element children — or no slots anywhere within it — nothing
                    // of the light DOM is rendered at all. Returning the shadow
                    // children unconditionally (empty or not) is the flat-tree
                    // truth; falling through to light children would misreport
                    // unrendered nodes as rendered close-control candidates.
                    return ownChildrenOf(shadow);
                }
            }
            catch {
                // unreadable shadow hop — treat as no shadow content
            }
            return ownChildrenOf(node);
        };
        // Iterative explicit-stack pre-order walk — recursion depth is bounded by
        // the node budget, but hostile deep trees must not multiply stack frames.
        // The root seeds through the same rendered-children logic as interior
        // nodes when it is an Element — a shadow-host trap container's rendered
        // content is its shadow tree, not its light children.
        const seed = root.nodeType === 1 ? renderedChildrenOf(root) : ownChildrenOf(root);
        const stack = [{ items: seed, index: 0, depth: 1 }];
        while (stack.length > 0) {
            const frame = stack[stack.length - 1];
            if (frame.index >= frame.items.length) {
                stack.pop();
                continue;
            }
            const current = frame.items[frame.index++];
            if (budget.nodes <= 0) {
                warnThrottled(log$g, 'dom-scan-node-budget', 10000, 'flat DOM scan hit node budget; truncating');
                break;
            }
            budget.nodes--;
            if (visit(current, frame.depth) === false)
                break;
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
    function closestShadowAware(element, selector, maxAncestors = 128) {
        let current = element;
        for (let depth = 0; current && depth < maxAncestors; depth++) {
            if (intrinsicMatches(current, selector) === true)
                return current;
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
    function containsShadowAware(container, node, maxAncestors = 128) {
        let current = node;
        for (let depth = 0; current && depth < maxAncestors; depth++) {
            if (current === container)
                return true;
            current = getShadowAwareParent(current);
        }
        return false;
    }

    /**
     * Geometry utilities for GeckoView Spatial Navigation System
     *
     * Handles element position calculations, visibility checks, and rect operations.
     */
    const ZERO_RECT = typeof DOMRect !== 'undefined'
        ? new DOMRect(0, 0, 0, 0)
        : {
            x: 0,
            y: 0,
            width: 0,
            height: 0,
            top: 0,
            right: 0,
            bottom: 0,
            left: 0,
            toJSON: () => ({}),
        };
    /**
     * Safe wrapper for `getBoundingClientRect()`.
     *
     * Defends against detached nodes / DOM-thrashing during mutation observer
     * callbacks where calling `getBoundingClientRect()` can throw on some engines.
     * Returns a zero-sized rect on failure so callers never need to null-check.
     */
    function safeGetBoundingClientRect(element) {
        if (!element || typeof element.getBoundingClientRect !== 'function') {
            return ZERO_RECT;
        }
        try {
            return element.getBoundingClientRect();
        }
        catch {
            return ZERO_RECT;
        }
    }
    /**
     * Resolve the scroll container key for an element.
     * Uses caching to avoid repeated DOM traversals.
     */
    function resolveScrollKey(element, state) {
        if (!element || element === document.body || element === document.documentElement) {
            return 'body';
        }
        const cached = state.scrollCache.get(element);
        if (cached !== undefined) {
            return cached;
        }
        let node = element;
        const MAX_SCROLL_ANCESTORS = 64;
        for (let depth = 0; node && node !== document.body && node !== document.documentElement && depth < MAX_SCROLL_ANCESTORS; depth++) {
            // Per-ancestor containment (R19-02): every read in this loop —
            // getComputedStyle, className, id, tagName — is attacker-overridable,
            // and the current-entry callers do NOT isolate updateEntryGeometry.
            // A throwing ancestor degrades the key to 'body' (collisions only cost
            // scroll-group precision, never correctness) rather than escaping
            // scoring for the whole batch.
            let overflow;
            try {
                const style = window.getComputedStyle(node);
                // The concatenation reads are inside the guard too (R20-02): in the
                // shared realm even the style object's accessors participate in
                // the attack surface — a throwing read degrades to the body key.
                overflow = (style.overflow + style.overflowX + style.overflowY).toLowerCase();
            }
            catch {
                state.scrollCache.set(element, 'body');
                return 'body';
            }
            if (overflow.includes('auto') || overflow.includes('scroll')) {
                // IDs/classes are page-controlled and may be arbitrarily large.
                // Bound each component before using it as a cache/grouping key;
                // collisions only degrade scroll-group precision, they do not
                // affect correctness of candidate selection.
                const boundedKeyPart = (value) => value.slice(0, 128);
                // Slice the attacker-controlled class attribute BEFORE any trim or
                // split touches it: this path runs per focusable per scan, so an
                // unbounded whitespace-heavy class multiplied a full-string trim
                // by the candidate count into a multi-second main-thread stall.
                // (Key collisions only degrade scroll-group precision, never
                // correctness — documented above.)
                let key;
                try {
                    const boundedClass = node.className ? node.className.toString().slice(0, 256) : '';
                    key =
                        node.id && node.id.length
                            ? '#' + boundedKeyPart(node.id)
                            : boundedClass.trim().length
                                ? node.tagName.toLowerCase() +
                                    '.' +
                                    boundedClass.trim().split(/\s+/).slice(0, 2).map(boundedKeyPart).join('.')
                                : node.tagName.toLowerCase();
                }
                catch {
                    state.scrollCache.set(element, 'body');
                    return 'body';
                }
                state.scrollCache.set(element, key);
                return key;
            }
            node = getShadowAwareParent(node);
        }
        state.scrollCache.set(element, 'body');
        return 'body';
    }
    /**
     * Calculate the visual bounding rect for an element, balancing two
     * heuristics:
     *
     *  1. **Shrink-to-fit** — when the focused element is a link/card whose
     *     dominant visible content is a single media child (img / picture /
     *     svg / video / canvas), use the child's rect. Outlines what the
     *     user perceives as "the focused thing" instead of the larger
     *     wrapper card. The "single media child" + "no significant text
     *     siblings" gates prevent shrinking icon-plus-label links to their
     *     icon.
     *
     *  2. **Expand-to-fit** — when the focused element has an image-like
     *     child that overflows the hit area (logos, image-buttons), use
     *     the larger child rect so the visual outline matches the visual
     *     asset, not the smaller tap target.
     *
     * Shrink is tried first; if no qualifying single visible media child
     * exists, the expand path falls through. Both paths preserve the
     * original behaviour for elements whose own rect already matches their
     * visible content (the common case — buttons, inputs, plain links).
     */
    function calculateVisualRect(element) {
        const rect = safeGetBoundingClientRect(element);
        // Helper: clip the visual rect to any clipping container between
        // the media child and the focused element (inclusive at both
        // ends). Squarespace`s `a.summary-thumbnail-container` pattern
        // wraps an over-tall `<img>` in an `<div.img-wrapper>` with
        // `overflow: hidden`, all inside the `<a>` (which itself has
        // `overflow: visible`). The visible image is the intersection of
        // the img rect and the img-wrapper rect — NOT the full img rect.
        // Without this clamp the focus ring extends into empty space
        // above/below the visible thumbnail.
        //
        // `mediaChild` is optional: when called from the shrink-to-fit
        // path we already know which child the ring will track; from
        // expand-to-fit we re-discover it. Walking from the child up to
        // (and including) the focused element catches the canonical
        // pattern (inner clipping wrapper) AND the simpler "wrapper itself
        // has overflow: hidden" case in one path.
        const view = element.ownerDocument?.defaultView ?? window;
        const isClipped = (cs) => {
            const isClip = (v) => !!v && v !== 'visible';
            // Happy-dom (test env) doesn`t reliably resolve shorthand
            // `overflow` → longhand `overflow-x` / `overflow-y`. Production
            // browsers populate the longhands so we check both for stable
            // behaviour across environments.
            return isClip(cs.overflowX) || isClip(cs.overflowY) || isClip(cs.overflow);
        };
        const clipToVisibleArea = (visual, mediaChild) => {
            // Walk from the media child up to the focused element (inclusive),
            // intersecting with every element that clips its overflow.
            let left = visual.left;
            let top = visual.top;
            let right = visual.right;
            let bottom = visual.bottom;
            let cursor = mediaChild ?? element;
            let safety = 0;
            while (cursor && safety < 16) {
                try {
                    const cs = view.getComputedStyle(cursor);
                    if (isClipped(cs)) {
                        const cursorRect = safeGetBoundingClientRect(cursor);
                        left = Math.max(left, cursorRect.left);
                        top = Math.max(top, cursorRect.top);
                        right = Math.min(right, cursorRect.right);
                        bottom = Math.min(bottom, cursorRect.bottom);
                    }
                }
                catch {
                    // No window / non-browser env — stop walking.
                    break;
                }
                if (cursor === element)
                    break;
                cursor = getShadowAwareParent(cursor);
                safety++;
            }
            const width = Math.max(0, right - left);
            const height = Math.max(0, bottom - top);
            if (width <= 0 || height <= 0)
                return rect;
            // If no clip changed anything, return the original rect (no
            // floating-point drift from constructing a new DOMRect).
            if (left === visual.left &&
                top === visual.top &&
                right === visual.right &&
                bottom === visual.bottom) {
                return visual;
            }
            return new DOMRect(left, top, width, height);
        };
        // 1) Button-parent expand (runs BEFORE shrink-to-fit). When the
        //    immediate parent is a visually-distinct round/pill container
        //    (non-trivial border-radius + non-transparent background or
        //    visible border) that extends beyond the focused element, treat
        //    the parent as the "visible button" and expand the ring to its
        //    bounds. Pages sometimes wrap a small focusable in a larger
        //    styled container — Squarespace`s "back-to-top" button is the
        //    canonical case: a `<div.back-to-top-link>` styled as a 50×50
        //    white circle (`border-radius: 50%`) with an `<a>` inside
        //    whose box is 50×36 (just the text bounds).
        //
        //    Runs first because if it fires, the visible button bound is
        //    authoritative — shrink-to-fit would otherwise shrink to an
        //    icon inside the button and miss the visible chrome.
        try {
            const parent = element.parentElement;
            if (parent && parent !== element.ownerDocument?.body) {
                const parentRect = safeGetBoundingClientRect(parent);
                const epsExtend = 2;
                const parentExtends = parentRect.left < rect.left - epsExtend ||
                    parentRect.top < rect.top - epsExtend ||
                    parentRect.right > rect.right + epsExtend ||
                    parentRect.bottom > rect.bottom + epsExtend;
                if (parentExtends) {
                    const pcs = view.getComputedStyle(parent);
                    const smallerDim = Math.min(parentRect.width, parentRect.height);
                    const radiusStr = pcs.borderRadius || '0';
                    let isRound = false;
                    if (radiusStr.includes('%')) {
                        isRound = !/^0(\.0+)?%/.test(radiusStr);
                    }
                    else {
                        const radiusPx = parseFloat(radiusStr);
                        if (!Number.isNaN(radiusPx) && smallerDim > 0) {
                            isRound = radiusPx >= smallerDim * 0.25;
                        }
                    }
                    const bg = pcs.backgroundColor || '';
                    const hasOpaqueBg = bg.length > 0 &&
                        bg !== 'transparent' &&
                        !/rgba?\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*0(\.0+)?\s*\)/.test(bg);
                    const borderWidthPx = parseFloat(pcs.borderTopWidth || '0');
                    const hasVisibleBorder = borderWidthPx > 0;
                    const reasonablyButtonSized = parentRect.width <= 320 && parentRect.height <= 320;
                    if (isRound && (hasOpaqueBg || hasVisibleBorder) && reasonablyButtonSized) {
                        return clipToVisibleArea(parentRect, parent);
                    }
                }
            }
        }
        catch {
            // No window / non-browser env — fall through to next strategy.
        }
        // 2) Shrink-to-fit when the focused element is a link/card wrapping
        //    a single media element. Restrict to descendants (not strict
        //    children) because pages routinely wrap `<img>` in an extra
        //    `<span>` or `<picture>` inside the link.
        const mediaSelector = 'img, picture, svg, video, canvas';
        const visibleMedia = [];
        // Bound BOTH the materialization and the per-child getComputedStyle/rect work.
        // Walk descendants lazily via the shared budget-bounded walker (never building a
        // full querySelectorAll NodeList), matching media inline. Only the
        // single-dominant-media case shrinks the ring, so we examine at most
        // MAX_MEDIA_CANDIDATES media elements and stop processing once a second visible
        // one appears — a focused element wrapping a huge media subtree can't make this
        // scan expensive. (calculateVisualRect runs per focus change, not per candidate.)
        const MAX_MEDIA_CANDIDATES = 1000;
        const MAX_MEDIA_SCAN_NODES = 1000;
        let examinedMedia = 0;
        let firstMediaChild = null;
        let firstMediaRect = null;
        let mediaScanDone = false;
        walkElementsBounded(element, { nodes: MAX_MEDIA_SCAN_NODES }, (node) => {
            if (mediaScanDone)
                return false;
            // Per-node isolation (R15-06): matches/getAttribute are attacker-
            // overridable — one throwing descendant must not abort visual-rect
            // calculation for the focused element. A throwing node is non-media.
            try {
                if (!node.matches(mediaSelector))
                    return;
                const child = node;
                const isFirstMedia = firstMediaChild === null;
                firstMediaChild ?? (firstMediaChild = child);
                examinedMedia += 1;
                if (examinedMedia >= MAX_MEDIA_CANDIDATES)
                    mediaScanDone = true;
                // Skip explicitly-hidden children.
                if (child.getAttribute('aria-hidden') === 'true')
                    return mediaScanDone ? false : undefined;
                const childRect = safeGetBoundingClientRect(child);
                if (isFirstMedia)
                    firstMediaRect = childRect;
                if (childRect.width <= 0 || childRect.height <= 0)
                    return mediaScanDone ? false : undefined;
                // Skip children whose computed display/visibility hides them.
                // (Robolectric/jsdom test envs always return 'block', so this
                // is a no-op there but matters in production.)
                try {
                    const cs = (element.ownerDocument?.defaultView ?? window).getComputedStyle(child);
                    if (cs.display === 'none' || cs.visibility === 'hidden') {
                        return mediaScanDone ? false : undefined;
                    }
                }
                catch {
                    // No window / non-browser env — accept the child.
                }
                visibleMedia.push(child);
                if (visibleMedia.length > 1)
                    mediaScanDone = true;
                return mediaScanDone ? false : undefined;
            }
            catch {
                return undefined;
            }
        });
        const onlyVisibleMedia = visibleMedia.length === 1 ? visibleMedia[0] : undefined;
        if (onlyVisibleMedia) {
            const childRect = safeGetBoundingClientRect(onlyVisibleMedia);
            const wrapperArea = Math.max(1, rect.width * rect.height);
            const childArea = childRect.width * childRect.height;
            // Only shrink when the media child dominates the wrapper
            // (≥50% of its area). Keeps icon-plus-label links from
            // shrinking to the icon.
            const dominates = childArea / wrapperArea >= 0.5;
            // Don't shrink if there's significant non-media visible text
            // alongside the image (caption-under-photo cards, etc.).
            const text = getBoundedTextContent(element, 256, 1000).trim();
            const hasSignificantText = text.length > 0;
            if (dominates && !hasSignificantText) {
                return clipToVisibleArea(childRect, onlyVisibleMedia);
            }
        }
        // 2) Expand-to-fit: for elements like logos / image-buttons whose
        //    hit area is smaller than the visual asset, expand outward.
        //    Preserves the original v3.0.1 behaviour for `overflow: visible`
        //    wrappers. When the wrapper clips its overflow (Squarespace
        //    cards etc.), `clipToWrapperIfNeeded` intersects the expanded
        //    rect with the wrapper`s box so the ring doesn`t extend into
        //    empty space outside the visible thumbnail.
        // Expansion must likewise ignore explicitly hidden media. Using the first
        // raw media descendant here previously let an aria-hidden/zero-visibility
        // asset drag the focus ring away from the visible control.
        const visualChild = visibleMedia[0] ?? null;
        if (visualChild) {
            const childRect = visualChild === firstMediaChild && firstMediaRect
                ? firstMediaRect
                : safeGetBoundingClientRect(visualChild);
            if (childRect.width > rect.width ||
                childRect.height > rect.height ||
                childRect.left < rect.left ||
                childRect.top < rect.top) {
                return clipToVisibleArea(childRect, visualChild);
            }
        }
        // 4) Scroll-overflow expand: when the element`s rendered content
        //    is taller / wider than its box AND the element renders that
        //    overflow (`overflow: visible`), grow the ring to cover the
        //    overflowing pixels. Squarespace`s "TOP" button is the
        //    canonical case (`<a>` with `display: block`, `line-height:
        //    12px` + `padding-top: 4px` for a 12 px font — the descender
        //    of "P" pushes 2 px past the box).
        //
        //    Skipped for inline (and inline-table/contents) elements:
        //    `scrollWidth`/`scrollHeight` are not well-defined on inline
        //    boxes and tend to report the nearest block ancestor`s
        //    scrollable area, which is unrelated to the element`s own
        //    visible bounds. Without this gate, the ring on an inline
        //    `<a>` like Squarespace footer`s "Privacy" link expands to
        //    ~2× width × 2× height because the parent `<p>` reports
        //    scrollWidth/Height inherited from the block context.
        try {
            const cs = view.getComputedStyle(element);
            const display = cs.display || '';
            const overflowMakesSense = display !== 'inline' && display !== 'inline-table' && display !== 'contents';
            const overflowsBox = overflowMakesSense &&
                ((element.scrollWidth > 0 && element.scrollWidth > element.clientWidth) ||
                    (element.scrollHeight > 0 && element.scrollHeight > element.clientHeight));
            // Only meaningful when the element actually renders its overflow.
            // (`scrollHeight > clientHeight` on `overflow: hidden` means the
            // overflow is clipped and not visible — leave the ring at the box.)
            const showsOverflow = !isClipped(cs);
            if (overflowsBox && showsOverflow) {
                // Build an expanded rect that absorbs the overflow. Overflow
                // direction is determined by writing mode — but for the LTR
                // top-to-bottom case (the only one we`ve seen in the wild),
                // overflow grows down and right from the box`s top-left.
                const dx = Math.max(0, element.scrollWidth - element.clientWidth);
                const dy = Math.max(0, element.scrollHeight - element.clientHeight);
                const expanded = new DOMRect(rect.left, rect.top, rect.width + dx, rect.height + dy);
                return clipToVisibleArea(expanded, element);
            }
        }
        catch {
            // No window / non-browser env — fall back to plain box rect.
        }
        return rect;
    }
    /**
     * Update geometry properties for a focusable entry.
     * Calculates bounding rect, center point, and scroll container.
     */
    function updateEntryGeometry(entry, state) {
        if (!entry || !entry.element || typeof entry.element.getBoundingClientRect !== 'function') {
            return null;
        }
        // Use the base bounding rect for navigation logic (center points, distance, edges).
        // Visual expansion (logos, image-buttons) only affects the overlay rect via
        // calculateVisualRect; navigation distances stay anchored to the real target.
        const rect = safeGetBoundingClientRect(entry.element);
        entry.left = rect.left;
        entry.top = rect.top;
        entry.right = rect.right;
        entry.bottom = rect.bottom;
        entry.width = rect.width;
        entry.height = rect.height;
        entry.centerX = rect.left + rect.width / 2;
        entry.centerY = rect.top + rect.height / 2;
        entry.rect = rect;
        entry.scrollKey = resolveScrollKey(entry.element, state);
        return entry;
    }
    /**
     * Check if a rect is visible within viewport with optional margin.
     */
    function isRectVisible(rect, margin) {
        if (!rect) {
            return false;
        }
        const m = Math.max(0, margin || 0);
        const horizontalVisible = rect.right >= -m && rect.left <= window.innerWidth + m;
        const verticalVisible = rect.bottom >= -m && rect.top <= window.innerHeight + m;
        return horizontalVisible && verticalVisible;
    }

    /**
     * Runtime & platform detection.
     *
     * GeckoView can run this bundle either:
     *  - As a WebExtension content script (browser/chrome runtime APIs available)
     *  - As an injected script (no extension runtime APIs)
     *
     * Other hosts (ReactNative WebView, iOS WKWebView, Android WebView) expose
     * different globals — {@link detectPlatform} returns a discriminated enum so
     * the messaging factory can pick the right adapter.
     */
    function globalHost() {
        return globalThis;
    }
    // ---------------------------------------------------------------------------
    // Fine-grained runtime context (consumed by state / debug HUD)
    // ---------------------------------------------------------------------------
    /**
     * Build a detailed runtime-context object used by the debug HUD and the
     * {@link formatRuntimeLabel} instrumentation.
     */
    function detectRuntimeContext() {
        const g = globalHost();
        const hasBrowser = typeof g.browser !== 'undefined' && !!g.browser;
        const hasChrome = typeof g.chrome !== 'undefined' && !!g.chrome;
        const runtime = g.browser?.runtime ?? g.chrome?.runtime;
        const canConnect = typeof runtime?.connect === 'function';
        const canSendMessage = typeof runtime?.sendMessage === 'function';
        // If either browser/chrome exists, treat this as WebExtension mode.
        const mode = hasBrowser || hasChrome ? 'webextension' : 'injected';
        return { mode, hasBrowser, hasChrome, canConnect, canSendMessage };
    }
    function formatRuntimeLabel(context) {
        if (context.mode === 'webextension') {
            const bridge = context.canSendMessage ? 'bridge:on' : 'bridge:off';
            return `WebExtension (${bridge})`;
        }
        return 'Injected (no bridge)';
    }

    /**
     * Shared installation identity helpers.
     *
     * Content scripts can be re-injected into isolated JavaScript worlds. Those
     * worlds cannot coordinate through window/module state, but they share the DOM,
     * so the active installation id is stamped on `documentElement`. Event and
     * observer callbacks use this module to keep stale worlds inert without creating
     * import cycles back into the navigation layer.
     */
    const HANDLER_ID_ATTR = 'data-spatnav-handler-id';
    /**
     * Per-world memory of whether this JavaScript world has ever observed an
     * installation stamp. Isolated content-script worlds cannot coordinate through
     * window/module state, but each world gets its own copy of this module — so
     * this flag is correctly per-world in production. It distinguishes "never
     * stamped" (library consumers, unit fixtures — no competing world exists)
     * from "a stamp existed and is now gone". The latter is page tampering or a
     * document swap: a hostile page could otherwise delete the DOM stamp to
     * revive every stale isolated-world handler at once, defeating the exact-
     * match guard. Failing closed is safe because the page can only degrade its
     * own navigation, and the current installation's pageshow repair path
     * re-stamps the document on the next genuine lifecycle event.
     */
    let stampEverObserved = false;
    /**
     * Permanent supersession latch, keyed per installation id. The stamp is
     * page-readable, so a hostile page can record an active id and REWRITE it
     * later — selectively reviving the stale world it belongs to (exact match
     * passes) while the current world goes inert. Once an id has been observed
     * as superseded — a stamp belonging to a DIFFERENT installation was present
     * — that id must never become current again no matter what the page writes
     * into the DOM afterwards. Legitimate re-stamping always uses the world's
     * OWN id (see the pageshow repair path in main.ts), so the latch never
     * engages for the active installation. The latch is keyed rather than
     * module-global because same-world re-injection shares this module between
     * the stale and current installations: the stale one's supersession must
     * not brick the current one.
     */
    const supersededIds = new Set();
    /**
     * Ids this world has positively verified as the active stamped installation at
     * least once. Bootstrapped synchronously in `attachHandlers` immediately after
     * stamping — the write+read cannot be interleaved by page script, so that one
     * observation is guaranteed genuine. The pageshow repair path uses this to
     * decide whether re-stamping is legitimate: a world that was never verifiably
     * active has no business reviving itself into the document.
     */
    const selfVerifiedIds = new Set();
    /**
     * Whether this world may re-stamp `handlerId` into the document after a
     * genuine lifecycle event (GeckoView document swap on pageshow). Re-stamping
     * is a resurrection channel, so it is gated harder than passive observation:
     * the id must be currently valid, must never have been superseded, and must
     * have been positively verified as the active installation at least once.
     * Residual (documented in SECURITY.md): DOM-only identity cannot resist a
     * page that rewrites the stamp to a recorded stale id before the stale world
     * ever observes the foreign stamp — such a world never latches and still
     * believes itself current. The impact is bounded because every competing
     * world is the same extension code, the atomic per-event keydown lock keeps
     * handling single-owner, and the page can already deny navigation outright
     * by deleting the stamp. Closing the residual requires a page-inaccessible
     * ordering channel (e.g. a background-issued generation nonce), which is a
     * protocol change deferred deliberately.
     */
    function mayRepairInstallation(handlerId) {
        if (handlerId === 0 || !Number.isFinite(handlerId))
            return false;
        if (supersededIds.has(handlerId))
            return false;
        return selfVerifiedIds.has(handlerId);
    }
    /** Returns true when `handlerId` is still the active DOM-stamped installation. */
    function isCurrentInstall(handlerId) {
        // Exactly-zero means the state never participated in stamped content-script
        // installation (unit tests and non-extension library consumers). Such users
        // have no stale isolated-world duplicate to guard against, so observers stay
        // active rather than self-disconnecting before `attachHandlers()` runs. The
        // comparison is deliberately not a falsy check: a malformed id (NaN) must
        // fail closed through the stamp comparison below, never bypass it.
        if (handlerId === 0)
            return true;
        // Non-finite ids are never legitimately generated (the counter parse is
        // validated in attachHandlers), so one can only arrive through corruption.
        // Fail closed unconditionally: a NaN id must never match even a "NaN"
        // stamp, or the falsy-bypass class of bug returns through the back door.
        if (!Number.isFinite(handlerId))
            return false;
        if (supersededIds.has(handlerId))
            return false;
        try {
            const stamped = document.documentElement.getAttribute(HANDLER_ID_ATTR);
            if (stamped !== null) {
                stampEverObserved = true;
                if (stamped !== String(handlerId)) {
                    // Another installation owns the document. Latch it: the page
                    // can rewrite the stamp at will, so a transient mismatch must
                    // never be reversible by stamp replay.
                    supersededIds.add(handlerId);
                    return false;
                }
                selfVerifiedIds.add(handlerId);
                return true;
            }
            // Absent stamp. Library consumers and most unit fixtures never stamp
            // an installation, so an absent stamp with no observed history means
            // no competing content-script world rather than disabled observers.
            // Once this world has observed any stamp, its disappearance means the
            // page removed it — exact matching can never re-validate, so fail
            // closed and keep every stamped world inert.
            return !stampEverObserved;
        }
        catch {
            return false;
        }
    }

    /**
     * Overlay management for GeckoView Spatial Navigation System
     *
     * Creates and manages Shadow DOM overlay for visual focus indicators.
     * Includes main focus overlay and directional preview elements.
     */
    const log$f = createLogger('Overlay');
    /**
     * Returns true when build-time DEBUG is on or runtime opt-in is set.
     *
     * The runtime check is gated on the build-time `DEBUG` constant so that
     * production bundles cannot be flipped into debug mode by a malicious
     * page setting `window.SPATIAL_NAV_DEBUG = true`. Debug mode exposes
     * runtime labels, a HUD, and focus element descriptions — not sensitive
     * in isolation, but a page under attack should not be able to enumerate
     * overlay state regardless.
     */
    function isDebugActive() {
        if (typeof window === 'undefined')
            return false;
        const w = window;
        return w.SPATIAL_NAV_DEBUG === true || w.flutterSpatialNavDebug === true;
    }
    // Constants
    const styleId = 'spatnav-focus-styles';
    const overlayHostId = 'spatnav-focus-host';
    const focusOverlayId = 'spatnav-focus-overlay';
    const overlayLabelId = 'spatnav-focus-label';
    const debugHudId = 'spatnav-debug-hud';
    const themeAttr = 'data-spatnav-theme';
    const runtimeAttr = 'data-spatnav-runtime';
    const MAX_LAYER_Z_INDEX = 2147483644; // CSS max minus headroom for label/HUD layers.
    function clampConfigNumber(value, min, max, fallback) {
        if (typeof value !== 'number' || !Number.isFinite(value))
            return fallback;
        return Math.min(Math.max(value, min), max);
    }
    function overlayZIndex(config) {
        return clampConfigNumber(config.overlayZIndex, 1, MAX_LAYER_Z_INDEX, MAX_LAYER_Z_INDEX);
    }
    function safeAreaMargin(config) {
        return clampConfigNumber(config?.safeAreaMargin, 0, 200, 0);
    }
    function outlineWidth(config) {
        return clampConfigNumber(config.outlineWidth, 1, 20, 3);
    }
    function outlineOffset(config) {
        return clampConfigNumber(config.outlineOffset, 0, 50, 3);
    }
    /**
     * Ensure CSS styles are injected into document head.
     * Removes default focus outlines since Shadow DOM provides visual indicator.
     */
    function ensureStyles(_config) {
        const css = `
/* GeckoView Spatial Nav: Shadow DOM overlay provides focus indicator */
*:focus,
*:focus-visible,
*:focus-within,
a:focus, a:focus-visible,
a:link:focus, a:visited:focus, a:hover:focus, a:active:focus,
button:focus, button:focus-visible,
input:focus, input:focus-visible,
select:focus, textarea:focus,
[tabindex]:focus, [tabindex]:focus-visible,
[contenteditable]:focus,
body *:focus, body *:focus-visible {
    outline: none !important;
    outline-width: 0 !important;
    outline-style: none !important;
    outline-color: transparent !important;
    box-shadow: none !important;
    -webkit-focus-ring-color: transparent !important;
    -webkit-tap-highlight-color: transparent !important;
}
/* Also suppress Firefox-specific focus rings */
*::-moz-focus-inner {
    border: 0 !important;
}

/* Spatial navigation press feedback */
.spatnav-pressed {
    transform: scale(0.97) !important;
    transition: transform 0.09s ease-out !important;
    will-change: transform;
}
@media (prefers-reduced-motion: reduce) {
    .spatnav-pressed {
        transition: none !important;
        transform: none !important;
    }
}
`;
        let style = document.getElementById(styleId);
        if (!style) {
            style = document.createElement('style');
            style.id = styleId;
            document.head.appendChild(style);
        }
        style.textContent = css;
    }
    /**
     * Apply a validated runtime config update to an existing overlay without
     * destroying transient focus/preview state. The shadow stylesheet carries all
     * visual config values; the host only needs its layer and theme refreshed.
     */
    function refreshOverlayConfig(config, state) {
        const host = state.overlayHost;
        if (!host)
            return;
        host.style.zIndex = String(overlayZIndex(config));
        host.setAttribute(themeAttr, config.overlayTheme || 'default');
        const shadowStyle = host.shadowRoot?.querySelector('style');
        if (shadowStyle) {
            shadowStyle.textContent = generateShadowCSS(config);
        }
    }
    /**
     * Create or retrieve the Shadow DOM overlay host.
     * Sets up focus overlay and preview layer with CSS transitions.
     */
    function ensureOverlay(config, state) {
        if (!document.body) {
            return;
        }
        // Always remove and recreate to ensure clean state
        let host = document.getElementById(overlayHostId);
        if (host) {
            host.remove();
        }
        host = document.createElement('div');
        host.id = overlayHostId;
        host.style.cssText = `position: fixed; top: 0; left: 0; width: 100%; height: 100%; pointer-events: none; z-index: ${overlayZIndex(config)}`;
        host.setAttribute(themeAttr, config.overlayTheme || 'default');
        // Decorative — focus is communicated via the actual focused element. The
        // overlay is purely visual chrome and should NOT be announced by AT.
        host.setAttribute('role', 'presentation');
        host.setAttribute('aria-hidden', 'true');
        // Visibility-gate attributes are EXTENSION-authoritative (v3.3.0): the
        // `:host([data-modality][data-ring])` reveal in `generateShadowCSS`
        // used to depend on the WRAPPER writing these via a `javascript:` URL
        // load, which page CSP (YouTube's Trusted-Types policy) can block —
        // leaving the gate permanently absent. Stamping them here, from the
        // extension's own modality state, makes the gate work on every page
        // with no host round-trip. Wrapper writes of the same attributes stay
        // harmless: both writers derive from the same physical input events.
        host.setAttribute('data-modality', state.lastReportedModality || 'touch');
        host.setAttribute('data-ring', 'hidden');
        document.body.appendChild(host);
        const shadow = host.attachShadow({ mode: 'open' });
        const shadowStyle = document.createElement('style');
        shadowStyle.textContent = generateShadowCSS(config);
        shadow.appendChild(shadowStyle);
        // Preview layer for directional indicators
        const previewLayer = document.createElement('div');
        previewLayer.id = 'focus-preview-layer';
        shadow.appendChild(previewLayer);
        // Main focus overlay
        const overlay = document.createElement('div');
        overlay.id = focusOverlayId;
        overlay.style.display = 'none';
        overlay.style.transform = 'translate3d(0, 0, 0)';
        shadow.appendChild(overlay);
        // Focus label (debug mode only)
        const focusLabel = document.createElement('div');
        focusLabel.id = overlayLabelId;
        const labelText = document.createElement('span');
        labelText.className = 'sn-label-text';
        const labelRuntime = document.createElement('span');
        labelRuntime.className = 'sn-label-badge sn-label-runtime';
        const labelSuppressed = document.createElement('span');
        labelSuppressed.className = 'sn-label-badge sn-label-suppressed';
        focusLabel.appendChild(labelText);
        focusLabel.appendChild(labelRuntime);
        focusLabel.appendChild(labelSuppressed);
        shadow.appendChild(focusLabel);
        // Debug HUD (visible only when debug runtime opt-in is active)
        const hud = document.createElement('div');
        hud.id = debugHudId;
        hud.style.display = 'none';
        shadow.appendChild(hud);
        // Update state references
        const overlayRef = host.shadowRoot?.getElementById(focusOverlayId);
        if (overlayRef) {
            state.overlay = overlayRef;
            updateRuntimeLabel(state);
            updateDebugHud(state);
        }
        else {
            log$f.error('failed to get overlay reference from shadow DOM');
        }
        if (host.shadowRoot) {
            const previewRef = host.shadowRoot.getElementById('focus-preview-layer');
            if (previewRef) {
                state.previewLayer = previewRef;
                // The old preview children were removed with the old host. Do not
                // leave references to detached nodes for ensurePreviewElements().
                state.previewElements = null;
            }
        }
        state.overlayHost = host;
    }
    function updateRuntimeLabel(state) {
        if (!state.overlay)
            return;
        // Only show the runtime label in debug mode.
        /* c8 ignore next */ // production bundles fold the build-time DEBUG gate to a literal early return
        if (!isDebugActive()) {
            state.overlay.removeAttribute(runtimeAttr);
            return;
        }
        const runtime = state.runtime;
        if (!runtime) {
            state.overlay.removeAttribute(runtimeAttr);
            return;
        }
        const label = formatRuntimeLabel(runtime);
        state.overlay.setAttribute(runtimeAttr, label);
    }
    function updateDebugHud(state) {
        const shadow = state.overlayHost?.shadowRoot;
        if (!shadow)
            return;
        const hud = shadow.getElementById(debugHudId);
        if (!hud)
            return;
        /* c8 ignore next */ // production bundles fold the build-time DEBUG gate to a literal early return
        if (!isDebugActive()) {
            hud.style.display = 'none';
            return;
        }
        const runtime = state.runtime ? formatRuntimeLabel(state.runtime) : 'unknown';
        const suppressed = state.overlaySuppressed ? 'suppressed' : 'active';
        hud.textContent = `SpatialNav · ${runtime} · ${suppressed}`;
        const safe = safeAreaMargin(state.config);
        hud.style.left = safe + 8 + 'px';
        hud.style.top = safe + 8 + 'px';
        hud.style.display = 'block';
    }
    function safeAttrString(element, name) {
        // getAttribute is attacker-overridable per element (R17-09): a throwing or
        // non-string return degrades to absent rather than breaking .slice/.trim.
        try {
            const v = element.getAttribute(name);
            return typeof v === 'string' ? v : null;
        }
        catch {
            return null;
        }
    }
    function getElementLabelText(element) {
        // Every attribute source is capped BEFORE use, not just after: this debug
        // path still runs on low-power hardware, and multi-megabyte attribute
        // strings are attacker-controlled input.
        const ATTR_TEXT_MAX = 256;
        const ariaLabel = safeAttrString(element, 'aria-label')?.slice(0, ATTR_TEXT_MAX).trim();
        if (ariaLabel)
            return ariaLabel;
        const ariaLabelledBy = safeAttrString(element, 'aria-labelledby')?.slice(0, 512).trim();
        if (ariaLabelledBy) {
            const ids = ariaLabelledBy.split(/\s+/).filter(Boolean).slice(0, 8);
            for (const id of ids) {
                const labelEl = document.getElementById(id);
                // Bounded extraction even though this path is debug-gated: debug
                // builds run on the same low-power hardware, and full textContent
                // materialization turned every focus move into a multi-megabyte
                // copy when labels pointed at a huge container.
                if (!labelEl)
                    continue;
                const text = getBoundedTextContent(labelEl, 256, 64).trim();
                if (text)
                    return text;
            }
        }
        const title = safeAttrString(element, 'title')?.slice(0, ATTR_TEXT_MAX).trim();
        if (title)
            return title;
        const alt = safeAttrString(element, 'alt')?.slice(0, ATTR_TEXT_MAX).trim();
        if (alt)
            return alt;
        const text = getBoundedTextContent(element, 256, 64).replace(/\s+/g, ' ').trim();
        if (text)
            return text;
        const role = safeAttrString(element, 'role')?.slice(0, 64).trim();
        if (role)
            return role;
        try {
            return typeof element.tagName === 'string' ? element.tagName.toLowerCase() : '';
        }
        catch {
            return '';
        }
    }
    function truncateLabel(text, maxChars) {
        if (!text)
            return '';
        const normalized = text.replace(/\s+/g, ' ').trim();
        if (normalized.length <= maxChars)
            return normalized;
        return normalized.slice(0, Math.max(0, maxChars - 1)).trimEnd() + '…';
    }
    function updateFocusLabel(state, focusedElement, overlayRect) {
        const shadow = state.overlayHost?.shadowRoot;
        if (!shadow)
            return;
        const label = shadow.getElementById(overlayLabelId);
        if (!label)
            return;
        /* c8 ignore next */ // production bundles fold the build-time DEBUG gate to a literal early return
        if (!isDebugActive()) {
            label.classList.remove('visible');
            return;
        }
        const textEl = label.querySelector('.sn-label-text');
        const runtimeEl = label.querySelector('.sn-label-runtime');
        const suppressedEl = label.querySelector('.sn-label-suppressed');
        const raw = getElementLabelText(focusedElement);
        const text = truncateLabel(raw, 48);
        if (textEl) {
            textEl.textContent = text;
            textEl.setAttribute('title', raw);
        }
        if (runtimeEl) {
            const runtime = state.runtime ? formatRuntimeLabel(state.runtime) : 'unknown';
            runtimeEl.textContent = runtime;
            runtimeEl.style.display = runtime ? '' : 'none';
        }
        if (suppressedEl) {
            suppressedEl.textContent = state.overlaySuppressed ? 'suppressed' : '';
            suppressedEl.style.display = state.overlaySuppressed ? '' : 'none';
        }
        // Position inside the overlay, with a small inset. Clamp to viewport.
        const inset = 6;
        const safe = safeAreaMargin(state.config);
        const maxLeft = Math.max(0, (window?.innerWidth ?? 0) - safe - 1);
        const maxTop = Math.max(0, (window?.innerHeight ?? 0) - safe - 1);
        const left = Math.min(Math.max(safe, overlayRect.left + inset), maxLeft);
        const top = Math.min(Math.max(safe, overlayRect.top + inset), maxTop);
        label.style.left = left + 'px';
        label.style.top = top + 'px';
        // Keep label reasonably sized, favoring the overlay width.
        const maxWidth = Math.min(Math.max(120, overlayRect.width - inset * 2), Math.max(120, (window?.innerWidth ?? 0) - safe * 2 - inset * 2));
        label.style.maxWidth = maxWidth + 'px';
        label.classList.add('visible');
    }
    /**
     * Clamp a parsed integer channel to [0, 255]. NaN becomes the fallback.
     *
     * Centralizing this guarantees every RGB component we interpolate into CSS
     * is a structurally-inert integer — template concatenation cannot escape
     * the declaration because the only characters emitted are digits.
     */
    function clampByte(n, fallback) {
        if (!Number.isFinite(n))
            return fallback;
        return Math.max(0, Math.min(255, Math.round(n)));
    }
    /**
     * Parse a color string to RGB. Accepts:
     *   - `#rgb` / `#rrggbb` hex
     *   - `rgb(r, g, b)` / `rgba(r, g, b, a)`
     *   - `"r, g, b"` comma-separated triple (the format used for `disabledColor`)
     *
     * The return value is three validated integers, so callers interpolating
     * `${rgb.r}` into a CSS template cannot leak attacker-controlled characters.
     */
    function parseColor(color, fallback = { r: 21, g: 101, b: 192 }) {
        if (!color || typeof color !== 'string') {
            return fallback;
        }
        if (color.startsWith('#')) {
            const hex = color.slice(1);
            if (hex.length === 3) {
                return {
                    r: clampByte(parseInt(hex.slice(0, 1) + hex.slice(0, 1), 16), fallback.r),
                    g: clampByte(parseInt(hex.slice(1, 2) + hex.slice(1, 2), 16), fallback.g),
                    b: clampByte(parseInt(hex.slice(2, 3) + hex.slice(2, 3), 16), fallback.b),
                };
            }
            else if (hex.length === 6) {
                return {
                    r: clampByte(parseInt(hex.slice(0, 2), 16), fallback.r),
                    g: clampByte(parseInt(hex.slice(2, 4), 16), fallback.g),
                    b: clampByte(parseInt(hex.slice(4, 6), 16), fallback.b),
                };
            }
            return fallback;
        }
        const rgbMatch = color.match(/^\s*rgba?\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
        if (rgbMatch) {
            return {
                r: clampByte(parseInt(rgbMatch[1] ?? '', 10), fallback.r),
                g: clampByte(parseInt(rgbMatch[2] ?? '', 10), fallback.g),
                b: clampByte(parseInt(rgbMatch[3] ?? '', 10), fallback.b),
            };
        }
        // "r, g, b" comma-separated triple — the historical `disabledColor` format.
        const tripleMatch = color.match(/^\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*$/);
        if (tripleMatch) {
            return {
                r: clampByte(parseInt(tripleMatch[1] ?? '', 10), fallback.r),
                g: clampByte(parseInt(tripleMatch[2] ?? '', 10), fallback.g),
                b: clampByte(parseInt(tripleMatch[3] ?? '', 10), fallback.b),
            };
        }
        return fallback;
    }
    /**
     * Generate Shadow DOM CSS for overlay and previews.
     *
     * @internal — exported for tests only. The adversarial test in
     * `__tests__/overlay-css.test.ts` exercises the CSS-injection guard on
     * `disabledColor` and friends.
     */
    function generateShadowCSS(config) {
        let rgb = parseColor(config.color);
        // Auto-adjust for dark mode
        const isDarkMode = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
        if (isDarkMode) {
            const luminance = (0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b) / 255;
            if (luminance < 0.5) {
                rgb = {
                    r: Math.min(255, Math.round(rgb.r * 1.3)),
                    g: Math.min(255, Math.round(rgb.g * 1.3)),
                    b: Math.min(255, Math.round(rgb.b * 1.3)),
                };
            }
        }
        const colorBase = `${rgb.r}, ${rgb.g}, ${rgb.b}`;
        const zIndex = overlayZIndex(config);
        const previewZIndex = zIndex - 1;
        const arrowScale = clampConfigNumber(config.arrowScale, 0.1, 4, 1.0);
        const arrowWidth = Math.round(8 * arrowScale);
        const arrowLength = Math.round(12 * arrowScale);
        // Parse `disabledColor` through the same validator as `color` so attacker-
        // controlled CSS cannot break out of the `:host` declaration. The parser
        // returns three integers; concatenating them is structurally safe.
        const disabledRGB = parseColor(config.disabledColor, { r: 128, g: 128, b: 128 });
        const disabledColor = `${disabledRGB.r}, ${disabledRGB.g}, ${disabledRGB.b}`;
        return [
            ':host {',
            `  --sn-focus-rgb: ${colorBase};`,
            `  --sn-disabled-rgb: ${disabledColor};`,
            `  --arrow-width: ${arrowWidth}px;`,
            `  --arrow-length: ${arrowLength}px;`,
            `  --sn-scrim-alpha: ${clampConfigNumber(config.overlayScrimOpacity, 0, 1, 0.06)};`,
            `  --sn-glow-alpha: ${clampConfigNumber(config.overlayGlowOpacity, 0, 1, 0.35)};`,
            `  --sn-glow-blur: ${clampConfigNumber(config.overlayGlowBlur, 0, 64, 14)}px;`,
            `  --sn-inner-glow-alpha: ${clampConfigNumber(config.overlayInnerGlowOpacity, 0, 1, 0.16)};`,
            '  --sn-label-bg: rgba(0, 0, 0, 0.62);',
            '  --sn-label-fg: rgba(255, 255, 255, 0.92);',
            '  --sn-label-muted: rgba(255, 255, 255, 0.72);',
            '}',
            `:host([${themeAttr}="high-contrast"]) {`,
            '  --sn-scrim-alpha: 0.14;',
            '  --sn-glow-alpha: 0.55;',
            '  --sn-glow-blur: 18px;',
            '  --sn-inner-glow-alpha: 0.22;',
            '  --sn-label-bg: rgba(0, 0, 0, 0.78);',
            '}',
            `#${focusOverlayId} {`,
            '  position: fixed;',
            '  pointer-events: none;',
            '  overflow: visible;',
            '  will-change: left, top, width, height, border-radius, opacity, transform;',
            // Position properties (left/top/width/height/border-radius) are
            // NOT transitioned: every position write happens during either
            // a navigation move (jumps to a new focusable) or scroll-
            // tracking (page smooth-scrolls, ring must follow 1:1). In
            // both cases the apparent motion is dominated by the page or
            // the focus jump, NOT by an easing curve — adding a 140ms
            // position transition produced a visible "ring slides off and
            // returns to settle" lag against the actual element motion.
            // Opacity + transform stay transitioned so fade-in / fade-out
            // and the show-scale pop-in remain smooth.
            '  transition: opacity 0.12s ease-out, transform 0.12s ease-out;',
            `  outline: ${outlineWidth(config)}px solid rgb(var(--sn-focus-rgb));`,
            `  outline-offset: ${outlineOffset(config)}px;`,
            `  background-color: rgba(var(--sn-focus-rgb), var(--sn-scrim-alpha));`,
            `  box-shadow: 0 0 var(--sn-glow-blur) rgba(var(--sn-focus-rgb), var(--sn-glow-alpha)), inset 0 0 0 1px rgba(var(--sn-focus-rgb), var(--sn-inner-glow-alpha));`,
            '  border-radius: 8px;',
            '  box-sizing: border-box;',
            `  z-index: ${zIndex};`,
            '  opacity: 0;',
            '}',
            `#${overlayLabelId} {`,
            '  position: fixed;',
            '  pointer-events: none;',
            `  z-index: ${zIndex + 2};`,
            '  padding: 4px 8px;',
            '  border-radius: 999px;',
            '  background: var(--sn-label-bg);',
            '  color: var(--sn-label-fg);',
            '  font: 12px/1.2 system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif;',
            '  letter-spacing: 0.2px;',
            '  display: flex;',
            '  gap: 6px;',
            '  align-items: center;',
            '  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.28);',
            '  opacity: 0;',
            '  transform: translate3d(0, 0, 0);',
            '  transition: opacity 0.12s ease-out, transform 0.12s ease-out;',
            '}',
            `#${overlayLabelId}.visible {`,
            '  opacity: 1;',
            '}',
            `#${overlayLabelId} .sn-label-text {`,
            '  min-width: 0;',
            '  overflow: hidden;',
            '  text-overflow: ellipsis;',
            '  white-space: nowrap;',
            '}',
            `#${overlayLabelId} .sn-label-badge {`,
            '  padding: 1px 6px;',
            '  border-radius: 999px;',
            '  font: 10px/1.2 ui-monospace, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;',
            '  background: rgba(255, 255, 255, 0.14);',
            '  color: var(--sn-label-muted);',
            '  white-space: nowrap;',
            '}',
            `#${overlayLabelId} .sn-label-suppressed {`,
            '  background: rgba(255, 64, 64, 0.22);',
            '  color: rgba(255, 220, 220, 0.95);',
            '}',
            `#${debugHudId} {`,
            '  position: fixed;',
            '  pointer-events: none;',
            '  display: none;',
            `  z-index: ${zIndex + 3};`,
            '  left: 8px;',
            '  top: 8px;',
            '  padding: 4px 8px;',
            '  border-radius: 999px;',
            '  background: rgba(0, 0, 0, 0.58);',
            '  color: rgba(255, 255, 255, 0.9);',
            '  font: 11px/1.2 ui-monospace, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;',
            '  letter-spacing: 0.2px;',
            '  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.22);',
            '}',
            `#${focusOverlayId}.visible {`,
            '  opacity: 1;',
            '}',
            // `.snap` is applied for one frame by `showOverlay` when the
            // new position is a big jump (cross-viewport navigation). The
            // overlay snaps to the new coords without animating through
            // the empty intervening space, then the transition is
            // restored for subsequent scroll-tracking updates.
            `#${focusOverlayId}.snap {`,
            '  transition: none !important;',
            '}',
            `#${focusOverlayId}.click-animate {`,
            '  transform: scale(0.96) !important;',
            '  transition: transform 0.09s ease-out !important;',
            '}',
            '#focus-preview-layer {',
            '  position: fixed;',
            '  inset: 0;',
            '  pointer-events: none;',
            `  z-index: ${previewZIndex};`,
            '}',
            '.focus-preview {',
            '  position: fixed;',
            '  pointer-events: none;',
            `  border: 1px solid rgba(var(--sn-focus-rgb), 0.4);`,
            `  background-color: rgba(var(--sn-focus-rgb), 0.10);`,
            '  border-radius: 999px;',
            '  opacity: 0;',
            '  transform: translate3d(0, 0, 0);',
            '  transition: opacity 0.16s cubic-bezier(0.4, 0.0, 0.2, 1), transform 0.16s cubic-bezier(0.4, 0.0, 0.2, 1);',
            '}',
            '.focus-preview.show {',
            '  opacity: 0.92;',
            '}',
            '.focus-preview.disabled {',
            `  border: 2px solid rgba(var(--sn-disabled-rgb), 0.7);`,
            `  background-color: rgba(var(--sn-disabled-rgb), 0.2);`,
            '}',
            '.focus-preview.disabled.show {',
            '  opacity: 0.9;',
            '  animation: focusPreviewPulse 0.32s ease-out;',
            '}',
            '@keyframes focusPreviewPulse {',
            '  0% { opacity: 0; transform: translate3d(0, 0, 0) scale(0.85); }',
            '  55% { opacity: 0.9; }',
            '  100% { opacity: 0; transform: translate3d(0, 0, 0) scale(1.08); }',
            '}',
            '@keyframes focusPulse {',
            '  0% { box-shadow: 0 0 0 0 rgba(var(--sn-focus-rgb, 21, 101, 192), 0.6); }',
            '  70% { box-shadow: 0 0 0 12px rgba(var(--sn-focus-rgb, 21, 101, 192), 0); }',
            '  100% { box-shadow: 0 0 0 0 rgba(var(--sn-focus-rgb, 21, 101, 192), 0); }',
            '}',
            `#${focusOverlayId}.pulse {`,
            '  animation: focusPulse 0.6s ease-out;',
            '}',
            '.focus-preview-arrow {',
            '  position: absolute;',
            '  width: 0;',
            '  height: 0;',
            '  opacity: 0;',
            '  transition: opacity 0.24s cubic-bezier(0.4, 0.0, 0.2, 1);',
            '}',
            '.focus-preview.show .focus-preview-arrow {',
            '  opacity: 1;',
            '}',
            '.focus-preview-right .focus-preview-arrow {',
            '  top: 50%;',
            '  left: 50%;',
            '  transform: translate(-50%, -50%);',
            `  border-top: var(--arrow-width) solid transparent;`,
            `  border-bottom: var(--arrow-width) solid transparent;`,
            `  border-left: var(--arrow-length) solid rgba(var(--sn-focus-rgb), 0.95);`,
            '}',
            '.focus-preview-left .focus-preview-arrow {',
            '  top: 50%;',
            '  left: 50%;',
            '  transform: translate(-50%, -50%);',
            `  border-top: var(--arrow-width) solid transparent;`,
            `  border-bottom: var(--arrow-width) solid transparent;`,
            `  border-right: var(--arrow-length) solid rgba(var(--sn-focus-rgb), 0.95);`,
            '}',
            '.focus-preview-down .focus-preview-arrow {',
            '  top: 50%;',
            '  left: 50%;',
            '  transform: translate(-50%, -50%);',
            `  border-left: var(--arrow-width) solid transparent;`,
            `  border-right: var(--arrow-width) solid transparent;`,
            `  border-top: var(--arrow-length) solid rgba(var(--sn-focus-rgb), 0.95);`,
            '}',
            '.focus-preview-up .focus-preview-arrow {',
            '  top: 50%;',
            '  left: 50%;',
            '  transform: translate(-50%, -50%);',
            `  border-left: var(--arrow-width) solid transparent;`,
            `  border-right: var(--arrow-width) solid transparent;`,
            `  border-bottom: var(--arrow-length) solid rgba(var(--sn-focus-rgb), 0.95);`,
            '}',
            '@media (prefers-reduced-motion: reduce) {',
            `  #${focusOverlayId},`,
            '  .focus-preview,',
            `  #${overlayLabelId},`,
            '  .focus-preview-arrow {',
            '    transition: none;',
            '  }',
            `  #${focusOverlayId}.pulse {`,
            '    animation: none;',
            '  }',
            '}',
            // Visibility gate — when `visibilityMode === 'hardware-nav-only'`,
            // hide the entire shadow subtree (ring + previews + label + HUD)
            // by default and reveal only when the extension has stamped
            // `data-modality="hardware-nav" data-ring="visible"` on
            // `#spatnav-focus-host`. Wrapper writes of the same attributes are
            // compatible but no longer load-bearing. Default-hidden so a
            // missing attribute keeps the overlay invisible — fail-safe.
            ...(config.visibilityMode === 'hardware-nav-only'
                ? [
                    ':host {',
                    '  opacity: 0;',
                    '  transition: opacity 220ms cubic-bezier(0.2, 0, 0, 1);',
                    '}',
                    ':host([data-modality="hardware-nav"][data-ring="visible"]) {',
                    '  opacity: 1;',
                    '}',
                    '@media (prefers-reduced-motion: reduce) {',
                    '  :host { transition: none; }',
                    '}',
                ]
                : []),
        ].join('\n');
    }
    const MAX_OFFSCREEN_PX = 100000;
    function isFiniteRect(rect) {
        return (Number.isFinite(rect.left) &&
            Number.isFinite(rect.top) &&
            Number.isFinite(rect.right) &&
            Number.isFinite(rect.bottom) &&
            Number.isFinite(rect.width) &&
            Number.isFinite(rect.height));
    }
    /**
     * Convert a visual rect into bounded viewport-space overlay geometry.
     *
     * The edge-flush clamp policy is shared by the initial `showOverlay` write and
     * ResizeObserver follow-up writes. Keeping it in one place is security-relevant:
     * the observer path previously bypassed the non-finite/off-screen caps and could
     * write page-scale geometry (including NaN/Infinity in hostile mock/layout edge
     * cases) directly into compositor-controlled CSS.
     */
    function computeOverlayRenderBox(rect, config) {
        if (!isFiniteRect(rect))
            return null;
        const width = outlineWidth(config);
        const offset = outlineOffset(config);
        const outlineExtent = width + offset;
        const clampedLeft = Math.max(-outlineExtent, rect.left);
        const clampedTop = Math.max(-outlineExtent, rect.top);
        const clampedRight = Math.min(window.innerWidth + outlineExtent, rect.right);
        const clampedBottom = Math.min(window.innerHeight + outlineExtent, rect.bottom);
        const fullyOffViewport = clampedRight <= clampedLeft || clampedBottom <= clampedTop;
        const clampOffscreen = (value) => Math.min(Math.max(value, -MAX_OFFSCREEN_PX), MAX_OFFSCREEN_PX);
        return {
            left: fullyOffViewport ? clampOffscreen(rect.left) : clampedLeft,
            top: fullyOffViewport ? clampOffscreen(rect.top) : clampedTop,
            width: fullyOffViewport
                ? Math.min(Math.max(rect.width, 1), MAX_OFFSCREEN_PX)
                : clampedRight - clampedLeft,
            height: fullyOffViewport
                ? Math.min(Math.max(rect.height, 1), MAX_OFFSCREEN_PX)
                : clampedBottom - clampedTop,
            fullyOffViewport,
        };
    }
    /**
     * Position and show the focus overlay on an element.
     * If element is null, hides the overlay.
     */
    function showOverlay(element, state, pulse = false) {
        if (!state.overlay || !element) {
            if (state.overlay) {
                state.overlay.classList.remove('visible');
            }
            setHostRing(state, false);
            const shadow = state.overlayHost?.shadowRoot;
            const label = shadow?.getElementById(overlayLabelId);
            if (label) {
                label.classList.remove('visible');
            }
            updateDebugHud(state);
            return;
        }
        setHostRing(state, true);
        // Get the visual bounds using our consolidated logic
        const rect = calculateVisualRect(element);
        const overlay = state.overlay;
        // Match element's border-radius
        const computed = window.getComputedStyle(element);
        const borderRadius = computed.borderRadius || '4px';
        const effectiveRadius = borderRadius !== '0px' ? borderRadius : '8px';
        const config = state.config;
        const renderBox = computeOverlayRenderBox(rect, config);
        if (!renderBox) {
            log$f.warn('showOverlay: non-finite visual rect — hiding overlay');
            overlay.classList.remove('visible');
            updateDebugHud(state);
            return;
        }
        const { left: renderLeft, top: renderTop, width: renderWidth, height: renderHeight, fullyOffViewport, } = renderBox;
        debugLog(log$f, 
        // id sliced before interpolation (R13-03): the template string is
        // constructed per positioning pass in the shipped debug bundle
        // before the level check — a multi-megabyte id would copy per call.
        `overlay positioned on ${safeTagWithId(element)}`, {
            L: rect.left.toFixed(1),
            T: rect.top.toFixed(1),
            W: rect.width.toFixed(1),
            H: rect.height.toFixed(1),
        });
        // Big position jumps (cross-viewport navigation, e.g. user pressed
        // Down on the last visible focusable and we navigated to an
        // off-screen target via pass-2 scoring) should NOT animate the
        // overlay through the empty intervening space. Detect a big jump
        // by comparing the new top/left against the previous render and
        // snap (disable transition for one frame) when the delta exceeds
        // a viewport-derived threshold. Within-viewport nudges still
        // animate smoothly via the default CSS transition.
        //
        // IMPORTANT: capture `overlayWasHidden` BEFORE adding the `visible`
        // class — re-entering visibility from a hidden state is always a
        // snap because there's no meaningful previous render to animate
        // from. Also snap whenever we cross the in-viewport ↔ off-viewport
        // threshold — the apparent motion of the overlay is dominated by
        // the page scroll, not by an easing curve.
        const SNAP_THRESHOLD_PX = 200;
        const prevLeft = parseFloat(overlay.style.left || '0');
        const prevTop = parseFloat(overlay.style.top || '0');
        const overlayWasHidden = !overlay.classList.contains('visible');
        const jumped = overlayWasHidden ||
            fullyOffViewport ||
            Math.abs(renderLeft - prevLeft) > SNAP_THRESHOLD_PX ||
            Math.abs(renderTop - prevTop) > SNAP_THRESHOLD_PX;
        if (jumped) {
            overlay.classList.add('snap');
            // Re-enable the transition on the next frame after the new
            // position has been committed. Using TWO rAF ticks ensures the
            // browser has computed layout with `transition: none` before
            // we restore the easing-based transition.
            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    overlay.classList.remove('snap');
                });
            });
        }
        overlay.style.display = 'block';
        overlay.classList.add('visible');
        overlay.style.left = renderLeft + 'px';
        overlay.style.top = renderTop + 'px';
        overlay.style.width = renderWidth + 'px';
        overlay.style.height = renderHeight + 'px';
        overlay.style.borderRadius = effectiveRadius;
        updateRuntimeLabel(state);
        updateDebugHud(state);
        updateFocusLabel(state, element, {
            left: renderLeft,
            top: renderTop,
            width: renderWidth});
        // The `.pulse` keyframe animation uses the configured focus color.
        // It is gated on `enableFocusPulse` so hosts
        // that customise their ring colour can opt back in.
        if (pulse && state.config.enableFocusPulse) {
            overlay.classList.remove('pulse');
            void overlay.offsetWidth;
            overlay.classList.add('pulse');
        }
        // ResizeObserver
        if (state.activeResizeObserver) {
            state.activeResizeObserver.disconnect();
            state.activeResizeObserver = null;
        }
        if (typeof ResizeObserver !== 'undefined') {
            const ro = new ResizeObserver(() => {
                if (!isCurrentInstall(state.handlerId)) {
                    ro.disconnect();
                    if (state.activeResizeObserver === ro)
                        state.activeResizeObserver = null;
                    return;
                }
                const currentActive = state.lastFocusedElement;
                if (currentActive === element) {
                    // FIX: Use calculateVisualRect here too to maintain the logo/image expansion.
                    // Apply the exact same finite/off-screen clamp as the main
                    // positioning path; ResizeObserver callbacks must not become a
                    // bypass for unbounded compositor geometry.
                    const newRect = calculateVisualRect(element);
                    const renderBox = computeOverlayRenderBox(newRect, state.config);
                    if (!renderBox)
                        return;
                    overlay.style.left = renderBox.left + 'px';
                    overlay.style.top = renderBox.top + 'px';
                    overlay.style.width = renderBox.width + 'px';
                    overlay.style.height = renderBox.height + 'px';
                }
            });
            ro.observe(element);
            state.activeResizeObserver = ro;
        }
    }
    /**
     * Stamp the current input modality onto the overlay host so the
     * `:host([data-modality="hardware-nav"][data-ring="visible"])` CSS gate
     * (see `generateShadowCSS`) tracks the EXTENSION's own modality state —
     * no wrapper round-trip, so it cannot be lost to page CSP or host
     * re-creation. Safe no-op before the host exists.
     */
    function setHostModality(modality) {
        const host = document.getElementById(overlayHostId);
        if (host) {
            host.setAttribute('data-modality', modality);
        }
    }
    /** Mark trusted hardware navigation in state and on the host CSS gate. */
    function setHardwareNavModality(state) {
        state.lastReportedModality = 'hardware-nav';
        setHostModality('hardware-nav');
    }
    /** Stamp ring visibility onto the overlay host (see `setHostModality`). */
    function setHostRing(state, visible) {
        const host = state.overlayHost || document.getElementById(overlayHostId);
        if (host) {
            host.setAttribute('data-ring', visible ? 'visible' : 'hidden');
        }
    }
    /**
     * Hide the focus overlay.
     */
    function hideOverlay(state) {
        if (state.overlay) {
            state.overlay.classList.remove('visible');
        }
        setHostRing(state, false);
        if (state.activeResizeObserver) {
            state.activeResizeObserver.disconnect();
            state.activeResizeObserver = null;
        }
        const shadow = state.overlayHost?.shadowRoot;
        const label = shadow?.getElementById(overlayLabelId);
        if (label) {
            label.classList.remove('visible');
        }
        updateDebugHud(state);
    }

    /**
     * Preview management for Spatial Navigation System
     *
     * Manages directional preview indicators showing where focus will move.
     * Includes disabled state animation for boundary conditions.
     */
    const previewDirectionKeys = ['up', 'down', 'left', 'right'];
    /**
     * Constant gap (in CSS pixels) between the focus ring's outer edge and
     * the chevron's near edge. Matches the default `outline-width (3) +
     * outline-offset (3) + 8` of breathing room, so the chevron renders at
     * roughly the same visible distance from the ring across all focused
     * elements regardless of their size. Previously this was proportional
     * to chevron size, which produced visibly inconsistent gaps (tighter on
     * small buttons, wider on large images).
     */
    const CHEVRON_RING_GAP = 14;
    /**
     * Create or retrieve preview elements for all directions.
     *
     * @param state - Global state object
     * @returns Preview elements by direction
     */
    function ensurePreviewElements(state) {
        if (!state.previewLayer) {
            return null;
        }
        if (!state.previewElements) {
            const elements = {};
            previewDirectionKeys.forEach(function (direction) {
                const container = document.createElement('div');
                container.className = 'focus-preview focus-preview-' + direction;
                container.dataset.direction = direction;
                const arrow = document.createElement('div');
                arrow.className = 'focus-preview-arrow';
                container.appendChild(arrow);
                state.previewLayer.appendChild(container);
                elements[direction] = {
                    container: container,
                    arrow: arrow,
                };
            });
            state.previewElements = elements;
        }
        return state.previewElements;
    }
    /**
     * Hide all preview elements.
     *
     * @param state - Global state object
     */
    function hidePreviewElements(state) {
        if (!state.previewElements) {
            return;
        }
        previewDirectionKeys.forEach(function (direction) {
            const entry = state.previewElements[direction];
            if (entry && entry.container) {
                entry.container.className = 'focus-preview focus-preview-' + direction;
                entry.container.style.left = '';
                entry.container.style.top = '';
                entry.container.style.width = '';
                entry.container.style.height = '';
                entry.container.removeAttribute('data-target');
                if (entry.arrow) {
                    entry.arrow.style.display = '';
                }
            }
        });
    }
    function showChevronPreview(entry, direction, currentRect, safeAreaMargin = 0) {
        if (!entry || !entry.container || !currentRect) {
            return;
        }
        const size = Math.max(14, Math.min(26, Math.round(Math.min(currentRect.width, currentRect.height) * 0.28)));
        // Constant chevron-to-ring gap regardless of focused-element size.
        // The previous `offset = max(10, round(size * 0.75))` formula scaled
        // the gap with chevron size, so a small button got a ~11px gap and
        // a large image got a ~17px gap — visually inconsistent (most
        // noticeable on the Dart logo: its ring uses the 200×80 image rect
        // → larger chevron → wider gap; adjacent small links had a tight
        // gap). A constant offset matches the ring's own outline extent
        // (outline width + outline-offset) so the chevron always appears
        // the same fixed distance outside the ring.
        const offset = CHEVRON_RING_GAP;
        let left = currentRect.left;
        let top = currentRect.top;
        switch (direction) {
            case 'right':
                left = currentRect.right + offset;
                top = currentRect.top + currentRect.height / 2 - size / 2;
                break;
            case 'left':
                left = currentRect.left - offset - size;
                top = currentRect.top + currentRect.height / 2 - size / 2;
                break;
            case 'down':
                left = currentRect.left + currentRect.width / 2 - size / 2;
                top = currentRect.bottom + offset;
                break;
            case 'up':
                left = currentRect.left + currentRect.width / 2 - size / 2;
                top = currentRect.top - offset - size;
                break;
        }
        const viewportW = window?.innerWidth ?? 0;
        const viewportH = window?.innerHeight ?? 0;
        const CHEVRON_VIEWPORT_PAD = 4;
        const fitsHorizontally = left >= CHEVRON_VIEWPORT_PAD && left + size <= viewportW - CHEVRON_VIEWPORT_PAD;
        const fitsVertically = top >= CHEVRON_VIEWPORT_PAD && top + size <= viewportH - CHEVRON_VIEWPORT_PAD;
        if (!fitsHorizontally || !fitsVertically) {
            entry.container.style.left = '';
            entry.container.style.top = '';
            entry.container.style.width = '';
            entry.container.style.height = '';
            entry.container.style.opacity = '';
            entry.container.className = 'focus-preview focus-preview-' + direction;
            if (entry.arrow) {
                entry.arrow.style.display = '';
            }
            return;
        }
        entry.container.style.left = left + 'px';
        entry.container.style.top = top + 'px';
        entry.container.style.width = size + 'px';
        entry.container.style.height = size + 'px';
        entry.container.style.opacity = '';
        entry.container.className = 'focus-preview focus-preview-' + direction + ' show';
        if (entry.arrow) {
            entry.arrow.style.display = '';
        }
    }
    /**
     * Update preview targets for all directions.
     *
     * @param currentIndex - Index of current focused element
     * @param findDirectionalCandidate - Function to find candidate
     * @param directionByName - Direction objects by name
     * @param state - Global state object
     * @returns Targets by direction
     */
    function updatePreviewTargets(currentIndex, findDirectionalCandidate, directionByName, state) {
        const result = {};
        if (typeof currentIndex !== 'number' || currentIndex < 0 || !state.focusables.length) {
            previewDirectionKeys.forEach(function (direction) {
                result[direction] = null;
            });
            state.nextTargets = result;
            return result;
        }
        // When `boundaryScrollBehavior` is `'scroll'`, a vertical press that
        // hits the boundary triggers `window.scrollBy` — the press IS
        // actionable even with no in-viewport candidate. Show the chevron in
        // that case so the user has a hint of the scroll affordance.
        // Horizontal directions stay strict (no horizontal scroll-on-boundary).
        const scrollOnBoundary = state.config.boundaryScrollBehavior === 'scroll';
        // Reuse/populate the same precomputed directional cache consumed by
        // movement. The preview inherently needs all four directions; without
        // sharing that work, every keypress scored the page once for chevrons
        // and then scored it again for the actual move.
        const usePrecomputeCache = state.config.precomputeCandidates !== false;
        const cacheTimeout = state.config.precomputeCacheTimeout ?? 500;
        const cacheNow = intrinsicNow();
        const cacheAge = cacheNow === null ? Infinity : cacheNow - (state.precomputedTimestamp || 0);
        const cacheValid = usePrecomputeCache &&
            state.precomputedForIndex === currentIndex &&
            !state.dirty &&
            cacheAge < cacheTimeout &&
            state.precomputedTargets;
        const rawCandidates = {};
        previewDirectionKeys.forEach(function (direction) {
            const dir = directionByName[direction];
            const cached = cacheValid ? state.precomputedTargets[direction] : undefined;
            const candidate = cached !== undefined ? cached : findDirectionalCandidate(currentIndex, dir, state);
            rawCandidates[direction] = candidate;
            // Drop pass-(-1) (wrap-around) — surprising teleport across
            // the page, never represent as a chevron.
            if (candidate && candidate.passIndex === -1) {
                result[direction] = null;
                return;
            }
            // Drop pass-2 ("wide-net, requireViewport:false") chevrons UNLESS
            // (a) `boundaryScrollBehavior` is `'scroll'` AND (b) direction is
            // vertical — in which case the press will scroll the viewport
            // toward the target. Without (a)+(b), pass-2 chevrons would
            // mislead: they'd point to off-screen targets that the move path
            // could reach but the user wouldn't visually expect.
            //
            // Rationale: the move path (handleKeyDown → moveInDirection) calls
            // findDirectionalCandidate directly without this filter, so it can
            // STILL reach those wide-net targets when the user presses an arrow.
            // Filtering at the preview layer (not the move layer) keeps the
            // chevrons honest about close-by reachable targets.
            if (candidate && candidate.passIndex === 2) {
                const isVerticalScroll = scrollOnBoundary && (direction === 'up' || direction === 'down');
                if (!isVerticalScroll) {
                    result[direction] = null;
                    return;
                }
            }
            result[direction] = candidate;
        });
        // A cache entry that cannot be honestly timestamped must not be written:
        // epoch-stamped, it reads as fresh once the clock recovers at a small
        // positive reading, serving stale candidates as current. Skip the cache
        // — the next navigation recomputes, which is the safe direction.
        const cacheWriteNow = intrinsicNow();
        if (usePrecomputeCache && !cacheValid && cacheWriteNow !== null) {
            state.precomputedTargets = { ...rawCandidates };
            state.precomputedForIndex = currentIndex;
            state.precomputedTimestamp = cacheWriteNow;
            // Do not clear `state.dirty` here: recomputing a cache from the current
            // (possibly stale) focusable list does not constitute a fresh DOM scan.
            // Only refreshFocusables may consume the scan-dirty signal.
        }
        state.nextTargets = result;
        return result;
    }
    /**
     * Update preview visuals based on current focus and available targets.
     *
     * @param currentElement - Currently focused element
     * @param currentRect - Current element rect
     * @param findDirectionalCandidate - Function to find candidates
     * @param directionByName - Direction objects by name
     * @param describeElement - Function to describe element for data attr
     * @param state - Global state object
     */
    function updatePreviewVisuals(currentElement, currentRect, findDirectionalCandidate, directionByName, describeElement, state) {
        const elements = ensurePreviewElements(state);
        if (!elements) {
            state.nextTargets = { up: null, down: null, left: null, right: null };
            return;
        }
        if (!state.previewEnabled || !currentElement) {
            hidePreviewElements(state);
            state.nextTargets = { up: null, down: null, left: null, right: null };
            return;
        }
        const _rect = calculateVisualRect(currentElement);
        const targets = updatePreviewTargets(state.currentIndex, findDirectionalCandidate, directionByName, state);
        previewDirectionKeys.forEach(function (direction) {
            const entry = elements[direction];
            if (!entry || !entry.container) {
                return;
            }
            const candidate = targets[direction];
            if (!candidate || !candidate.data || !candidate.data.element) {
                if (entry.container.className.indexOf('disabled') === -1) {
                    entry.container.className = 'focus-preview focus-preview-' + direction;
                    entry.container.style.left = '';
                    entry.container.style.top = '';
                    entry.container.style.width = '';
                    entry.container.style.height = '';
                    entry.container.style.opacity = '';
                    entry.container.removeAttribute('data-target');
                }
                if (entry.arrow) {
                    entry.arrow.style.display = '';
                }
                return;
            }
            // Show directional chevrons around the current focus ring (TV-friendly, low clutter).
            showChevronPreview(entry, direction, _rect, state.config.safeAreaMargin ?? 0);
            entry.container.setAttribute('data-target', describeElement(candidate.data.element));
        });
    }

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
    /**
     * Single source of truth for boundary enum validation (review round: the
     * constructor, the specified-options tracker, and the attribute parser each
     * carried their own copy, and `contain-x`/`contain-y` silently dropped out of
     * the parser — making the canonical rail markup degrade to `boundary=exit`).
     */
    const VALID_BOUNDARY_MODES = Object.freeze([
        'exit',
        'contain',
        'contain-x',
        'contain-y',
        'wrap',
        'stop',
    ]);
    /**
     * Axis-aware boundary resolution (v3.3.0 R3 mini-RFC). `contain` confines
     * every direction; `contain-x` confines only horizontal movement while
     * vertical escape stays free — the rail ergonomics contract "contain
     * horizontally, free vertically" — and `contain-y` is the inverse. `stop`
     * and `wrap` remain direction-agnostic. The lists are direction-dependent so
     * a scope that does not confine the movement axis is never even found.
     */
    function boundaryModesForAxis(axis, includeWrap) {
        const axisMode = axis === 'x' ? 'contain-x' : 'contain-y';
        return includeWrap ? ['contain', axisMode, 'stop', 'wrap'] : ['contain', axisMode, 'stop'];
    }
    /**
     * Path utilities for hierarchical group IDs.
     */
    const GroupPath = {
        /**
         * Get the parent path of a group ID.
         * e.g., "sidebar.menu.item1" -> "sidebar.menu"
         */
        parent(id) {
            const lastDot = id.lastIndexOf('.');
            return lastDot > 0 ? id.substring(0, lastDot) : null;
        },
        /**
         * Get the depth of a group ID.
         * e.g., "sidebar" -> 1, "sidebar.menu" -> 2, "sidebar.menu.item1" -> 3
         */
        depth(id) {
            return id.split('.').length;
        },
        /**
         * Check if `childId` is a descendant of `parentId`.
         * e.g., isDescendant("sidebar.menu.item1", "sidebar") -> true
         */
        isDescendant(childId, parentId) {
            return childId.startsWith(parentId + '.');
        },
        /**
         * Check if two IDs are siblings (same parent).
         */
        areSiblings(id1, id2) {
            const parent1 = GroupPath.parent(id1);
            const parent2 = GroupPath.parent(id2);
            return parent1 === parent2;
        },
        /**
         * Get all ancestor IDs for a group.
         * e.g., "sidebar.menu.item1" -> ["sidebar.menu", "sidebar"]
         */
        ancestors(id) {
            const result = [];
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
        root(id) {
            const firstDot = id.indexOf('.');
            return firstDot > 0 ? id.substring(0, firstDot) : id;
        },
        /**
         * Get the leaf name (last segment).
         * e.g., "sidebar.menu.item1" -> "item1"
         */
        leaf(id) {
            const lastDot = id.lastIndexOf('.');
            return lastDot > 0 ? id.substring(lastDot + 1) : id;
        },
    };
    /**
     * Represents a logical group of focusable elements.
     * Supports hierarchical nesting via dot-notation IDs.
     */
    class FocusGroup {
        constructor(id, element, options = {}) {
            /** Parent group (if nested) */
            this.parent = null;
            /** Child groups */
            this.children = new Map();
            /**
             * Element-keyed membership index mirroring `members`. The array keeps
             * document order for enterMode/tie-break semantics; this set makes the
             * duplicate guard O(1). Without it the includes() scan was O(members) per
             * add — quadratic per scan for one large group (the same class as the
             * round-5 IntersectionObserver fix), and it could never even fire for
             * scan-built groups because entries are fresh objects every scan.
             */
            this.memberElements = new Set();
            this.id = id;
            this.element = element;
            this.members = [];
            const boundary = VALID_BOUNDARY_MODES.includes(options.boundary)
                ? options.boundary
                : 'exit';
            const enterMode = options.enterMode === 'default' || options.enterMode === 'last' || options.enterMode === 'first'
                ? options.enterMode
                : 'default';
            const priority = typeof options.priority === 'number' && Number.isFinite(options.priority)
                ? Math.max(-1e3, Math.min(1000, options.priority))
                : 0;
            this.options = {
                ...options,
                boundary,
                rememberLast: options.rememberLast !== false,
                enterMode,
                priority,
                inheritOptions: options.inheritOptions !== false,
            };
            const specified = Object.create(null);
            for (const key of Object.keys(options)) {
                const raw = options[key];
                if (raw === undefined)
                    continue;
                // Invalid standard values fall back to local defaults but must not
                // masquerade as explicit local choices that block inheritance.
                if (key === 'boundary') {
                    if (VALID_BOUNDARY_MODES.includes(raw)) {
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
                    if (typeof raw === 'boolean')
                        specified.rememberLast = raw;
                    continue;
                }
                if (key === 'priority') {
                    if (typeof raw === 'number' && Number.isFinite(raw))
                        specified.priority = priority;
                    continue;
                }
                if (key === 'inheritOptions') {
                    if (typeof raw === 'boolean')
                        specified.inheritOptions = raw;
                    continue;
                }
                // Free-form extras have no schema; copy them verbatim for inheritance.
                specified[key] = raw;
            }
            this.specifiedOptions = specified;
            this.lastFocused = null;
            this._depth = GroupPath.depth(id);
        }
        /**
         * Get the depth of this group in the hierarchy.
         */
        get depth() {
            return this._depth;
        }
        /**
         * Get the parent group ID (or null if root).
         */
        get parentId() {
            return GroupPath.parent(this.id);
        }
        /**
         * Check if this is a root-level group.
         */
        get isRoot() {
            return this._depth === 1;
        }
        /**
         * Get effective options, inheriting from parent if enabled.
         */
        getEffectiveOptions() {
            if (!this.options.inheritOptions || !this.parent) {
                return this.options;
            }
            // Iterative root→leaf merge with a cycle guard. The recursive form can
            // overflow/loop forever if a consumer manually wires a bad parent chain.
            const chain = [];
            const seen = new Set([this]);
            let current = this.parent;
            let cycleDetected = false;
            while (current) {
                if (seen.has(current)) {
                    cycleDetected = true;
                    break;
                }
                seen.add(current);
                chain.unshift(current);
                if (!current.options.inheritOptions)
                    break;
                current = current.parent;
            }
            if (cycleDetected) {
                return this.options; // fail closed to local options
            }
            const merged = Object.create(null);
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
        setParent(parent) {
            // Parents must be strictly shallower. Besides being the hierarchy
            // invariant, this prevents cycles in consumers that manually wire groups.
            if (parent === this || parent.depth >= this.depth)
                return;
            if (this.parent === parent)
                return;
            this.removeFromParent();
            this.parent = parent;
            parent.children.set(this.id, this);
        }
        /**
         * Remove this group from its parent.
         */
        removeFromParent() {
            if (this.parent) {
                this.parent.children.delete(this.id);
                this.parent = null;
            }
        }
        addMember(entry) {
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
                    }
                    catch {
                        orderedAppend = false;
                    }
                }
                if (!orderedAppend) {
                    for (let i = 0; i < this.members.length; i++) {
                        const existing = this.members[i];
                        if (!existing)
                            continue;
                        try {
                            // DOCUMENT_POSITION_FOLLOWING (4) means `existing` follows
                            // `entry.element`, so the new entry belongs before it.
                            if ((entry.element.compareDocumentPosition(existing.element) & 4) !== 0) {
                                insertAt = i;
                                break;
                            }
                        }
                        catch {
                            // Detached/cross-document mock nodes fall back to append order.
                        }
                    }
                }
                this.members.splice(insertAt, 0, entry);
                this.memberElements.add(entry.element);
                entry.groupId = this.id;
            }
        }
        removeMember(entry) {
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
        updateLastFocused(entry) {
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
                const seenAncestors = new Set();
                while (ancestor && !seenAncestors.has(ancestor)) {
                    seenAncestors.add(ancestor);
                    if (!ancestor.lastFocused || !safeIsConnected(ancestor.lastFocused.element)) {
                        // Find the member in ancestor that contains this entry
                        const memberInAncestor = ancestor.members.find((m) => containsShadowAware(m.element, entry.element));
                        if (memberInAncestor) {
                            ancestor.lastFocused = memberInAncestor;
                        }
                    }
                    ancestor = ancestor.parent;
                }
            }
        }
        getPreferredEntry() {
            const effectiveOptions = this.getEffectiveOptions();
            if (effectiveOptions.enterMode === 'last' &&
                effectiveOptions.rememberLast &&
                this.lastFocused &&
                safeIsConnected(this.lastFocused.element)) {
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
        getAllDescendants() {
            const result = [];
            const seen = new Set();
            const pending = [...this.children.values()];
            while (pending.length > 0) {
                const child = pending.pop();
                if (seen.has(child))
                    continue;
                seen.add(child);
                result.push(child);
                pending.push(...child.children.values());
            }
            return result;
        }
        /**
         * Get all member elements including those in descendant groups.
         */
        getAllMembers() {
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
        findChild(relativePath) {
            const fullId = this.id + '.' + relativePath;
            return this.children.get(fullId) ?? null;
        }
        /**
         * Check if navigation can exit this group in a given direction.
         */
        canExit(axis) {
            // A contain/stop declaration anywhere in the ancestor chain is a hard
            // scoped boundary. Wrap is still exit-compatible because it provides
            // a recovery path when wrapping is impossible (for example a
            // one-member group). Axis-scoped containment (v3.3.0 R3) confines
            // only its own axis: when an axis is supplied, a scope that leaves
            // that axis free is not a boundary for it at all.
            const modes = axis
                ? boundaryModesForAxis(axis, false)
                : ['contain', 'contain-x', 'contain-y', 'stop'];
            return findBoundaryScopedGroup(this, modes) === null;
        }
        /**
         * Check if navigation should wrap within this group.
         */
        shouldWrap() {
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
    function findBoundaryScopedGroup(group, modes) {
        const seen = new Set();
        let current = group;
        while (current && !seen.has(current)) {
            seen.add(current);
            if (modes.includes(current.options.boundary))
                return current;
            current = current.parent;
        }
        return null;
    }
    /**
     * Build parent-child relationships for a set of focus groups.
     * Call this after all groups have been created.
     */
    function buildGroupHierarchy(groups) {
        // Sort by depth (shallow first) to ensure parents exist before children
        const sortedGroups = Object.values(groups).sort((a, b) => a.depth - b.depth);
        for (const group of sortedGroups) {
            const parentId = group.parentId;
            if (parentId && groups[parentId]) {
                group.setParent(groups[parentId]);
            }
        }
    }
    function hasControlCharacter(value) {
        for (let i = 0; i < value.length; i++) {
            const code = value.charCodeAt(i);
            if (code <= 0x1f || (code >= 0x7f && code <= 0x9f))
                return true;
        }
        return false;
    }
    /**
     * Parse focus group options from data-focus-group attribute.
     * Format: "id;options" or just "id"
     * Options: boundary=contain,remember=true
     */
    function parseFocusGroupAttribute(attrValue) {
        if (!attrValue)
            return null;
        // data-* attributes are page-controlled. Bounding total length, depth, and
        // option count prevents pathological attributes from becoming memory/CPU
        // amplification on every focusable refresh.
        const MAX_ATTR_LENGTH = 512;
        const MAX_ID_LENGTH = 128;
        const MAX_DEPTH = 8;
        const MAX_OPTIONS = 8;
        if (attrValue.length > MAX_ATTR_LENGTH)
            return null;
        const parts = attrValue.split(';');
        const id = parts[0]?.trim() ?? '';
        if (!id || id.length > MAX_ID_LENGTH)
            return null;
        const segments = id.split('.');
        if (segments.length > MAX_DEPTH ||
            segments.some((segment) => segment.length === 0 || /\s/.test(segment) || hasControlCharacter(segment))) {
            return null;
        }
        const options = Object.create(null);
        if (parts.length > 1) {
            parts.slice(1, MAX_OPTIONS + 1).forEach((part) => {
                const [key, value] = part.split('=').map((s) => s.trim());
                if (key && value && key.length <= 32 && value.length <= 64) {
                    if (value === 'true')
                        options[key] = true;
                    else if (value === 'false')
                        options[key] = false;
                    else
                        options[key] = value;
                }
            });
        }
        // Map attribute keys to internal options, validating enums instead of
        // casting attacker-controlled strings into the FocusGroupOptions type.
        const mappedOptions = {};
        if (VALID_BOUNDARY_MODES.includes(options.boundary)) {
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
            if (Number.isFinite(priority))
                mappedOptions.priority = priority;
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
    function findFocusGroupContainer(element) {
        let current = element;
        const MAX_ANCESTORS = 256;
        for (let depth = 0; current && depth < MAX_ANCESTORS; depth++) {
            if (current.hasAttribute('data-focus-group')) {
                return current;
            }
            // body is checked BEFORE the climb stops — a page-level group declared
            // on body is a legitimate container. Nothing above body participates.
            // This termination must match the full-scan membership resolver
            // exactly: one ancestry definition, one bound, everywhere.
            if (current === document.body)
                break;
            current = getShadowAwareParent(current);
        }
        return null;
    }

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
    /**
     * Get all CSS navigation properties for an element.
     */
    function getCSSNavProperties(element, config = getConfig()) {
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
        }
        catch {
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
    function getCSSNavContain(element, config = getConfig()) {
        return getCSSNavProperties(element, config).contain;
    }
    /**
     * Get the navigation function for an element.
     * - 'grid': use grid-aligned navigation
     * - 'normal': use standard geometric navigation
     */
    function getCSSNavFunction(element, config = getConfig()) {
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
    function findNavigationContainer(element, config = getConfig()) {
        // Skip if CSS properties disabled
        if (!config.useCSSProperties) {
            return null;
        }
        let current = getShadowAwareParent(element);
        const MAX_CSS_ANCESTORS = 64;
        let outermost = null;
        for (let depth = 0; current && current !== document.documentElement && depth < MAX_CSS_ANCESTORS; depth++) {
            if (getCSSNavContain(current, config) === 'contain') {
                outermost = current;
            }
            else if (outermost) {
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
    function getEffectiveScoringMode(element, config = getConfig()) {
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
     * Check if an element or its ancestors have containment.
     */
    function hasNavigationContainment(element, config = getConfig()) {
        const container = findNavigationContainer(element, config);
        return {
            contained: container !== null,
            container,
        };
    }
    /**
     * Parse scroll-snap-align CSS value.
     *
     * @param value - CSS scroll-snap-align value (e.g., "start", "center end")
     * @returns Parsed block and inline alignment
     */
    function parseScrollSnapAlign(value) {
        const normalized = value.toLowerCase().trim();
        if (!normalized || normalized === 'none') {
            return { blockAlign: 'none', inlineAlign: 'none' };
        }
        const parts = normalized.split(/\s+/);
        const valid = new Set(['none', 'start', 'end', 'center']);
        const parsePart = (part) => valid.has(part) ? part : 'none';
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
     * Scoring algorithm for GeckoView Spatial Navigation.
     *
     * Implements geometric and grid-based scoring for directional candidate selection.
     * Uses multi-pass selection with progressively relaxed constraints.
     *
     * See {@link SCORING_CONSTANTS} in `core/config.ts` for the score-weight hierarchy
     * — the comments there explain *why* `SAME_GROUP_BONUS > GROUP_ENTER_LAST_BONUS >
     * GRID_BONUS > scroll-related nudges` is the right ordering.
     */
    const log$e = createLogger('Scoring');
    /**
     * Calculate distance between two points using specified function.
     */
    function calculateDistance(dx, dy, method, direction) {
        switch (method) {
            case 'manhattan':
                return Math.abs(dx) + Math.abs(dy);
            case 'projected':
                // Project distance along navigation axis (WICG-style).
                // Weight the secondary axis lightly to prefer aligned candidates.
                if (direction) {
                    const primary = direction.axis === 'x' ? Math.abs(dx) : Math.abs(dy);
                    const secondary = direction.axis === 'x' ? Math.abs(dy) : Math.abs(dx);
                    return primary + secondary * SCORING_CONSTANTS.PROJECTED_SECONDARY_WEIGHT;
                }
                return Math.sqrt(dx * dx + dy * dy);
            case 'euclidean':
            default:
                return Math.sqrt(dx * dx + dy * dy);
        }
    }
    /**
     * Check if two elements are in the same grid row/column.
     * Used for grid mode navigation.
     */
    function isGridAligned(current, candidate, direction, tolerance) {
        if (direction.axis === 'x') {
            // Horizontal nav: same row → vertical alignment
            const currentMidY = (current.top + current.bottom) / 2;
            const candidateMidY = (candidate.top + candidate.bottom) / 2;
            return Math.abs(currentMidY - candidateMidY) <= tolerance;
        }
        else {
            // Vertical nav: same column → horizontal alignment
            const currentMidX = (current.left + current.right) / 2;
            const candidateMidX = (candidate.left + candidate.right) / 2;
            return Math.abs(currentMidX - candidateMidX) <= tolerance;
        }
    }
    /**
     * Compute directional metrics for a candidate element.
     */
    function computeDirectionalMetrics(current, candidate, direction, options, configOverride) {
        const config = configOverride ?? getConfig();
        const axis = direction.axis;
        const sign = direction.sign;
        const strictEdges = options.strictEdges !== false;
        const allowOverlap = options.allowOverlap === true;
        const overlapThreshold = options.overlapThreshold ?? config.overlapThreshold ?? 0;
        const distanceFunction = options.distanceFunction ?? config.distanceFunction ?? 'euclidean';
        const edgeEps = SCORING_CONSTANTS.EDGE_EPS_BASE + overlapThreshold;
        // Strict edge containment (pass 1)
        if (strictEdges) {
            if (axis === 'x') {
                if (sign > 0 && candidate.left < current.right - edgeEps)
                    return null;
                if (sign < 0 && candidate.right > current.left + edgeEps)
                    return null;
            }
            else {
                if (sign > 0 && candidate.top < current.bottom - edgeEps)
                    return null;
                if (sign < 0 && candidate.bottom > current.top + edgeEps)
                    return null;
            }
        }
        const deltaX = candidate.centerX - current.centerX;
        const deltaY = candidate.centerY - current.centerY;
        const forwardThreshold = allowOverlap
            ? -(SCORING_CONSTANTS.FORWARD_OVERLAP_TOLERANCE_PX + overlapThreshold)
            : SCORING_CONSTANTS.EPSILON;
        // Forward movement check
        if (axis === 'x') {
            if (sign > 0 && deltaX <= forwardThreshold)
                return null;
            if (sign < 0 && deltaX >= -forwardThreshold)
                return null;
        }
        else {
            if (sign > 0 && deltaY <= forwardThreshold)
                return null;
            if (sign < 0 && deltaY >= -forwardThreshold)
                return null;
        }
        const primary = Math.abs(axis === 'x' ? deltaX : deltaY);
        const secondary = Math.abs(axis === 'x' ? deltaY : deltaX);
        const distance = calculateDistance(deltaX, deltaY, distanceFunction, direction);
        // Cone check: reject candidates too far off-axis.
        const coneTolerance = Math.max(SCORING_CONSTANTS.CONE_TOLERANCE_BASE_PX, primary * SCORING_CONSTANTS.CONE_TOLERANCE_RATIO);
        if (secondary > coneTolerance)
            return null;
        // Alignment score: higher = more aligned. Decays linearly until hitting 0.
        const alignment = secondary === 0
            ? SCORING_CONSTANTS.ALIGNMENT_BASE
            : Math.max(0, SCORING_CONSTANTS.ALIGNMENT_BASE - secondary / SCORING_CONSTANTS.ALIGNMENT_DECAY_PX);
        const gridAligned = isGridAligned(current, candidate, direction, config.gridAlignmentTolerance);
        return {
            primary,
            secondary,
            distance,
            alignment,
            deltaX,
            deltaY,
            gridAligned,
        };
    }
    /**
     * Choose the best candidate from all focusables for a given direction.
     * Supports both geometric and grid scoring modes.
     * Respects CSS --spatial-navigation-* properties when enabled.
     */
    function chooseBestCandidate(currentIndex, direction, options, state) {
        const config = state.config;
        const currentEntry = state.focusables[currentIndex];
        if (!currentEntry || !currentEntry.element) {
            return null;
        }
        updateEntryGeometry(currentEntry, state);
        const strictEdges = options.strictEdges !== false;
        const allowOverlap = options.allowOverlap === true;
        const requireViewport = options.requireViewport !== false;
        const viewportMargin = options.viewportMargin ?? 0;
        const alignmentWeight = options.alignmentWeight ?? SCORING_CONSTANTS.ALIGNMENT_BASE;
        const distanceWeight = options.distanceWeight ?? 1;
        const preferScrollGroup = options.preferScrollGroup !== false;
        const effectiveScoringMode = config.useCSSProperties && currentEntry.element
            ? getEffectiveScoringMode(currentEntry.element, config)
            : (options.scoringMode ?? config.scoringMode ?? 'geometric');
        const gridBonus = effectiveScoringMode === 'grid' ? SCORING_CONSTANTS.GRID_BONUS : 0;
        const containmentInfo = config.useCSSProperties && currentEntry.element
            ? hasNavigationContainment(currentEntry.element, config)
            : { contained: false, container: null };
        const currentGroupId = currentEntry.groupId;
        const currentGroup = currentGroupId ? state.focusGroups[currentGroupId] : undefined;
        // Every non-exit group boundary confines ordinary directional movement to
        // the DOM container that locally declares the boundary. Looking only at the
        // nearest child group's inherited effective boundary would incorrectly
        // shrink an outer `contain`/`wrap` scope to the child container. `wrap`
        // differs only in the boundary fallback: it wraps within that same
        // container instead of exiting or stopping.
        const confinedGroup = currentGroup
            ? findBoundaryScopedGroup(currentGroup, boundaryModesForAxis(direction.axis, true))
            : null;
        const candidates = [];
        for (let i = 0; i < state.focusables.length; i++) {
            if (i === currentIndex)
                continue;
            const candidateEntry = state.focusables[i];
            if (!candidateEntry || !candidateEntry.element)
                continue;
            // Per-candidate isolation (R17-06): updateEntryGeometry reads
            // attacker-overridable rect accessors — one throwing candidate must
            // degrade to skipped, not abort scoring for the whole batch.
            try {
                updateEntryGeometry(candidateEntry, state);
            }
            catch {
                continue;
            }
            const minSize = config.minElementSize ?? 1;
            if (!candidateEntry.rect || candidateEntry.width < minSize || candidateEntry.height < minSize) {
                continue;
            }
            if (requireViewport && !isRectVisible(candidateEntry.rect, viewportMargin)) {
                continue;
            }
            // CSS containment: stay within the container if current element is contained.
            if (containmentInfo.contained && containmentInfo.container && candidateEntry.element) {
                if (!containsShadowAware(containmentInfo.container, candidateEntry.element)) {
                    continue;
                }
            }
            const metrics = computeDirectionalMetrics(currentEntry, candidateEntry, direction, {
                strictEdges,
                allowOverlap,
                ...(options.overlapThreshold !== undefined
                    ? { overlapThreshold: options.overlapThreshold }
                    : {}),
                ...(options.distanceFunction !== undefined
                    ? { distanceFunction: options.distanceFunction }
                    : {}),
            }, config);
            if (!metrics)
                continue;
            // Linear score: lower = better. Primary axis dominates by 1000x.
            let score = metrics.primary * SCORING_CONSTANTS.PRIMARY_WEIGHT +
                metrics.secondary * alignmentWeight +
                metrics.distance * distanceWeight;
            if (gridBonus && metrics.gridAligned) {
                score -= gridBonus;
            }
            // Focus group logic — see SCORING_CONSTANTS for the bonus hierarchy rationale.
            const candidateGroupId = candidateEntry.groupId;
            // Non-exit boundaries don't allow crossing the group's DOM boundary.
            // Group membership is nearest-container based, so exact-id equality
            // would wrongly forbid movement into nested child groups that are
            // still physically inside the containing region.
            if (confinedGroup && !containsShadowAware(confinedGroup.element, candidateEntry.element)) {
                continue;
            }
            if (currentGroupId && currentGroupId === candidateGroupId) {
                score -= SCORING_CONSTANTS.SAME_GROUP_BONUS;
            }
            if (candidateGroupId && candidateGroupId !== currentGroupId) {
                const candidateGroup = state.focusGroups[candidateGroupId];
                if (candidateGroup) {
                    const enterMode = candidateGroup.getEffectiveOptions().enterMode;
                    // first/last constrain the entry point. `last` falls back to
                    // the first member when there is no valid remembered focus.
                    if (enterMode === 'first' || enterMode === 'last') {
                        const preferred = candidateGroup.getPreferredEntry();
                        if (preferred && candidateEntry.element !== preferred.element) {
                            continue;
                        }
                        if (enterMode === 'last') {
                            score -= SCORING_CONSTANTS.GROUP_ENTER_LAST_BONUS;
                        }
                    }
                }
            }
            if (preferScrollGroup) {
                if (candidateEntry.scrollKey && candidateEntry.scrollKey === currentEntry.scrollKey) {
                    score -= SCORING_CONSTANTS.SAME_SCROLL_BONUS;
                }
                else {
                    score += SCORING_CONSTANTS.DIFFERENT_SCROLL_PENALTY;
                }
            }
            if (!isRectVisible(candidateEntry.rect, 0)) {
                score += SCORING_CONSTANTS.OFFSCREEN_PENALTY;
            }
            candidates.push({
                index: i,
                data: candidateEntry,
                rect: candidateEntry.rect,
                score,
                metrics,
            });
        }
        if (!candidates.length)
            return null;
        // Sort by score (lower wins), then distance as tiebreaker.
        candidates.sort((a, b) => {
            if (effectiveScoringMode === 'grid') {
                if (a.metrics.gridAligned !== b.metrics.gridAligned) {
                    return a.metrics.gridAligned ? -1 : 1;
                }
            }
            if (a.score !== b.score) {
                return a.score - b.score;
            }
            return a.metrics.distance - b.metrics.distance;
        });
        return candidates[0] ?? null;
    }
    /**
     * Find directional candidate using multi-pass selection.
     * Uses progressively relaxed constraints across 3 passes; each pass exits
     * early on first hit. Wraps to the opposite edge if `wrapNavigation` is set
     * and no candidate is found.
     */
    function findDirectionalCandidate(currentIndex, direction, state) {
        if (!direction)
            return null;
        const passes = [
            // Pass 1: strict — same viewport, strict edges
            // alignmentWeight bumped from 10 → 200 to prevent the
            // "horizontal carousel LEFT picks title-below-sibling" bug:
            // PRIMARY_WEIGHT is 1000 so a single px of primary-axis advantage
            // adds 1000 to a candidate`s score; with alignmentWeight=10, a
            // candidate would need 100+ px of off-axis penalty to flip a 1 px
            // primary win. For a 3-thumbnail carousel where each card`s
            // title sits ~135 px below the card (`a.summary-thumbnail` row
            // at Y=2498, `a.summary-title-link` row at Y=2715), the
            // sibling-thumb on the same row is only 12 px further in the
            // navigation axis than the off-row title — title was winning
            // pass-0 scoring (15,681 vs 26,326). Bumping alignmentWeight to
            // 200 in the strict pass makes the 134 px secondary cost
            // 26,800 — comfortably more than the 12,000 primary advantage —
            // so the row-aligned sibling wins. Pass 1/2 stay relaxed so
            // wrap-row fallback navigation isn`t affected.
            {
                strictEdges: true,
                allowOverlap: false,
                requireViewport: true,
                viewportMargin: 0,
                alignmentWeight: 200,
                distanceWeight: 1,
                preferScrollGroup: true,
            },
            // Pass 2: relaxed — wider viewport, allow overlap
            {
                strictEdges: false,
                allowOverlap: true,
                requireViewport: true,
                viewportMargin: 160,
                alignmentWeight: 8,
                distanceWeight: 0.9,
                preferScrollGroup: true,
            },
            // Pass 3: permissive — any element, no viewport requirement
            {
                strictEdges: false,
                allowOverlap: true,
                requireViewport: false,
                viewportMargin: 0,
                alignmentWeight: 6,
                distanceWeight: 0.7,
                preferScrollGroup: false,
            },
        ];
        for (const [i, passOptions] of passes.entries()) {
            const candidate = chooseBestCandidate(currentIndex, direction, passOptions, state);
            if (candidate) {
                candidate.passIndex = i;
                return candidate;
            }
        }
        debugLog(log$e, `no candidate for ${direction.name} after ${passes.length} passes`);
        const config = state.config;
        const currentEntry = state.focusables[currentIndex];
        const currentGroup = currentEntry?.groupId ? state.focusGroups[currentEntry.groupId] : undefined;
        const boundaryScope = currentGroup
            ? findBoundaryScopedGroup(currentGroup, boundaryModesForAxis(direction.axis, true))
            : null;
        const groupWraps = boundaryScope?.options.boundary === 'wrap';
        if (config.wrapNavigation || groupWraps) {
            return findWrapCandidate(currentIndex, direction, state);
        }
        return null;
    }
    /**
     * Find wrap navigation candidate — returns element at the opposite edge.
     * Used when wrapNavigation is enabled and normal navigation hits a boundary.
     */
    function findWrapCandidate(currentIndex, direction, state) {
        const currentEntry = state.focusables[currentIndex];
        if (!currentEntry || !currentEntry.element)
            return null;
        updateEntryGeometry(currentEntry, state);
        const config = state.config;
        const currentGroup = currentEntry.groupId ? state.focusGroups[currentEntry.groupId] : undefined;
        const boundaryScope = currentGroup
            ? findBoundaryScopedGroup(currentGroup, boundaryModesForAxis(direction.axis, true))
            : null;
        // Contained/stopped groups never wrap out of their region, even when the
        // global wrapNavigation escape hatch is enabled. A wrap-boundary group is
        // the inverse: wrapping is allowed, but only among members inside the DOM
        // container that declares the wrap scope (including nested child groups).
        if (boundaryScope?.options.boundary === 'contain' ||
            boundaryScope?.options.boundary === 'contain-x' ||
            boundaryScope?.options.boundary === 'contain-y' ||
            boundaryScope?.options.boundary === 'stop') {
            return null;
        }
        const wrapRestrictedGroup = boundaryScope?.options.boundary === 'wrap' ? boundaryScope : null;
        // Parity with the primary path: the effective scoring mode is resolved
        // per-element (CSS `--spatial-navigation-function` can upgrade to grid),
        // not read raw from config — wrap scoring must measure candidates with
        // the same geometry semantics as the directional pass it recovers from.
        const effectiveScoringMode = config.useCSSProperties && currentEntry.element
            ? getEffectiveScoringMode(currentEntry.element, config)
            : config.scoringMode;
        const useGridAlignment = effectiveScoringMode === 'grid';
        const tolerance = config.gridAlignmentTolerance;
        // CSS containment parity: a current element inside a
        // `--spatial-navigation-contain` container cannot wrap out of it, exactly
        // as it cannot directionally navigate out of it.
        const wrapContainment = config.useCSSProperties && currentEntry.element
            ? hasNavigationContainment(currentEntry.element, config)
            : { contained: false, container: null };
        const candidates = [];
        for (let i = 0; i < state.focusables.length; i++) {
            if (i === currentIndex)
                continue;
            const entry = state.focusables[i];
            if (!entry || !entry.element)
                continue;
            // Per-candidate isolation (R18-02): same containment as
            // chooseBestCandidate — one throwing entry must not abort wrap scoring.
            try {
                updateEntryGeometry(entry, state);
            }
            catch {
                continue;
            }
            if (!entry.rect || entry.width <= 1 || entry.height <= 1)
                continue;
            if (wrapRestrictedGroup && !containsShadowAware(wrapRestrictedGroup.element, entry.element))
                continue;
            if (wrapContainment.contained && wrapContainment.container && entry.element) {
                if (!containsShadowAware(wrapContainment.container, entry.element))
                    continue;
            }
            const gridAligned = useGridAlignment
                ? isGridAligned(currentEntry, entry, direction, tolerance)
                : false;
            // Position value chooses element at opposite edge:
            //   down  → smallest top   (topmost)
            //   up    → largest bottom (bottommost)
            //   right → smallest left  (leftmost)
            //   left  → largest right  (rightmost)
            let position;
            switch (direction.name) {
                case 'down':
                    position = entry.top;
                    break;
                case 'up':
                    position = -entry.bottom;
                    break;
                case 'right':
                    position = entry.left;
                    break;
                case 'left':
                    position = -entry.right;
                    break;
            }
            candidates.push({ index: i, data: entry, position, gridAligned });
        }
        if (!candidates.length)
            return null;
        candidates.sort((a, b) => {
            if (useGridAlignment && a.gridAligned !== b.gridAligned) {
                return a.gridAligned ? -1 : 1;
            }
            return a.position - b.position;
        });
        const best = candidates[0];
        if (!best)
            return null;
        return {
            index: best.index,
            data: best.data,
            rect: best.data.rect,
            score: 0,
            metrics: {
                primary: 0,
                secondary: 0,
                distance: 0,
                alignment: 0,
                deltaX: 0,
                deltaY: 0,
                gridAligned: best.gridAligned,
            },
            passIndex: -1, // wrap pass marker
        };
    }

    /**
     * IntersectionObserver helpers for Spatial Navigation.
     *
     * Keeps geometry in sync for lazily-loaded elements that enter the viewport.
     */
    const log$d = createLogger('Intersection');
    const observerConfigKeys = new WeakMap();
    function supportsIntersectionObserver() {
        return typeof window !== 'undefined' && typeof window.IntersectionObserver !== 'undefined';
    }
    function createObserver(state) {
        if (!supportsIntersectionObserver()) {
            debugLog(log$d, 'IntersectionObserver unsupported in this environment');
            return null;
        }
        const config = state.config; // Assuming proper config
        const makeOptions = (rootMargin) => ({
            root: null,
            rootMargin,
            threshold: config.intersectionThreshold ?? 0,
        });
        const callback = (entries, observer) => {
            if (!isCurrentInstall(state.handlerId)) {
                observer.disconnect();
                if (state.intersectionObserver === observer)
                    state.intersectionObserver = null;
                // disconnect() drops every native observation — the tracked set must
                // be dropped with it, or a later re-sync would treat never-re-observed
                // elements as already observed and silently kill geometry tracking.
                state.intersectionObserved?.clear();
                return;
            }
            entries.forEach((entry) => {
                const element = entry.target;
                // O(1) indexed lookup: a per-entry linear indexOf scan turned one
                // post-re-observation entry batch into O(N^2) identity comparisons
                // at the focusable cap — sustained main-thread jank on TV hardware.
                const focusEntry = state.focusableEntryByElement?.get(element);
                if (!focusEntry) {
                    observer.unobserve(element);
                    state.intersectionObserved?.delete(element);
                    return;
                }
                // Per-entry isolation (R17-08): the element may have been tampered
                // after the scan — a throwing geometry read must not abort the
                // observer callback batch for the remaining entries.
                try {
                    updateEntryGeometry(focusEntry, state);
                }
                catch {
                    // skip this entry's update
                }
            });
        };
        const configuredMargin = config.intersectionRootMargin || '200px';
        try {
            return new IntersectionObserver(callback, makeOptions(configuredMargin));
        }
        catch (error) {
            // intersectionRootMargin is consumer/page-adjacent configuration. An
            // invalid CSS margin must degrade to the safe default, not abort every
            // focus refresh by throwing out of the observer construction path.
            log$d.warn(`invalid intersectionRootMargin "${configuredMargin}" — using 200px`, error);
            try {
                return new IntersectionObserver(callback, makeOptions('200px'));
            }
            catch (fallbackError) {
                log$d.warn('IntersectionObserver construction failed', fallbackError);
                return null;
            }
        }
    }
    function syncIntersectionObserver(state) {
        const config = state.config;
        if (!config.observeIntersection || !supportsIntersectionObserver()) {
            detachIntersectionObserver(state);
            return;
        }
        const configKey = `${config.intersectionRootMargin || '200px'}\0${config.intersectionThreshold ?? 0}`;
        if (state.intersectionObserver && observerConfigKeys.get(state) !== configKey) {
            // IntersectionObserver options are immutable. A native config update to
            // rootMargin/threshold must recreate the observer rather than silently
            // keeping the stale geometry expansion contract.
            detachIntersectionObserver(state);
        }
        if (!state.intersectionObserver) {
            state.intersectionObserver = createObserver(state);
            if (state.intersectionObserver)
                observerConfigKeys.set(state, configKey);
        }
        if (!state.intersectionObserver) {
            return;
        }
        // Diff-sync observations instead of disconnect + re-observe-all. A full
        // re-observation regenerates an initial entry batch for EVERY element on
        // EVERY refresh — the batch alone is linear before any callback work.
        const observer = state.intersectionObserver;
        const observed = state.intersectionObserved;
        const current = new Set(Array.isArray(state.focusableElements) ? state.focusableElements : []);
        observed.forEach((element) => {
            if (!current.has(element)) {
                try {
                    observer.unobserve(element);
                }
                catch {
                    // ignore
                }
                observed.delete(element);
            }
        });
        current.forEach((element) => {
            if (!observed.has(element)) {
                try {
                    observer.observe(element);
                    observed.add(element);
                }
                catch {
                    // Ignore observation failures (detached nodes, etc.).
                }
            }
        });
    }
    function observeNewElement(state, element) {
        if (!state || !element || !state.intersectionObserver) {
            return;
        }
        try {
            state.intersectionObserver.observe(element);
            state.intersectionObserved?.add(element);
        }
        catch {
            // ignore
        }
    }
    function unobserveElement(state, element) {
        if (!state || !element || !state.intersectionObserver) {
            return;
        }
        try {
            state.intersectionObserver.unobserve(element);
            state.intersectionObserved?.delete(element);
        }
        catch {
            // ignore
        }
    }
    function detachIntersectionObserver(state) {
        if (state && state.intersectionObserver) {
            state.intersectionObserver.disconnect();
            state.intersectionObserver = null;
        }
        if (state) {
            state.intersectionObserved?.clear();
            observerConfigKeys.delete(state);
        }
    }

    /**
     * DOM utilities for Spatial Navigation System
     *
     * Handles element discovery, focus management, and element description.
     * Features Shadow DOM traversal, virtual scroll detection, and accessibility announcer.
     */
    const log$c = createLogger('DOM');
    /** Threshold above which a focusable refresh is logged as slow (ms). */
    const SLOW_REFRESH_THRESHOLD_MS = 50;
    const focusableSelector = 'a[href], a[aria-haspopup], [role="link"], button:not([disabled]), [role="button"], [aria-haspopup="true"], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';
    // ===== Shadow DOM Traversal =====
    /** Maximum nested shadow-root depth. Prevents stack overflow before the node budget applies. */
    const MAX_SHADOW_DEPTH = 16;
    /** Maximum virtualized containers instrumented per scan. Each container costs up to three sentinel observations. */
    const MAX_VIRTUAL_CONTAINERS = 64;
    /** Maximum focus-group containers instantiated per refresh. Bounds FocusGroup allocation and hierarchy sorting on hostile pages. */
    const MAX_FOCUS_GROUP_CONTAINERS = 512;
    /**
     * Focus-group container discovery during the scan. Membership resolution
     * itself happens per-candidate over slot-aware flat-tree ancestry (see
     * createGroupMembershipResolver) — scan-time depth tracking resolved DOM-tree
     * ancestry, which cannot represent slot reparenting and left slotted members
     * recorded as ungrouped while movement-time containment treated them as
     * members. Discovery remains scan-time work: every scanned element carrying
     * data-focus-group is collected once, feeding group registration independent
     * of whether the container is itself focusable.
     */
    function collectGroupContainer(element, groupContainers) {
        if (!groupContainers || groupContainers.length >= MAX_FOCUS_GROUP_CONTAINERS)
            return;
        // Direct attribute read matches the movement-time and incremental
        // membership definitions exactly — one container definition everywhere.
        if (element.hasAttribute('data-focus-group')) {
            groupContainers.push(element);
        }
    }
    /**
     * Find focusable elements including those in Shadow DOM.
     * Recursively traverses shadow roots; slotted light-DOM content needs no special
     * handling — it is the host's light children, which the same walk already visits.
     *
     * Performance optimizations:
     * - Uses Set<Element> for O(1) duplicate detection instead of Array.includes() O(n)
     * - Single pass through light DOM elements
     * - Early bailout for non-Shadow DOM mode
     *
     * @param root - Root node to search from (document, shadowRoot, or element)
     * @param config - Configuration object
     * @param visited - Set of visited shadow roots (to prevent infinite loops)
     * @param seen - Set of already-found elements (for deduplication)
     * @returns Array of focusable elements
     */
    function findFocusablesDeep(root, config, groupContainers = [], visited = new Set(), seen = new Set(), budget = { nodes: MAX_SCAN_NODES }, shadowDepth = 0, modals = []) {
        const results = [];
        // Prevent infinite loops with circular shadow DOM references
        if (visited.has(root)) {
            return results;
        }
        if (root.nodeType === 11) {
            // ShadowRoot. Depth is separate from the scan-node budget: deeply nested
            // shadow roots recurse before enough hosts are visited to exhaust it.
            if (shadowDepth > MAX_SHADOW_DEPTH) {
                warnThrottled(log$c, 'shadow-depth-cap', 10000, `shadow DOM depth cap ${MAX_SHADOW_DEPTH} exceeded; truncating traversal`);
                return results;
            }
            visited.add(root);
        }
        const traverseShadow = !!(config && config.traverseShadowDom);
        // Single lazy, budget-bounded pre-order walk of this root's light tree. Per
        // element: collect it if focusable and descend into its shadow root. One
        // bounded walk (rather than querySelectorAll, which materializes the full
        // match list up front) means a hostile, very large DOM can never force a
        // complete enumeration before the shared node budget applies. The walk stays
        // within this root; the recursion descends across shadow boundaries, sharing
        // the same budget.
        try {
            walkElementsBounded(root, budget, (element, _depth) => {
                // Per-element exception isolation (R14-01): a hostile page can
                // define own throwing `matches`/`hasAttribute`/`shadowRoot`/
                // `tagName` properties on individual elements. Without isolation
                // the first such element aborts the entire scan, and the outer
                // catch fires a prod-retained warn per refresh at mutation cadence.
                // A throwing element is treated as a non-match — it can only
                // degrade its own page.
                try {
                    if (isModalDialog(element))
                        modals.push(element);
                    if (config.focusGroups?.enabled !== false)
                        collectGroupContainer(element, groupContainers);
                    if (!seen.has(element) && element.matches(focusableSelector)) {
                        seen.add(element);
                        results.push(element);
                    }
                    if (!traverseShadow) {
                        return;
                    }
                    // Descend into the element's shadow root, sharing the budget. We do
                    // NOT separately resolve <slot> assignments: slotted content is the
                    // host's LIGHT-DOM children, which this same walk already visits in
                    // the host's containing tree (deduped via `seen`). Calling
                    // slot.assignedElements() would materialize the full assigned array
                    // up front — exactly what this bounded walk exists to avoid.
                    const host = element;
                    // Intrinsic shadow read (R23-05): in deep-scan mode this
                    // descent is also the modal-collection path — a lying own
                    // shadowRoot=null hides shadow-hosted dialogs from discovery
                    // and their inertness scoping never applies.
                    let hostShadow = null;
                    const hostShadowGet = intrinsicShadowRootGet();
                    try {
                        hostShadow =
                            typeof hostShadowGet === 'function'
                                ? (hostShadowGet.call(host) ?? null)
                                : (host.shadowRoot ?? null);
                    }
                    catch {
                        hostShadow = null;
                    }
                    if (hostShadow && !visited.has(hostShadow)) {
                        const shadowResults = findFocusablesDeep(hostShadow, config, groupContainers, visited, seen, budget, shadowDepth + 1, modals);
                        // Do not use `results.push(...shadowResults)`: the scan budget
                        // permits enough matches for spread arguments to hit engine
                        // argument-count limits on hostile pages. A plain loop keeps
                        // deep shadow traversal within the same bounded-memory model.
                        for (const shadowResult of shadowResults) {
                            results.push(shadowResult);
                        }
                    }
                }
                catch {
                    return;
                }
            });
        }
        catch (e) {
            warnThrottled(log$c, 'deep-scan-failed', 10000, 'deep DOM traversal error', e);
        }
        return results;
    }
    // ===== Virtual Scroll / Infinite List Support =====
    /**
     * Detect virtual scroll containers on the page.
     *
     * @param config - Configuration object with virtualContainerSelectors
     * @returns Array of detected virtual containers
     */
    function detectVirtualContainers(config) {
        if (!config || !config.observeVirtualContainers) {
            return [];
        }
        const selectors = config.virtualContainerSelectors || [];
        const containers = [];
        if (selectors.length === 0) {
            return containers;
        }
        // Validate selectors once on a detached probe (matches() throws on invalid
        // syntax without touching the document), then find matches in a single lazy,
        // budget-bounded walk testing the COMBINED selector list. This avoids
        // querySelectorAll's full match-list materialization — a page matching many
        // of the (default-on) virtual-container selectors cannot force a huge
        // allocation during sentinel setup — while staying one matches() per element
        // regardless of how many selectors are configured.
        const probe = document.createElement('div');
        const valid = selectors.filter((s) => {
            try {
                probe.matches(s);
                return true;
            }
            catch {
                return false;
            }
        });
        if (valid.length === 0) {
            return containers;
        }
        const combined = valid.join(', ');
        const seen = new Set();
        try {
            walkElementsBounded(document, { nodes: MAX_SCAN_NODES }, (el) => {
                if (containers.length >= MAX_VIRTUAL_CONTAINERS)
                    return false;
                // Per-element isolation (R14-01): own throwing `matches` properties
                // must not abort the scan — throwing elements are non-matches.
                try {
                    if (el.matches(combined)) {
                        const host = el;
                        if (!seen.has(host)) {
                            seen.add(host);
                            containers.push(host);
                        }
                    }
                }
                catch {
                    return undefined;
                }
                return undefined;
            });
        }
        catch (e) {
            warnThrottled(log$c, 'virtual-container-scan-failed', 10000, 'virtual container scan failed', e);
        }
        return containers;
    }
    /**
     * Attach sentinel observers to virtual scroll containers.
     * Triggers refresh when sentinel elements become visible (indicating scroll near boundary).
     *
     * @param state - Global state object
     */
    function attachVirtualScrollSentinels(state) {
        const config = state.config; // Assuming initialized state has config
        if (!config.observeVirtualContainers) {
            return;
        }
        // Disconnect existing observer
        if (state.virtualSentinelObserver) {
            state.virtualSentinelObserver.disconnect();
            state.virtualSentinelObserver = null;
        }
        const containers = detectVirtualContainers(config);
        state.virtualContainers = containers;
        if (containers.length === 0) {
            return;
        }
        debugLog(log$c, `detected ${containers.length} virtual scroll containers`);
        const debounceMs = config.virtualScrollDebounce ?? 150;
        let debounceTimer = null;
        if (typeof IntersectionObserver !== 'function') {
            debugLog(log$c, 'virtual scroll sentinels unavailable: IntersectionObserver missing');
            return;
        }
        const observer = new IntersectionObserver((entries) => {
            if (!isCurrentInstall(state.handlerId)) {
                observer.disconnect();
                if (state.virtualSentinelObserver === observer)
                    state.virtualSentinelObserver = null;
                return;
            }
            const shouldRefresh = entries.some((entry) => entry.isIntersecting);
            if (shouldRefresh && !state.virtualScrollPending) {
                state.virtualScrollPending = true;
                if (debounceTimer) {
                    clearTimeout(debounceTimer);
                }
                debounceTimer = setTimeout(() => {
                    // A runtime config update, re-scan, or newer content-script
                    // installation can detach this observer before its trailing
                    // debounce fires. Do not let a stale timer resurrect scanning
                    // work that the active config/installation disabled.
                    if (state.virtualSentinelObserver !== observer)
                        return;
                    if (!isCurrentInstall(state.handlerId)) {
                        observer.disconnect();
                        if (state.virtualSentinelObserver === observer)
                            state.virtualSentinelObserver = null;
                        return;
                    }
                    debugLog(log$c, 'virtual scroll sentinel triggered refresh');
                    state.dirty = true; // Invalidate precomputed cache before the scan
                    refreshFocusables(state);
                    state.dirty = false; // The scan just consumed the mutation state
                    state.virtualScrollPending = false;
                }, debounceMs);
            }
        }, {
            rootMargin: '300px',
            threshold: 0,
        });
        // Observe sentinel elements (first and last visible children)
        for (const container of containers) {
            // Per-container isolation (R15-05): children is an attacker-overridable
            // accessor — a throwing container must not abort sentinel setup (which
            // runs before key handler attachment during init) nor config updates.
            // The ENTIRE per-container block stays inside the guard (R16-03): the
            // accessor need not throw — it can return a throwing proxy or fake
            // collection whose length/index reads throw, or non-Element entries.
            try {
                const children = container.children;
                const observeIfElement = (candidate) => {
                    if (candidate instanceof Element)
                        observer.observe(candidate);
                };
                if (children.length > 2) {
                    // Observe elements near the boundaries
                    const sentinelIndexes = [1, Math.floor(children.length / 2), children.length - 2];
                    for (const index of sentinelIndexes) {
                        observeIfElement(children[index]);
                    }
                }
                else if (children.length > 0) {
                    observeIfElement(children[0]);
                    if (children.length > 1) {
                        observeIfElement(children[children.length - 1]);
                    }
                }
            }
            catch {
                continue;
            }
        }
        state.virtualSentinelObserver = observer;
    }
    /**
     * Detach virtual-scroll sentinel tracking, including any stale-container state.
     * Used by runtime config updates that disable `observeVirtualContainers`.
     */
    function detachVirtualScrollSentinels(state) {
        if (state.virtualSentinelObserver) {
            state.virtualSentinelObserver.disconnect();
            state.virtualSentinelObserver = null;
        }
        state.virtualContainers = [];
        state.virtualScrollPending = false;
    }
    // ===== Accessibility Announcer =====
    /**
     * Setup ARIA live region for accessibility announcements.
     *
     * @param state - Global state object
     */
    function setupAccessibilityAnnouncer(state) {
        const config = state.config;
        if (!config.enableAria) {
            return;
        }
        let announcer = document.getElementById('spatnav-announcer');
        const created = !announcer;
        if (!announcer) {
            announcer = document.createElement('div');
            announcer.id = 'spatnav-announcer';
            document.body.appendChild(announcer);
        }
        // Normalize even when reusing an existing node. The id is reserved extension
        // chrome; a page-precreated node must not be able to remove the live-region
        // semantics or visually expose announcement text/focusables.
        announcer.setAttribute('aria-live', 'polite');
        announcer.setAttribute('aria-atomic', 'true');
        announcer.setAttribute('role', 'status');
        announcer.className = 'sr-only';
        announcer.style.cssText =
            'position: absolute !important;' +
                'width: 1px !important;' +
                'height: 1px !important;' +
                'padding: 0 !important;' +
                'margin: -1px !important;' +
                'overflow: hidden !important;' +
                'clip: rect(0, 0, 0, 0) !important;' +
                'white-space: nowrap !important;' +
                'border: 0 !important;';
        if (created) {
            debugLog(log$c, 'accessibility announcer created');
        }
        state.announcer = announcer;
    }
    /**
     * Announce a message via ARIA live region.
     *
     * @param message - Message to announce
     * @param state - Global state object
     * @param priority - 'polite' or 'assertive'
     */
    function announce(message, state, priority = 'polite') {
        const config = state.config;
        if (!config.enableAria || !state.announcer) {
            return;
        }
        // Set priority
        state.announcer.setAttribute('aria-live', priority);
        // Clear then set to trigger announcement (required for repeated messages)
        state.announcer.textContent = '';
        requestAnimationFrame(() => {
            if (!isCurrentInstall(state.handlerId))
                return;
            if (state.announcer) {
                state.announcer.textContent = message;
            }
        });
    }
    /**
     * Get a verbose description of an element for accessibility.
     *
     * @param el - Element to describe
     * @param config - Configuration object
     * @returns Verbose description
     */
    function getAccessibleDescription(el, config) {
        // Fail-soft wrapper (R16-04): every read below is attacker-overridable and
        // this runs on the live-region announcement path per navigation — one
        // throwing accessor or non-string malicious return degrades the
        // description to '' instead of escaping into the keydown handler.
        try {
            return getAccessibleDescriptionInner(el, config);
        }
        catch {
            return '';
        }
    }
    function getAccessibleDescriptionInner(el, config) {
        let tagName;
        try {
            tagName = typeof el?.tagName === 'string' ? el.tagName : '';
        }
        catch {
            return '';
        }
        if (!el || !tagName) {
            return '';
        }
        const parts = [];
        // Accessibility text is attacker-controlled and is copied into a live
        // region on every navigation. Cap each source AT THE ATTRIBUTE — before any
        // trim/split/compare touches it — so a huge label/title cannot amplify a
        // keypress into a large transient copy.
        const ACCESSIBLE_TEXT_MAX = 256;
        const ariaLabelRaw = el.getAttribute('aria-label');
        const ariaLabelledByRaw = el.getAttribute('aria-labelledby');
        const titleRaw = el.getAttribute('title');
        const ariaLabel = typeof ariaLabelRaw === 'string' ? ariaLabelRaw.slice(0, ACCESSIBLE_TEXT_MAX) : undefined;
        const ariaLabelledBy = typeof ariaLabelledByRaw === 'string' ? ariaLabelledByRaw.slice(0, 512) : undefined;
        const title = typeof titleRaw === 'string' ? titleRaw.slice(0, ACCESSIBLE_TEXT_MAX) : undefined;
        if (ariaLabel) {
            parts.push(ariaLabel.trim().substring(0, ACCESSIBLE_TEXT_MAX));
        }
        else if (ariaLabelledBy) {
            const labelledText = ariaLabelledBy
                .split(/\s+/)
                .slice(0, 8)
                .map((id) => {
                const labelEl = document.getElementById(id);
                // Bounded extraction: raw `textContent` materializes the label
                // element's ENTIRE descendant text before the 256-char trim —
                // a page pointing every focusable's aria-labelledby at one huge
                // container turned each navigation into a multi-megabyte copy.
                if (!labelEl)
                    return '';
                return getBoundedTextContent(labelEl, ACCESSIBLE_TEXT_MAX, 64)
                    .trim()
                    .substring(0, ACCESSIBLE_TEXT_MAX);
            })
                .filter(Boolean)
                .join(' ')
                .substring(0, ACCESSIBLE_TEXT_MAX);
            if (labelledText) {
                parts.push(labelledText);
            }
        }
        else {
            const text = getBoundedTextContent(el, 256, 256).trim().substring(0, 50);
            if (text) {
                parts.push(text);
            }
        }
        if (title && !parts.includes(title)) {
            parts.push(title.trim().substring(0, ACCESSIBLE_TEXT_MAX));
        }
        // Add role information
        const role = (el.getAttribute('role') || el.tagName.toLowerCase()).substring(0, 32);
        const roleNames = Object.assign(Object.create(null), {
            a: 'link',
            button: 'button',
            input: el.type || 'text field',
            select: 'dropdown',
            textarea: 'text area',
            checkbox: 'checkbox',
            radio: 'radio button',
        });
        const roleName = roleNames[role] || role;
        if (config && config.verboseDescriptions) {
            return `${parts.join(', ')} (${roleName})`;
        }
        return parts.join(', ') || roleName;
    }
    /**
     * Get the currently active element (focused).
     * Ignores body/documentElement.
     *
     * @returns Active element or null
     */
    function getActiveElement() {
        // Entry read inside a guard (R17-07): document.activeElement is itself an
        // overridable accessor — a throwing document degrades to no-active-element
        // rather than escaping every keydown/refresh caller.
        let active;
        try {
            // Intrinsic-first (R23-01): this read is the ROOT nomination of the
            // activation-target chain — an own document.activeElement getter can
            // nominate any element as user-focused, and every downstream shadow
            // step being intrinsic does not help if the root is forged. The
            // intrinsic getter bypasses own/prototype tampering entirely; the own
            // read is the harness-only fallback where no capture exists.
            const docActiveGet = intrinsicDocumentActiveGet();
            active = typeof docActiveGet === 'function' ? docActiveGet.call(document) : document.activeElement;
        }
        catch {
            return null;
        }
        // `document.activeElement` stops at an open shadow host. Spatial navigation
        // tracks focusables inside open shadow roots, so descend to the deepest
        // active element with the same depth cap used for shadow traversal. Closed
        // roots intentionally remain opaque at their host.
        for (let depth = 0; active && depth < MAX_SHADOW_DEPTH; depth++) {
            // R22-03: this descent decides which element activation treats as
            // user-focused — own shadowRoot/activeElement reads let a lying getter
            // NOMINATE an arbitrary element as the activation target. Descend
            // intrinsically and verify each nominated active element is genuinely
            // contained in that shadow tree; any unverifiable or foreign step
            // stops at the last verified host rather than accepting the
            // nomination. Per-step isolation from R16-01 is subsumed.
            let shadow;
            const shadowGet = intrinsicShadowRootGet();
            try {
                shadow =
                    typeof shadowGet === 'function'
                        ? (shadowGet.call(active) ?? null)
                        : (active.shadowRoot ?? null);
            }
            catch {
                break;
            }
            if (!shadow)
                break;
            let shadowActive;
            const activeGet = intrinsicShadowActiveGet();
            try {
                shadowActive =
                    typeof activeGet === 'function' ? activeGet.call(shadow) : (shadow.activeElement ?? null);
            }
            catch {
                break;
            }
            if (!shadowActive || shadowActive === active)
                break;
            // Membership proof: the nominated element must belong to this shadow
            // tree — a lying activeElement nomination outside it is rejected.
            // DOM-tree contains is CORRECT here — verified platform truth, not an
            // oversight: a shadow root's activeElement nomination is always
            // shadow-tree-internal by construction. Slotted light-DOM content is
            // never nominated (WHATWG html#4837 — rniwa: "activeElement wouldn't
            // point to a slot even if the element inside the slot had focus";
            // empirically verified in Chromium 2026-12: document.activeElement IS
            // the slotted element itself, shadow.activeElement is null). Do not
            // "fix" this to flat-tree — there is no scenario it would serve, and
            // strict tree membership is the strictest correct forgery proof.
            // Intrinsic contains (R23-03): in fallback embeddings where the
            // nomination itself came from an own read, an own contains=()=>true
            // would let the attacker verify their own forgery. Unverifiable
            // containment fails closed — the descent stops at the last verified
            // host rather than accepting the nomination.
            let member;
            const containsFn = intrinsicNodeContains();
            try {
                member =
                    typeof containsFn === 'function'
                        ? containsFn.call(shadow, shadowActive) === true
                        : shadow.contains(shadowActive) === true;
            }
            catch {
                member = false;
            }
            if (!member)
                break;
            active = shadowActive;
        }
        if (!active || active === document.body || active === document.documentElement) {
            return null;
        }
        return active;
    }
    /**
     * Create a short string description of an element for debugging.
     * Format: tag#id.class1.class2
     *
     * @param el - Element to describe
     * @returns Description string
     */
    function describeElement(el) {
        // Fail-soft throughout (R16-04): every property read on a page element is
        // attacker-overridable, and this descriptor runs on non-debug paths
        // (position hints, preview data-target writes, instrumentation). A
        // throwing accessor degrades that piece of the description, not the
        // caller. Non-string malicious returns are type-checked the same way.
        let tagName;
        try {
            tagName = typeof el?.tagName === 'string' ? el.tagName : '';
        }
        catch {
            return '';
        }
        if (!el || !tagName) {
            return '';
        }
        // ids/classes are attacker-controlled and this descriptor is copied into
        // logs, position hints, and test instrumentation. Bound them so a huge
        // attribute cannot amplify routine navigation into large string copies.
        let rawId;
        try {
            rawId = typeof el.id === 'string' ? el.id : '';
        }
        catch {
            rawId = '';
        }
        const id = rawId ? '#' + rawId.substring(0, 64) : '';
        let classes = '';
        // Slice before trim — the focus-recovery scan evaluates this once per
        // entry, so an unbounded whitespace-heavy class multiplied a full-string
        // trim by the candidate count (measured ~3.6ms per element pre-fix).
        let rawClassName;
        try {
            rawClassName = typeof el.className === 'string' ? el.className : '';
        }
        catch {
            rawClassName = '';
        }
        const boundedClassName = rawClassName.slice(0, 128);
        if (boundedClassName.trim().length > 0) {
            classes =
                '.' +
                    boundedClassName
                        .trim()
                        .split(/\s+/)
                        .slice(0, 2)
                        .map((cls) => cls.substring(0, 32))
                        .join('.');
        }
        let boundedText;
        try {
            boundedText = getBoundedTextContent(el, 256, 256).trim();
        }
        catch {
            boundedText = '';
        }
        const text = boundedText ? ` ("${boundedText.substring(0, 20)}")` : '';
        return tagName.toLowerCase() + id + classes + text;
    }
    /**
     * Upper bound on focusable candidates processed per refresh. Each candidate
     * incurs a `getComputedStyle` plus geometry/group work in the loop below, so an
     * uncapped list would let a hostile page that renders millions of focusable
     * elements turn every focus refresh into a denial of service. 5,000 is already
     * far beyond a usable D-pad navigation set and several times the benchmarked
     * large-page target (1,000 nodes); legitimate virtualized UIs keep their DOM
     * far below this bound.
     */
    const MAX_FOCUSABLE_NODES = 5000;
    /**
     * Truncate the focusable-candidate list to `max`, warning once on overflow.
     * Returns the original array reference when under the cap (no copy on the hot
     * path). Final guard on the per-node processing loop, after the bounded scan
     * (which already caps elements visited) and any iframe additions.
     */
    function capFocusableNodes(nodes, max = MAX_FOCUSABLE_NODES) {
        if (nodes.length <= max) {
            return nodes;
        }
        warnThrottled(log$c, 'focusable-candidate-cap', 10000, `focusable candidates (${nodes.length}) exceed cap ${max}; truncating`);
        return nodes.slice(0, max);
    }
    function invalidatePrecomputedTargets(state) {
        state.precomputedTargets = null;
        state.precomputedForIndex = -1;
        state.precomputedTimestamp = 0;
    }
    /**
     * Bounded `aria-hidden` ancestor check. Native `closest()` is linear in
     * attacker-controlled DOM depth and runs once per focusable candidate; a very
     * deeply nested page could otherwise multiply the scan cap by hundreds of
     * thousands of ancestor steps. Beyond the bound we fail CLOSED: treating an
     * unverifiable deep subtree as hidden is safer than letting a hostile page
     * bypass `aria-hidden` merely by adding nesting.
     */
    function hasAriaHiddenAncestor(el) {
        const MAX_ARIA_HIDDEN_ANCESTORS = 128;
        let current = el;
        for (let depth = 0; current && depth < MAX_ARIA_HIDDEN_ANCESTORS; depth++) {
            // Intrinsic attribute read (R24-05) — unverifiable fails closed
            // (hidden), matching the depth-cap policy.
            const hidden = intrinsicAttr(current, 'aria-hidden');
            if (hidden === undefined)
                return true;
            if (hidden === 'true')
                return true;
            current = getShadowAwareParent(current);
        }
        return current !== null;
    }
    /**
     * Bounded `inert` ancestor check, mirroring the aria-hidden fail-closed depth
     * policy. Inert descendants match the focusable selector and pass every other
     * eligibility test, yet HTMLElement.focus() can never focus them — scoring
     * keeps selecting geometrically-optimal inert decoys, focus application fails,
     * and the keypress is consumed without progress. Attribute-based: the `inert`
     * IDL property reflects the attribute, so one check covers both assignment
     * paths. An unterminated chain (beyond the depth cap) is treated as inert —
     * deep nesting must not bypass the exclusion. The implicit inertness an open
     * modal <dialog> creates for background content is handled separately in
     * buildEligibleFocusableEntry through the batch-memoized `:modal` lookup.
     */
    function hasInertAncestor(el, stopAtModal = null) {
        const MAX_INERT_ANCESTORS = 128;
        let current = el;
        for (let depth = 0; current && depth < MAX_INERT_ANCESTORS; depth++) {
            // Intrinsic attribute read (R24-05): a lying hasAttribute hides genuine
            // inert state the browser still enforces — the decoy is admitted and
            // focus() never reaches it. Unverifiable fails closed (inert).
            const inert = intrinsicHasAttr(current, 'inert');
            if (inert !== false)
                return true;
            // Modal-inertness escape: when a dialog is modal, the platform makes
            // the whole document inert EXCEPT the dialog's flat-tree subtree — and
            // that exception overrides inertness INHERITED from the dialog's own
            // ancestors. A showModal() dialog inside an inert wrapper (directly or
            // through a slot) still accepts browser focus, so walking above the
            // active modal rejects controls the platform truthfully renders
            // interactive. The modal itself is still checked above — explicit
            // inert on the dialog element is not inherited inertness.
            if (stopAtModal && current === stopAtModal)
                return false;
            current = getShadowAwareParent(current);
        }
        return current !== null;
    }
    /**
     * Is this element a currently-modal <dialog>? `:modal` is the only reliable
     * signal for showModal()-created implicit inertness; engines without the
     * pseudo-class degrade to false (no modal filtering) rather than throwing.
     */
    function isModalDialog(el) {
        // Intrinsic reads (R23-05): modality decides page-wide candidate
        // exclusion, so its evidence must be ground truth — own tagName/matches
        // reads let a genuine dialog hide (filtering silently absent) or a plain
        // element masquerade (page-wide exclusion). Unverifiable fails closed to
        // not-modal, matching the historical throwing-accessor degradation.
        try {
            const tagGet = intrinsicTagNameGet();
            const tag = typeof tagGet === 'function' ? tagGet.call(el) : el.tagName;
            if (tag !== 'DIALOG')
                return false;
            return intrinsicMatches(el, ':modal') === true;
        }
        catch {
            return false;
        }
    }
    /**
     * Pick the effective modal dialog from all currently-open modals. Platforms
     * do not expose the top-layer stack, so when several modal dialogs are open
     * simultaneously the LAST in document/composed order is the heuristic — later
     * dialogs are overwhelmingly appended later and opened later. The residual
     * (pathological reordering of stacked modals) is documented in SECURITY.md;
     * single-modal pages — the overwhelming case — are exact.
     */
    function topmostModal(modals) {
        return modals.length > 0 ? modals[modals.length - 1] : null;
    }
    /**
     * Light+shadow modal discovery for the incremental paths. The full scan does
     * NOT use this — it collects dialogs from its own walked node array instead,
     * at zero extra DOM cost and with exactly the scan's shadow-traversal policy.
     * This bounded composed walk exists because document.querySelector never
     * pierces shadow roots, where overlay frameworks sometimes host dialogs.
     * Missing a deeper-than-budget shadow modal degrades to pre-modal-filtering
     * behavior (candidates remain) — never to wrongful exclusion.
     */
    // Engine pseudo-class support probes (R24-04): the historical probe ran
    // document.querySelector('dialog:modal') and discarded the result — but
    // querySelector is a page-controlled own method, and a throwing one silently
    // disabled ALL modal filtering on incremental flushes (the null was cached as
    // authoritative). Probing through intrinsicMatches on a DETACHED element is
    // page-invisible: the element is never inserted, the read is intrinsic, and
    // the result is an engine property — cached once per pseudo.
    // R26-04: probe results cache with TTL — positive proofs cache forever (an
    // engine that supports a pseudo never stops supporting it), but inconclusive
    // results cache only briefly: permanent caching could latch transient
    // tampering, while never caching re-ran the full probe — intrinsic
    // createElement plus a throwing matches call — for EVERY one of up to 5000
    // candidates on every refresh, a per-element amplification. The TTL keeps
    // the fail-closed posture while bounding probe cost to once per window.
    const pseudoSupportCache = new Map();
    const INCONCLUSIVE_PROBE_TTL_MS = 5000;
    function probePseudoSupport(doc, pseudo) {
        const cached = pseudoSupportCache.get(pseudo);
        // R27-02: the freshness clock is the intrinsic time source — a redefined
        // performance.now can neither freeze an inconclusive verdict into
        // permanence nor NaN the expiry into per-candidate re-probing. A null
        // (unverifiable) reading does NOT expire entries — that would re-probe
        // per candidate, recreating the amplification the TTL exists to bound;
        // the cached verdict stands until the clock recovers, which on genuine
        // engines is never. Positive proofs cache permanently regardless.
        const now = intrinsicNow();
        if (cached !== undefined && (cached.supported !== null || now === null || cached.expiresAt > now)) {
            return cached.supported;
        }
        // R25-02: the probe element must come from the INTRINSIC createElement —
        // a page-controlled replacement returning a fake receiver makes
        // intrinsicMatches throw, and treating that throw as 'unsupported' would
        // poison the support verdict. Tri-state: true = the pseudo provably
        // parses and evaluates (a boolean result in either direction is proof of
        // support); null = inconclusive (genuinely unsupported engine OR
        // unverifiable probe). Only positive proof caches permanently;
        // inconclusive results cache for the short TTL above (R26-04).
        const probeBase = intrinsicNow();
        const probe = intrinsicCreateElement(doc, pseudo === ':modal' ? 'dialog' : 'button');
        if (probe === null) {
            pseudoSupportCache.set(pseudo, {
                supported: null,
                expiresAt: (probeBase ?? 0) + INCONCLUSIVE_PROBE_TTL_MS,
            });
            return null;
        }
        const result = intrinsicMatches(probe, pseudo);
        if (result === null) {
            pseudoSupportCache.set(pseudo, {
                supported: null,
                expiresAt: (probeBase ?? 0) + INCONCLUSIVE_PROBE_TTL_MS,
            });
            return null;
        }
        pseudoSupportCache.set(pseudo, { supported: true, expiresAt: Infinity });
        return true;
    }
    function findOpenModalDialog(doc) {
        // Uniform composed-order discovery — no light fast path: a light hit that
        // short-circuits shadow discovery picks the wrong modal whenever a light
        // dialog and a later shadow dialog are stacked (R8-1). Engines without
        // :modal support degrade to no filtering, exactly as before; an
        // inconclusive probe fails toward discovery (R24-04).
        if (probePseudoSupport(doc, ':modal') !== true) {
            // Inconclusive/unsupported: no incremental modal filtering — fail
            // toward discovery semantics exactly as pre-probe versions did.
            return null;
        }
        const modals = [];
        try {
            walkComposedElementsBounded(doc.documentElement, { nodes: MAX_SCAN_NODES }, (el) => {
                if (isModalDialog(el))
                    modals.push(el);
            });
        }
        catch {
            // walker failures degrade to no filtering
        }
        return topmostModal(modals);
    }
    /**
     * O(1) modal resolution for incremental flushes (R8-6). The scan-cached value
     * is authoritative because every observable modal-state transition forces the
     * scan to re-run: showModal()/close() toggle the mutation-observed 'open'
     * attribute, which is full-refresh-classified. The only incremental-visible
     * transition is DETACHMENT (childList removal), caught by isConnected — a
     * disconnected or no-longer-modal cache entry triggers exactly one bounded
     * re-evaluation, amortizing the walk to genuine modal churn rather than every
     * flush. Shadow-internal showModal is invisible to document-level observers
     * platform-wide; that gap predates this design and bounds any implementation.
     */
    /**
     * Re-evaluation throttle for unverifiable modal-cache probes (R16-07): a
     * dialog with an own throwing isConnected getter made every probe throw, and
     * treating that as proven-stale re-ran the full composed discovery walk on
     * EVERY incremental flush — permanently defeating the O(1) scan cache the
     * flush design depends on. Keyed per state so separate installations do not
     * share the budget.
     */
    const modalReevalAt = new WeakMap();
    const MODAL_REEVAL_MIN_INTERVAL_MS = 2000;
    function resolveFlushModalDialog(state) {
        const cached = state.scanModalDialog;
        if (cached === null) {
            // Authoritative negative: a modal can only appear through a transition
            // that forces a full scan (open is full-refresh-classified), which
            // re-populates this cache. Re-walking here would recreate the per-flush
            // full-tree amplification this design exists to remove.
            return null;
        }
        let valid = false;
        let probeThrew = false;
        // Prefer the intrinsic connection read: own isConnected overrides —
        // throwing OR lying — are invisible to it (R18-06). Only when the intrinsic
        // read is unavailable does the own property participate at all.
        const intrinsic = intrinsicIsConnected(cached);
        if (intrinsic !== null) {
            try {
                valid = intrinsic && isModalDialog(cached);
            }
            catch {
                probeThrew = true;
            }
        }
        else {
            try {
                valid = cached.isConnected && isModalDialog(cached);
            }
            catch {
                probeThrew = true;
            }
        }
        if (valid)
            return cached;
        // Throttle re-evaluation whenever the entry is verifiably CONNECTED but
        // the probe nonetheless failed — whether the probe threw (R16-07) or
        // modal-ness read as false (R19-05). The false-modality case covers lying
        // or throwing tagName/matches reads inside isModalDialog, which fail-soft
        // to not-modal indistinguishably from a genuine close. The throttle is
        // safe for genuine light-DOM closes: closing toggles the observed
        // 'open' attribute, which the mutation path already classifies as
        // full-scan — the cache is authoritatively refreshed there, making
        // per-flush re-evaluation pure amplification. Shadow-hosted closes are
        // covered instead by resetting the throttle on every authoritative scan
        // re-cache (R20-07).
        const connectedButInvalid = intrinsic === true || probeThrew;
        if (connectedButInvalid) {
            // R28-03: the throttle clock is the intrinsic time source — a page-
            // redefined Date.now could otherwise force per-flush composed-tree
            // re-walks or freeze the throttle shut. On an unverifiable clock the
            // cached verdict stands and no re-walk happens, matching the
            // probe-TTL fail-bounded policy (R27-02).
            const now = intrinsicNow();
            // R30-01: a missing stamp means never re-evaluated — the first genuine
            // invalidation must re-walk even inside the first interval after
            // navigation, or a stale modal verdict persists exactly when cold-load
            // modal churn is most likely.
            const lastReeval = modalReevalAt.get(state);
            if (now === null || (lastReeval !== undefined && now - lastReeval < MODAL_REEVAL_MIN_INTERVAL_MS)) {
                return cached;
            }
            modalReevalAt.set(state, now);
        }
        // intrinsic === false (genuine detachment) and non-throwing invalid probes
        // both land here without throttling — exactly the pre-existing amortized
        // behavior for genuine modal churn. Lying own isConnected getters never
        // reach this point at all (R18-06): the intrinsic read above either
        // validated the cache or reported true detachment.
        // The cached modal vanished through the one incremental-visible transition
        // (detachment) or closed without a scan in between. Re-evaluate once and
        // re-cache — the walk is amortized to genuine modal churn, not per-flush.
        const reevaluated = findOpenModalDialog(document);
        state.scanModalDialog = reevaluated;
        return reevaluated;
    }
    /**
     * Bounded composed containment: is `el` within `root`'s composed subtree?
     * Light-DOM contains() covers the common case; the shadow-aware walk handles
     * content composed across shadow boundaries (e.g. focusables inside a modal
     * dialog's shadow tree or slotted content).
     */
    function isComposedlyWithin(el, root) {
        if (root === el)
            return true;
        // R22-04: this proof decides modal implicit-inert admission — an own
        // contains=()=>true on the modal fail-OPENS it (background candidates
        // admitted despite browser inertness). Intrinsic containment is immune;
        // unverifiable falls through to the bounded composed walk, which reads
        // structure directly.
        const intrinsic = intrinsicNodeContains();
        if (typeof intrinsic === 'function') {
            try {
                if (intrinsic.call(root, el))
                    return true;
            }
            catch {
                // fall through to the composed walk
            }
        }
        else {
            try {
                if (root.contains(el))
                    return true;
            }
            catch {
                // fall through to the composed walk
            }
        }
        let current = el;
        for (let depth = 0; current && depth < 128; depth++) {
            if (current === root)
                return true;
            current = getShadowAwareParent(current);
        }
        return false;
    }
    /**
     * Build a focusable entry only when the element satisfies the shared
     * visibility/enabled/geometry criteria. Used by full scans and incremental
     * updates so the two paths cannot drift apart.
     *
     * `modalDialog` is the batch-memoized result of findOpenModalDialog — callers
     * compute it once per scan/flush rather than per element. While a modal
     * dialog is open the browser makes everything outside it implicitly inert;
     * candidates outside can never receive focus, so they are excluded exactly
     * like explicitly-inert content (otherwise scoring keeps selecting geometric
     * decoys behind the dialog and navigation stalls on failed focus attempts).
     */
    function isWithinExtensionChrome(el, state) {
        let current = el;
        for (let depth = 0; current && depth < 16; depth++) {
            if (current === state.overlayHost || current === state.announcer)
                return true;
            current = getShadowAwareParent(current);
        }
        return false;
    }
    /**
     * Resolve focus-group membership over the SAME slot-aware flat-tree ancestry
     * the movement-time containment checks use (containsShadowAware) and the
     * incremental insertion path uses (findFocusGroupContainer). Scan-time
     * depth-tracking resolves DOM-tree ancestry instead, which diverges for
     * slotted members: a light-DOM button rendering inside a shadow group through
     * a slot is a member by every movement-time measure yet recorded as ungrouped,
     * so boundary containment silently drops exactly when the member becomes the
     * current element.
     *
     * Memoization preserves the scan-time exactness economics (R3-1): candidates
     * are processed in scan order and every intermediate ancestor is cached with
     * its resolution, so shared chains cost O(1) amortized per element rather than
     * O(focusables × depth). The per-walk cap matches the incremental path exactly
     * — one ancestry definition, one container definition, one bound.
     */
    function createGroupMembershipResolver() {
        const cache = new Map();
        const MAX_CHAIN_ANCESTORS = 256; // aligned with findFocusGroupContainer
        return function resolve(element) {
            const existing = cache.get(element);
            if (existing !== undefined || cache.has(element))
                return existing ?? null;
            const chain = [];
            let current = element;
            let resolved = null;
            let depth = 0;
            while (current && depth < MAX_CHAIN_ANCESTORS) {
                if (current !== element) {
                    const hit = cache.get(current);
                    if (hit !== undefined || cache.has(current)) {
                        resolved = hit ?? null;
                        break;
                    }
                }
                if (current.hasAttribute('data-focus-group')) {
                    // Container-focusable membership in ITSELF matches the prior
                    // scan-tracker semantics exactly (visit() returns the element
                    // when it carries the attribute).
                    resolved = current;
                    break;
                }
                // <body> is inspected BEFORE the walk stops — a page-level group
                // declared on body is a legitimate container (the scan visits body
                // like any other element and registers it), so terminating the
                // climb at body without checking it orphaned the body's own group.
                // Nothing above body is inspected: html/document-level groups are
                // outside the contract, matching findFocusGroupContainer.
                if (current === document.body)
                    break;
                chain.push(current);
                current = getShadowAwareParent(current);
                depth++;
            }
            // Every element passed en route shares the same nearest container —
            // caching the intermediates is what makes repeated scans over shared
            // ancestor chains amortized-linear rather than quadratic.
            for (const intermediate of chain) {
                if (!cache.has(intermediate))
                    cache.set(intermediate, resolved);
            }
            cache.set(element, resolved);
            return resolved;
        };
    }
    function buildEligibleFocusableEntry(el, state, modalDialog = null) {
        if (!el || typeof el.getBoundingClientRect !== 'function') {
            return null;
        }
        if (modalDialog && !isComposedlyWithin(el, modalDialog)) {
            return null;
        }
        // Overlay/live-region internals are extension chrome, not page navigation
        // content. This also prevents a hostile page that injects focusables into
        // those fixed containers from consuming the bounded page-scan budget.
        if (isWithinExtensionChrome(el, state)) {
            return null;
        }
        // Actually-disabled test. The `disabled` IDL property only reflects the
        // element's own attribute; a control disabled through an ancestor
        // <fieldset disabled> is unfocusable in reality yet passed the property
        // check, producing phantom candidates that scoring kept selecting but
        // HTMLElement.focus() could never focus. `:disabled` implements the
        // full HTML semantics (fieldset ancestry, optgroup) for form elements
        // and never matches non-form elements. Intrinsic classification (R24-05):
        // lying own disabled/matches accessors hide genuine browser-enforced
        // blocking state, admitting decoys focus() can never reach — where the
        // engine provably supports :disabled an unverifiable element read fails
        // closed (ineligible); the IDL fallback remains only for engines without
        // the pseudo at all.
        const idlDisabled = !!el.disabled;
        let actuallyDisabled;
        if (probePseudoSupport(document, ':disabled') === true) {
            const intrinsicDisabled = intrinsicMatches(el, ':disabled');
            if (intrinsicDisabled === null) {
                return null; // unverifiable eligibility — fail closed
            }
            // Belt-and-suspenders composition: the IDL read can ADD blocking (a
            // genuinely-disabled control stays ineligible even if classification
            // is interfered with) and can never REMOVE it — in a genuine engine
            // :disabled is a superset of the IDL state, so this composition is
            // identical for untampered pages and stricter under tampering.
            actuallyDisabled = idlDisabled || intrinsicDisabled;
        }
        else {
            // R25-02: an inconclusive probe is fail-closed ineligible, not a
            // fallback to own matches — the probe receiver is intrinsically
            // genuine in every real deployment, so inconclusive means either a
            // genuinely ancient engine (outside the supported GeckoView target)
            // or active tampering with platform object graphs, and neither
            // justifies trusting page-controlled classification for a security
            // gate. The own-IDL `disabled` property read above is retained as
            // belt-and-suspenders only — it can ADD blocking, never remove it.
            return null;
        }
        // R25-03: visibility/display classification is a browser-enforced
        // eligibility signal — reading it through page-controllable
        // window.getComputedStyle lets a replaced global admit invisible decoys
        // focus() can never reach. The intrinsic capture bypasses the
        // replacement; unverifiable visibility fails closed (ineligible).
        const style = intrinsicComputedStyle(el);
        // R26-01: the declaration object is genuine, but direct property reads
        // resolve through its prototype accessors — which shared-realm tampering
        // can redefine AFTER bundle load. The captured getPropertyValue channel
        // reads genuine declaration state regardless. Unverifiable reads (null)
        // fail closed like every other axis of this gate — visibility is
        // browser-enforced blocking state, and eligibility is provable-or-absent.
        const visibility = style === null ? null : intrinsicStyleProperty(style, 'visibility');
        const display = style === null ? null : intrinsicStyleProperty(style, 'display');
        if (style === null ||
            visibility === null ||
            display === null ||
            visibility === 'hidden' ||
            visibility === 'collapse' ||
            display === 'none' ||
            actuallyDisabled ||
            hasAriaHiddenAncestor(el) ||
            hasInertAncestor(el, modalDialog)) {
            return null;
        }
        const entry = { element: el, groupId: null };
        updateEntryGeometry(entry, state);
        const minSize = state.config.minElementSize ?? 1;
        if (!entry.rect ||
            entry.width <= 1 ||
            entry.height <= 1 ||
            entry.width < minSize ||
            entry.height < minSize) {
            return null;
        }
        return entry;
    }
    /**
     * Refresh the list of focusable elements in the state.
     * Scans DOM for elements matching focusableSelector and updates geometry.
     * Supports Shadow DOM traversal and virtual scroll detection.
     *
     * @param state - Global state object
     */
    function refreshFocusables(state) {
        // R30-02: scan timing uses the intrinsic clock like every other security-
        // path read — an own performance.now replacement that throws would
        // otherwise escape at scan entry, killing every refresh on the page.
        // Null clock degrades to no timing sample rather than no scan.
        const startTime = intrinsicNow();
        const config = state.config;
        const focusGroupsEnabled = config.focusGroups?.enabled !== false;
        // Style/class mutations can change which ancestor is scrollable. WeakMap
        // entries cannot be selectively invalidated, so a dirty refresh starts a
        // fresh scroll-key cache rather than reusing stale overflow groupings.
        if (state.dirty) {
            state.scrollCache = new WeakMap();
        }
        // Use Shadow DOM traversal if enabled, otherwise a lazy bounded light-DOM scan.
        // Group membership resolves per-candidate through the memoized flat-tree
        // resolver (see createGroupMembershipResolver) — the same ancestry
        // definition movement-time containment uses, exact at any depth, with
        // amortized-linear cost from chain caching.
        let nodes;
        const groupContainers = [];
        const scanModals = [];
        let scanHasDialogOrShadow = true; // deep-scan mode collects modals regardless
        const membershipResolver = focusGroupsEnabled ? createGroupMembershipResolver() : null;
        if (config.traverseShadowDom) {
            nodes = findFocusablesDeep(document, config, groupContainers, undefined, undefined, undefined, 0, scanModals);
            debugLog(log$c, `shadow DOM traversal found ${nodes.length} focusables`);
        }
        else {
            // Lazy, budget-bounded light scan (rather than querySelectorAll, which
            // materializes the full match list) so a hostile page cannot force a
            // complete DOM enumeration before the cap below. Light-only by design
            // (R9-5): shadow content cannot consume this budget and starve light
            // candidates — modal discovery runs as a separate pass with its own
            // budget below.
            const collected = [];
            let sawDialog = false;
            let sawShadowHost = false;
            walkElementsBounded(document, { nodes: MAX_SCAN_NODES }, (el, _depth) => {
                // Per-element exception isolation (R14-01): own throwing
                // matches/hasAttribute/tagName/shadowRoot properties abort the
                // whole light scan otherwise — this visitor has no outer catch at
                // all, so the throw escapes refreshFocusables. A throwing element
                // is a non-match; it can only degrade its own page.
                try {
                    // Cheap one-read-per-element signals that gate the modal pass
                    // below: without any dialog or shadow host in the light tree the
                    // composed pass provably finds nothing, and most pages skip it.
                    // Intrinsic signal reads (R23-05): these cheap gates decide
                    // whether the composed modal pass runs at all — own reads
                    // would let a lying element suppress the very scan that
                    // discovers its modality. Unverifiable reads fail toward
                    // RUNNING the pass (cost-positive, bounded, correctness-closed).
                    if (!sawDialog) {
                        const tagGet = intrinsicTagNameGet();
                        let tag = null;
                        let tagVerifiable = true;
                        try {
                            tag =
                                typeof tagGet === 'function'
                                    ? tagGet.call(el)
                                    : el.tagName;
                            if (typeof tagGet !== 'function')
                                tagVerifiable = false;
                        }
                        catch {
                            tagVerifiable = false;
                        }
                        if (tag === 'DIALOG' || !tagVerifiable)
                            sawDialog = true;
                    }
                    // The extension's own overlay host always carries an open shadow
                    // root; counting it would defeat this gate in every production
                    // page. It is extension chrome, not page content (R10-01).
                    if (!sawShadowHost && el !== state.overlayHost) {
                        const gateShadowGet = intrinsicShadowRootGet();
                        let hostShadow = null;
                        let shadowVerifiable = true;
                        try {
                            hostShadow =
                                typeof gateShadowGet === 'function'
                                    ? gateShadowGet.call(el)
                                    : el.shadowRoot;
                            if (typeof gateShadowGet !== 'function')
                                shadowVerifiable = false;
                        }
                        catch {
                            shadowVerifiable = false;
                        }
                        if (hostShadow || !shadowVerifiable)
                            sawShadowHost = true;
                    }
                    if (focusGroupsEnabled)
                        collectGroupContainer(el, groupContainers);
                    if (el.matches(focusableSelector)) {
                        collected.push(el);
                    }
                }
                catch {
                    return;
                }
            });
            scanHasDialogOrShadow = sawDialog || sawShadowHost;
            nodes = collected;
        }
        debugLog(log$c, `candidate nodes found: ${nodes.length}`);
        // Add iframes if iframe support is enabled. Lazy bounded scan (rather than
        // querySelectorAll, which materializes the full match list) so a hostile page
        // cannot force a complete enumeration on this opt-in path either.
        if (config.iframeSupport && config.iframeSupport.enabled) {
            // Probe-validate the selector once per refresh on a detached element
            // (R13-04), mirroring detectVirtualContainers: an invalid-but-
            // complexity-passing selector otherwise throws on the first element of
            // EVERY refresh and the catch below emits an unthrottled prod-retained
            // warn at mutation cadence.
            const iframeProbe = document.createElement('div');
            const selector = config.iframeSupport.selector || 'iframe';
            let selectorValid = false;
            try {
                iframeProbe.matches(selector);
                selectorValid = true;
            }
            catch {
                warnThrottled(log$c, 'iframe-selector-invalid', 10000, 'iframe selector invalid; skipping iframe scan');
            }
            try {
                const existing = new Set(nodes);
                // Container DISCOVERY was completed by the primary scan; membership
                // for these extra matches resolves per-candidate in the eligibility
                // loop below through the same flat-tree resolver as everything else.
                if (selectorValid) {
                    walkElementsBounded(document, { nodes: MAX_SCAN_NODES }, (el, _depth) => {
                        // Per-element isolation (R14-01) — the probe validates
                        // selector SYNTAX, not element behavior; own throwing
                        // matches/hasAttribute properties must not abort the walk.
                        try {
                            if (el.matches(selector) && !existing.has(el)) {
                                existing.add(el);
                                nodes.push(el);
                            }
                        }
                        catch {
                            return;
                        }
                    });
                }
            }
            catch (err) {
                warnThrottled(log$c, 'iframe-selector-scan-failed', 10000, 'iframe selector scan failed', err);
            }
        }
        // Bound the candidate list before the per-node getComputedStyle/geometry
        // pass below — without this, a page rendering millions of focusable elements
        // would make every refresh a DoS.
        nodes = capFocusableNodes(nodes);
        const results = [];
        // Reset groups for fresh discovery
        // We keep the objects if possible to preserve state (lastFocused), but for now simpler to rebuild
        // TODO: Optimize to preserve group state across refreshes
        const oldGroups = state.focusGroups || Object.create(null);
        // Null-prototype map — focus-group ids are page-controlled (`data-focus-group`),
        // so a plain `{}` would let keys like `__proto__`/`constructor` resolve to
        // inherited members and throw on `group.addMember`. See core/state.ts.
        state.focusGroups = Object.create(null);
        let instantiatedGroups = 0;
        const discoverFocusGroup = (groupContainer) => {
            // getAttribute is attacker-overridable per element (R15-03): a throwing
            // container is skipped — its members degrade to ungrouped rather than
            // aborting the refresh mid-scan.
            let attr;
            try {
                attr = groupContainer.getAttribute('data-focus-group');
            }
            catch {
                return null;
            }
            // Non-string malicious returns (R16-02): an overridden getAttribute
            // need not throw — returning an object breaks parseFocusGroupAttribute
            // mid-refresh with the group map already reset.
            if (typeof attr !== 'string')
                return null;
            const parsed = parseFocusGroupAttribute(attr);
            if (!parsed || !parsed.id) {
                return null;
            }
            let group = state.focusGroups[parsed.id];
            if (!group) {
                // Enforce the instantiation cap here — not only at container
                // collection — so members of containers beyond the cap cannot
                // bypass it by materializing additional FocusGroup objects.
                if (instantiatedGroups >= MAX_FOCUS_GROUP_CONTAINERS) {
                    warnThrottled(log$c, 'focus-group-container-cap', 10000, `focus-group container cap ${MAX_FOCUS_GROUP_CONTAINERS} reached; treating further members as ungrouped`);
                    return null;
                }
                // Restore old group state if available to keep lastFocused
                const oldGroup = oldGroups[parsed.id];
                group = new FocusGroup(parsed.id, groupContainer, parsed.options);
                if (oldGroup) {
                    group.lastFocused = oldGroup.lastFocused;
                }
                state.focusGroups[parsed.id] = group;
                instantiatedGroups++;
                return group;
            }
            if (group.element !== groupContainer) {
                // Duplicate ids must not merge physically separate containers into
                // the first group's containment boundary. Fail closed: the first
                // container owns the id for this scan and later duplicates are
                // treated as ordinary ungrouped content.
                warnThrottled(log$c, 'duplicate-focus-group-id', 10000, `duplicate data-focus-group id "${parsed.id}" ignored`);
                return null;
            }
            return group;
        };
        // Register group containers independently of whether they are themselves
        // focusable. Nested groups otherwise only come into existence when a
        // descendant happens to be focusable, leaving ancestors absent from the
        // hierarchy and breaking boundary/enter inheritance.
        if (focusGroupsEnabled) {
            for (const el of new Set(groupContainers)) {
                discoverFocusGroup(el);
            }
        }
        // Modal discovery in light-scan mode: inertness scoping is orthogonal to
        // focusable traversal policy (the browser inerts the light document for a
        // shadow-hosted modal regardless of host config), so a bounded modal-only
        // composed pass completes discovery. It runs under its OWN budget (R9-5):
        // sharing the candidate budget would let a large shadow tree starve light
        // focusable coverage. In deep-scan mode the deep walker already collected
        // modals across the shadow tree for free.
        if (!config.traverseShadowDom && scanHasDialogOrShadow) {
            try {
                walkComposedElementsBounded(document, { nodes: MAX_SCAN_NODES }, (el) => {
                    if (isModalDialog(el))
                        scanModals.push(el);
                });
            }
            catch {
                // walker failure degrades to light-only modal filtering
            }
        }
        const scanModalDialog = topmostModal(scanModals);
        // Cache for O(1) incremental-flush reuse: modal state changes only through
        // paths that force this scan to re-run (open is full-refresh-classified),
        // so the cached value stays authoritative between scans. See R8-6.
        state.scanModalDialog = scanModalDialog;
        // An authoritative scan resets the re-evaluation throttle (R20-07/R21-02):
        // a window armed under a previous dialog must not suppress the first
        // invalid-probe re-evaluation of the freshly cached one — the
        // shadow-hosted-close edge where no document-observed 'open' mutation
        // ever fires.
        modalReevalAt.delete(state);
        // Chain-registration completion set: an element enters once its inclusive
        // upward group-container chain has been registered, so each ancestor
        // segment is walked at most once per scan regardless of how many
        // candidates share it.
        // Same 256-ancestor bound as the membership resolver and incremental
        // insertion path — one ancestry definition, one bound, everywhere.
        const MAX_GROUP_CHAIN_ANCESTORS = 256;
        const chainCompleted = new Set();
        for (let i = 0; i < nodes.length; i++) {
            const el = nodes[i];
            if (!el)
                continue;
            // Per-candidate isolation (R15-02): buildEligibleFocusableEntry reads
            // attacker-overridable properties (disabled, getAttribute, ancestor
            // traversal) — one throwing element must not abort the batch midway
            // through state reassignment, desynchronizing groups and candidates.
            let entry;
            try {
                entry = buildEligibleFocusableEntry(el, state, scanModalDialog);
            }
            catch {
                continue;
            }
            if (!entry) {
                continue;
            }
            entry.index = i;
            // Off-screen elements remain in the candidate list — many apps host
            // legitimate off-screen content (carousels, virtual lists). The
            // scorer applies an OFFSCREEN_PENALTY rather than excluding them.
            // Focus Group Logic — membership resolved over slot-aware flat-tree
            // ancestry, the same definition movement-time containment and the
            // incremental insertion path use. A slotted member rendering inside a
            // shadow group is a member by every measure; the DOM-depth tracker
            // semantic it replaces could not represent slot reparenting. The
            // memoized resolver keeps the amortized-linear scan cost the tracker
            // was introduced for.
            try {
                const groupContainer = membershipResolver ? membershipResolver(el) : null;
                if (groupContainer) {
                    discoverFocusGroup(groupContainer)?.addMember(entry);
                    // Enclosing-chain registration: the resolver can discover a
                    // shadow-internal container through slot-aware ancestry even
                    // when shadow scanning is off — the scan never visited that
                    // container or the intermediate ones above it. Hierarchy
                    // linking is dotted-id based, so a missing intermediate (e.g.
                    // menu.section between menu.section.items and menu) silently
                    // disconnects the member from outer containment rules. Walk
                    // the container's slot-aware ancestry and register every
                    // group container up to the scan boundary. Registration is
                    // idempotent and each segment is walked once per scan via
                    // chainCompleted — a completed ancestor implies its whole
                    // inclusive upward chain is already registered, so the walk
                    // stops there. This registers CONTAINERS only: no shadow
                    // focusable becomes eligible in light-scan mode.
                    let chainNode = groupContainer;
                    let chainDepth = 0;
                    while (chainNode && chainDepth < MAX_GROUP_CHAIN_ANCESTORS) {
                        if (chainCompleted.has(chainNode))
                            break;
                        chainCompleted.add(chainNode);
                        if (chainNode !== groupContainer && chainNode.hasAttribute('data-focus-group')) {
                            discoverFocusGroup(chainNode);
                        }
                        if (chainNode === document.body)
                            break;
                        chainNode = getShadowAwareParent(chainNode);
                        chainDepth++;
                    }
                }
            }
            catch {
                // ungrouped membership is the fail-safe for a throwing container
            }
            results.push(entry);
        }
        // Build parent/child relationships after all groups are discovered. Without
        // this, entries carry groupPath metadata but FocusGroup.parent/children stay
        // empty and boundary/enter semantics cannot walk the hierarchy.
        buildGroupHierarchy(state.focusGroups);
        // Rebind preserved enterMode=last memory to the fresh entry objects.
        // Entries are rebuilt on every scan, so object identity from the previous
        // scan is stale even when the same element survived. Memory for elements
        // that are no longer eligible members (hidden, disabled, removed, or now
        // outside the group) must be dropped rather than pointing navigation at
        // an ineligible target.
        for (const group of Object.values(state.focusGroups)) {
            const remembered = group.lastFocused;
            if (!remembered)
                continue;
            group.lastFocused = group.members.find((member) => member.element === remembered.element) ?? null;
        }
        // Update indices in final array
        results.forEach((entry, index) => {
            entry.index = index;
        });
        state.focusables = results;
        state.focusableElements = results.map((item) => item.element);
        // Rebuild the element→entry index wholesale: entries are new objects each
        // scan, so stale mappings must not survive.
        const entryIndex = new WeakMap();
        results.forEach((entry) => entryIndex.set(entry.element, entry));
        state.focusableEntryByElement = entryIndex;
        state.focusableCount = results.length;
        // Timestamp every completed scan, not only caller-triggered recovery scans.
        // Keydown/focus throttling otherwise cannot see mutation-driven refreshes
        // and may immediately duplicate the same expensive DOM walk.
        // R29-01: the stamp must live in the same clock domain as every reader —
        // the intrinsic monotonic clock. An epoch write against monotonic reads
        // yields permanently negative intervals, freezing the recovery throttles
        // after the first ordinary scan. Null clock: keep the previous stamp —
        // the scan cost was paid, but no honest time exists to record it; the
        // prior stamp is the most conservative available approximation.
        const scanStamp = intrinsicNow();
        if (scanStamp !== null)
            state.lastRefreshTime = scanStamp;
        state.currentIndex = state.focusableElements.indexOf(getActiveElement());
        syncIntersectionObserver(state);
        // Update lastFocused for active group
        if (state.currentIndex !== -1) {
            const activeEntry = state.focusables[state.currentIndex];
            if (activeEntry && activeEntry.groupId) {
                const group = state.focusGroups[activeEntry.groupId];
                if (group) {
                    group.updateLastFocused(activeEntry);
                }
            }
        }
        // Record refresh timing into state.perf and warn on slow refreshes.
        // Null clock (or a null start) yields no honest duration — skip the
        // timing sample entirely rather than recording a lie or, worse, letting
        // a throwing replacement escape the refresh at scan exit.
        const endTime = intrinsicNow();
        const duration = startTime !== null && endTime !== null ? endTime - startTime : null;
        if (state.perf && duration !== null) {
            state.perf.refreshCount++;
            state.perf.totalRefreshTime += duration;
            state.perf.averageRefreshTime = state.perf.totalRefreshTime / state.perf.refreshCount;
            state.perf.lastRefreshTime = duration;
            if (duration > SLOW_REFRESH_THRESHOLD_MS) {
                state.perf.slowRefreshCount++;
                warnThrottled(log$c, 'slow-focusable-refresh', 10000, `slow refresh: ${duration.toFixed(2)}ms (${results.length} elements)`);
            }
        }
        // A completed full scan consumes every pending DOM-dirty signal and rebuilds
        // every entry object. Cached directional candidates would otherwise keep
        // references to the previous scan's entries, making the forced retry in the
        // key handler reuse exactly the stale result it was meant to escape.
        invalidatePrecomputedTargets(state);
        state.dirty = false;
    }
    /**
     * Simulate pointer events (hover) for an element transition.
     * Dispatches mouseout/mouseleave on oldEl and mouseover/mouseenter on newEl.
     *
     * @param oldEl - Element losing focus
     * @param newEl - Element gaining focus
     */
    function simulatePointerEvents(oldEl, newEl) {
        if (oldEl) {
            try {
                oldEl.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, cancelable: true, view: window }));
                oldEl.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false, cancelable: false, view: window }));
            }
            catch {
                /* ignore */
            }
        }
        if (newEl) {
            try {
                newEl.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true, view: window }));
                newEl.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false, cancelable: false, view: window }));
                // Some sites might need mousemove to trigger tooltips
                newEl.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, view: window }));
            }
            catch {
                /* ignore */
            }
        }
    }
    /**
     * Focus the initial element on the page.
     *
     * @param force - Force focus even if something is already focused
     * @param state - Global state object
     * @returns True if element was focused
     */
    function focusInitialElement(force, state) {
        if (!state.focusables || state.focusables.length === 0) {
            return false;
        }
        getActiveElement();
        const firstEntry = state.focusables[0];
        if (!firstEntry || !firstEntry.element) {
            return false;
        }
        try {
            firstEntry.element.focus({ preventScroll: true });
            return true;
        }
        catch {
            try {
                firstEntry.element.focus();
                return true;
            }
            catch {
                return false;
            }
        }
    }
    /**
     * Insert a new focusable entry into the state.
     * LLM 2: Incremental diffing for attribute mutations.
     *
     * @param el - Element to insert
     * @param state - Global state object
     */
    function insertEntry(el, state, modalDialog) {
        if (!el || typeof el.getBoundingClientRect !== 'function') {
            return;
        }
        if (state.focusables.length >= MAX_FOCUSABLE_NODES) {
            warnThrottled(log$c, 'incremental-focusable-cap', 10000, `focusable cap ${MAX_FOCUSABLE_NODES} reached; incremental insert skipped`);
            return;
        }
        // undefined = caller did not batch-hoist discovery (direct external callers);
        // null is a meaningful batch result (no modal open) and must NOT recompute.
        // The lazy path resolves through the same scan cache as flush batching so
        // direct callers cannot bypass the per-flush cost discipline.
        const entry = buildEligibleFocusableEntry(el, state, modalDialog === undefined ? resolveFlushModalDialog(state) : modalDialog);
        if (!entry) {
            return;
        }
        // Handle focus groups
        const groupContainer = state.config.focusGroups?.enabled !== false ? findFocusGroupContainer(el) : null;
        if (groupContainer) {
            // Same guard as the full-scan discoverFocusGroup (R17-04): getAttribute
            // is attacker-overridable — a throwing read or non-string malicious
            // return must degrade this insertion to ungrouped, not escape the
            // incremental path.
            let attr;
            try {
                attr = groupContainer.getAttribute('data-focus-group');
            }
            catch {
                attr = null;
            }
            const parsed = typeof attr === 'string' ? parseFocusGroupAttribute(attr) : null;
            if (parsed && parsed.id) {
                const group = state.focusGroups[parsed.id];
                // Duplicate data-focus-group ids are fail-closed during full scans:
                // the first container owns the id. Incremental insertion must not
                // bypass that by merging members from a later duplicate container.
                if (group && group.element === groupContainer) {
                    group.addMember(entry);
                }
            }
        }
        // Keep incremental insertion in document order. Appending a newly focusable
        // earlier sibling corrupts wrap ordering and enterMode=first semantics until
        // the next full scan.
        let insertAt = state.focusables.length;
        for (let i = 0; i < state.focusables.length; i++) {
            const existing = state.focusables[i]?.element;
            if (!existing)
                continue;
            try {
                if ((el.compareDocumentPosition(existing) & 4) !== 0) {
                    insertAt = i;
                    break;
                }
            }
            catch {
                // Detached/cross-document nodes fall back to append order.
            }
        }
        invalidatePrecomputedTargets(state);
        state.focusables.splice(insertAt, 0, entry);
        state.focusableElements.splice(insertAt, 0, el);
        state.focusableEntryByElement.set(el, entry);
        // The splice shifts every entry at/after insertAt one position up. If the
        // focused element sat at or past the insertion point, currentIndex must
        // shift with it — otherwise it silently points at the inserted element
        // (removeEntry already maintains the mirror-image invariant).
        if (state.currentIndex >= insertAt) {
            state.currentIndex += 1;
        }
        // Re-index all entries
        state.focusables.forEach((e, i) => (e.index = i));
        state.focusableCount = state.focusables.length;
        observeNewElement(state, el);
        debugLog(log$c, 'inserted entry', describeElement(el));
    }
    /**
     * Remove a focusable entry from the state by index.
     * LLM 2: Incremental diffing for attribute mutations.
     *
     * @param idx - Index to remove
     * @param state - Global state object
     */
    function removeEntry(idx, state) {
        if (idx < 0 || idx >= state.focusables.length) {
            return;
        }
        const entry = state.focusables[idx];
        if (!entry)
            return;
        debugLog(log$c, 'removing entry', describeElement(entry.element));
        // Remove from focus group
        if (entry.groupId) {
            const group = state.focusGroups[entry.groupId];
            if (group) {
                group.removeMember(entry);
            }
        }
        invalidatePrecomputedTargets(state);
        state.focusables.splice(idx, 1);
        state.focusableElements.splice(idx, 1);
        state.focusableEntryByElement.delete(entry.element);
        unobserveElement(state, entry.element);
        if (state.lastFocusedElement === entry.element) {
            state.lastFocusedElement = null;
        }
        // Re-index
        state.focusables.forEach((e, i) => (e.index = i));
        state.focusableCount = state.focusables.length;
        // Update currentIndex if needed
        if (state.currentIndex === idx) {
            state.currentIndex = -1;
        }
        else if (state.currentIndex > idx) {
            state.currentIndex--;
        }
    }
    /**
     * Refresh focusables based on attribute mutations (incremental update).
     * LLM 2: Only updates elements that changed, avoiding full DOM scan.
     * FIX (MEDIUM): Check visibility and disabled state, not just selector match
     *
     * @param state - Global state object
     * @param mutationList - List of mutations from MutationObserver
     */
    function refreshAttributes(state, mutationList) {
        if (mutationList.length > 0) {
            // Attribute mutations can alter membership or attribute-selector-based
            // layout. Even when the incremental path is sufficient for scan
            // membership, directional caches keyed to the prior entries are not.
            invalidatePrecomputedTargets(state);
        }
        // Batch-hoisted AND scan-cached: the cached scan value is authoritative
        // between full scans (see resolveFlushModalDialog), so a modal-free page
        // pays nothing per flush instead of a full composed walk at debounce cadence.
        const flushModalDialog = resolveFlushModalDialog(state);
        for (const mutation of mutationList) {
            if (mutation.type === 'attributes') {
                // Per-record isolation (R15-04): matches/eligibility/insertion all
                // read attacker-overridable element properties. One throwing
                // mutation target must not abort the rest of the batch nor escape
                // into the observer callback as an unthrottled warn per flush —
                // the record degrades to a no-op.
                try {
                    const el = mutation.target;
                    // O(1) WeakMap lookup instead of a linear scan per record —
                    // mutation-heavy flushes against large focusable lists are
                    // otherwise O(K·N) per flush. The entry index is verified
                    // against the array before use; a violated invariant falls
                    // back to the linear scan rather than trusting a stale slot.
                    const indexedEntry = state.focusableEntryByElement.get(el);
                    let idx = indexedEntry && state.focusables[indexedEntry.index]?.element === el
                        ? indexedEntry.index
                        : -1;
                    if (idx === -1 && indexedEntry) {
                        idx = state.focusableElements.indexOf(el);
                    }
                    // FIX (MEDIUM): Check both selector AND visibility/disabled state
                    const matchesSelector = el.matches && el.matches(focusableSelector);
                    let isFocusableNow = false;
                    if (matchesSelector) {
                        // Reuse the exact full-scan visibility/disabled/geometry logic,
                        // including inherited aria-hidden and minElementSize.
                        isFocusableNow = buildEligibleFocusableEntry(el, state, flushModalDialog) !== null;
                    }
                    if (idx === -1 && isFocusableNow) {
                        // Element became focusable
                        insertEntry(el, state, flushModalDialog);
                    }
                    else if (idx !== -1 && !isFocusableNow) {
                        // Element no longer focusable (hidden, disabled, or removed from DOM)
                        removeEntry(idx, state);
                    }
                    else if (idx !== -1) {
                        // Element still focusable, update geometry
                        const entry = state.focusables[idx];
                        if (entry)
                            updateEntryGeometry(entry, state);
                    }
                }
                catch {
                    continue;
                }
            }
        }
        debugLog(log$c, `incremental refresh complete: ${state.focusables.length} focusables`);
    }

    /**
     * Focus recovery and overlay update helpers for Spatial Navigation System
     *
     * These utilities are extracted from handlers.ts to reduce coupling
     * and prevent circular dependencies with observer.ts.
     */
    const log$b = createLogger('Focus');
    /**
     * Minimum interval between expensive preview computations that were not caused
     * by spatial navigation. Browser-generated focus events are `isTrusted` even
     * when a page initiated them with `element.focus()`, so without this bound a
     * page can cycle focus and turn each animation frame into four directional
     * scoring passes. Navigation-driven updates bypass the throttle because the
     * chevrons are part of immediate D-pad feedback; cached computations are cheap
     * and also bypass it.
     */
    const EXPENSIVE_PREVIEW_MIN_INTERVAL_MS = 250;
    const SUPPRESSED_WARNING_MIN_INTERVAL_MS = 1000;
    const expensivePreviewAt = new WeakMap();
    const suppressedWarningAt = new WeakMap();
    function hasFreshPreviewCache(target, state, now) {
        const index = state.focusableElements.indexOf(target);
        if (index === -1 || !state.precomputedTargets)
            return false;
        if (state.config.precomputeCandidates === false)
            return false;
        const timeout = state.config.precomputeCacheTimeout ?? 500;
        return (state.precomputedForIndex === index &&
            !state.dirty &&
            now - (state.precomputedTimestamp || 0) < timeout);
    }
    function isNavigationDrivenFocus(target, state, now) {
        const lastMove = state.lastMove;
        if (!lastMove || now - lastMove.timestamp > EXPENSIVE_PREVIEW_MIN_INTERVAL_MS)
            return false;
        return state.focusableElements.indexOf(target) === lastMove.toIndex;
    }
    /**
     * Run the expensive 4-direction preview computation under the shared throttle:
     * fresh precomputed cache, navigation-driven focus, or the minimum interval.
     * Page-initiated focus cycling is already routed through here — and the
     * page-dispatchable host bridge handlers must be as well, since alternating
     * `spatnav-clear-suppress`/`spatnav-engage-overlay` events would otherwise
     * sustain near-continuous directional scoring with no user input.
     */
    function updatePreviewVisualsThrottled(target, state) {
        // R28-02: the expensive-preview throttle and its freshness inputs run on
        // the intrinsic clock — page-initiated trusted focus events can arrive
        // in a loop, and a redefined Date.now could reset the gate to per-event
        // four-direction scoring. Null clock stays throttled (skip the preview).
        const now = intrinsicNow();
        if (now === null)
            return;
        const cacheFresh = hasFreshPreviewCache(target, state, now);
        const navigationDriven = isNavigationDrivenFocus(target, state, now);
        // R30-01: a missing stamp means the expensive pass has never run — not
        // that it ran at time origin. Zero-init would wrongly suppress the first
        // preview in the first interval after navigation.
        const lastExpensivePreview = expensivePreviewAt.get(state);
        if (cacheFresh ||
            navigationDriven ||
            lastExpensivePreview === undefined ||
            now - lastExpensivePreview >= EXPENSIVE_PREVIEW_MIN_INTERVAL_MS) {
            const dirMap = directionByName;
            updatePreviewVisuals(target, null, findDirectionalCandidate, dirMap, describeElement, state);
            if (!cacheFresh)
                expensivePreviewAt.set(state, now);
        }
    }
    function modalityGateHidesOverlay(state) {
        return (state.config?.visibilityMode === 'hardware-nav-only' && state.lastReportedModality !== 'hardware-nav');
    }
    /**
     * Schedule an overlay update with requestAnimationFrame.
     * Respects overlay suppression state for focus-exit scenarios.
     *
     * @param target - Target element to highlight
     * @param state - Global state object
     */
    function scheduleOverlayUpdate(target, state) {
        if (!isCurrentInstall(state.handlerId))
            return;
        // Modality gate (v3.3.0): in 'hardware-nav-only' mode the ring and
        // chevron previews may only paint while the last observed input was a
        // hardware key. A tap-to-focus (capture-phase `focus` listener in
        // handlers.ts) or a touch drag-scroll otherwise repaints them — the
        // exact leak users saw on Trusted-Types pages where the wrapper's CSS
        // gate injection is CSP-blocked. Enforced here, in the extension's own
        // compartment, so no host round-trip can break it. The same verdict is
        // re-evaluated inside the deferred callback below: a trusted pointer can
        // arrive between scheduling and paint.
        const modalityHidden = modalityGateHidesOverlay(state);
        if (modalityHidden || state.overlaySuppressed) {
            if (modalityHidden) {
                hideOverlay(state);
                hidePreviewElements(state);
            }
            else {
                // [diag] If "ring vanished" coincides with this branch firing,
                // the bug is upstream — someone set `overlaySuppressed = true`
                // before scroll-tracking could re-position. Cross-reference the
                // adjacent "suppressOverlay(reason=...)" log to identify the
                // culprit. R29-04: same intrinsic-clock migration as warnThrottled
                // — null stays throttled rather than risking per-event console writes.
                const now = intrinsicNow();
                const lastSuppressedWarn = suppressedWarningAt.get(state);
                if (now !== null &&
                    (lastSuppressedWarn === undefined ||
                        now - lastSuppressedWarn >= SUPPRESSED_WARNING_MIN_INTERVAL_MS)) {
                    suppressedWarningAt.set(state, now);
                    log$b.warn(`scheduleOverlayUpdate: SKIPPED — overlaySuppressed=true target=${safeTagName(target)}`);
                }
            }
            // Ensure no pending overlay update re-shows the overlay after an exit.
            if (state.updateTimer) {
                cancelAnimationFrame(state.updateTimer);
                state.updateTimer = null;
            }
            if (target && target.nodeType === 1) {
                state.lastFocusedElement = target;
            }
            return;
        }
        if (state.updateTimer) {
            cancelAnimationFrame(state.updateTimer);
        }
        state.updateTimer = requestAnimationFrame(function () {
            if (!isCurrentInstall(state.handlerId)) {
                state.updateTimer = null;
                return;
            }
            if (state.overlaySuppressed) {
                state.updateTimer = null;
                return;
            }
            if (modalityGateHidesOverlay(state)) {
                hideOverlay(state);
                hidePreviewElements(state);
                state.updateTimer = null;
                return;
            }
            showOverlay(target, state, true);
            updatePreviewVisualsThrottled(target, state);
            // Update instrumentation for tests
            if (state.instrumentation) {
                state.instrumentation.lastActive = describeElement(target) || 'EMPTY_DESC';
                state.instrumentation.lastOverlay = describeElement(target);
                state.instrumentation.activeIndex = state.focusableElements
                    ? state.focusableElements.indexOf(target)
                    : -1;
                state.instrumentation.lastUpdate = Date.now();
            }
            if (target && target.nodeType === 1) {
                state.lastFocusedElement = target;
            }
            state.updateTimer = null;
        });
    }
    /**
     * Repaint the currently retained web-content focus after trusted hardware
     * input intentionally fails to move it (containment, silent boundary, or a
     * scroll boundary). Actual focus exits remain protected because they set
     * `overlaySuppressed` synchronously before returning to the caller; this
     * helper never overrides that suppression.
     */
    function scheduleRetainedFocusOverlayUpdate(state) {
        if (state.overlaySuppressed)
            return;
        const retained = getActiveElement();
        if (retained &&
            retained !== document.body &&
            retained !== document.documentElement &&
            state.focusableElements.indexOf(retained) !== -1) {
            scheduleOverlayUpdate(retained, state);
        }
    }
    /**
     * Store the current focus position as a hint for recovery.
     * Called before DOM mutations to preserve geometric position.
     * This prevents "popping to top" when virtual scroll recycles the focused element.
     *
     * @param state - Global state object
     */
    function storePositionHint(state) {
        const active = getActiveElement();
        if (!active || !(active instanceof HTMLElement)) {
            return;
        }
        const currentIndex = state.focusableElements.indexOf(active);
        if (currentIndex === -1) {
            return;
        }
        const entry = state.focusables[currentIndex];
        if (!entry || !entry.rect) {
            return;
        }
        // A hint that cannot be honestly timestamped is never usable: while the
        // clock stays null the reader measures infinite age, and once the clock
        // recovers at a small positive reading an epoch-stamped hint measures as
        // freshly written — a stale recovery position misread as current. Skip
        // the write rather than store a misdated hint.
        const hintNow = intrinsicNow();
        if (hintNow === null)
            return;
        state.lastFocusPosition = {
            centerX: entry.centerX,
            centerY: entry.centerY,
            top: entry.top,
            left: entry.left,
            elementDesc: describeElement(active),
            timestamp: hintNow,
        };
        {
            debugLog(log$b, `Stored position hint: ${state.lastFocusPosition.elementDesc} at (${entry.centerX.toFixed(0)}, ${entry.centerY.toFixed(0)})`);
        }
    }
    /**
     * Suppress the focus overlay while focus is treated as having left web content.
     *
     * This is an internal state transition, not a page-command surface. In
     * particular, untrusted documents must not be able to trigger it merely by
     * dispatching the outbound `spatialNavigationExit` notification event. For
     * real internal boundary exits the helper starts the bounded auto-recovery
     * timer: if focus is still on a real element after host scrolling settles,
     * the ring returns; if focus genuinely moved to browser/native chrome, it
     * stays hidden.
     */
    function safeActiveTag() {
        try {
            return safeTagName(document.activeElement);
        }
        catch {
            return '(unknown)';
        }
    }
    function suppressOverlay(state, reason) {
        const now = intrinsicNow();
        const lastSuppressedWarn = suppressedWarningAt.get(state);
        if (now !== null &&
            (lastSuppressedWarn === undefined || now - lastSuppressedWarn >= SUPPRESSED_WARNING_MIN_INTERVAL_MS)) {
            suppressedWarningAt.set(state, now);
            log$b.warn(`suppressOverlay(reason=${reason}) scrollY=${window.scrollY} active=${safeActiveTag()}`);
        }
        state.overlaySuppressed = true;
        if (state.updateTimer) {
            cancelAnimationFrame(state.updateTimer);
            state.updateTimer = null;
        }
        hideOverlay(state);
        hidePreviewElements(state);
        debugLog(log$b, `overlay suppressed (${reason})`);
        if (state.suppressRecoveryTimer != null) {
            clearTimeout(state.suppressRecoveryTimer);
            state.suppressRecoveryTimer = null;
        }
        if (reason !== 'spatialNavigationExit')
            return;
        state.suppressRecoveryTimer = setTimeout(() => {
            state.suppressRecoveryTimer = null;
            if (!isCurrentInstall(state.handlerId))
                return;
            if (!state.overlaySuppressed)
                return;
            const active = getActiveElement();
            if (!active || active === document.body || active === document.documentElement) {
                return;
            }
            if (!(active instanceof HTMLElement))
                return;
            state.overlaySuppressed = false;
            infoLog(log$b, 'suppressOverlay auto-recover firing', {
                activeTag: active.tagName.toLowerCase(),
            });
            showOverlay(active, state);
            debugLog(log$b, 'overlay auto-recovered after spatialNavigationExit settle');
        }, 350);
    }
    /**
     * Atomically clear `overlaySuppressed` AND any pending auto-recover timer.
     *
     * Centralizes the cleanup that the four ad-hoc clear sites used to
     * duplicate (with subtly different completeness): the moveInDirection
     * entry point, the auto-recover timer callback, the
     * `spatnav-clear-suppress` event listener, and the
     * `spatnav-engage-overlay` event listener. The latter two cancelled the
     * pending timer; the former two did not. If a new
     * `spatialNavigationExit` auto-recover is pending and the user
     * successfully D-pads to a new target (movement.ts:247), the orphan
     * timer would fire 350ms later, observe `!overlaySuppressed`, and
     * harmlessly bail — but on a subsequent suppression race it could
     * resurrect a stale state. One helper, one invariant.
     *
     * @param state - Global state object
     */
    function clearOverlaySuppression(state) {
        state.overlaySuppressed = false;
        if (state.suppressRecoveryTimer != null) {
            clearTimeout(state.suppressRecoveryTimer);
            state.suppressRecoveryTimer = null;
        }
    }

    /**
     * Event utilities for WICG-compliant Navigation Events
     *
     * Implements dispatchNavEvent for navbeforefocus and navnotarget events.
     * Spec: https://drafts.csswg.org/css-nav-1/#events-navigationevent
     */
    /**
     * Cross-world detail adapter (Gecko isolated-world visibility).
     *
     * When the extension runs as a WebExtension content script in Gecko, it lives
     * in an isolated compartment: plain JavaScript objects it creates reach page
     * listeners only through Xray vision, which exposes none of their custom
     * properties. Every page-facing CustomEvent detail — `navbeforefocus`,
     * `navnotarget`, `spatialNavigationExit`, `spatialNavigationLongPress` — is
     * such an object, so in that delivery mode page listeners would read
     * `event.detail.key` (or `.dir`, `.direction`) as undefined and the contract
     * silently breaks: a cancellable gesture the page cannot inspect can never be
     * deliberately cancelled. Chromium delivery and direct page-world injection
     * are single-compartment and unaffected. Both local harnesses are same-world
     * too, so the defect class is invisible to unit and Chromium e2e — correctness
     * here is by construction against documented Gecko behavior (MDN Xray vision
     * / cloneInto), with Gecko verification in the emulator lane.
     *
     * `cloneInto` with `wrapReflectors` clones the payload into the page
     * compartment; DOM element values (target/relatedTarget/escapeElement/
     * trapElement/trapInfo) cross as reflector wrappers, which is exactly what
     * page listeners expect. Absent `cloneInto` (same-world builds) the payload
     * passes through untouched at zero cost. A cloning failure degrades to the
     * unadapted payload — no worse than the pre-adapter behavior in that engine.
     */
    function toPageVisibleDetail(detail) {
        const cloneInto = globalThis.cloneInto;
        if (typeof cloneInto !== 'function') {
            return detail;
        }
        try {
            return cloneInto(detail, window, { wrapReflectors: true });
        }
        catch {
            return detail;
        }
    }
    /**
     * Dispatch a standard navigation event.
     *
     * @param type - Event type ('navbeforefocus' or 'navnotarget')
     * @param target - Target element to dispatch event on
     * @param details - Event details
     * @returns False if preventDefault() was called, true otherwise
     */
    function dispatchNavEvent(type, target, details) {
        if (!target || !details) {
            return true;
        }
        // Build detail payload with all provided fields
        const detail = {
            dir: details.dir,
            relatedTarget: details.relatedTarget || null,
        };
        // Forward focus-trap metadata for navnotarget events
        if (details.inTrap !== undefined) {
            detail.inTrap = !!details.inTrap;
        }
        if (details.trapElement) {
            detail.trapElement = details.trapElement;
        }
        if (details.escapeElement) {
            detail.escapeElement = details.escapeElement;
        }
        if (details.escapeKey) {
            detail.escapeKey = details.escapeKey;
        }
        const event = new CustomEvent(type, {
            bubbles: true,
            cancelable: true,
            detail: toPageVisibleDetail(detail),
        });
        return target.dispatchEvent(event);
    }

    /**
     * Bridge messaging utilities for Spatial Navigation System
     *
     * Centralizes browser/chrome runtime messaging with consistent
     * Promise/callback handling and error formatting.
     */
    const log$a = createLogger('Bridge');
    /**
     * Get the runtime API (browser.runtime or chrome.runtime).
     * Returns null if no extension bridge is available.
     */
    function getRuntimeApi() {
        const globalAny = globalThis;
        const runtime = globalAny.browser?.runtime ?? globalAny.chrome?.runtime;
        if (!runtime || typeof runtime.sendMessage !== 'function') {
            return null;
        }
        return runtime;
    }
    /**
     * Check if the extension bridge is available for sending messages.
     */
    function canSendMessage() {
        return getRuntimeApi() !== null;
    }
    /**
     * Check if this is running as a Firefox-style extension (Promise API).
     */
    function isFirefoxStyle() {
        const globalAny = globalThis;
        const runtime = getRuntimeApi();
        return runtime !== null && globalAny.browser?.runtime === runtime;
    }
    /**
     * Send a message to the background script.
     * Handles both Firefox Promise API and Chrome callback API.
     *
     * @param message - The message to send
     * @param options - Optional configuration
     * @returns Promise resolving to the bridge result
     */
    async function sendBridgeMessage(message, options = {}) {
        const runtime = getRuntimeApi();
        if (!runtime) {
            if (options.debug) {
                debugLog(log$a, 'No extension bridge available');
            }
            return { success: false, error: 'No extension bridge available' };
        }
        try {
            if (options.debug) {
                // Log the message TYPE only — never the body (may carry URLs/coords).
                debugLog(log$a, `Sending message type: ${String(message?.type)}`);
            }
            if (isFirefoxStyle()) {
                // Firefox-style Promise API
                const result = runtime.sendMessage(message);
                if (result && typeof result.then === 'function') {
                    try {
                        const response = await result;
                        if (options.debug) {
                            debugLog(log$a, 'Response received (promise)');
                        }
                        return { success: true, response };
                    }
                    catch (error) {
                        const errorMessage = formatBridgeError(error);
                        log$a.error(`Bridge error (promise): ${errorMessage}`);
                        return { success: false, error: errorMessage };
                    }
                }
                return { success: true };
            }
            else {
                // Chrome-style callback API
                return new Promise((resolve) => {
                    runtime.sendMessage(message, (response) => {
                        const typedResponse = response;
                        const runtimeWithError = runtime;
                        const lastError = runtimeWithError.lastError;
                        if (lastError) {
                            const errorMessage = formatBridgeError(lastError);
                            log$a.error(`Bridge error (callback): ${errorMessage}`);
                            resolve({ success: false, error: errorMessage });
                        }
                        else {
                            if (options.debug) {
                                debugLog(log$a, 'Response received (callback)');
                            }
                            resolve({ success: true, response: typedResponse });
                        }
                    });
                });
            }
        }
        catch (error) {
            const errorMessage = formatBridgeError(error);
            log$a.error(`Bridge exception: ${errorMessage}`);
            return { success: false, error: errorMessage };
        }
    }
    /**
     * Format bridge error for consistent logging.
     */
    function formatBridgeError(error) {
        if (error instanceof Error) {
            return `${error.name}: ${error.message}`;
        }
        if (typeof error === 'object' && error !== null && 'message' in error) {
            return String(error.message);
        }
        return String(error);
    }
    /**
     * Send a focus exit message to the native layer.
     *
     * The legacy alert('__FOCUS_EXIT__:*') fallback is intentionally gone: a page
     * that can repeatedly steer focus to a boundary was able to use it as a modal
     * dialog denial of service. Injected hosts should listen for the bubbling
     * `spatialNavigationExit` CustomEvent instead.
     *
     * @param direction - Exit direction (up, down, left, right)
     * @param inTrap - Whether focus is in a trap (dialog, modal)
     * @param options - Optional configuration
     */
    async function sendFocusExit(direction, inTrap, options = { useFallback: true }) {
        // Check if bridge is available. `useFallback` remains in the signature for
        // source compatibility, but no longer triggers a modal alert.
        if (!canSendMessage()) {
            return { success: false, error: 'No extension bridge available' };
        }
        return sendBridgeMessage({
            type: 'focusExit',
            direction,
            inTrap,
        });
    }

    /**
     * Mutation Observer utilities for Spatial Navigation System
     *
     * Handles DOM mutation detection with buffered architecture and conditional refresh.
     * Features framework-aware refresh scheduling for React/Vue/Angular.
     */
    const log$9 = createLogger('Observer');
    /** Mutation attributes worth observing — narrow filter improves perf on busy SPAs. */
    const RELEVANT_ATTRIBUTES = [
        'style',
        'class',
        'disabled',
        'hidden',
        'aria-hidden',
        // inert is ancestor-inherited focus exclusion (round 5): toggling it on a
        // wrapper changes the eligibility of every focusable inside, exactly like
        // aria-hidden — it must both be observed and force a full refresh.
        'inert',
        // open: <dialog> showModal()/close() lifecycle — a modal dialog inverts
        // the implicit-inertness of the entire background, so open/close must
        // rescan just like inert/aria-hidden flips. (<details open> is likewise
        // visibility-affecting for its content.)
        'open',
        'tabindex',
        'contenteditable',
        'href',
        'role',
        'aria-haspopup',
        'data-focus-group',
    ];
    // Mutation buffer for batching changes. A page can generate mutations faster
    // than the debounce interval; without a cap those records are unbounded memory.
    const MAX_BUFFERED_MUTATIONS = 500;
    // Trailing debounce may be extended briefly by new mutations, but not forever —
    // otherwise a continuously mutating page can starve focusable refresh.
    const MAX_DEBOUNCE_EXTENSION_MS = 500;
    // Above this many attribute mutations in one flush, a single bounded full scan
    // is cheaper and more predictable than hundreds of O(n) incremental splices.
    const MAX_INCREMENTAL_ATTRIBUTE_MUTATIONS = 16;
    const mutationBuffer = [];
    let mutationBufferOverflowed = false;
    let mutationTimer = null;
    let mutationTimerStartedAt = 0;
    /**
     * Framework adapters for delayed refresh after reconciliation.
     */
    const frameworkAdapters = {
        react: {
            name: 'React',
            detect: () => {
                const hasHook = typeof window !== 'undefined' && window.__REACT_DEVTOOLS_GLOBAL_HOOK__;
                const reactRoot = document.querySelector('[data-reactroot]');
                const reactId = document.querySelector('[data-reactid]');
                return !!(hasHook || reactRoot || reactId);
            },
            scheduleRefresh: (callback) => {
                // React uses scheduler internally; use postTask if available
                if (typeof scheduler !== 'undefined' && scheduler.postTask) {
                    scheduler.postTask(callback, { priority: 'background' });
                }
                else if (typeof requestIdleCallback !== 'undefined') {
                    requestIdleCallback(callback, { timeout: 200 });
                }
                else {
                    // Fallback: wait for microtask + rAF
                    Promise.resolve().then(() => requestAnimationFrame(callback));
                }
            },
        },
        vue: {
            name: 'Vue',
            detect: () => {
                const hasVue = typeof window !== 'undefined' && window.__VUE__;
                const vueData = document.querySelector('[data-v-]');
                const vueApp = document.querySelector('.__vue_app__');
                return !!(hasVue || vueData || vueApp);
            },
            scheduleRefresh: (callback) => {
                // Vue uses nextTick which schedules after microtasks
                Promise.resolve().then(() => setTimeout(callback, 50));
            },
        },
        angular: {
            name: 'Angular',
            detect: () => {
                const hasTestability = typeof window !== 'undefined' && typeof window.getAllAngularTestabilities === 'function';
                const ngVersion = document.querySelector('[ng-version]');
                const appRoot = document.querySelector('app-root');
                return !!(hasTestability || ngVersion || appRoot);
            },
            scheduleRefresh: (callback) => {
                // Use Angular's testability API if available
                if (typeof window.getAllAngularTestabilities === 'function') {
                    const testabilities = window.getAllAngularTestabilities();
                    const firstTestability = testabilities?.[0];
                    if (firstTestability) {
                        firstTestability.whenStable(callback);
                        return;
                    }
                }
                // Fallback: wait for zone.js to settle
                setTimeout(callback, 100);
            },
        },
        svelte: {
            name: 'Svelte',
            detect: () => {
                return !!(typeof window !== 'undefined' && document.querySelector('[class*="svelte-"]'));
            },
            scheduleRefresh: (callback) => {
                // Svelte is synchronous, just use microtask
                Promise.resolve().then(callback);
            },
        },
    };
    /**
     * Detect which framework is being used (cached).
     *
     * @param state - Global state object
     * @returns Framework adapter or null
     */
    function detectFramework(state) {
        // Use cached result if available
        if (state.detectedFramework) {
            return state.detectedFramework;
        }
        if (state.detectedFramework === false) {
            return null;
        }
        for (const [, adapter] of Object.entries(frameworkAdapters)) {
            try {
                if (adapter.detect()) {
                    debugLog(log$9, `detected framework: ${adapter.name}`);
                    state.detectedFramework = adapter;
                    return adapter;
                }
            }
            catch {
                // Detection failed, try next.
            }
        }
        state.detectedFramework = false; // Mark as "no framework detected"
        return null;
    }
    /**
     * Schedule a refresh with framework-aware timing.
     *
     * @param callback - Refresh callback
     * @param state - Global state object
     */
    function scheduleFrameworkAwareRefresh(callback, state) {
        const config = state.config;
        const safeCallback = () => {
            try {
                callback();
            }
            catch (error) {
                log$9.warn('framework-aware refresh callback failed', error);
            }
        };
        if (!config.frameworkAwareRefresh) {
            // Framework-aware refresh disabled, run immediately
            safeCallback();
            return;
        }
        const framework = detectFramework(state);
        if (framework) {
            let fired = false;
            const runOnce = () => {
                if (fired)
                    return;
                fired = true;
                safeCallback();
            };
            try {
                framework.scheduleRefresh(runOnce);
                // Framework stability hooks are integration points controlled by the
                // page/framework. A hook that never settles must not starve focusable
                // refresh forever; the trailing fallback is idempotent when the
                // framework callback runs first.
                setTimeout(runOnce, MAX_DEBOUNCE_EXTENSION_MS);
            }
            catch (error) {
                // Framework hooks are page/framework-controlled integration points.
                // A throwing or broken hook must not escape the mutation flush or
                // permanently drop the refresh.
                log$9.warn(`framework scheduler ${framework.name} failed; using direct refresh`, error);
                runOnce();
            }
        }
        else {
            // No framework detected, run immediately
            safeCallback();
        }
    }
    /**
     * Process buffered mutations with conditional refresh strategy.
     * Uses framework-aware scheduling for optimal performance.
     *
     * @param state - Global state object
     */
    function flushMutations(state) {
        if (mutationBuffer.length === 0)
            return;
        const config = state.config;
        const debounce = config.mutationDebounce ?? 100;
        // R28-04: the anti-starvation window runs on the intrinsic clock — a
        // frozen or manipulated page clock could defeat the extension bound
        // (starving refreshes forever) or collapse it (per-mutation scans).
        // A null reading preserves the existing timer schedule exactly as-is:
        // no further extension, no reset — the pending flush fires on its
        // original timer.
        const now = intrinsicNow();
        if (mutationTimer) {
            // Preserve normal trailing debounce for short bursts, but stop resetting
            // the timer after MAX_DEBOUNCE_EXTENSION_MS. This bounds refresh latency
            // even if the page mutates forever.
            if (now === null) {
                return;
            }
            if (now - mutationTimerStartedAt < MAX_DEBOUNCE_EXTENSION_MS) {
                clearTimeout(mutationTimer);
            }
            else {
                return;
            }
        }
        else {
            mutationTimerStartedAt = now ?? 0;
        }
        mutationTimer = setTimeout(() => {
            if (state.mutationObserver && staleObserverDisconnect(state, state.mutationObserver))
                return;
            // Snapshot and clear BEFORE framework-aware scheduling. React/Angular
            // callbacks are asynchronous; clearing the shared buffer first used to
            // erase the very attribute records the incremental path needed.
            const bufferedMutations = mutationBuffer.splice(0);
            const overflowed = mutationBufferOverflowed;
            mutationBufferOverflowed = false;
            mutationTimer = null;
            mutationTimerStartedAt = 0;
            // CRITICAL: Store position hint BEFORE any refresh to enable geometric recovery
            // This prevents "popping to top" when virtual scroll recycles the focused element
            storePositionHint(state);
            // Force a full refresh whenever the DOM tree changes OR a visibility-
            // affecting attribute flips. The incremental path inspects only the
            // mutation target, but aria-hidden/hidden/style/class on a wrapper
            // transitively excludes/restores every focusable inside (class and
            // style commonly control display/visibility through selectors or
            // inline CSS). Without this, toggling a tab panel's wrapper leaves
            // stale focusables until the next childList mutation.
            const wasAlreadyDirty = state.dirty;
            const attributeMutationCount = bufferedMutations.filter((m) => m.type === 'attributes').length;
            const needsFullRefresh = wasAlreadyDirty ||
                overflowed ||
                attributeMutationCount > MAX_INCREMENTAL_ATTRIBUTE_MUTATIONS ||
                bufferedMutations.some((m) => {
                    if (m.type === 'childList')
                        return true;
                    if (m.type === 'attributes') {
                        if (m.internal) {
                            // Internal marks exist for leaf-ish feedback writes
                            // (spatnav-pressed, scroll-margin). When the marked
                            // target is a CONTAINER of tracked candidates, the
                            // mark is indistinguishable from a page class/style
                            // change affecting those descendants — a per-target
                            // recheck would leave them stale (R8-3). Escalate.
                            if (m.target && internalTargetContainsFocusable(m.target)) {
                                return true;
                            }
                            return false;
                        }
                        return (m.attributeName === 'aria-hidden' ||
                            m.attributeName === 'inert' ||
                            m.attributeName === 'open' ||
                            // disabled is ancestor-inherited through <fieldset>: a
                            // toggle on the fieldset changes every descendant
                            // control's eligibility, which the per-target incremental
                            // path cannot see. (The same mutation on a leaf control
                            // over-triggers a full scan — bounded and rare.)
                            m.attributeName === 'disabled' ||
                            m.attributeName === 'hidden' ||
                            m.attributeName === 'style' ||
                            m.attributeName === 'class' ||
                            m.attributeName === 'data-focus-group');
                    }
                    return false;
                });
            // Invalidate precomputed cache
            state.dirty = true;
            state.precomputedTargets = null;
            const doRefresh = () => {
                // Framework-aware scheduling (React/Angular callbacks, or the
                // fallback timeout) defers execution past the staleness check
                // above. Re-check currency at execution time so a world superseded
                // between scheduling and execution never runs one more full scan —
                // the check every other deferred path in this codebase performs.
                if (!isCurrentInstall(state.handlerId)) {
                    debugLog(log$9, 'deferred refresh dropped — installation superseded');
                    return;
                }
                if (needsFullRefresh) {
                    debugLog(log$9, 'childList mutation → full refresh');
                    refreshFocusables(state);
                }
                else {
                    debugLog(log$9, 'attribute mutation → incremental update');
                    refreshAttributes(state, bufferedMutations);
                    state.dirty = false;
                }
                const active = getActiveElement();
                // Earlier versions hid the overlay whenever `state.focusableElements`
                // didn't include the active element. That over-fires:
                //   - React/Vue/etc. re-mount focused elements with new node
                //     identity during render — same logical focus, different
                //     node reference; the new node hadn't yet been picked up
                //     by `refreshFocusables` at this point in the mutation.
                //   - Scroll-driven lazy-loads on rich pages (e.g. dart.art's
                //     hero animations) fire frequent childList mutations
                //     that trigger a full refresh; transient races between
                //     the refresh and the host's still-attached focus
                //     element caused the user-reported "focus ring vanishes
                //     after viewport shift" bug.
                //
                // Only hide if the active element is genuinely no longer a
                // valid focus target — disconnected from the DOM or fallen
                // back to body / documentElement. Otherwise reposition.
                // Rendered-visibility is part of validity: a connected element
                // hidden by display:none (self or ancestor — empty client rects)
                // or visibility:hidden (inherited, so the computed value reflects
                // ancestors) is not a focus target the overlay should track.
                // Browsers self-correct focus in these cases within a task, so
                // this governs the interim window; inertness is deliberately not
                // walked here — engines blur on inert application eagerly, and
                // the flat-tree inertness walk per flush is cost-unjustified for
                // the residual sub-task window.
                let renderedHidden = false;
                if (active && active instanceof HTMLElement && safeIsConnected(active)) {
                    try {
                        if (active.getClientRects().length === 0) {
                            renderedHidden = true;
                        }
                        else {
                            const activeStyle = window.getComputedStyle(active);
                            if (activeStyle.visibility === 'hidden' || activeStyle.display === 'none') {
                                renderedHidden = true;
                            }
                        }
                    }
                    catch {
                        renderedHidden = false; // unreadable style — keep prior behavior
                    }
                }
                const isValidFocus = !!active &&
                    active instanceof HTMLElement &&
                    safeIsConnected(active) &&
                    active !== document.body &&
                    active !== document.documentElement &&
                    !renderedHidden;
                if (isValidFocus) {
                    scheduleOverlayUpdate(active, state);
                }
                else if (state.overlay) {
                    debugLog(log$9, 'current focus invalidated by mutation, hiding overlay', {
                        hasActive: !!active,
                        isConnected: active ? safeIsConnected(active) : false,
                        isBody: active === document.body,
                    });
                    hideOverlay(state);
                }
            };
            // Use framework-aware scheduling
            scheduleFrameworkAwareRefresh(doRefresh, state);
        }, debounce);
    }
    const MAX_OWNED_CHILDLIST_NODES = 8;
    function childListInvolvesElementNodes(nodeList) {
        // Over-cap lists fail toward FOREIGN (R10-03): an element at index 8+
        // must not launder the record into the exemption — the extension's
        // announcer writes are single text nodes, so anything this large is
        // suspicious by construction.
        if (nodeList.length > MAX_OWNED_CHILDLIST_NODES)
            return true;
        for (let i = 0; i < nodeList.length; i++) {
            if (nodeList[i]?.nodeType === 1)
                return true;
        }
        return false;
    }
    function isExtensionOwnedMutation(mutation, state) {
        // Structural ownership (R9-3): the exemption must cover exactly what the
        // extension itself mutates, nothing more. Everything the overlay renders
        // lives in the host's SHADOW tree — invisible to this document-level
        // observer — so any light-DOM node inside the host is foreign by
        // construction, and a page planting a <dialog> (or anything else) there
        // can no longer launder its mutations through the exemption.
        const target = mutation.target;
        if (target === state.overlayHost) {
            // The extension writes host attributes (z-index, theme). It never
            // inserts light children — a childList record on the host is foreign.
            return mutation.type === 'attributes';
        }
        if (target === state.announcer) {
            // The announcer is leaf text: the extension replaces its textContent
            // per navigation. Element insertions inside it are foreign-planted.
            if (mutation.type !== 'childList')
                return false;
            return (!childListInvolvesElementNodes(mutation.addedNodes) &&
                !childListInvolvesElementNodes(mutation.removedNodes));
        }
        return false;
    }
    const internalAttributeMutationUntil = new WeakMap();
    /**
     * Mark an attribute mutation that the extension itself is about to perform.
     *
     * Navigation uses temporary inline `scroll-margin` and press-feedback classes.
     * Those implementation details are not page visibility changes, but they flow
     * through the same subtree observer and would otherwise force a full focusable
     * rescan after every successful activation/movement. Suppression is narrowly
     * scoped to one element/attribute for a short microtask-scale window; external
     * mutations on other elements (or later mutations on this one) still refresh.
     */
    function markInternalAttributeMutation(element, attributeName, durationMs = 50) {
        let attrs = internalAttributeMutationUntil.get(element);
        if (!attrs) {
            attrs = new Map();
            internalAttributeMutationUntil.set(element, attrs);
        }
        // Null clock: skip the mark entirely. An epoch-stamped expiry written in
        // a clockless window misreads as live after the clock recovers at a small
        // positive reading, misclassifying genuine page mutations as extension
        // echoes (suppressed rechecks — the round-8 defect shape). The unmarked
        // echo instead reads as a page mutation and costs one recheck — the
        // benign direction.
        // Null clock: skip the mark entirely. An epoch-stamped expiry written in
        // a clockless window misreads as live after the clock recovers at a small
        // positive reading, misclassifying genuine page mutations as extension
        // echoes (suppressed rechecks — the round-8 defect shape). The unmarked
        // echo instead reads as a page mutation and costs one recheck — the
        // benign direction.
        const markNow = intrinsicNow();
        if (markNow === null)
            return;
        attrs.set(attributeName, markNow + durationMs);
    }
    function isInternalAttributeMutation(element, attributeName) {
        if (!attributeName)
            return false;
        const attrs = internalAttributeMutationUntil.get(element);
        if (!attrs)
            return false;
        const expiry = attrs.get(attributeName);
        if (expiry === undefined)
            return false;
        const now = intrinsicNow();
        if (now === null)
            return false;
        if (now <= expiry)
            return true;
        attrs.delete(attributeName);
        if (attrs.size === 0)
            internalAttributeMutationUntil.delete(element);
        return false;
    }
    function staleObserverDisconnect(state, observer) {
        if (isCurrentInstall(state.handlerId))
            return false;
        observer.disconnect();
        if (state.mutationObserver === observer)
            state.mutationObserver = null;
        mutationBuffer.length = 0;
        mutationBufferOverflowed = false;
        mutationTimerStartedAt = 0;
        if (mutationTimer) {
            clearTimeout(mutationTimer);
            mutationTimer = null;
        }
        return true;
    }
    /**
     * Does `target` contain any focusable-matching descendant — tracked or not?
     * (R9-4: the tracked-only check missed the exact exploit — a page class/style
     * change on the marked container that REVEALS a previously hidden, therefore
     * untracked, focusable descendant.) Composed-aware so shadow-internal
     * descendants count too. Early-terminating bounded walk; only evaluated for
     * internal-marked records, which the extension itself rate-limits to a few
     * per user action.
     */
    function internalTargetContainsFocusable(target, _state) {
        let found = false;
        let visited = 0;
        const budget = 2000;
        try {
            walkComposedElementsBounded(target, { nodes: budget }, (el) => {
                visited++;
                if (el.matches(focusableSelector)) {
                    found = true;
                    return false; // stop the walk
                }
                return undefined;
            });
        }
        catch {
            // Matcher/walker failures fail open toward escalation — the safe side.
            return true;
        }
        if (found)
            return true;
        // Budget exhaustion is not a proof of absence (R10-04): a container
        // larger than the walk budget could hide the match past the truncation
        // point. Escalate — the conservative direction, and bounded in frequency
        // because internal marks are rare.
        return visited >= budget;
    }
    /**
     * Attach MutationObserver with buffered architecture.
     *
     * @param state - Global state object
     */
    function attachMutationObserver(state) {
        if (state.mutationObserver)
            return;
        const config = state.config;
        if (config.observeMutations === false) {
            debugLog(log$9, 'mutation observer disabled by config');
            return;
        }
        const observer = new MutationObserver((mutations) => {
            if (staleObserverDisconnect(state, observer))
                return;
            const relevantMutations = mutations
                .filter((mutation) => {
                if (isExtensionOwnedMutation(mutation, state))
                    return false;
                if (mutation.type === 'childList') {
                    // Head tree churn (title/meta/script insertions) is
                    // visibility-irrelevant to focusable scanning and was never
                    // covered when the observer was body-rooted. Modal state
                    // does not depend on childList insertion — only showModal()
                    // creates modal-ness, and that 'open' attribute record is
                    // observed regardless of where the dialog sits — so this
                    // filter cannot launder modal transitions.
                    // Identity, not tag name (R10-02): closest('head') would
                    // match a page-planted fake <head> anywhere in the tree,
                    // letting page-controlled tag names decide mutation
                    // ownership. Only the document's actual head counts.
                    const t = mutation.target;
                    const realHead = document.head;
                    if (realHead && t instanceof Node) {
                        // Intrinsic-preferred containment: a runtime-patched
                        // Node.prototype.contains must not launder head-tree
                        // churn into the scan pipeline or vice versa.
                        const containsFn = intrinsicNodeContains();
                        let inHead;
                        try {
                            inHead =
                                typeof containsFn === 'function'
                                    ? containsFn.call(realHead, t) === true
                                    : realHead.contains(t);
                        }
                        catch {
                            inHead = false;
                        }
                        if (inHead)
                            return false;
                    }
                    return mutation.addedNodes.length > 0 || mutation.removedNodes.length > 0;
                }
                if (mutation.type === 'attributes') {
                    return RELEVANT_ATTRIBUTES.includes(mutation.attributeName || '');
                }
                return false;
            })
                // Copy only the fields the refresh path needs. Retaining the raw
                // MutationRecord would also retain its added/removed NodeLists,
                // which can be very large on virtualized or chaotic pages.
                .map((mutation) => {
                if (mutation.type === 'attributes') {
                    return {
                        type: 'attributes',
                        target: mutation.target,
                        attributeName: mutation.attributeName,
                        internal: isInternalAttributeMutation(mutation.target, mutation.attributeName),
                    };
                }
                return { type: 'childList', target: null, attributeName: null };
            });
            if (relevantMutations.length > 0) {
                const capacity = Math.max(0, MAX_BUFFERED_MUTATIONS - mutationBuffer.length);
                if (capacity > 0) {
                    mutationBuffer.push(...relevantMutations.slice(0, capacity));
                }
                if (relevantMutations.length > capacity) {
                    mutationBufferOverflowed = true;
                }
                flushMutations(state);
            }
        });
        // Rooted at documentElement, not body (R9-2): a dialog appended to <html>
        // or <head> is connected and showModal()-capable, and a body-only observer
        // never sees its 'open' transition — silently breaking the scan-cache
        // invariant that modal state changes force full scans. documentElement
        // covers <head>, <body>, and direct html children; the head-childList
        // filter below preserves the historical non-coverage of head tree churn.
        observer.observe(document.documentElement, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: RELEVANT_ATTRIBUTES,
        });
        state.mutationObserver = observer;
        debugLog(log$9, 'mutation observer attached');
    }
    /**
     * Detach mutation observer (for cleanup).
     *
     * @param state - Global state object
     */
    function detachMutationObserver(state) {
        if (state.mutationObserver) {
            state.mutationObserver.disconnect();
            state.mutationObserver = null;
            mutationBuffer.length = 0;
            mutationBufferOverflowed = false;
            mutationTimerStartedAt = 0;
            if (mutationTimer) {
                clearTimeout(mutationTimer);
                mutationTimer = null;
            }
            debugLog(log$9, 'mutation observer detached');
        }
    }

    /**
     * Movement logic for Spatial Navigation System
     *
     * Handles directional movement, focus updates, and scroll alignment.
     * Features focus trap detection, accessibility announcements, and candidate caching.
     */
    const log$8 = createLogger('Movement');
    /** Position-hint expiry — older hints are stale for recovery. */
    const POSITION_HINT_EXPIRY_MS = 2000;
    /**
     * Detect if element is within a focus trap (modal, dialog, overlay).
     *
     * @param element - Element to check
     * @param config - Configuration object
     * @returns Trap info or null
     */
    const MAX_SNAP_CONTAINER_ANCESTORS = 32;
    /**
     * The scroll container that OWNS the element's snap positions, walking the
     * FLAT tree (slotted carousel items must find the carousel they render
     * into). Per css-scroll-snap, snap positions are captured only by the
     * element's NEAREST scroll-container ancestor — and only if that container
     * has a non-none scroll-snap-type. An intervening non-snapping scroller
     * therefore INTERCEPTS: the target contributes no snap positions to any
     * outer snap container, and adjusting that outer one would introduce
     * movement after the ordinary reveal already exposed the target.
     * (Devin Review PR#70 round 4.)
     *
     * Overflow computation rule: once either axis computes to anything but
     * visible/clip the element is a scroll container on BOTH axes (the other
     * axis computes to auto), so reading the computed values directly is
     * sufficient — no manual visible/auto promotion needed.
     */
    function findSnapScrollContainer(el) {
        let current = getShadowAwareParent(el);
        for (let depth = 0; current && depth < MAX_SNAP_CONTAINER_ANCESTORS; depth++) {
            if (current instanceof HTMLElement) {
                try {
                    const style = window.getComputedStyle(current);
                    const scrollsX = style.overflowX === 'auto' ||
                        style.overflowX === 'scroll' ||
                        style.overflowX === 'hidden';
                    const scrollsY = style.overflowY === 'auto' ||
                        style.overflowY === 'scroll' ||
                        style.overflowY === 'hidden';
                    // display:contents/none generate NO layout box — overflow on
                    // them is inert computed noise, not a scroll boundary. Treating
                    // a boxless component wrapper as the owning scroller would
                    // intercept snap positions that genuinely belong to the outer
                    // carousel (css-display + css-scroll-snap interplay, Devin
                    // Review PR#70 round 5).
                    const boxless = style.display === 'contents' || style.display === 'none';
                    if (!boxless && (scrollsX || scrollsY)) {
                        // The nearest scroll container owns the snap positions,
                        // for better or worse — snapping applies only when it
                        // declares a snap type.
                        const snapType = style.scrollSnapType;
                        return snapType && snapType !== 'none' ? current : null;
                    }
                }
                catch {
                    // unreadable style — treat as no scroll boundary at this level
                }
            }
            current = getShadowAwareParent(current);
        }
        return null;
    }
    /**
     * Apply a scroll-snap-align component to the snap container ONLY, in
     * physical pixel space.
     *
     * Why not pass the alignment through scrollIntoView: `block`/`inline`
     * options are interpreted by EVERY scrolling ancestor in ITS OWN writing
     * mode. An alignment intended for a vertical-rl carousel (`block:center`,
     * horizontal there) is simultaneously read by the horizontal-tb page as
     * vertical centering — horizontal rail steps yank the page vertically.
     * scrollIntoView cannot scope logical alignment to one scroll box, so the
     * ancestor reveal uses nearest/nearest (mode-neutral) and the snap
     * alignment is applied here by direct container scroll adjustment.
     *
     * The axis and edge mapping is resolved against the CONTAINER's writing
     * mode and direction (the snapport is what interprets snap-align), then
     * executed in physical coordinates via rect arithmetic, so no per-engine
     * scrollLeft sign conventions are involved. Residual: scroll-padding and
     * per-item scroll-margin are not included in the manual math — mandatory
     * snap strictness re-snaps small residuals exactly; proximity/none may
     * rest a few pixels off in padded containers.
     */
    function applySnapAlignmentInContainer(el, container, directionName, blockAlign, inlineAlign) {
        const cs = window.getComputedStyle(container);
        const wm = cs.writingMode || 'horizontal-tb';
        const dir = cs.direction || 'ltr';
        const moveIsHorizontal = directionName === 'left' || directionName === 'right';
        const inlineIsHorizontal = wm === 'horizontal-tb';
        // scroll-snap-type controls which axes PARTICIPATE in snapping: an
        // x-only snapport never snaps vertically even when snap-align supplies
        // a block component, and adjusting the unsnapped axis would recenter
        // already-visible controls for no reason. Axes resolve logically: x/y
        // are physical, block/inline follow the container's writing mode.
        const snapAxis = (cs.scrollSnapType || '').split(/\s+/)[0] || 'none';
        const snapsHorizontal = snapAxis === 'x' ||
            snapAxis === 'both' ||
            (inlineIsHorizontal ? snapAxis === 'inline' : snapAxis === 'block');
        const snapsVertical = snapAxis === 'y' ||
            snapAxis === 'both' ||
            (inlineIsHorizontal ? snapAxis === 'block' : snapAxis === 'inline');
        if (moveIsHorizontal ? !snapsHorizontal : !snapsVertical)
            return;
        const horizontalAlign = inlineIsHorizontal ? inlineAlign : blockAlign;
        const verticalAlign = inlineIsHorizontal ? blockAlign : inlineAlign;
        const align = moveIsHorizontal ? horizontalAlign : verticalAlign;
        if (!align || align === 'none')
            return;
        // Which physical edge is the logical start of the move axis. In
        // horizontal-tb the horizontal axis is inline (start depends on
        // direction) and the vertical axis is block (always top-first); in
        // vertical-rl the horizontal axis is block flowing right-to-left, in
        // vertical-lr left-to-right; the vertical axis there is inline.
        let startEdge;
        if (moveIsHorizontal) {
            if (wm === 'horizontal-tb')
                startEdge = dir === 'rtl' ? 'right' : 'left';
            else if (wm === 'vertical-lr' || wm === 'sideways-lr')
                startEdge = 'left';
            else
                startEdge = 'right';
        }
        else {
            if (wm === 'horizontal-tb')
                startEdge = 'top';
            else if (wm === 'sideways-lr')
                startEdge = dir === 'rtl' ? 'top' : 'bottom';
            else
                startEdge = dir === 'rtl' ? 'bottom' : 'top';
        }
        let cRect;
        let tRect;
        try {
            cRect = container.getBoundingClientRect();
            tRect = el.getBoundingClientRect();
        }
        catch {
            return;
        }
        const horizontal = moveIsHorizontal;
        // Positive delta means the target sits past the alignment point along
        // the positive physical axis — scrolling the container by exactly that
        // physical amount brings it to rest at the aligned position.
        let deltaAlignStartEdges;
        let deltaAlignEndEdges;
        let deltaCenter;
        if (horizontal) {
            deltaAlignStartEdges = startEdge === 'left' ? tRect.left - cRect.left : tRect.right - cRect.right;
            deltaAlignEndEdges = startEdge === 'left' ? tRect.right - cRect.right : tRect.left - cRect.left;
            deltaCenter = tRect.left + tRect.width / 2 - (cRect.left + cRect.width / 2);
        }
        else {
            deltaAlignStartEdges = startEdge === 'top' ? tRect.top - cRect.top : tRect.bottom - cRect.bottom;
            deltaAlignEndEdges = startEdge === 'top' ? tRect.bottom - cRect.bottom : tRect.top - cRect.top;
            deltaCenter = tRect.top + tRect.height / 2 - (cRect.top + cRect.height / 2);
        }
        const rawDelta = align === 'center' ? deltaCenter : align === 'start' ? deltaAlignStartEdges : deltaAlignEndEdges;
        if (!Number.isFinite(rawDelta) || Math.abs(rawDelta) < 1)
            return;
        // Bounding rects are in VIEWPORT pixels — CSS transforms on the
        // container or any ancestor scale them — while scroll offsets are in
        // the container's LOCAL (unscaled) CSS pixels. Convert by the measured
        // axis scale, derived as border-box rect size over layout size
        // (offsetWidth/Height are unaffected by transforms). Degenerate
        // zero-layout containers (detached/hidden) skip the correction.
        let delta = rawDelta;
        const layoutSize = horizontal ? container.offsetWidth : container.offsetHeight;
        const rectSize = horizontal ? cRect.width : cRect.height;
        if (layoutSize > 0 && rectSize > 0) {
            const scale = rectSize / layoutSize;
            if (Number.isFinite(scale) && scale > 0 && Math.abs(scale - 1) > 0.001) {
                delta = rawDelta / scale;
            }
        }
        try {
            if (horizontal)
                container.scrollBy({ left: delta });
            else
                container.scrollBy({ top: delta });
        }
        catch {
            // ignore scroll failures — the reveal already happened
        }
    }
    function detectFocusTrap(element, config) {
        if (!config || !config.focusTrapDetection) {
            return null;
        }
        const trapSelectors = [
            '[role="dialog"]',
            '[aria-modal="true"]',
            '.modal:not([style*="display: none"]):not([style*="visibility: hidden"])',
            '.overlay:not([style*="display: none"])',
            '[data-focus-trap]',
            '.MuiDialog-root', // Material UI
            '.ReactModal__Content', // react-modal
            '.chakra-modal__content', // Chakra UI
        ];
        // Close-button search budget. Trap containers are commonly dialog roots
        // wrapping very large application subtrees, and detection runs on every
        // boundary keypress — an unbounded querySelector over a hostile subtree
        // turns ordinary arrow input into sustained main-thread stalls. The
        // bounded lazy walk preserves first-in-document-order match semantics
        // and simply finds no close button past the cap.
        const CLOSE_BUTTON_SEARCH_BUDGET = 2000;
        const CLOSE_BUTTON_SELECTOR = '[data-dismiss], [aria-label*="close" i], [aria-label*="Close" i], ' +
            'button[class*="close" i], .close-button, [data-testid*="close" i]';
        for (const selector of trapSelectors) {
            try {
                // Flat-tree membership proof (slot coherence): a member rendering
                // inside the trap through slot assignment is inside it by every
                // user-visible measure — DOM-tree closest() silently drops trap
                // semantics for exactly the compositional dialogs that need them.
                const trap = closestShadowAware(element, selector);
                if (trap) {
                    // Find escape mechanism — budget-bounded rather than raw
                    // querySelector over the trap's whole subtree.
                    let closeButton = null;
                    const budget = { nodes: CLOSE_BUTTON_SEARCH_BUDGET };
                    // Rendered-descendant search (flat tree): the trap itself is
                    // found through slot-aware ancestry, so its visible close
                    // control may equally arrive through a slot — the DOM-tree
                    // walk would report the slot's UNRENDERED fallback content
                    // and miss the visible slotted control entirely (Devin
                    // Review round 4 — same coherence class as the trap
                    // membership proof above).
                    walkElementsFlatBounded(trap, budget, (node) => {
                        if (node.matches?.(CLOSE_BUTTON_SELECTOR)) {
                            closeButton = node;
                            return false;
                        }
                        return undefined;
                    });
                    // Attacker-controlled strings interpolated into ARIA
                    // announcements on every boundary hit — bound at the source
                    // (R11-02), consistent with the label/class/id caps elsewhere.
                    const escapeKey = (trap.dataset.escapeKey || 'Escape').slice(0, 64);
                    return {
                        trap,
                        escapeKey,
                        closeButton,
                        trapId: (trap.id || trap.getAttribute('aria-labelledby') || 'dialog').slice(0, 128),
                    };
                }
            }
            catch {
                // Invalid selector, continue
            }
        }
        return null;
    }
    /**
     * Pre-compute directional candidates in background for performance.
     *
     * @param state - Global state object
     */
    function precomputeCandidates(state) {
        const config = state.config;
        if (!config.precomputeCandidates) {
            return;
        }
        const schedulePrecompute = (callback) => {
            if (typeof requestIdleCallback !== 'undefined') {
                requestIdleCallback(callback, { timeout: 100 });
            }
            else {
                setTimeout(callback, 50);
            }
        };
        schedulePrecompute(() => {
            if (!isCurrentInstall(state.handlerId))
                return;
            const active = getActiveElement();
            // active may be Element, but state.focusableElements is HTMLElement[]
            const currentIndex = active && active instanceof HTMLElement ? state.focusableElements.indexOf(active) : -1;
            if (currentIndex === -1) {
                return;
            }
            // Only recompute if index changed or cache is dirty
            if (state.precomputedForIndex === currentIndex && !state.dirty) {
                return;
            }
            const targets = {};
            const dirMap = directionByName;
            for (const [name, dir] of Object.entries(dirMap)) {
                targets[name] = findDirectionalCandidate(currentIndex, dir, state);
            }
            // PrecomputedTargets interface in state.ts is strict with keys; the
            // runtime targets shape always covers all four directions.
            // Clockless writes are skipped rather than epoch-stamped: a zero
            // stamp reads as freshly written once the clock recovers at a small
            // positive reading, serving stale candidates as current. See the
            // preview.ts write path for the mirrored guard.
            const precomputeNow = intrinsicNow();
            if (precomputeNow !== null) {
                state.precomputedTargets = targets;
                state.precomputedForIndex = currentIndex;
                state.precomputedTimestamp = precomputeNow;
            }
            // Candidate computation is not a DOM scan. `dirty` remains owned by
            // refreshFocusables so a mutation cannot be hidden by an idle cache fill.
            debugLog(log$8, `pre-computed candidates for index ${currentIndex}`);
        });
    }
    /**
     * Get cached candidate or compute fresh.
     *
     * @param currentIndex - Current focus index
     * @param direction - Direction object
     * @param state - Global state object
     * @returns Candidate or null
     */
    function getCachedOrComputeCandidate(currentIndex, direction, state) {
        const config = state.config;
        const cacheTimeout = config.precomputeCacheTimeout ?? 500;
        // R28-02: cache freshness arithmetic runs on the intrinsic clock —
        // the same domain as the writes. A null reading treats the cache as
        // stale (recompute), never as fresh.
        const cacheNow = intrinsicNow();
        const cacheAge = cacheNow === null ? Infinity : cacheNow - (state.precomputedTimestamp || 0);
        const cacheValid = config.precomputeCandidates !== false &&
            state.precomputedForIndex === currentIndex &&
            !state.dirty &&
            cacheAge < cacheTimeout &&
            state.precomputedTargets;
        if (cacheValid && state.precomputedTargets) {
            const cached = state.precomputedTargets[direction.name];
            // Null is a meaningful cache entry: it means this direction was
            // already scored as a boundary. Treating null as a cache miss used
            // to make boundary keys re-scan the entire candidate list.
            if (cached !== undefined) {
                debugLog(log$8, `using cached candidate for ${direction.name}`);
                return cached;
            }
        }
        return findDirectionalCandidate(currentIndex, direction, state);
    }
    function moveInDirection(direction, event, state, options = {}) {
        const config = state.config;
        const active = getActiveElement();
        const currentIndex = active && active instanceof HTMLElement ? state.focusableElements.indexOf(active) : -1;
        if (currentIndex === -1) {
            // Bail BEFORE clearing `overlaySuppressed` — we never actually
            // attempted navigation. The previous order cleared the
            // suppression flag eagerly at the top of the function, then
            // returned `false` here without showing the overlay or wiring
            // any recovery. That stranded the page in the "not suppressed,
            // not shown" state until a NEW suppression source ran. Now the
            // suppression flag only changes when a real navigation attempt
            // begins.
            return false;
        }
        // Past the bail-out: we have a valid active focusable and are
        // committing to a navigation attempt. Clear any in-flight
        // suppression — AND cancel any pending recovery timer — so the
        // overlay is free to follow the new target. The atomic helper
        // matches the cleanup the listener sites in main.ts do, eliminating
        // the prior asymmetry where a successful nav left an orphan timer
        // that would fire 350ms later on stale state.
        if (state.overlaySuppressed) {
            clearOverlaySuppression(state);
        }
        const currentEntry = state.focusables[currentIndex];
        if (!currentEntry) {
            return false;
        }
        updateEntryGeometry(currentEntry, state);
        // Use cached candidate if available and fresh
        const target = getCachedOrComputeCandidate(currentIndex, direction, state);
        if (!target) {
            // `notifyOnBoundary` defaults to `true` for backwards compatibility
            // with direct callers (debug menu, scripts). The internal
            // `handleKeyDown` retry sets it `false` on the first attempt to
            // avoid double-firing analytics — see `MoveInDirectionOptions`
            // doc-comment above.
            const notifyOnBoundary = options.notifyOnBoundary !== false;
            // Focus trap detection
            const trapInfo = detectFocusTrap(currentEntry.element, config);
            // Dispatch navnotarget event with trap info
            const navEventDetails = {
                dir: direction.name,
                inTrap: !!trapInfo,
            };
            if (trapInfo?.trap)
                navEventDetails.trapElement = trapInfo.trap;
            if (trapInfo?.closeButton)
                navEventDetails.escapeElement = trapInfo.closeButton;
            if (trapInfo?.escapeKey !== undefined)
                navEventDetails.escapeKey = trapInfo.escapeKey;
            dispatchNavEvent('navnotarget', currentEntry.element, navEventDetails);
            // Focus-group containment is part of the boundary decision, not just
            // candidate scoring. Otherwise a `boundary=contain` or `boundary=stop`
            // group would filter every outside candidate and then paradoxically
            // emit the very focus-exit notification the boundary mode exists to
            // prevent. `boundary=wrap` still reports canExit=true: when wrapping
            // is impossible (for example a one-member group), normal exit remains
            // available as a recovery path.
            const currentGroup = currentEntry.groupId ? state.focusGroups[currentEntry.groupId] : undefined;
            if (currentGroup && !currentGroup.canExit(direction.axis)) {
                if (state.nextTargets) {
                    state.nextTargets[direction.name] = null;
                }
                state.currentTrap = trapInfo;
                debugLog(log$8, `boundary ${direction.name}: focus group ${currentGroup.id} mode ${currentGroup.getEffectiveOptions().boundary} suppresses exit`);
                return false;
            }
            if (notifyOnBoundary) {
                // `boundaryScrollBehavior` controls what happens here:
                //   - 'scroll': scroll the page by half a viewport in
                //     vertical directions; suppress the host notification.
                //     Falls through to 'exit' when the page is already at
                //     the scroll extent in that direction — without that
                //     fallthrough, the user can't escape the WebView once
                //     they reach top/bottom of the page (no `focusExit` is
                //     ever sent to the host).
                //   - 'none': silent — no exit event, no scroll.
                //   - 'exit' (default): dispatch `spatialNavigationExit` and
                //     post `focusExit` to the native host.
                const boundaryBehavior = config.boundaryScrollBehavior;
                // Whether the exit-branch below was reached via fall-through
                // from `boundaryScrollBehavior === 'scroll'` (no scroll room
                // in the direction). In that case the host's `focusExit`
                // handler should still get the chance to act (e.g. AAOS
                // pulls focus to the address bar on `up`), but the extension
                // MUST NOT pre-emptively suppress the overlay — for `down`
                // at the page bottom the host typically does nothing and
                // the suppress-then-auto-recover dance produces a visible
                // 350ms "ring slides off and returns" artifact with no
                // actual focus change.
                let fellThroughFromScroll = false;
                if (boundaryBehavior === 'scroll' && (direction.name === 'up' || direction.name === 'down')) {
                    const scrollY = window.scrollY;
                    const maxScrollY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
                    const hasScrollRoom = direction.name === 'up' ? scrollY > 0 : scrollY < maxScrollY - 1; // 1px tolerance for subpixel rounding
                    if (hasScrollRoom) {
                        try {
                            const reducedMotion = window.matchMedia &&
                                window.matchMedia('(prefers-reduced-motion: reduce)').matches;
                            const step = Math.max(120, Math.round(window.innerHeight * 0.5));
                            const delta = direction.name === 'down' ? step : -step;
                            window.scrollBy({
                                top: delta,
                                behavior: reducedMotion ? 'auto' : 'smooth',
                            });
                            debugLog(log$8, `boundary scroll: ${direction.name} by ${delta}px`);
                        }
                        catch (e) {
                            debugLog(log$8, 'boundary scroll failed', e);
                        }
                        if (state.nextTargets) {
                            state.nextTargets[direction.name] = null;
                        }
                        state.currentTrap = trapInfo;
                        return false;
                    }
                    // No scroll room — fall through to the 'exit' branch so
                    // the user can escape (e.g., return to the native
                    // address bar above the WebView). Mark the fall-through
                    // so we skip the local overlay suppress below.
                    fellThroughFromScroll = true;
                    debugLog(log$8, `boundary ${direction.name}: no scroll room, falling through to exit`);
                }
                if (boundaryBehavior === 'none') {
                    // Silent boundary — no exit dispatch, no scroll.
                    if (state.nextTargets) {
                        state.nextTargets[direction.name] = null;
                    }
                    state.currentTrap = trapInfo;
                    return false;
                }
                // Default 'exit' behaviour. Also reached when
                // `boundaryScrollBehavior === 'scroll'` had no scroll room
                // (see fall-through above).
                // Accessibility announcement for boundaries
                if (config.announceBoundaries) {
                    if (trapInfo) {
                        announce(`In ${trapInfo.trapId}. Press ${trapInfo.escapeKey} to close.`, state, 'polite');
                    }
                    else {
                        announce(`Edge of content. Cannot move ${direction.name}.`, state, 'polite');
                    }
                }
                debugLog(log$8, `boundary reached, notifying native: ${direction.name}`);
                sendFocusExit(direction.name, !!trapInfo)
                    .then((result) => {
                    if (!result.success) {
                        debugLog(log$8, 'focusExit relay error', result.error);
                    }
                })
                    .catch((e) => {
                    debugLog(log$8, 'focusExit error', e);
                });
                if (!fellThroughFromScroll) {
                    // Real exit (boundaryScrollBehavior:'exit' OR a
                    // legitimately-unscrollable direction in 'scroll' mode
                    // — i.e. horizontal). Dispatch the custom event so any
                    // wrapper-side suppress-on-exit listener fires.
                    try {
                        const exitEvent = new CustomEvent('spatialNavigationExit', {
                            detail: toPageVisibleDetail({
                                direction: direction.name,
                                inTrap: !!trapInfo,
                                trapInfo: trapInfo,
                            }),
                            bubbles: true,
                            cancelable: false,
                        });
                        document.dispatchEvent(exitEvent);
                    }
                    catch (e) {
                        log$8.warn('failed to dispatch exit event', e);
                    }
                    // Hide overlay & previews while focus exits to native UI.
                    // This is deliberately an internal call rather than a listener
                    // on the outbound CustomEvent: page scripts can dispatch that
                    // event type themselves, so it must not be an unauthenticated
                    // command channel back into overlay state. The helper also
                    // starts the bounded auto-recovery timer for real exits.
                    suppressOverlay(state, 'spatialNavigationExit');
                }
                else {
                    debugLog(log$8, 'scroll-fall-through exit — skipping local overlay suppress; ' +
                        'host handler decides whether focus actually leaves');
                }
            }
            if (state.nextTargets) {
                state.nextTargets[direction.name] = null;
            }
            // Update current trap state
            state.currentTrap = trapInfo;
            return false;
        }
        // Dispatch navbeforefocus event (cancelable)
        const canMove = dispatchNavEvent('navbeforefocus', target.data.element, {
            dir: direction.name,
            relatedTarget: currentEntry.element,
        });
        if (!canMove) {
            // Web app called preventDefault() on navbeforefocus — cancel navigation.
            debugLog(log$8, 'navigation cancelled by navbeforefocus handler');
            if (event) {
                event.preventDefault();
                event.stopPropagation();
            }
            return false;
        }
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }
        state.lastMove = {
            fromIndex: currentIndex,
            toIndex: target.index,
            direction: direction.name,
            passIndex: typeof target.passIndex === 'number' ? target.passIndex : 0,
            // R29-02: intrinsic clock — isNavigationDrivenFocus measures age in
            // the monotonic domain; an epoch stamp reads as permanently fresh,
            // bypassing the expensive-preview interval for the target forever.
            // Null clock stamps 0, which reads as maximally stale — the safe
            // direction for a freshness proof.
            timestamp: intrinsicNow() ?? 0,
        };
        // log.info (stripped from prod bundle) so debug builds show which
        // element wins the directional scoring without flooding prod
        // logcat at navigation rate. Switch to the .debug.js bundle to
        // capture these via adb when diagnosing "DOWN went somewhere
        // unexpected" reports.
        {
            infoLog(log$8, `moveInDirection(${direction.name}) from=${describeElement(currentEntry.element)} to=${describeElement(target.data.element)} passIndex=${target.passIndex ?? 0}`);
        }
        simulatePointerEvents(currentEntry.element, target.data.element);
        const focusApplied = applyFocus(target.data.element, state);
        if (!focusApplied) {
            return false;
        }
        // FIX: Update state.currentIndex immediately so scroll listeners and other logic
        // see the correct active element.
        state.currentIndex = target.index;
        // Keep focus-group enterMode=last memory current without waiting for the
        // next full/incremental scan to observe the focus change.
        if (target.data.groupId) {
            state.focusGroups[target.data.groupId]?.updateLastFocused(target.data);
        }
        // Clear trap state when successfully moving
        state.currentTrap = null;
        // Accessibility announcement for successful navigation
        if (config.announceNavigation) {
            const description = getAccessibleDescription(target.data.element, config);
            announce(description, state, 'polite');
        }
        // Update instrumentation immediately for tests
        if (state.instrumentation) {
            state.instrumentation.lastActive = describeElement(target.data.element);
            state.instrumentation.lastOverlay = describeElement(target.data.element);
            state.instrumentation.activeIndex = target.data.index;
            state.instrumentation.lastUpdate = Date.now();
            state.instrumentation.lastDirection = direction.name;
        }
        // Schedule pre-computation for next navigation
        precomputeCandidates(state);
        requestAnimationFrame(function () {
            if (!isCurrentInstall(state.handlerId))
                return;
            try {
                const style = window.getComputedStyle(target.data.element);
                const snapAlign = style.scrollSnapAlign;
                const el0 = target.data.element;
                // scroll-snap-align is [block inline] per spec (single value
                // both axes) — parseScrollSnapAlign handles the two-value
                // syntax the substring checks used to misread (both axes ended
                // up equal, so 'end start' parsed as start/start).
                //
                // scrollIntoView deliberately receives nearest/nearest ALWAYS:
                // its logical block/inline options are interpreted by EVERY
                // scrolling ancestor in that ancestor's OWN writing mode, so an
                // alignment intended for the snap container leaks onto outer
                // scrollers — in mixed writing modes with axes inverted, but
                // even in uniform modes where a carousel's inline alignment
                // applies to the page. Snap alignment applies ONLY on the
                // navigation axis and ONLY inside the snap container: the
                // reveal is mode-neutral here, and the alignment is applied
                // scoped in physical coordinates below.
                let snapBlockAlign = 'none';
                let snapInlineAlign = 'none';
                if (snapAlign && snapAlign !== 'none') {
                    const parsed = parseScrollSnapAlign(snapAlign);
                    snapBlockAlign = parsed.blockAlign;
                    snapInlineAlign = parsed.inlineAlign;
                }
                // Add visual breathing room so the focus ring's outer halo
                // (glow box-shadow + outline-offset) isn't clipped by the
                // viewport edge when `block: 'nearest'` would snap the
                // element flush against the edge.
                //
                // Previously this was a follow-up `scrollBy` in a nested
                // `requestAnimationFrame`, which produced a visible
                // "double-stage" focus settle (element snaps to the edge,
                // then jumps 16 px inward one frame later). The fix:
                // temporarily set `scroll-margin` on the target element
                // BEFORE calling `scrollIntoView`. Native scroll math
                // honours `scroll-margin` and bakes the buffer into the
                // SINGLE atomic scroll — no second frame, no visible
                // double-stage.
                //
                // We restore the prior inline `scroll-margin` after a
                // microtask so page styles aren't permanently mutated.
                const el = target.data.element;
                const SCROLL_BUFFER = '16px';
                const prevScrollMargin = el.style.scrollMargin;
                // An author inline scroll-margin is deliberate layout information —
                // respect it as-is instead of clobbering it with the generic halo
                // buffer (also sparing two mutation-observer records per move).
                const applyBuffer = prevScrollMargin === '';
                try {
                    // This temporary implementation detail is not a page-driven
                    // visibility mutation. Mark it before assignment so the
                    // extension's own observer does not turn every successful
                    // move into a trailing full DOM rescan.
                    if (applyBuffer) {
                        markInternalAttributeMutation(el, 'style');
                        el.style.scrollMargin = SCROLL_BUFFER;
                    }
                    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                    // Scoped snap alignment: manual physical-axis adjustment of
                    // the snap container alone (see applySnapAlignmentInContainer
                    // for why scrollIntoView cannot carry this). Runs after the
                    // reveal so the rects reflect the settled position.
                    if (snapBlockAlign !== 'none' || snapInlineAlign !== 'none') {
                        const snapContainer = findSnapScrollContainer(el0);
                        if (snapContainer) {
                            applySnapAlignmentInContainer(el0, snapContainer, direction.name, snapBlockAlign, snapInlineAlign);
                        }
                    }
                }
                finally {
                    // Restore on the next microtask so the scroll math runs
                    // with the buffer applied, then the inline style is
                    // cleared. We do NOT restore synchronously because some
                    // browsers schedule the scroll computation off the main
                    // thread and might re-read style mid-scroll. The restore is
                    // marked internal for the same reason as the write — an
                    // unmarked restore is indistinguishable from a page style
                    // mutation and escalates container tiles into full rescans.
                    if (applyBuffer) {
                        queueMicrotask(() => {
                            try {
                                markInternalAttributeMutation(el, 'style');
                                el.style.scrollMargin = prevScrollMargin;
                            }
                            catch {
                                // ignore
                            }
                        });
                    }
                }
            }
            catch {
                // ignore scroll failures
            }
        });
        return true;
    }
    /**
     * Ensure there is a valid focused element before processing navigation.
     * Attempts to recover focus if the current element was removed from the DOM.
     * Uses position-based recovery to prevent "popping to top" during virtual scroll.
     *
     * @param state - Global state object
     * @returns Valid focused element or null if none available
     */
    function ensureValidFocus(state) {
        if (state.config && state.config.autoRefocus === false) {
            return getActiveElement();
        }
        const active = getActiveElement();
        if (active && active instanceof HTMLElement && state.focusableElements.includes(active)) {
            return active;
        }
        const lastElement = state.lastFocusedElement;
        if (lastElement && state.focusableElements.includes(lastElement)) {
            // If focus was lost (e.g. due to scrolling/touch), re-apply focus to the last known
            // element so the next D-pad press continues navigation instead of "boundary" no-op.
            if (applyFocus(lastElement, state)) {
                state.currentIndex = state.focusableElements.indexOf(lastElement);
                return lastElement;
            }
        }
        debugLog(log$8, 'focus lost, attempting recovery');
        // 1. Recover via stored element description from the last overlay update.
        const lastOverlay = state.instrumentation?.lastOverlay;
        if (lastOverlay) {
            const recovered = state.focusables.find((entry) => {
                return describeElement(entry.element) === lastOverlay;
            });
            if (recovered?.element && applyFocus(recovered.element, state)) {
                debugLog(log$8, `recovered via lastOverlay: ${lastOverlay}`);
                state.currentIndex = state.focusableElements.indexOf(recovered.element);
                return recovered.element;
            }
        }
        // 2. Position-based recovery using a stored geometric hint.
        // Prevents "popping to top" when virtual scroll recycles the focused element.
        const positionHint = state.lastFocusPosition;
        const hintNow = intrinsicNow();
        const hintAgeMs = positionHint && hintNow !== null ? hintNow - positionHint.timestamp : Infinity;
        if (positionHint && hintAgeMs < POSITION_HINT_EXPIRY_MS && state.focusables.length > 0) {
            debugLog(log$8, `using position hint (${hintAgeMs}ms old)`);
            let bestEntry = null;
            let bestDistance = Infinity;
            for (const entry of state.focusables) {
                if (!entry.rect)
                    continue;
                const dx = entry.centerX - positionHint.centerX;
                const dy = entry.centerY - positionHint.centerY;
                const distance = Math.sqrt(dx * dx + dy * dy);
                if (distance < bestDistance) {
                    bestDistance = distance;
                    bestEntry = entry;
                }
            }
            if (bestEntry?.element && applyFocus(bestEntry.element, state)) {
                debugLog(log$8, `position-based recovery: ${describeElement(bestEntry.element)} at ${bestDistance.toFixed(0)}px`);
                state.currentIndex = state.focusableElements.indexOf(bestEntry.element);
                state.lastFocusPosition = null;
                return bestEntry.element;
            }
        }
        // 3. Configured resting element (v3.3.0 R4) — where focus rests when
        // nothing else is valid, e.g. the playback surface root. Consulted before
        // the arbitrary fallback: the contract is deterministic recovery, not
        // nearest-random. Eligibility is checked at use time — a resting element
        // that is itself ineligible degrades to ordinary recovery below rather
        // than stranding focus harder.
        //
        // Precedence vs position-hint (step 2), decided and documented: the hint
        // expires after POSITION_HINT_EXPIRY_MS (2s), while playback overlays
        // auto-hide on idle timers longer than that — so for UC2 (overlay auto-
        // hide) the hint has always already expired and this resting step is the
        // first live candidate. The ordering only matters when focus was lost
        // within 2s of the last movement, where spatial continuity is the better
        // answer anyway (that timing is the virtualization-recycling signature
        // position hints exist for). Light-DOM limitation: querySelector does not
        // pierce open shadow roots — a resting element inside shadow DOM is not
        // reachable even with traverseShadowDom enabled.
        const restingSelector = state.config.focusRestingElement;
        if (restingSelector) {
            try {
                const resting = document.querySelector(restingSelector);
                if (resting instanceof HTMLElement &&
                    state.focusableElements.includes(resting) &&
                    applyFocus(resting, state)) {
                    debugLog(log$8, `resting-element recovery: ${restingSelector}`);
                    state.currentIndex = state.focusableElements.indexOf(resting);
                    return resting;
                }
            }
            catch {
                // A selector that passed validation but throws at query time
                // degrades to ordinary recovery — config must never brick input.
            }
        }
        // 4. Strategy fallback: visible element or first. Computed lazily after
        // resting recovery — the visibility scan is wasted work when resting wins.
        const strategy = state.config?.refocusStrategy ?? 'closest';
        const fallbackEntry = strategy === 'first'
            ? state.focusables[0]
            : state.focusables.find((entry) => entry.rect && isRectVisible(entry.rect, 0)) ||
                state.focusables[0];
        if (fallbackEntry?.element && applyFocus(fallbackEntry.element, state)) {
            debugLog(log$8, `fallback recovery: ${describeElement(fallbackEntry.element)}`);
            state.currentIndex = state.focusableElements.indexOf(fallbackEntry.element);
            return fallbackEntry.element;
        }
        return null;
    }
    /**
     * Focus-verification success check. `getActiveElement` resolves through open
     * shadow roots, so a plain equality check would misreport two legitimate
     * outcomes: focus landing on the target itself, and focus delegated INTO the
     * target's own shadow tree (delegatesFocus hosts) — both mean the target
     * received focus in composed terms.
     */
    function isFocusWithin(active, element) {
        if (!active)
            return false;
        if (active === element)
            return true;
        try {
            return containsShadowAware(element, active);
        }
        catch {
            return false;
        }
    }
    function applyFocus(element, state) {
        if (!element) {
            return null;
        }
        const htmlEl = element;
        // Read inside the guard (R17-03): tagName is attacker-overridable and this
        // sat before the try, letting a throwing focus target escape applyFocus.
        let tagName;
        try {
            tagName = typeof htmlEl.tagName === 'string' ? htmlEl.tagName.toLowerCase() : '';
            // Handle IFrames separately
            if (tagName === 'iframe' && state.config?.iframeSupport?.enabled) {
                const iframeEl = htmlEl;
                if (state.config.iframeSupport.focusMethod === 'contentWindow' &&
                    iframeEl.contentWindow &&
                    typeof iframeEl.contentWindow.focus === 'function') {
                    iframeEl.contentWindow.focus();
                    state.lastFocusedElement = htmlEl;
                    return element;
                }
            }
            const focusWithFallback = () => {
                if (typeof htmlEl.focus !== 'function')
                    return;
                try {
                    htmlEl.focus({ preventScroll: true });
                }
                catch {
                    // Some pages/browsers don't support focus options.
                    try {
                        htmlEl.focus();
                    }
                    catch {
                        // ignore
                    }
                }
            };
            // Standard focus call
            focusWithFallback();
            // Verify focus was accepted. Verification must use the shadow-aware
            // active-element resolution: for a candidate inside an open shadow
            // root, document.activeElement is the HOST, never the target — raw
            // comparison would report every successful shadow focus as failure
            // (and needlessly mutate native shadow buttons with tabindex="-1").
            if (!isFocusWithin(getActiveElement(), htmlEl)) {
                // Attempt to make it focusable if it's not
                if (!htmlEl.hasAttribute('tabindex')) {
                    debugLog(log$8, `element not accepting focus, setting tabindex="-1": ${describeElement(htmlEl)}`);
                    htmlEl.setAttribute('tabindex', '-1');
                    focusWithFallback();
                }
            }
            if (isFocusWithin(getActiveElement(), htmlEl)) {
                state.lastFocusedElement = htmlEl;
                return element;
            }
            debugLog(log$8, `focus call failed to change activeElement for ${describeElement(htmlEl)}; current=${describeElement(document.activeElement)}`);
        }
        catch (e) {
            warnThrottled(log$8, 'apply-focus-error', 10000, 'error during applyFocus', e);
        }
        // Fallback: update state anyway if we're sure this is what we want?
        // Usually it's better to NOT update state if focus didn't move,
        // but some apps manage focus manually on click/keydown.
        // For now, only update if it's actually active.
        if (isFocusWithin(getActiveElement(), htmlEl)) {
            state.lastFocusedElement = htmlEl;
            return element;
        }
        return null;
    }

    /**
     * Click/hit-testing helpers for Spatial Navigation.
     *
     * Kept separate from handlers.ts to reduce file size and make the
     * click path easier to test and reason about.
     */
    function clamp(value, min, max) {
        return Math.min(Math.max(value, min), max);
    }
    function clampToViewport(x, y) {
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
    /**
     * The intrinsic tagName getter, captured at module load (R17-01). An own
     * property override — even a non-throwing, plausible LYING string getter
     * ('DIV' on a real cross-origin IFRAME) — cannot affect the prototype
     * accessor invoked through .call(). This is the only tag read in the codebase
     * that feeds a cross-principal security gate, so it is the one place identity
     * must be intrinsic rather than merely throw-guarded.
     */
    function isFrameLikeElement(el) {
        if (!el)
            return false;
        // Every consumer is a security gate (hit classification, trusted-click
        // eligibility), so unreadability must fail CLOSED: an own throwing
        // tagName getter, non-string malicious return (R16-06), or plausible
        // lying override (R17-01) makes the element unverifiable-as-non-frame —
        // treat it as frame-like rather than either propagating the throw or
        // opening the cross-principal click gate for a tampered frame.
        const intrinsicGet = intrinsicTagNameGet();
        if (typeof intrinsicGet !== 'function')
            return true;
        let tagName;
        try {
            tagName = intrinsicGet.call(el);
        }
        catch {
            return true;
        }
        if (typeof tagName !== 'string')
            return true;
        return FRAME_LIKE_TAGS.has(tagName.toLowerCase());
    }
    /** Cap on shadow-boundary crossings when resolving the composed recipient of a point. */
    const MAX_COMPOSED_HIT_DEPTH = 16;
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
    function resolveComposedHit(x, y) {
        // The document-level entry is equally instance-overridable (R20-01 self-
        // review): a fake elementFromPoint on document could substitute a benign
        // outer hit for the real frame-like one. Prefer the captured intrinsic;
        // a throwing hit-test is unverifiable — outer null with fullyResolved
        // FALSE, since "no hit" and "unverifiable hit" must not share a verdict.
        let outer;
        let entryUnverifiable = false;
        const docHitTest = intrinsicDocumentHitTest();
        try {
            if (typeof docHitTest === 'function') {
                outer = docHitTest.call(document, x, y);
            }
            else {
                outer = document.elementFromPoint(x, y);
            }
        }
        catch {
            outer = null;
            entryUnverifiable = true;
        }
        if (!outer) {
            return { outer: null, deepest: null, frameLikeInChain: false, fullyResolved: !entryUnverifiable };
        }
        let deepest = outer;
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
            let shadow;
            const intrinsicShadowGet = intrinsicShadowRootGet();
            if (typeof intrinsicShadowGet === 'function') {
                try {
                    shadow = intrinsicShadowGet.call(deepest) ?? null;
                }
                catch {
                    fullyResolved = false;
                    break;
                }
            }
            else {
                // Fallback for non-standard embeddings: the own read is the only
                // option, but any irregularity is unverifiable — fail closed.
                try {
                    shadow = deepest.shadowRoot ?? null;
                }
                catch {
                    fullyResolved = false;
                    break;
                }
            }
            if (!shadow)
                break; // genuine absence of an open shadow — resolved
            // Hit-test inside the shadow: the captured intrinsic method is immune
            // to post-load prototype replacement and instance fakes; instance
            // properties are consulted only when no intrinsic exists in the
            // embedding at all (test shims — production browsers always expose
            // ShadowRoot.prototype.elementFromPoint, so the fallback is dead code
            // in real deployments).
            let shadowHitTest = intrinsicShadowHitTest();
            if (typeof shadowHitTest !== 'function') {
                shadowHitTest = shadow.elementFromPoint;
            }
            if (typeof shadowHitTest !== 'function') {
                fullyResolved = false;
                break;
            }
            let inner;
            try {
                inner = shadowHitTest.call(shadow, x, y);
            }
            catch {
                // A throwing hit-test is unverifiable, not empty (R20-01).
                fullyResolved = false;
                break;
            }
            if (!inner || inner === deepest)
                break; // genuine termination — nothing deeper hit
            // A hit result outside the shadow tree is proof of a fake hit-test —
            // unverifiable, fail closed. Intrinsic contains (R23-03): wherever the
            // hit-test itself fell back to an own read, an own contains=()=>true
            // would be the attacker verifying their own forgery.
            let innerIsComposedMember;
            const containsFn = intrinsicNodeContains();
            try {
                innerIsComposedMember =
                    typeof containsFn === 'function'
                        ? containsFn.call(shadow, inner) === true
                        : shadow.contains(inner) === true;
            }
            catch {
                innerIsComposedMember = false;
            }
            if (!innerIsComposedMember) {
                fullyResolved = false;
                break;
            }
            deepest = inner;
            if (isFrameLikeElement(inner))
                frameLikeInChain = true;
        }
        if (depth >= MAX_COMPOSED_HIT_DEPTH)
            fullyResolved = false;
        return { outer, deepest, frameLikeInChain, fullyResolved };
    }
    function isHitWithinTarget(hit, target) {
        if (!hit)
            return false;
        if (hit === target)
            return true;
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
        }
        catch {
            return false;
        }
    }
    function pickClickPoint(target) {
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
            if (!Number.isFinite(clamped.x) || !Number.isFinite(clamped.y))
                continue;
            const composed = resolveComposedHit(clamped.x, clamped.y);
            // A frame-like hit anywhere in the composed chain — light DOM or any
            // open shadow level — delivers the native event to a different
            // principal; unverifiable chains (missing hit-test API, pathological
            // nesting) cannot be proven same-document either. Both are treated as
            // occluded — keep scanning for a provably same-document point.
            if (isHitWithinTarget(composed.outer, target) &&
                composed.deepest !== null &&
                composed.fullyResolved &&
                !composed.frameLikeInChain) {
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
        const fallbackHit = Number.isFinite(fallback.x) && Number.isFinite(fallback.y)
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

    /**
     * Menu-toggle handling helpers for Spatial Navigation.
     *
     * Some sites use hover-driven navigation menus that open on pointer enter and
     * do not reliably close on click/tap. For D-pad/Enter interactions we treat
     * `aria-haspopup`/`aria-expanded` toggles as true toggles: a second press
     * closes them. We try a hover-exit first (cheap, doesn't move focus); if the
     * menu is still open we fall back to a synthetic "outside click".
     */
    const log$7 = createLogger('MenuToggle');
    const NAV_ROOT_DEPTH_LIMIT = 12;
    const HOVER_EXIT_INSET_PX = 8;
    const FALLBACK_FOCUS_RESTORE_DELAY_MS = 120;
    function isMenuToggleElement(el) {
        const ariaHasPopup = safeGetAttr(el, 'aria-haspopup');
        const ariaExpanded = safeGetAttr(el, 'aria-expanded');
        return (ariaHasPopup !== null && ariaHasPopup !== 'false') || ariaExpanded !== null;
    }
    function isElementVisible(el) {
        if (!el)
            return false;
        // R26-03/R28-06: intrinsic classification — this read decides menu-open
        // state when aria-expanded is absent, and therefore whether the
        // hover-exit and deferred outside-click fallback fire. A page-replaceable
        // global getComputedStyle must not participate, and unverifiable reads
        // fail toward not-visible rather than letting geometry alone prove a
        // menu open.
        const style = intrinsicComputedStyle(el);
        // R28-06: when the whole style read is unverifiable the geometry fallback
        // must not alone prove open state — visibility classification is the
        // menu-open signal and geometry cannot corroborate what was never
        // measured. This matches the eligibility posture (style null → closed).
        if (style === null)
            return false;
        const display = intrinsicStyleProperty(style, 'display');
        const visibility = intrinsicStyleProperty(style, 'visibility');
        const opacity = intrinsicStyleProperty(style, 'opacity');
        // R27-03: unverifiable display/visibility reads (null) must not let
        // the geometry fallback alone prove open state — a visibility:hidden
        // submenu has a non-zero rect. Null fails toward not-visible.
        if (display === null || visibility === null)
            return false;
        if (display === 'none' || visibility === 'hidden' || visibility === 'collapse')
            return false;
        if (opacity !== null && opacity.length > 0 && parseFloat(opacity) <= 0)
            return false;
        try {
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
        }
        catch {
            return false;
        }
    }
    function hasInteractiveDescendant(el, selector, budget) {
        let found = false;
        try {
            walkElementsBounded(el, budget, (node) => {
                if (node.matches(selector)) {
                    found = true;
                    return false;
                }
                return undefined;
            });
        }
        catch {
            return false;
        }
        return found;
    }
    function looksLikeSubmenu(el, budget) {
        if (budget.nodes <= 0)
            return false;
        // Guarded per R18-04: classification reads on page-owned elements degrade
        // to non-matching rather than escaping the close path.
        let tag;
        try {
            tag = typeof el.tagName === 'string' ? el.tagName.toLowerCase() : '';
        }
        catch {
            return false;
        }
        if (tag === 'ul' || tag === 'ol')
            return true;
        const role = safeGetAttr(el, 'role');
        if (role === 'menu' || role === 'listbox')
            return true;
        // Slice before regex: this runs per sibling/child candidate during
        // escalation, so an unbounded whitespace/token-heavy class would multiply
        // a full-string scan across the container's children (R10-05). The regex
        // is a heuristic — precision-only tradeoff, same as the key/descriptor caps.
        const className = (safeGetAttr(el, 'class') || '').slice(0, 512);
        if (/(menu|submenu|dropdown|child)/i.test(className))
            return true;
        return hasInteractiveDescendant(el, 'a[href], button, [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]', budget);
    }
    function findNavigationRoot(start, budget) {
        let current = start;
        let depth = 0;
        while (current && depth < NAV_ROOT_DEPTH_LIMIT) {
            if (budget.nodes <= 0)
                return null;
            // Optional chaining does not contain a throwing own getter or a
            // non-string return (R18-04) — degrade this node to non-matching.
            let tagName;
            try {
                tagName = typeof current.tagName === 'string' ? current.tagName.toLowerCase() : '';
            }
            catch {
                tagName = '';
            }
            if (tagName === 'nav' || tagName === 'header')
                return current;
            const role = safeGetAttr(current, 'role');
            if (role === 'navigation')
                return current;
            // Length-gate BEFORE the regex (R11-03): the unguarded test scanned
            // the full attacker-controlled id on every menu-close before the
            // 48-char bound could reject it — the guard never bounded anything.
            const id = safeGetAttr(current, 'id') || '';
            if (id && id.length <= 48 && /nav/i.test(id)) {
                if (hasInteractiveDescendant(current, 'a, [role="menuitem"], [role="link"]', budget)) {
                    return current;
                }
            }
            // Guarded per R20-05: parentElement is attacker-overridable per
            // element — a throwing ancestor ends the ascent (degrading to
            // no-nav-root-found) rather than escaping the close path.
            try {
                current = current.parentElement;
            }
            catch {
                return null;
            }
            depth += 1;
        }
        return null;
    }
    function findAssociatedSubmenu(toggle, budget, hint) {
        const ariaControls = safeGetAttr(toggle, 'aria-controls');
        if (ariaControls) {
            // nodeType participates in the overridable surface (R21-04) — a
            // throwing read here escaped the activation path.
            try {
                const controlled = document.getElementById(ariaControls);
                if (controlled && controlled.nodeType === 1)
                    return controlled;
            }
            catch {
                // degrade to the sibling/child search below
            }
        }
        // Submenu identity rarely changes across the three detection passes of a
        // single activation (initial, post-hover-exit, deferred fallback) — only
        // its visibility/expanded state does. Reusing a still-connected hint
        // avoids repeating the bounded-but-expensive sibling/child search.
        if (hint && safeIsConnected(hint))
            return hint;
        // Sibling/child structural reads are attacker-overridable (R20-05) —
        // a throwing read degrades to no-associated-submenu rather than escaping
        // the activation path.
        let nextSibling;
        try {
            nextSibling = toggle.nextElementSibling;
        }
        catch {
            nextSibling = null;
        }
        if (nextSibling) {
            // nodeType sits inside its own guard too (R22-05) — a throwing own
            // getter on the sibling escaped even the guarded sibling read.
            let isElementSibling;
            try {
                isElementSibling = nextSibling.nodeType === 1;
            }
            catch {
                isElementSibling = false;
            }
            if (isElementSibling && looksLikeSubmenu(nextSibling, budget)) {
                return nextSibling;
            }
        }
        // Common wrappers for drop-down menus. The child scan shares ONE node
        // budget with every other walk in this activation: per-walk caps alone
        // still allowed ~512 x 1000 node visits per detection (x3 detections per
        // keypress) — a main-thread stall on low-power TV hardware. The children
        // cap is also lowered; real menu containers have a handful of children.
        let container;
        try {
            container = toggle.closest?.('.folder-parent, li, nav, header, [role="menuitem"]');
        }
        catch {
            container = null;
        }
        if (container) {
            // The children collection is attacker-overridable per element — the
            // whole scan sits inside one guard, degrading to no-submenu-found.
            try {
                const children = container.children;
                const maxChildren = Math.min(children.length, 64);
                for (let i = 0; i < maxChildren; i++) {
                    if (budget.nodes <= 0)
                        return null;
                    const child = children[i];
                    if (!child || child === toggle)
                        continue;
                    if (child.nodeType === 1 && looksLikeSubmenu(child, budget)) {
                        return child;
                    }
                }
            }
            catch {
                return null;
            }
        }
        return null;
    }
    function detectMenuToggleState(toggle, budget, hintSubmenu) {
        const ariaExpanded = safeGetAttr(toggle, 'aria-expanded');
        const submenu = findAssociatedSubmenu(toggle, budget, hintSubmenu);
        if (ariaExpanded === 'true') {
            return { isOpen: true, ariaExpanded, submenu, reason: 'aria-expanded' };
        }
        if (ariaExpanded === 'false') {
            return { isOpen: false, ariaExpanded, submenu, reason: 'aria-expanded' };
        }
        if (submenu && isElementVisible(submenu)) {
            return { isOpen: true, ariaExpanded, submenu, reason: 'submenu-visible' };
        }
        if (submenu) {
            return { isOpen: false, ariaExpanded, submenu, reason: 'submenu-hidden' };
        }
        return { isOpen: false, ariaExpanded, submenu: null, reason: 'no-submenu' };
    }
    function isWithinAny(hit, roots) {
        if (!hit)
            return false;
        for (const root of roots) {
            if (!root)
                continue;
            if (hit === root)
                return true;
            // Intrinsic containment (R24-03): exclusion verification is a safety
            // classification for synthetic click delivery — an own contains
            // =()=>false on the toggle/submenu would steer the fallback INTO the
            // very regions it must avoid. Unverifiable containment fails toward
            // exclusion (the point is skipped), never toward clicking blind.
            const contains = intrinsicNodeContains();
            let within;
            try {
                within =
                    typeof contains === 'function'
                        ? contains.call(root, hit) === true
                        : root.contains(hit) === true;
            }
            catch {
                within = null;
            }
            if (within === null)
                return true; // unverifiable — treat as excluded
            if (within)
                return true;
        }
        return false;
    }
    function looksInteractive(el) {
        if (!el)
            return false;
        // Intrinsic classification throughout (R24-03): this predicate decides
        // whether a synthetic click may be DELIVERED to the hit — own matches
        // =()=>false plus closest=()=>null makes a genuinely interactive hit
        // classify as passive background and RECEIVE the click. Unverifiable
        // reads fail toward interactive (the click is suppressed), never toward
        // delivery. The closest() ancestor query is replaced by a bounded
        // intrinsic-ancestry walk — closest itself is an own read.
        const MAX_ANCESTORS = 32;
        let current = el;
        for (let depth = 0; current && depth < MAX_ANCESTORS; depth++) {
            let interactive;
            try {
                interactive = intrinsicMatches(current, INTERACTIVE_DESCENDANT_SELECTOR);
            }
            catch {
                interactive = null;
            }
            // true = interactive proven; null = unverifiable — both suppress the
            // click. Only a verified false descends further.
            if (interactive !== false)
                return true;
            try {
                current = getShadowAwareParent(current);
            }
            catch {
                return true; // ancestry unverifiable — suppress
            }
        }
        // An unterminated chain (depth cap) cannot be proven passive — suppress.
        if (current)
            return true;
        return false;
    }
    function pickOutsidePoint(options) {
        const inset = HOVER_EXIT_INSET_PX;
        const { toggleRect, submenuRect, exclusions } = options;
        const points = [];
        if (submenuRect) {
            points.push({
                label: 'submenu-below',
                x: submenuRect.left + submenuRect.width / 2,
                y: submenuRect.bottom + inset,
            });
            points.push({ label: 'submenu-right', x: submenuRect.right + inset, y: submenuRect.top + inset });
            points.push({ label: 'submenu-left', x: submenuRect.left - inset, y: submenuRect.top + inset });
            points.push({
                label: 'submenu-above',
                x: submenuRect.left + submenuRect.width / 2,
                y: submenuRect.top - inset,
            });
        }
        points.push({
            label: 'toggle-below',
            x: toggleRect.left + toggleRect.width / 2,
            y: toggleRect.bottom + inset,
        });
        points.push({
            label: 'toggle-above',
            x: toggleRect.left + toggleRect.width / 2,
            y: toggleRect.top - inset,
        });
        points.push({
            label: 'viewport-center',
            x: (window?.innerWidth ?? 0) / 2,
            y: (window?.innerHeight ?? 0) / 2,
        });
        points.push({ label: 'viewport-top-left', x: inset, y: inset });
        points.push({ label: 'viewport-top-right', x: (window?.innerWidth ?? 0) - inset, y: inset });
        points.push({ label: 'viewport-bottom-left', x: inset, y: (window?.innerHeight ?? 0) - inset });
        points.push({
            label: 'viewport-bottom-right',
            x: (window?.innerWidth ?? 0) - inset,
            y: (window?.innerHeight ?? 0) - inset,
        });
        let fallback = null;
        for (const point of points) {
            const clamped = clampToViewport(point.x, point.y);
            // Fail-soft hit-tests (R21-04): a throwing elementFromPoint degrades
            // the point to a null hit (non-interactive, excludable) rather than
            // escaping the activation path.
            let hit;
            try {
                // Intrinsic hit-test (R24-03): the fallback's target acquisition —
                // an own elementFromPoint steers the synthetic click at
                // attacker-chosen elements.
                const hitTest = intrinsicDocumentHitTest();
                hit =
                    typeof hitTest === 'function'
                        ? hitTest.call(document, clamped.x, clamped.y)
                        : document.elementFromPoint(clamped.x, clamped.y);
            }
            catch {
                hit = null;
            }
            if (isWithinAny(hit, exclusions))
                continue;
            const candidate = { x: clamped.x, y: clamped.y, label: point.label, hit };
            if (!looksInteractive(hit)) {
                return candidate;
            }
            if (!fallback)
                fallback = candidate;
        }
        if (fallback)
            return fallback;
        const center = clampToViewport(toggleRect.left + toggleRect.width / 2, toggleRect.top + toggleRect.height / 2);
        let centerHit;
        try {
            const hitTest = intrinsicDocumentHitTest();
            centerHit =
                typeof hitTest === 'function'
                    ? hitTest.call(document, center.x, center.y)
                    : document.elementFromPoint(center.x, center.y);
        }
        catch {
            centerHit = null;
        }
        return {
            x: center.x,
            y: center.y,
            label: 'toggle-center',
            hit: centerHit,
        };
    }
    function dispatchHoverExit(target, clientX, clientY) {
        const commonOptions = {
            bubbles: true,
            cancelable: true,
            view: window,
            clientX,
            clientY,
            buttons: 0,
            detail: 0,
        };
        if (typeof PointerEvent === 'function') {
            const pointerExit = {
                ...commonOptions,
                pointerId: 1,
                pointerType: 'mouse',
                isPrimary: true,
                button: -1,
                pressure: 0,
            };
            target.dispatchEvent(new PointerEvent('pointerout', pointerExit));
            target.dispatchEvent(new PointerEvent('pointerleave', pointerExit));
        }
        target.dispatchEvent(new MouseEvent('mouseout', commonOptions));
        target.dispatchEvent(new MouseEvent('mouseleave', commonOptions));
    }
    function tryCloseOpenMenuToggle(options) {
        const { actionElement, state, event, handlerId } = options;
        // One shared node budget for every walk this activation performs —
        // initial detection, the post-hover-exit recheck, the navigation-root
        // search, and the deferred fallback. Per-walk caps alone still permitted
        // roughly half a million element visits per keypress on a hostile page.
        const searchBudget = { nodes: 4000 };
        const menuState = detectMenuToggleState(actionElement, searchBudget);
        if (!menuState.isOpen)
            return false;
        const closeHandlerId = handlerId;
        // Fail-soft structural resolution (R21-04): a throwing parentElement or
        // closest degrades to the action element itself as container rather than
        // escaping the whole Enter/Space activation — including the untrusted
        // JS-click fallback the escalation exists to preserve.
        let parent;
        let closestFolder;
        try {
            parent = actionElement.parentElement;
        }
        catch {
            parent = null;
        }
        try {
            closestFolder = (actionElement.closest?.('.folder-parent') ||
                null);
        }
        catch {
            closestFolder = null;
        }
        const parentContainer = parent && parent !== document.body && parent !== document.documentElement ? parent : null;
        const menuContainer = closestFolder || parentContainer || actionElement;
        const navRoot = findNavigationRoot(actionElement, searchBudget);
        const exclusions = [menuContainer, menuState.submenu, actionElement, navRoot].filter(Boolean);
        // Safe rect reads (R17-05): throwing own getters here escaped the close
        // path entirely — an unclosable menu trap. Zero rects degrade the
        // outside-point geometry instead.
        const submenuRect = menuState.submenu ? safeGetBoundingClientRect(menuState.submenu) : null;
        const toggleRect = safeGetBoundingClientRect(actionElement);
        const outside = pickOutsidePoint({ toggleRect, submenuRect, exclusions });
        debugLog(log$7, `menu toggle OPEN (${menuState.reason}) — closing via hover-exit + outside click`, {
            toggle: describeElement(actionElement),
            ariaExpanded: menuState.ariaExpanded,
            submenu: menuState.submenu ? describeElement(menuState.submenu) : null,
            navRoot: navRoot ? describeElement(navRoot) : null,
            outside: { label: outside.label, x: outside.x, y: outside.y, hit: describeElement(outside.hit) },
        });
        // 1. Try to close hover-driven menus first (no focus disruption).
        dispatchHoverExit(actionElement, outside.x, outside.y);
        if (menuState.submenu) {
            dispatchHoverExit(menuState.submenu, outside.x, outside.y);
        }
        // 2. If hover-exit closed the menu, skip the outside click entirely.
        //    Outside clicks can steal focus or accidentally trigger nav chrome.
        const afterHover = detectMenuToggleState(actionElement, searchBudget, menuState.submenu);
        if (!afterHover.isOpen) {
            debugLog(log$7, `menu closed via hover-exit (${menuState.reason}) — skipping outside click`);
            state.dirty = true;
            try {
                actionElement.focus?.();
                scheduleOverlayUpdate(actionElement, state);
            }
            catch {
                // ignore
            }
            event.preventDefault();
            event.stopPropagation();
            return true;
        }
        // 3. Still open — synthetic outside click as fallback. Defer to a later
        //    task to let any close transitions settle and avoid re-entrancy.
        setTimeout(() => {
            // Latch-aware staleness guard — a raw stamp compare would re-validate
            // on replay of this world's own recorded id after supersession.
            if (!isCurrentInstall(closeHandlerId))
                return;
            const stillOpen = detectMenuToggleState(actionElement, searchBudget, menuState.submenu);
            if (!stillOpen.isOpen)
                return;
            const toggleRectNow = safeGetBoundingClientRect(actionElement);
            const submenuRectNow = stillOpen.submenu ? safeGetBoundingClientRect(stillOpen.submenu) : submenuRect;
            const outsideNow = pickOutsidePoint({
                toggleRect: toggleRectNow,
                submenuRect: submenuRectNow,
                exclusions,
            });
            debugLog(log$7, 'menu still open — outside-click fallback', {
                toggle: describeElement(actionElement),
                outside: {
                    label: outsideNow.label,
                    x: outsideNow.x,
                    y: outsideNow.y,
                    hit: describeElement(outsideNow.hit),
                },
            });
            // SECURITY: never spend a trusted native click on an arbitrary "outside"
            // coordinate. Unlike activation of the focused element, the user did not
            // intend to activate whatever happens to be there; a hostile page could
            // use that trusted user activation as a popup/fullscreen/permission
            // oracle. The fallback below is deliberately untrusted. It is also
            // skipped when the hit is interactive or inside an excluded menu root,
            // because even an untrusted `.click()` on an occluder could navigate or
            // submit something the user did not focus.
            const hit = outsideNow.hit;
            const safeOutsideHit = !looksInteractive(hit) && !isWithinAny(hit, exclusions);
            if (!safeOutsideHit) {
                log$7.warn('outside-click fallback suppressed: no safe non-interactive hit', {
                    hit: describeElement(hit),
                    point: outsideNow.label,
                });
            }
            else {
                try {
                    if (hit && typeof hit.dispatchEvent === 'function') {
                        hit.dispatchEvent(new MouseEvent('mousedown', {
                            bubbles: true,
                            cancelable: true,
                            view: window,
                            clientX: outsideNow.x,
                            clientY: outsideNow.y,
                            buttons: 1,
                            detail: 1,
                        }));
                        hit.dispatchEvent(new MouseEvent('mouseup', {
                            bubbles: true,
                            cancelable: true,
                            view: window,
                            clientX: outsideNow.x,
                            clientY: outsideNow.y,
                            buttons: 1,
                            detail: 1,
                        }));
                    }
                    if (hit && typeof hit.click === 'function') {
                        hit.click();
                    }
                    else if (typeof document.body?.click === 'function') {
                        document.body.click();
                    }
                }
                catch {
                    // ignore
                }
            }
            // Restore focus to the toggle after the outside-click has propagated.
            // Native injection typically moves focus to the clicked element.
            setTimeout(() => {
                if (!isCurrentInstall(closeHandlerId))
                    return;
                try {
                    actionElement.focus?.();
                    scheduleOverlayUpdate(actionElement, state);
                }
                catch {
                    // ignore
                }
            }, FALLBACK_FOCUS_RESTORE_DELAY_MS);
        }, 0);
        state.dirty = true;
        event.preventDefault();
        event.stopPropagation();
        return true;
    }

    /**
     * Event handlers for Spatial Navigation.
     *
     * Manages keyboard event listeners and orchestrates navigation. Two
     * GeckoView-specific defenses live here that are easy to break in refactors:
     *
     * 1. **Stale-handler guard via DOM attribute.** Content scripts can be re-injected
     *    on every navigation. Each injection runs in an isolated world with its own
     *    `window` global, so a window-keyed flag can't see prior installs. The DOM,
     *    however, is shared. We stamp `data-spatnav-handler-id` on `documentElement`
     *    on each `attachHandlers()` and check it inside every keydown — older
     *    handlers see a mismatch and short-circuit.
     *
     * 2. **Atomic event lock per keypress.** Synthetic `KeyboardEvent`s in GeckoView
     *    can have a non-unique or constant `timeStamp` (e.g. 0). To prevent
     *    duplicate handling across overlapping handlers/isolated worlds we set a
     *    DOM attribute lock keyed by `type:key:timeStamp` before any other work,
     *    and clear it at the end of the current task (microtask if available).
     *    The lock release is critical — without it, subsequent presses get blocked.
     */
    const log$6 = createLogger('Handlers');
    // --- Constants -------------------------------------------------------------
    /** Discard rapid same-key repeats fired within this many milliseconds. */
    const RAPID_REPEAT_THRESHOLD_MS = 50;
    /** Throttle for refreshing the focusable cache during keydown bursts. */
    const REFRESH_THROTTLE_MS = 150;
    /** Click-animation pulse duration. */
    const CLICK_ANIMATION_MS = 150;
    const HANDLER_COUNTER_ATTR = 'data-spatnav-handler-counter';
    const EVENT_LOCK_ATTR = 'data-spatnav-event-lock';
    // Tags that should receive a Trusted-event native click rather than a JS .click().
    // These categories often gate behavior (lightboxes, players, popovers) on
    // `event.isTrusted` being true, which only native MotionEvent injection provides.
    const NATIVE_CLICK_TAGS = new Set(['div', 'span', 'button', 'video', 'img']);
    // Native `<input>` types that don't carry editable text — Enter/Space should still
    // activate them rather than insert a newline/space.
    const NON_EDITABLE_INPUT_TYPES = new Set(['button', 'submit', 'reset', 'checkbox', 'radio', 'image', 'file']);
    // =============================================================================
    // Keydown handler
    // =============================================================================
    /**
     * Handle key down events for spatial navigation.
     */
    function handleKeyDown(event, state) {
        if (!event)
            return;
        // Page-dispatched KeyboardEvents are untrusted. Treating them as user input
        // would let hostile page JS use the extension as a confused deputy: one
        // synthetic Enter keydown could be upgraded into a trusted native click.
        // Real Gecko/GeckoView input is trusted; happy-dom does not implement the
        // property at all, so only an explicit false is rejected.
        if (event.isTrusted === false) {
            debugLog(log$6, `ignoring untrusted keydown: ${event.key}`);
            return;
        }
        // Modifier-chorded uses of keys this handler otherwise consumes belong to
        // the browser and the page, never to spatial navigation: Alt+ArrowLeft is
        // history-back in several embeddings, Ctrl+Enter / Ctrl+Space are page and
        // OS shortcuts. Swallowing them into navigation both breaks the chord and
        // moves focus somewhere the user never asked for. Shift is deliberately
        // NOT exempted: shift-chorded arrows/space carry no platform navigation
        // meaning in the directional interface this extension provides, and
        // editable-element typing is already exempted downstream.
        if ((directionByKey[event.key] !== undefined || event.key === 'Enter' || event.key === ' ') &&
            (event.ctrlKey || event.altKey || event.metaKey)) {
            debugLog(log$6, `modifier chord passed through: ${event.key}`);
            return;
        }
        // Escape/Back is a long-press cancellation trigger (v3.3.0 R2): the user
        // reaching for dismissal mid-hold aborts the gesture. Runs before every
        // other consideration so the trigger fires even when the key itself is
        // not one this handler consumes.
        if ((event.key === 'Escape' || event.key === 'BrowserBack') && state.longPressHold) {
            cancelLongPressHold(state);
        }
        // 1. Stale-handler guard — see file header.
        const myHandlerId = state.handlerId;
        // Routed through the type-checking safe helper (R19-03): a throwing or
        // non-string getAttribute on documentElement degrades to absent stamps —
        // isCurrentInstall then fails closed — instead of escaping the keydown
        // entry point for every key.
        const currentDomHandlerId = safeGetAttr(document.documentElement, HANDLER_ID_ATTR);
        if (!isCurrentInstall(myHandlerId)) {
            debugLog(log$6, `stale handler blocked: my=${myHandlerId} current=${currentDomHandlerId}`);
            return;
        }
        // Trusted Tab/Shift+Tab is sequential keyboard navigation even though the
        // extension deliberately never consumes it. Mark hardware modality before
        // the browser moves focus so the focus listener can supply the replacement
        // ring; `ensureStyles` has suppressed the platform outline. This is a
        // modality stamp only — no default action is interfered with.
        if (event.key === 'Tab') {
            setHardwareNavModality(state);
        }
        // 2. Atomic event lock — see file header.
        const timeStamp = Number.isFinite(event.timeStamp) ? event.timeStamp : 0;
        const eventLockKey = `${event.type || 'keydown'}:${event.key || ''}:${timeStamp.toFixed(3)}`;
        const currentLock = safeGetAttr(document.documentElement, EVENT_LOCK_ATTR);
        if (currentLock === eventLockKey) {
            debugLog(log$6, `event lock hit: ${eventLockKey}`);
            return;
        }
        try {
            document.documentElement.setAttribute(EVENT_LOCK_ATTR, eventLockKey);
        }
        catch {
            // A throwing setAttribute on documentElement skips locking for this
            // event rather than escaping the keydown listener (R19-03).
        }
        const clearLock = () => {
            try {
                const lockValue = document.documentElement.getAttribute(EVENT_LOCK_ATTR);
                if (lockValue !== eventLockKey)
                    return;
                document.documentElement.removeAttribute(EVENT_LOCK_ATTR);
            }
            catch {
                // Ignore — DOM may be detached during unload.
            }
        };
        if (typeof queueMicrotask === 'function') {
            queueMicrotask(clearLock);
        }
        else {
            setTimeout(clearLock, 0);
        }
        // 3. Track keydown stats for the debug API. The window globals are
        // debug-display surface only — the page can write them, so no security
        // decision may read them back (R29-03).
        window.__SPATIAL_NAV_KEYDOWN_COUNT__ = (window.__SPATIAL_NAV_KEYDOWN_COUNT__ || 0) + 1;
        const callCount = window.__SPATIAL_NAV_KEYDOWN_COUNT__;
        // R29-03: the repeat-suppression decision runs on the intrinsic clock
        // with state-scoped prior-key state. The previous implementation read a
        // page-redefinable wall clock through page-writable window globals — a
        // forward-jumping Date.now (or a page-written last-key time) made every
        // interval dwarf the threshold, so the synthetic-duplicate suppression
        // layer never engaged. Null clock: treat as a repeat — the conservative
        // direction for a duplicate-suppression heuristic in an embedding with
        // no honest clock at all.
        const repeatNow = intrinsicNow();
        // Unknown time distance — no honest reading yet — must measure as
        // "distant", not zero: zero-init would wrongly suppress the first press
        // after a clockless window once the clock recovers (the dt would be the
        // small positive time since the epoch, inside the suppression threshold).
        // Null sentinel, not zero (v3.3.0 R1): zero is a VALID dt — two events
        // genuinely inside one coarsened clock tick — so conflating it with
        // "unknown" is exactly what kept the dt===0 duplicate hole open. The
        // suppression comparison below treats null as distant and genuine
        // zero-dt duplicates as suppressible.
        const timeSinceLast = repeatNow !== null && state.lastRepeatKeyTime !== null ? repeatNow - state.lastRepeatKeyTime : null;
        debugLog(log$6, `keydown #${callCount} key="${event.key}" handler=${myHandlerId} since=${timeSinceLast}ms`);
        window.__SPATIAL_NAV_LAST_KEY_TIME__ = repeatNow ?? 0;
        window.__SPATIAL_NAV_LAST_KEY__ = event.key;
        // 3b. Slider pass-through (v3.3.0 R6 — UC3's core interaction). On a
        // slider control, value-axis arrows ARE the control's own operation —
        // consuming them into spatial navigation makes a seek bar impossible.
        // Pass-through must be evaluated before the duplicate suppression: input
        // we do not own at all must not even be rate-limited by us. Threat
        // adjudication: declining to consume is safe because the control's key
        // handling is the platform's own, never the page's — there is no
        // confused-deputy surface in NOT acting. Cross-axis arrows still
        // navigate away normally (handled downstream as ordinary directionals).
        if (directionByKey[event.key] !== undefined) {
            const sliderActive = getActiveElement();
            const sliderKind = sliderActive ? sliderControlKind(sliderActive) : null;
            if (sliderActive && sliderKind !== null) {
                const horizontalKey = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
                if (sliderValueAxisIsHorizontal(sliderActive, sliderKind) === horizontalKey) {
                    debugLog(log$6, `slider pass-through: ${event.key}`);
                    return;
                }
            }
        }
        // 4. Drop rapid same-key repeats — likely synthetic-event duplicates.
        // Scope the filter to keys this handler can consume. Applying it to typing
        // keys would swallow fast legitimate input such as a double letter inside
        // a text field; ordinary typing must always continue to the page.
        const isNavigationOrActivationKey = directionByKey[event.key] !== undefined || event.key === 'Enter' || event.key === ' ';
        // v3.3.0 R1 — repeat discrimination. `event.repeat === true` is the
        // platform's own attestation of held-key auto-repeat; hostile pages
        // cannot forge it into a trusted event chain because synthetic dispatch
        // is already dropped upstream as untrusted. Genuine held-key repeats
        // (the dominant input frequency of a handheld remote — Android fires
        // every 25–50ms, inside the 50ms threshold) must survive, or rail
        // gliding is eaten whole. Trust adjudication: the suppression's residual
        // purpose is bounding cost amplification from TRUSTED input (hardware
        // bounce, host duplicate dispatch, injected-but-trusted streams), all of
        // which arrive repeat:false — so the bypass surrenders nothing the layer
        // actually defended. Held activation keys repeating into repeated
        // activation matches platform semantics (KEYCODE_DPAD_CENTER repeats in
        // Android; native buttons repeat-click on hold).
        //
        // dt===0 closure (lands WITH the discrimination per the PRD sequencing
        // constraint — never before it, or genuine repeats on coarsened clocks
        // would have been suppressed harder): two events reading the same
        // coarsened-clock tick are inside the threshold just as surely as a 1ms
        // gap. Genuine same-tick distinct presses are indistinguishable from
        // duplicate dispatch on such clocks — the accepted cost of the
        // threshold, unchanged in kind, and repeat:true input is immune either
        // way now.
        if (isNavigationOrActivationKey &&
            event.key === state.lastRepeatKey &&
            event.repeat !== true &&
            (repeatNow === null ||
                (timeSinceLast !== null && timeSinceLast >= 0 && timeSinceLast < RAPID_REPEAT_THRESHOLD_MS))) {
            debugLog(log$6, `rapid repeat blocked: "${event.key}" within ${timeSinceLast}ms`);
            // R30-03: bound the null-clock policy — rotate the record so it can
            // never fire twice in a row. Immediate duplicate dispatch (the first
            // repeat) stays suppressed, but genuine consecutive same-key presses
            // in a persistently clockless embedding recover on the next press
            // instead of being swallowed forever.
            if (repeatNow === null) {
                state.lastRepeatKey = '';
            }
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();
            return;
        }
        // The key itself is recorded even when the clock is null — otherwise the
        // null-clock drop policy above could never engage (nothing would ever
        // compare equal). Only the timestamp is gated on an honest reading.
        if (repeatNow !== null) {
            state.lastRepeatKeyTime = repeatNow;
        }
        state.lastRepeatKey = event.key;
        // 5. ENTER and SPACE — activate the focused element. Editable elements are
        // deliberately left alone so typing a space/newline still reaches page and
        // browser handlers.
        if (event.key === 'Enter' || event.key === ' ') {
            const activeElement = getActiveElement();
            if (!activeElement || !isEditableElement(activeElement)) {
                // Mark hardware-nav so the next real pointer event flips us back to
                // touch (the modality watcher in `main.ts` reads this). Host-native
                // injected keys count too: LAN-remote navigation must keep its
                // visible ring, and the next trusted pointer immediately reverts to
                // touch. Stop same-target duplicate handlers only now that we know
                // this key is ours; unrelated typing keys must continue to propagate.
                setHardwareNavModality(state);
                event.stopImmediatePropagation();
                const longPressThreshold = state.config.longPressThresholdMs;
                if (longPressThreshold > 0 && activeElement) {
                    // Keyup-migration mode (v3.3.0 R2): activation resolves at
                    // keyup, never here. Repeat keydowns of an in-progress hold
                    // are swallowed whole — they carry no gesture information and
                    // their native repeat-activation must not fire.
                    if (event.repeat === true) {
                        event.preventDefault();
                        return;
                    }
                    // Null-clock polarity: when no honest monotonic reading exists
                    // the hold cannot be measured, so detection fails toward
                    // ordinary activation — exactly as if migration were off —
                    // rather than bricking the only activation path the user has.
                    if (intrinsicNow() === null) {
                        handleActivationKey(event, state, myHandlerId);
                        return;
                    }
                    beginLongPressHold(event, state, activeElement, myHandlerId);
                    return;
                }
                handleActivationKey(event, state, myHandlerId);
            }
            return;
        }
        // 6. Arrow keys — directional navigation.
        const direction = directionByKey[event.key];
        if (!direction)
            return;
        // We're committed to handling a directional key; mark hardware-nav so the
        // pointer watcher resumes transition reporting, and suppress duplicate
        // same-target handlers without interfering with ordinary typing keys.
        // Host-native injected keys count too (see the Enter/Space branch).
        setHardwareNavModality(state);
        event.stopImmediatePropagation();
        debugLog(log$6, `directional key: ${event.key}`);
        // R28-02: the keypress refresh throttle runs on the intrinsic clock —
        // null stays throttled for the time-based path; genuine dirty state
        // always refreshes regardless.
        const now = intrinsicNow();
        const lastRefresh = state.lastRefreshTime || 0;
        if (state.dirty || (now !== null && now - lastRefresh > REFRESH_THROTTLE_MS)) {
            refreshFocusables(state);
            if (now !== null)
                state.lastRefreshTime = now;
            state.dirty = false;
        }
        if (state.focusables.length === 0) {
            refreshFocusables(state);
            const forcedNow = intrinsicNow();
            if (forcedNow !== null)
                state.lastRefreshTime = forcedNow;
            if (state.focusables.length === 0) {
                debugLog(log$6, 'no focusable elements found');
                // Block default to keep focus from escaping to the address bar.
                event.preventDefault();
                event.stopPropagation();
                return;
            }
        }
        const validActive = ensureValidFocus(state);
        if (!validActive) {
            log$6.warn('unable to recover focus — aborting navigation');
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        const currentActive = validActive;
        const currentIndex = currentActive ? state.focusableElements.indexOf(currentActive) : -1;
        debugLog(log$6, `current focus: ${describeElement(currentActive)} (index=${currentIndex})`);
        const dirMap = directionByName;
        // Directional chevrons require all four candidates. When previews are
        // disabled, computing them on every keypress would quadruple scoring work
        // for no observable benefit; movement below computes only the requested
        // direction.
        const targets = (state.previewEnabled
            ? updatePreviewTargets(currentIndex, findDirectionalCandidate, dirMap, state)
            : { up: null, down: null, left: null, right: null });
        debugLog(log$6, 'next targets', {
            up: targets.up?.data ? describeElement(targets.up.data.element) : null,
            down: targets.down?.data ? describeElement(targets.down.data.element) : null,
            left: targets.left?.data ? describeElement(targets.left.data.element) : null,
            right: targets.right?.data ? describeElement(targets.right.data.element) : null,
        });
        debugLog(log$6, `moving direction: ${direction.name}`);
        // First attempt — silent on boundary so we don't fire focusExit
        // twice per user keypress. The retry below carries the boundary
        // notification (sendFocusExit + spatialNavigationExit dispatch +
        // overlay suppression) — see `MoveInDirectionOptions.notifyOnBoundary`
        // for the analytics-cluster motivation.
        const moved = moveInDirection(direction, event, state, { notifyOnBoundary: false });
        const afterActive = getActiveElement();
        if (!moved) {
            debugLog(log$6, 'movement failed — retrying with forced refresh');
            refreshFocusables(state);
            // refreshFocusables already stamped the scan in the intrinsic domain;
            // no second stamp here — a re-write in the wrong clock domain was the
            // R29-01 mixed-domain defect.
            // Retry attempt — this one DOES notify on boundary, so the
            // single user keypress produces at most one focusExit.
            const retryMoved = moveInDirection(direction, event, state, { notifyOnBoundary: true });
            if (!retryMoved) {
                debugLog(log$6, `boundary reached: ${direction.name}`);
                state.lastBoundary = direction.name;
                // A contained boundary intentionally retains focus. If that focus
                // was established by touch, no ring exists yet; entering hardware
                // modality must reveal it even though no focus event fires. True
                // focus exits stay suppressed by `notifyOnBoundary` above.
                scheduleRetainedFocusOverlayUpdate(state);
                event.preventDefault();
                event.stopPropagation();
            }
            else {
                debugLog(log$6, 'retry succeeded');
                const newActive = getActiveElement();
                if (newActive)
                    scheduleOverlayUpdate(newActive, state);
            }
        }
        else {
            debugLog(log$6, `new focus: ${describeElement(afterActive)}`);
            if (afterActive)
                scheduleOverlayUpdate(afterActive, state);
        }
    }
    // =============================================================================
    // Enter / Space activation
    // =============================================================================
    function isEditableElement(element) {
        // Fail-soft (R17-02): these reads are attacker-overridable — a throwing
        // element degrades to non-editable (the activation path), never escaping
        // the keydown handler.
        try {
            const tagName = typeof element.tagName === 'string' ? element.tagName.toLowerCase() : '';
            const htmlElement = element;
            const inputElement = element;
            return (htmlElement.isContentEditable ||
                tagName === 'textarea' ||
                (tagName === 'input' && !NON_EDITABLE_INPUT_TYPES.has(inputElement.type || '')));
        }
        catch {
            return false;
        }
    }
    /**
     * Independently-interactive elements that must not exist inside a menu toggle
     * for activation escalation to be safe. Includes frame-like embeds (a click
     * there is delivered to a different principal), label elements (activation
     * forwards to the labelled control), control-bearing media, and the wider
     * ARIA widget roles — conservatively over-broad, since when in doubt
     * escalation is refused and the click simply bubbles to the toggle's own
     * handlers from the focused element.
     */
    const INTERACTIVE_DESCENDANT_SELECTOR = 'a[href], button, input, select, textarea, summary, label, iframe, frame, object, embed, fencedframe, portal, webview, video[controls], audio[controls], [contenteditable], [tabindex], [role="button"], [role="link"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="tab"], [role="option"], [role="switch"], [role="checkbox"], [role="radio"], [role="treeitem"], [role="combobox"], [role="listbox"], [role="textbox"], [role="searchbox"], [role="slider"], [role="spinbutton"]';
    /**
     * Decide whether activation may escalate from the focused element to an
     * ancestor menu toggle. HTML/ARIA nesting validity cannot be relied on for a
     * hostile/script-built DOM: createElement/appendChild bypasses parser rules,
     * and role=button containers validly nest arbitrary content. If any
     * independently interactive element exists inside the toggle other than the
     * focused element itself — whether a sibling control or an interactive
     * wrapper between the focused element and the toggle — a click point derived
     * from the toggle's rect could resolve onto that element instead of the
     * control the user focused. The walk is composed-tree-aware: hit-testing
     * retargets shadow content to its host while physical clicks pierce into it,
     * so open shadow roots are walked under the same shared budget. Closed shadow
     * roots are undetectable from outside, and built-in elements (div/span/…)
     * can carry them — any custom element descendant is therefore disqualifying
     * as a potential unverifiable host. The walk is budget-bounded; hitting the
     * budget fails closed (no escalation), which is always safe because
     * activation of the focused element still bubbles through the toggle's
     * handlers. Residual: a hostile page can plant a CLOSED shadow root on a
     * plain built-in descendant, which no inspection can detect — the impact is
     * bounded to same-principal redirection, which the page can already achieve
     * through the trusted keydown's own user activation (documented in
     * SECURITY.md).
     */
    function isSafeToggleEscalation(toggle, focused) {
        let safe = true;
        const budget = { nodes: 1000 };
        walkComposedElementsBounded(toggle, budget, (el) => {
            if (el === focused)
                return undefined;
            // Intrinsic identity/classification reads (R22-01/R24-01): a lying
            // tagName hides custom-element status (muse verified end-to-end: an
            // own tagName getter returning 'DIV' on a truthful my-widget re-
            // enabled escalation) and a lying matches hides interactive
            // descendants — either reopens the redirection this scan exists to
            // prevent. Unverifiable reads disqualify (fail closed).
            let tagName;
            const tagGet = intrinsicTagNameGet();
            try {
                const raw = typeof tagGet === 'function' ? tagGet.call(el) : el.tagName;
                tagName = typeof raw === 'string' ? raw.toLowerCase() : '';
            }
            catch {
                safe = false;
                return false;
            }
            if (tagName === '') {
                // Non-string malicious tagName — unverifiable — disqualify.
                safe = false;
                return false;
            }
            // Custom elements can host CLOSED shadow roots whose contents no
            // inspection can verify — disqualify unconditionally.
            if (tagName.includes('-')) {
                safe = false;
                return false;
            }
            if (intrinsicMatches(el, INTERACTIVE_DESCENDANT_SELECTOR) !== false) {
                // true = interactive descendant proven; null = unverifiable —
                // both disqualify.
                safe = false;
                return false;
            }
            return undefined;
        });
        // An incomplete scan cannot prove the subtree is free of independent
        // controls, so budget exhaustion fails closed like a positive match.
        if (budget.nodes <= 0)
            return false;
        return safe;
    }
    /**
     * Slider-semantics controls (v3.3.0 R6). Native ranges follow their rendered
     * orient/writing-mode axis; custom sliders use aria-orientation, and
     * spinbuttons are vertical by platform convention.
     */
    function sliderControlKind(el) {
        try {
            const tag = typeof el.tagName === 'string' ? el.tagName.toLowerCase() : '';
            // tag+type detection rather than instanceof: constructor identity is
            // realm-fragile (and absent in test harnesses), while the attribute
            // reflection is the platform contract the control itself honors.
            if (tag === 'input' && el.type === 'range')
                return 'range';
            const role = el.getAttribute('role');
            return role === 'slider' || role === 'spinbutton' ? role : null;
        }
        catch {
            return null;
        }
    }
    function sliderValueAxisIsHorizontal(el, kind) {
        try {
            if (kind === 'spinbutton')
                return false;
            if (kind === 'range') {
                const style = intrinsicComputedStyle(el);
                if (style === null)
                    return true;
                const writingMode = intrinsicStyleProperty(style, 'writing-mode') ?? '';
                const verticalWriting = /^(vertical|sideways)-/.test(writingMode);
                const orientHonored = window.CSS?.supports?.('-moz-orient: vertical') === true;
                if (orientHonored) {
                    // Mirror nsRangeFrame::IsHorizontal where orient exists.
                    const orient = intrinsicAttr(el, 'orient');
                    if (orient === 'vertical')
                        return false;
                    if (orient === 'horizontal')
                        return true;
                    return verticalWriting === (orient === 'block');
                }
                const appearance = intrinsicStyleProperty(style, 'appearance') ||
                    intrinsicStyleProperty(style, '-webkit-appearance');
                return !verticalWriting && appearance !== 'slider-vertical';
            }
            return intrinsicAttr(el, 'aria-orientation') !== 'vertical';
        }
        catch {
            return true;
        }
    }
    /**
     * Clear any active hold: cancel the pending timer and drop the record.
     * Idempotent — safe to call from every cancellation trigger.
     */
    function cancelLongPressHold(state) {
        const hold = state.longPressHold;
        if (!hold)
            return;
        if (hold.timerId !== null) {
            clearTimeout(hold.timerId);
        }
        state.longPressHold = null;
    }
    /**
     * Timer callback at threshold crossing. Validates every cancellation
     * invariant that can change asynchronously, then dispatches the cancellable
     * `spatialNavigationLongPress` event at the held element. A preventDefaulted
     * event means the page owns the outcome — keyup must not activate.
     */
    function fireLongPress(state, handlerId) {
        const hold = state.longPressHold;
        if (!hold)
            return;
        hold.timerId = null;
        // Decision-point validation covers the asynchronous cancellation shapes:
        // superseded installation, target disconnected, focus stolen without a
        // focusin this listener world observed.
        if (!isCurrentInstall(handlerId)) {
            state.longPressHold = null;
            return;
        }
        if (!hold.target.isConnected || getActiveElement() !== hold.target) {
            state.longPressHold = null;
            return;
        }
        const now = intrinsicNow();
        const duration = now !== null && hold.startTime !== null ? Math.round(now - hold.startTime) : null;
        hold.fired = true;
        let event;
        try {
            event = new CustomEvent('spatialNavigationLongPress', {
                cancelable: true,
                bubbles: true,
                detail: toPageVisibleDetail({ key: hold.key, duration, target: hold.target }),
            });
        }
        catch {
            // Hostile CustomEvent constructor — the gesture surface degrades to
            // ordinary activation rather than throwing inside a timer.
            return;
        }
        try {
            hold.target.dispatchEvent(event);
        }
        catch {
            return;
        }
        if (event.defaultPrevented) {
            hold.suppressActivation = true;
        }
    }
    /**
     * Begin hold tracking for an activation keydown in keyup-migration mode.
     * The keydown is fully consumed (preventDefault disarms native activation,
     * which Chromium arms at keydown for Enter and at keyup for Space) and no
     * activation happens here — activation resolves at keyup.
     */
    function beginLongPressHold(event, state, target, handlerId) {
        event.preventDefault();
        // Supersede any existing hold — two activation keys cannot hold at once;
        // the newer press owns the gesture surface.
        cancelLongPressHold(state);
        const now = intrinsicNow();
        const hold = {
            key: event.key,
            target,
            timerId: null,
            fired: false,
            suppressActivation: false,
            startTime: now,
        };
        state.longPressHold = hold;
        const threshold = state.config.longPressThresholdMs;
        hold.timerId = setTimeout(() => {
            // The timer only fires while this record is still the active hold —
            // cancellation clears the timer, and supersession replaces the record.
            if (state.longPressHold !== hold)
                return;
            fireLongPress(state, handlerId);
        }, threshold);
    }
    /**
     * Keyup resolution of an active hold. Consumes the keyup whenever a hold
     * existed (the gesture lifecycle is ours end-to-end); passes through
     * untouched when none did, so non-migration behavior is bit-identical.
     */
    function handleKeyUp(event, state, handlerId) {
        if (event.isTrusted === false) {
            return;
        }
        const hold = state.longPressHold;
        if (!hold || event.key !== hold.key) {
            return;
        }
        if (!isCurrentInstall(handlerId)) {
            state.longPressHold = null;
            return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        state.longPressHold = null;
        if (hold.timerId !== null) {
            clearTimeout(hold.timerId);
        }
        // A fired-and-confirmed long-press belongs to the page — no activation.
        if (hold.fired && hold.suppressActivation) {
            debugLog(log$6, `long-press activation suppressed: "${hold.key}" was preventDefaulted`);
            return;
        }
        // Focus or connectivity drift since keydown aborts the gesture rather
        // than activating whatever context the input has drifted into.
        if (!hold.target.isConnected || getActiveElement() !== hold.target) {
            debugLog(log$6, `long-press keyup aborted: target drifted`);
            return;
        }
        setHardwareNavModality(state);
        handleActivationKey(event, state, handlerId);
    }
    function handleActivationKey(event, state, handlerId) {
        const activeElement = getActiveElement();
        if (!activeElement)
            return;
        let tagName;
        try {
            tagName = typeof activeElement.tagName === 'string' ? activeElement.tagName.toLowerCase() : '';
        }
        catch {
            return; // unreadable active element — no safe activation decision (R17-02)
        }
        const htmlElement = activeElement;
        const isEditable = isEditableElement(activeElement);
        if (isEditable)
            return;
        const href = safeGetAttr(activeElement, 'href');
        const role = safeGetAttr(activeElement, 'role');
        const ariaHasPopup = safeGetAttr(activeElement, 'aria-haspopup');
        const ariaExpanded = safeGetAttr(activeElement, 'aria-expanded');
        debugLog(log$6, `${event.key === ' ' ? 'SPACE' : 'ENTER'} on ${describeElement(activeElement)}`, {
            tagName,
            role,
            hasHref: !!href,
            ariaHasPopup,
            ariaExpanded,
        });
        // Prefer the nearest menu-toggle element; many nav menus attach handlers
        // to the toggle. Escalation is restricted two ways because the DOM is
        // hostile: the ancestor must itself be a semantic interactive toggle AND
        // its subtree must be free of independent interactive descendants.
        // HTML/ARIA nesting validity cannot be relied on — script-built DOM
        // bypasses parser rules, and role=button containers validly nest
        // anything — so isSafeToggleEscalation verifies empirically that no
        // sibling control exists for a center-derived click point to redirect
        // onto. A plain wrapper carrying aria-haspopup/aria-expanded on a large
        // container likewise fails escalation. Those cases activate the
        // actually-focused element; click events still bubble to the toggle's
        // own handlers, preserving menu behavior.
        const INTERACTIVE_TOGGLE_SELECTOR = 'a, button, summary, input, select, [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="option"], [role="switch"], [role="checkbox"], [role="radio"]';
        let actionElement = activeElement;
        try {
            const menuToggle = activeElement.closest?.('[aria-haspopup], [aria-expanded]');
            if (menuToggle) {
                // R22-01: every link in this escalation proof is verified
                // intrinsically because the DOM lies. (a) closest() can nominate a
                // non-ancestor — the toggle must genuinely contain the focused
                // element. (b) matches() can lie about interactive classification —
                // read intrinsically, unverifiable fails closed (no escalation).
                // (c) the subtree scan is hardened inside isSafeToggleEscalation.
                let ancestryVerified = menuToggle === activeElement;
                if (!ancestryVerified) {
                    const contains = intrinsicNodeContains();
                    try {
                        ancestryVerified =
                            typeof contains === 'function'
                                ? contains.call(menuToggle, activeElement) === true
                                : menuToggle.contains(activeElement);
                    }
                    catch {
                        ancestryVerified = false;
                    }
                }
                const toggleIsInteractive = intrinsicMatches(menuToggle, INTERACTIVE_TOGGLE_SELECTOR);
                if (ancestryVerified &&
                    toggleIsInteractive === true &&
                    (menuToggle === activeElement || isSafeToggleEscalation(menuToggle, activeElement))) {
                    actionElement = menuToggle;
                }
            }
        }
        catch {
            // ignore
        }
        let actionTag;
        try {
            // Guarded per R18-03: the escalated action element is as attacker-
            // controlled as the active element — an unreadable tag degrades to
            // the empty tag (non-native activation path), never escapes.
            actionTag = typeof actionElement.tagName === 'string' ? actionElement.tagName.toLowerCase() : '';
        }
        catch {
            actionTag = '';
        }
        const actionRole = safeGetAttr(actionElement, 'role');
        const isMenuToggle = isMenuToggleElement(actionElement);
        // Native click is needed for elements that gate behavior on Trusted events:
        // anchors without href, role=button divs/spans, custom interactive elements,
        // or media (lightboxes/players). See NATIVE_CLICK_TAGS.
        const wantsNativeClick = (actionTag === 'a' && safeGetAttr(actionElement, 'href') === null) ||
            NATIVE_CLICK_TAGS.has(actionTag) ||
            actionRole === 'button';
        // `browser` (Firefox) and `chrome` (Chromium) may both be undeclared in
        // standalone/test environments — use globalThis lookup so a missing global
        // doesn't throw ReferenceError.
        const g = globalThis;
        const runtimeApi = g.browser?.runtime ?? g.chrome?.runtime;
        const canRequestNativeClick = !!runtimeApi && typeof runtimeApi.sendMessage === 'function';
        if (isMenuToggle) {
            // Call-site containment (R22-05): a close-path failure must not kill
            // the whole activation — the untrusted JS-click fallback is the
            // ordinary outcome for elements without an open menu.
            let didClose;
            try {
                didClose = tryCloseOpenMenuToggle({
                    actionElement,
                    state,
                    event,
                    handlerId,
                });
            }
            catch {
                didClose = false;
            }
            if (didClose)
                return;
        }
        const useNativeClick = canRequestNativeClick && wantsNativeClick;
        debugLog(log$6, `click strategy: ${useNativeClick ? 'NATIVE' : 'JS .click()'}`, {
            actionTag,
            actionRole,
            isMenuToggle,
            runtimeMode: state.runtime?.mode,
        });
        // Pick a coordinate that hits the visible target. Routed through the safe
        // helper (R17-02): an own throwing getBoundingClientRect here escaped the
        // keydown listener entirely — even the untrusted JS-click fallback was
        // lost. The zero-rect degradation flows into the untestable-click path.
        const actionRect = safeGetBoundingClientRect(actionElement);
        const actionCenter = clampToViewport(actionRect.left + actionRect.width / 2, actionRect.top + actionRect.height / 2);
        // Routed through the intrinsic hit-test (R21-01): an own fake
        // elementFromPoint on document could substitute a benign in-target hit for
        // the real occluding/frame one at the very entry of the proof.
        let initialHitRaw;
        const docHitTest = intrinsicDocumentHitTest();
        try {
            initialHitRaw =
                typeof docHitTest === 'function'
                    ? docHitTest.call(document, actionCenter.x, actionCenter.y)
                    : document.elementFromPoint(actionCenter.x, actionCenter.y);
        }
        catch {
            initialHitRaw = null;
        }
        const initialHit = initialHitRaw || actionElement;
        // If the center hit-test is an occluder rather than the focused target or
        // one of its descendants, do not click the occluder. The activation target
        // remains the element the user actually focused; trusted native injection
        // additionally requires a verified in-target hit below.
        // Frame-like hits are excluded even when contained: the native event at
        // those coordinates would be delivered into the embedded context, a
        // different principal the vetted focused element never authorized.
        const clickTarget = isHitWithinTarget(initialHit, actionElement) && !isFrameLikeElement(initialHit)
            ? initialHit
            : actionElement;
        const picked = pickClickPoint(clickTarget);
        const x = picked.x;
        const y = picked.y;
        debugLog(log$6, 'hit-test', {
            action: describeElement(actionElement),
            clickTarget: describeElement(clickTarget),
            actionCenter: { x: actionCenter.x, y: actionCenter.y, hit: describeElement(initialHit) },
            picked: { x, y, label: picked.label, hit: describeElement(picked.hit) },
        });
        const commonOptions = {
            bubbles: true,
            cancelable: true,
            view: window,
            clientX: x,
            clientY: y,
            buttons: 1,
            detail: 1,
        };
        // The frame-like guard is defense in depth: pickClickPoint already refuses
        // frame-like hits, but if the activation target itself embeds a browsing
        // context there is no same-principal recipient anywhere in its rect.
        const canUseTrustedNativeClick = useNativeClick &&
            picked.withinTarget &&
            Number.isFinite(picked.x) &&
            Number.isFinite(picked.y) &&
            !isFrameLikeElement(actionElement) &&
            !isFrameLikeElement(clickTarget) &&
            !isFrameLikeElement(picked.hit);
        if (useNativeClick && !canUseTrustedNativeClick) {
            log$6.warn('native click suppressed: target point is occluded or untestable; using untrusted JS click');
        }
        let primeRevalidated = true;
        // R22-02/R25-01: devicePixelRatio is a page-controllable accessor in
        // shared-realm deployments. The trusted-click proof is performed in CSS
        // pixels but delivery multiplies by this scale — any attacker-influenced
        // value makes the physically delivered MotionEvent diverge from the
        // proved point, re-opening cross-principal delivery. Read the INTRINSIC
        // platform value before the prime sequence (nothing page-visible may run
        // after the last proof), and fail closed to untrusted JS activation when
        // no genuine value is available — never substitute an arbitrary scale.
        const cachedDpr = canUseTrustedNativeClick ? intrinsicDevicePixelRatio() : null;
        if (canUseTrustedNativeClick && cachedDpr === null) {
            log$6.warn('native click suppressed: devicePixelRatio unverifiable; using untrusted JS click');
        }
        // trustedClickReady folds DPR availability into the trusted gate — a
        // derived const so TS's aliased-condition narrowing of runtimeApi and
        // cachedDpr survives into the delivery block.
        const trustedClickReady = canUseTrustedNativeClick && cachedDpr !== null;
        if (trustedClickReady) {
            dispatchHoverPrime(clickTarget, commonOptions);
            if (typeof htmlElement.focus === 'function')
                htmlElement.focus();
            // CRITICAL revalidation: dispatchHoverPrime and focus() above
            // synchronously execute page-visible handlers (pointerover/focus),
            // and the hover events carry the exact pending click coordinates.
            // A hostile handler therefore knows precisely where the trusted
            // MotionEvent will land and can synchronously rearrange layout so
            // those coordinates now hit an attacker-chosen element — a
            // deterministic target substitution, not merely an IPC-in-flight
            // race. Re-hit-test the SAME point after the last page-visible
            // side effect and refuse to spend the trusted click unless the hit
            // is EXACTLY the pre-prime hit element. Strict identity — not
            // within-target containment — because a prime handler could insert
            // or move an interactive child of clickTarget over the point, and
            // containment would accept the planted substitute. Nothing after
            // this check may touch page-visible DOM state before sendMessage.
            //
            // Residual: the MotionEvent is injected asynchronously after IPC,
            // so microtask/timer-deferred rearrangement can still substitute
            // the target — that race is inherent to coordinate-based injection
            // across a process boundary and is documented in SECURITY.md. This
            // revalidation closes the entire SYNCHRONOUS window.
            // Identity is compared at BOTH levels of the hit resolution: the
            // document-tree hit (retargeted) and the deepest composed hit. Either
            // level can be swapped independently by a prime handler — swapping
            // shadow children keeps the outer host identical, and swapping light
            // content keeps nothing meaningful — so both must be stable, and the
            // composed chain must still be verifiably frame-free.
            const reverified = resolveComposedHit(x, y);
            // Containment re-proof (R21-01): identity stability alone never
            // re-proves the hit is actually INSIDE the vetted target — the
            // intrinsic containment check closes the substitution window.
            primeRevalidated =
                reverified.deepest !== null &&
                    reverified.deepest === picked.hit &&
                    reverified.outer === picked.outerHit &&
                    reverified.fullyResolved &&
                    !reverified.frameLikeInChain &&
                    isHitWithinTarget(reverified.outer, clickTarget);
            if (!primeRevalidated) {
                log$6.warn('native click suppressed: target moved during hover/focus prime; using untrusted JS click');
            }
        }
        if (trustedClickReady && primeRevalidated) {
            debugLog(log$6, 'requesting native MotionEvent injection');
            // Convert CSS px → physical px for Android MotionEvent. Uses the
            // pre-prime cached value (R22-02) — no page-visible reads after
            // revalidation.
            const dpr = cachedDpr;
            const finalX = x * dpr;
            const finalY = y * dpr;
            debugLog(log$6, 'native injection request', {
                css: { x, y, point: picked.label },
                dpr,
                final: { x: finalX, y: finalY },
            });
            try {
                // R25-01: validate the final physical coordinates against the
                // intrinsic viewport size in physical pixels — a proved point
                // that lands outside the genuine viewport cannot be the proved
                // target. Unverifiable viewport fails closed.
                const viewport = intrinsicViewportSize();
                const physWidth = viewport === null ? null : viewport.width * dpr;
                const physHeight = viewport === null ? null : viewport.height * dpr;
                if (!Number.isFinite(finalX) ||
                    !Number.isFinite(finalY) ||
                    finalX < 0 ||
                    finalY < 0 ||
                    finalX > 100000 ||
                    finalY > 100000 ||
                    physWidth === null ||
                    physHeight === null ||
                    finalX > physWidth ||
                    finalY > physHeight) {
                    throw new Error('native click coordinate outside safe bounds');
                }
                const message = {
                    type: 'simulateClick',
                    x: finalX,
                    y: finalY,
                };
                const sendMessage = runtimeApi.sendMessage;
                if (typeof sendMessage !== 'function') {
                    throw new Error('runtime.sendMessage unavailable');
                }
                const pendingNativeClick = {
                    x,
                    y,
                    requestedAt: intrinsicNow(),
                };
                state.pendingNativeClick = pendingNativeClick;
                const clearPendingNativeClick = () => {
                    if (state.pendingNativeClick === pendingNativeClick) {
                        state.pendingNativeClick = null;
                    }
                };
                if (g.browser?.runtime === runtimeApi) {
                    // Firefox: Promise API
                    const result = sendMessage(message);
                    if (result && typeof result.then === 'function') {
                        result
                            .then((response) => {
                            debugLog(log$6, 'background relay success (promise)', response);
                        })
                            .catch((error) => {
                            clearPendingNativeClick();
                            log$6.error('background relay failed (promise)', error);
                        });
                    }
                }
                else {
                    // Chrome: callback API
                    sendMessage(message, (response) => {
                        const error = runtimeApi.lastError;
                        if (error) {
                            clearPendingNativeClick();
                            log$6.error('background relay failed (lastError)', error);
                        }
                        else {
                            debugLog(log$6, 'background relay success (callback)', response);
                        }
                    });
                }
            }
            catch (e) {
                state.pendingNativeClick = null;
                log$6.warn('native injection unavailable, falling back to JS .click()', e);
                try {
                    if (typeof clickTarget.click === 'function') {
                        clickTarget.click();
                    }
                    else {
                        htmlElement.click();
                    }
                }
                catch {
                    htmlElement.click();
                }
                event.preventDefault();
                event.stopPropagation();
                return;
            }
            applyClickFeedback(state, htmlElement);
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        // JS click simulation (no extension bridge or doesn't need trusted event).
        dispatchFullPointerSequence(clickTarget, htmlElement, commonOptions);
        try {
            if (typeof clickTarget.click === 'function') {
                clickTarget.click();
            }
            else {
                htmlElement.click();
            }
        }
        catch {
            htmlElement.click();
        }
        applyClickFeedback(state, htmlElement);
        event.preventDefault();
        event.stopPropagation();
    }
    function dispatchHoverPrime(target, opts) {
        if (typeof PointerEvent === 'function') {
            const pointerHover = {
                ...opts,
                pointerId: 1,
                pointerType: 'touch',
                isPrimary: true,
                button: 0,
                pressure: 0,
            };
            target.dispatchEvent(new PointerEvent('pointerover', pointerHover));
            target.dispatchEvent(new PointerEvent('pointerenter', pointerHover));
        }
        target.dispatchEvent(new MouseEvent('mouseover', opts));
        target.dispatchEvent(new MouseEvent('mouseenter', opts));
    }
    function dispatchFullPointerSequence(target, activeElement, opts) {
        if (typeof PointerEvent === 'function') {
            const pointerBase = {
                ...opts,
                pointerId: 1,
                pointerType: 'touch',
                isPrimary: true,
                button: 0,
                pressure: 0.5,
            };
            target.dispatchEvent(new PointerEvent('pointerover', pointerBase));
            target.dispatchEvent(new PointerEvent('pointerenter', pointerBase));
            target.dispatchEvent(new PointerEvent('pointerdown', pointerBase));
        }
        target.dispatchEvent(new MouseEvent('mouseover', opts));
        target.dispatchEvent(new MouseEvent('mouseenter', opts));
        target.dispatchEvent(new MouseEvent('mousedown', opts));
        if (typeof activeElement.focus === 'function')
            activeElement.focus();
        target.dispatchEvent(new MouseEvent('mouseup', opts));
        if (typeof PointerEvent === 'function') {
            const pointerUp = {
                ...opts,
                pointerId: 1,
                pointerType: 'touch',
                isPrimary: true,
                button: 0,
                pressure: 0,
            };
            target.dispatchEvent(new PointerEvent('pointerup', pointerUp));
        }
    }
    function applyClickFeedback(state, activeElement) {
        if (!state.overlay)
            return;
        state.overlay.classList.remove('click-animate');
        void state.overlay.offsetWidth; // force reflow so the animation restarts
        state.overlay.classList.add('click-animate');
        const pressedClassWasPresent = activeElement.classList.contains('spatnav-pressed');
        markInternalAttributeMutation(activeElement, 'class');
        activeElement.classList.add('spatnav-pressed');
        setTimeout(() => {
            if (state.overlay)
                state.overlay.classList.remove('click-animate');
            if (!pressedClassWasPresent) {
                markInternalAttributeMutation(activeElement, 'class');
                activeElement.classList.remove('spatnav-pressed');
            }
        }, CLICK_ANIMATION_MS);
    }
    // =============================================================================
    // Scroll listener
    // =============================================================================
    /**
     * Attach a scroll listener (capture phase) that updates the overlay when the
     * focused element's viewport position changes. Uses rAF debouncing to
     * coalesce multiple scroll events into one position update per frame.
     *
     * Exported for testing — pin the per-rAF-tick update contract so a
     * future refactor can't reintroduce the "scrollThreshold filter
     * blocks smooth-scroll tracking" regression.
     */
    function attachScrollListener(state) {
        const config = state.config;
        if (config.observeScroll === false) {
            debugLog(log$6, 'scroll listener disabled by config');
            return;
        }
        if (state.scrollListenerAttached) {
            debugLog(log$6, 'scroll listener already attached');
            return;
        }
        const scrollPositions = new WeakMap();
        let scrollTimer = null;
        window.addEventListener('scroll', (event) => {
            // This listener is singleton-per-state (`state.scrollListenerAttached`
            // is never reset on same-world re-init), so it deliberately reads the
            // live state id: same-world re-stamping keeps the singleton active,
            // while a cross-world stale closure retains its old id and stays inert.
            if (!isCurrentInstall(state.handlerId))
                return;
            if (state.config.observeScroll === false)
                return;
            if (scrollTimer)
                return;
            scrollTimer = requestAnimationFrame(() => {
                if (!isCurrentInstall(state.handlerId) || state.config.observeScroll === false) {
                    scrollTimer = null;
                    return;
                }
                const rawTarget = event && event.target ? event.target : window;
                if (!rawTarget) {
                    scrollTimer = null;
                    return;
                }
                const target = rawTarget === document ? window : rawTarget;
                // `config.scrollThreshold` is retained for back-compat
                // with consumers that set it, but the post-rAF
                // listener architecture no longer needs a px filter —
                // the rAF debounce above already caps the update rate
                // at one per frame, and gating per-frame deltas (which
                // for smooth-scroll are ~1–15 px) caused the
                // "ring stuck while page scrolls" artifact (see fire
                // logic below). The knob is effectively a no-op now.
                let currentScrollY;
                let currentScrollX;
                if (target === window) {
                    currentScrollY = window.scrollY;
                    currentScrollX = window.scrollX;
                }
                else if (target.scrollTop !== undefined) {
                    currentScrollY = target.scrollTop;
                    currentScrollX = target.scrollLeft;
                }
                else {
                    scrollTimer = null;
                    return;
                }
                const hadCachedPosition = scrollPositions.has(target);
                const cached = scrollPositions.get(target) || {
                    scrollY: currentScrollY,
                    scrollX: currentScrollX,
                };
                const deltaY = Math.abs(currentScrollY - cached.scrollY);
                const deltaX = Math.abs(currentScrollX - cached.scrollX);
                scrollPositions.set(target, {
                    scrollY: currentScrollY,
                    scrollX: currentScrollX,
                });
                // Fire on ANY frame-over-frame scroll movement (>= 1 px).
                //
                // The earlier `config.scrollThreshold || 8` filter was
                // intended to avoid micro-jitter, but in practice it
                // filtered out the meaningful per-tick deltas of a
                // `behavior:'smooth'` scrollBy — those typically move
                // 4–15 px per frame over ~300 ms. The listener fired
                // exactly once (at the boundary itself) and the focus
                // ring sat at its pre-scroll viewport coords until the
                // smooth scroll finished, producing the user-reported
                // "ring slides off and returns to settle" artifact. The
                // rAF debounce above already caps the update rate at
                // one per frame, so removing the px filter doesn't
                // increase the worst-case overhead — it just keeps the
                // ring honest during smooth-scroll animations.
                //
                // The first scroll event observed for a target is treated as
                // movement even though there is no prior baseline: using the
                // already-scrolled position as its own baseline used to swallow
                // exactly the first (and sometimes only, for instant scrolling)
                // update. Subsequent 0-px stub events still skip because their
                // deltas compare against the cached position.
                if (!hadCachedPosition || deltaY > 0 || deltaX > 0) {
                    const active = getActiveElement();
                    if (active && state.currentIndex !== -1) {
                        const currentEntry = state.focusables[state.currentIndex];
                        // Focus events normally keep currentIndex synchronized,
                        // but a removal/recycle race can leave the index
                        // pointing at a different entry. Never write the active
                        // element's geometry into that mismatched entry.
                        if (currentEntry && currentEntry.element === active) {
                            updateEntryGeometry(currentEntry, state);
                            const rect = currentEntry.rect;
                            if (!rect) {
                                scrollTimer = null;
                                return;
                            }
                            // [diag] Scroll tick → overlay update path.
                            // log.debug: fires on every requestAnimationFrame
                            // scroll batch, so log.info would flood debug
                            // bundles. Production strips this entirely.
                            debugLog(log$6, `scroll listener: update dY=${deltaY} dX=${deltaX} rectT=${rect.top.toFixed(1)} VPh=${window.innerHeight} suppressed=${state.overlaySuppressed} active=${safeTagWithId(active)}`);
                            scheduleOverlayUpdate(active, state);
                        }
                    }
                    else {
                        debugLog(log$6, `scroll listener: NO active focusable hasActive=${!!active} currentIndex=${state.currentIndex}`);
                    }
                }
                scrollTimer = null;
            });
        }, {
            capture: true, // Catch overflow:auto sub-scrollers in capture phase
            passive: true, // Don't block scrolling
        });
        state.scrollListenerAttached = true;
    }
    // =============================================================================
    // Public attachment
    // =============================================================================
    /**
     * Attach global event listeners.
     *
     * Generates a fresh `handlerId` and stamps it on the DOM so that older handlers
     * (from prior content-script injections) self-disable on the next keypress.
     *
     * Why state-only guard, not window-level: window properties live in isolated
     * worlds, so a window flag from a previous injection wouldn't be visible here
     * — we'd attach a duplicate handler. The DOM attribute is shared; the
     * stale-handler guard inside `handleKeyDown` deduplicates at event time.
     */
    function attachHandlers(state) {
        if (state.handlersAttached) {
            debugLog(log$6, 'state already has handlers, skipping');
            return;
        }
        // Bump the handler counter on the DOM (shared across isolated worlds) —
        // AFTER the early return: a skipped attach creates no installation and
        // must not consume uniqueness values. The attribute is page-writable, so
        // the parse must be validated: garbage text makes parseInt return NaN,
        // and a NaN handler id is falsy — which would neuter the stale-world
        // guard in isCurrentInstall for every world injected after the tampering.
        // Out-of-range values are treated as zero. The write itself is guarded:
        // a throwing setAttribute degrades counter uniqueness to the random
        // component rather than aborting installation entirely.
        const counterAttr = safeGetAttr(document.documentElement, HANDLER_COUNTER_ATTR);
        const parsedCounter = parseInt(counterAttr || '0', 10);
        const existingCounter = Number.isFinite(parsedCounter) && parsedCounter >= 0 && parsedCounter < 1000000 ? parsedCounter : 0;
        const newCounter = existingCounter + 1;
        try {
            document.documentElement.setAttribute(HANDLER_COUNTER_ATTR, String(newCounter));
        }
        catch {
            // hostile documentElement — uniqueness falls back to the random component
        }
        // Compose a unique handler ID from time + counter + random — same-millisecond
        // inits still get distinct IDs.
        const handlerId = (Date.now() % 100000) * 1000 + newCounter * 100 + Math.floor(Math.random() * 100);
        document.documentElement.setAttribute(HANDLER_ID_ATTR, String(handlerId));
        state.handlerId = handlerId;
        // Synchronously bootstrap self-verified installation memory. The write
        // above and this read-back execute in one uninterrupted task, so this is
        // the single guaranteed checkpoint where the stamp is known to be this
        // world's own — later observations can be preempted by page rewriting.
        isCurrentInstall(handlerId);
        window.__SPATIAL_NAV_HANDLER_ID__ = handlerId;
        window.__SPATIAL_NAV_KEYDOWN_COUNT__ = 0;
        // Capture handlerId in closure — `state.handlerId` gets overwritten by newer handlers.
        const capturedHandlerId = handlerId;
        // Browser-generated focus events remain trusted even when page JS initiated
        // them with element.focus(). A page could otherwise cycle focus over the same
        // permanently-ineligible elements and force a full DOM scan every throttle
        // interval. Try recovery once per element; a later dirty/mutation flag allows
        // one fresh attempt because eligibility may genuinely have changed.
        const unknownFocusRecovery = new WeakSet();
        // Unsuccessful-recovery streak latch. The per-element WeakSet alone cannot
        // stop a page that focuses an ENDLESS SUPPLY of fresh ineligible elements
        // (e.g. tabindex="-1" divs — programmatically focusable, never scan-
        // eligible): each new element bypasses the WeakSet, and the 150 ms
        // throttle then caps the cost at ~6.6 FULL scans per second forever,
        // saturating the main thread on low-power TV/AAOS hardware. After
        // MAX_FOCUS_RECOVERY_MISSES consecutive recovery scans that fail to find
        // their triggering element, focus-driven rescanning latches off until the
        // DOM genuinely changes (state.dirty, set by the mutation observer). The
        // latch is self-limiting rather than permanent because legitimate
        // focus-recovery scenarios (virtual scroll, lazy insertion) are always
        // accompanied by DOM mutations, which reset the budget.
        const MAX_FOCUS_RECOVERY_MISSES = 8;
        let focusRecoveryMisses = 0;
        window.addEventListener('keydown', function (e) {
            if (!isCurrentInstall(capturedHandlerId)) {
                return;
            }
            handleKeyDown(e, state);
        }, true);
        // Long-press keyup resolution (v3.3.0 R2). Attached unconditionally like
        // keydown; the handler itself no-ops unless a hold is active, so
        // non-migration installations see bit-identical behavior.
        window.addEventListener('keyup', function (e) {
            if (!isCurrentInstall(capturedHandlerId)) {
                return;
            }
            handleKeyUp(e, state, capturedHandlerId);
        }, true);
        // Long-press cancellation triggers that arrive as their own events:
        // focus moving anywhere (the 'focus' listener below covers focusin
        // semantics in capture phase), blur of the held element, and page
        // visibility loss. Each is cheap and idempotent — cancelLongPressHold
        // no-ops when no hold exists.
        window.addEventListener('blur', function (e) {
            if (!isCurrentInstall(capturedHandlerId))
                return;
            if (state.longPressHold && e.target === state.longPressHold.target) {
                cancelLongPressHold(state);
            }
        }, true);
        document.addEventListener('visibilitychange', function () {
            if (!isCurrentInstall(capturedHandlerId))
                return;
            if (document.hidden) {
                cancelLongPressHold(state);
            }
        });
        window.addEventListener('focus', function (e) {
            // Synthetic focus events are page-controlled and must not be able
            // to force repeated full DOM rescans through the extension.
            if (e.isTrusted === false)
                return;
            if (!isCurrentInstall(capturedHandlerId))
                return;
            const target = e.target;
            if (target === window || target === document)
                return;
            // Long-press cancellation: focus moving to anything other than the
            // held element aborts the gesture (v3.3.0 R2 trigger).
            if (state.longPressHold && target !== state.longPressHold.target) {
                cancelLongPressHold(state);
            }
            // Focus movement alone does not change selector eligibility, and
            // mutation observations already cover DOM changes. Only rescan when
            // focus lands on an element outside the cached list, and throttle
            // that recovery path: pages can programmatically focus elements in
            // a loop, and those browser-generated focus events are trusted even
            // though they are ultimately page-initiated.
            // R28-02: recovery scans triggered by page-initiated trusted
            // focus events are throttled on the intrinsic clock — null
            // stays throttled (no recovery scan).
            const now = intrinsicNow();
            // Focus events are retargeted to the shadow host at this document
            // boundary. Resolve the deepest open-shadow active element so focus
            // inside shadow DOM synchronizes with the same candidate identity
            // used by movement and refresh scans.
            const targetElement = getActiveElement() ?? target;
            let targetIndex = state.focusableElements.indexOf(targetElement);
            const recoveryAllowed = (state.dirty || !unknownFocusRecovery.has(targetElement)) &&
                (state.dirty || focusRecoveryMisses < MAX_FOCUS_RECOVERY_MISSES);
            if (targetIndex === -1 &&
                recoveryAllowed &&
                now !== null &&
                now - (state.lastRefreshTime || 0) > REFRESH_THROTTLE_MS) {
                const wasDirty = state.dirty;
                refreshFocusables(state);
                state.lastRefreshTime = now;
                state.dirty = false;
                targetIndex = state.focusableElements.indexOf(targetElement);
                if (targetIndex === -1) {
                    unknownFocusRecovery.add(targetElement);
                    // Genuine DOM changes reset the streak: the mutation-driven
                    // scan was warranted regardless of outcome. Only scans
                    // triggered purely by focus movement count toward the latch.
                    focusRecoveryMisses = wasDirty ? 0 : focusRecoveryMisses + 1;
                }
                else {
                    focusRecoveryMisses = 0;
                }
            }
            // Tapping or programmatically moving focus must not leave the
            // spatial index pointed at the previous element; chevron previews
            // and the next directional press are relative to the actual focus.
            if (targetIndex !== -1)
                state.currentIndex = targetIndex;
            scheduleOverlayUpdate(targetElement, state);
        }, true);
        attachScrollListener(state);
        state.handlersAttached = true;
    }

    /**
     * Deprecation helpers for legacy `flutter*` window APIs.
     *
     * The library renamed its public globals in v3.0.0 (`flutterFocusState` →
     * `spatialNavState`, `flutterShowOverlay` → `showSpatialNavOverlay`). Removing
     * the old names immediately would break flutter-geckoview hosts that took the
     * v2 API as a hard dependency. We keep the legacy names alive for one major
     * version, but route the first read through a getter that warns once.
     *
     * Schedule:
     *   - v3.x — legacy aliases work, log a warning on first access
     *   - v4.0 — legacy aliases removed
     */
    const log$5 = createLogger('Deprecation');
    const warnedKeys = new Set();
    function warnOnce(name, replacement) {
        if (warnedKeys.has(name))
            return;
        warnedKeys.add(name);
        log$5.warn(`\`window.${name}\` is deprecated and will be removed in v4. ` +
            `Use \`window.${replacement}\` instead.`);
    }
    /**
     * Define a one-shot warning getter for a legacy window property.
     * Falls back to plain assignment if `defineProperty` is rejected (some
     * embedded browsers do not allow it on `window`).
     */
    function defineLegacyAlias(name, replacement, value) {
        let currentValue = value;
        try {
            Object.defineProperty(window, name, {
                configurable: true,
                enumerable: true,
                get: () => {
                    warnOnce(name, replacement);
                    return currentValue;
                },
                set: (v) => {
                    warnOnce(name, replacement);
                    currentValue = v;
                },
            });
        }
        catch {
            window[name] = value;
        }
    }
    /**
     * Install legacy state/overlay aliases that warn on first access.
     *
     * Properties:
     *   - `window.flutterFocusState`        → `window.spatialNavState`
     *   - `window.flutterShowOverlay(el)`   → `window.showSpatialNavOverlay(el)`
     */
    function installLegacyDeprecations(state, overlayHandler) {
        defineLegacyAlias('flutterFocusState', 'spatialNavState', state);
        const legacyShow = (element) => {
            warnOnce('flutterShowOverlay', 'showSpatialNavOverlay');
            overlayHandler(element);
        };
        window.flutterShowOverlay = legacyShow;
    }
    /**
     * Install legacy debug-API aliases that warn on first access.
     *
     * Properties:
     *   - `window.flutterFocusDebug`         → `window.spatialNavDebug`
     *   - `window.flutterFocusInstrumentation` → `window.spatialNavInstrumentation`
     *   - `window.flutterSpatNavPerf`        → `window.spatialNavPerf`
     */
    function installDebugDeprecations(state, api) {
        defineLegacyAlias('flutterFocusDebug', 'spatialNavDebug', api);
        defineLegacyAlias('flutterFocusInstrumentation', 'spatialNavInstrumentation', state.instrumentation);
        const legacyPerf = () => {
            warnOnce('flutterSpatNavPerf', 'spatialNavPerf');
            return state.perf || {};
        };
        window.flutterSpatNavPerf = legacyPerf;
    }

    /**
     * Debug utilities for Spatial Navigation.
     *
     * Exposes `window.spatialNavDebug` (programmatic move, preview toggle,
     * instrumentation snapshot). The legacy `flutterFocusDebug`,
     * `flutterFocusInstrumentation`, and `flutterSpatNavPerf` names are kept as
     * deprecated aliases via {@link installDebugDeprecations} in
     * {@link ./deprecation}; they will be removed in v4.
     */
    /**
     * Install the debug API on `window.spatialNavDebug` and wire the legacy
     * `flutterFocusDebug` / `flutterFocusInstrumentation` / `flutterSpatNavPerf`
     * aliases through the deprecation module.
     */
    function initDebugApi(state) {
        const api = {
            move: (directionName) => {
                const direction = directionByName[directionName];
                if (!direction)
                    return false;
                refreshFocusables(state);
                const moved = moveInDirection(direction, null, state);
                try {
                    document.title =
                        'focusDebugMove:' +
                            JSON.stringify({
                                direction: directionName,
                                moved: !!moved,
                                active: describeElement(getActiveElement()),
                                timestamp: Date.now(),
                            });
                }
                catch {
                    // Title serialization can fail on detached docs.
                }
                return moved;
            },
            setPreviewEnabled: (enabled) => {
                state.previewEnabled = enabled !== false;
                if (!state.previewEnabled) {
                    hidePreviewElements(state);
                    state.nextTargets = { up: null, down: null, left: null, right: null };
                }
                else {
                    const active = getActiveElement();
                    if (active) {
                        const dirMap = directionByName;
                        updatePreviewVisuals(active, null, findDirectionalCandidate, dirMap, describeElement, state);
                    }
                }
                try {
                    document.title =
                        'focusPreviewToggle:' +
                            JSON.stringify({ enabled: state.previewEnabled, timestamp: Date.now() });
                }
                catch {
                    // ignore
                }
                return state.previewEnabled;
            },
            previewTargets: (label) => {
                const summary = {};
                directionKeys.forEach((direction) => {
                    const entry = state.nextTargets && state.nextTargets[direction];
                    summary[direction] =
                        entry && entry.data && entry.data.element
                            ? describeElement(entry.data.element)
                            : '[blocked]';
                });
                try {
                    document.title =
                        'focusPreview:' +
                            JSON.stringify({ label: label || '', targets: summary, timestamp: Date.now() });
                }
                catch {
                    // ignore
                }
                return summary;
            },
            snapshot: (label) => {
                const inst = state.instrumentation;
                try {
                    document.title =
                        'focusInstrumentation:' +
                            JSON.stringify({
                                label: label || '',
                                lastOverlay: inst.lastOverlay || '',
                                lastActive: inst.lastActive || '',
                                mismatchCount: inst.mismatchCount || 0,
                                overlayIndex: typeof inst.overlayIndex === 'number' ? inst.overlayIndex : -1,
                                activeIndex: typeof inst.activeIndex === 'number' ? inst.activeIndex : -1,
                                focusableCount: state.focusableCount || 0,
                                lastDirection: inst.lastDirection || '',
                                timestamp: Date.now(),
                            });
                }
                catch {
                    // ignore
                }
                return inst;
            },
        };
        window.spatialNavDebug = api;
        window.spatialNavInstrumentation = state.instrumentation;
        window.spatialNavPerf = () => state.perf || {};
        // Legacy aliases — fire warning on first access.
        installDebugDeprecations(state, api);
    }

    /**
     * Core messaging types for Spatial Navigation
     *
     * Platform-agnostic message definitions used by all adapters.
     */
    /**
     * Message types sent from the extension to the native layer.
     *
     * Backed by a frozen runtime array so the background relay can allowlist
     * incoming content-script messages by `type` before forwarding them to the
     * native host (a malformed/unknown type is dropped, not relayed).
     */
    const OUTBOUND_MESSAGE_TYPES = Object.freeze([
        'spatialNavInit',
        'focusExit',
        'inputModalityChange',
        'simulateClick',
    ]);
    /**
     * Message types received from the native layer.
     *
     * Backed by a frozen runtime array so inbound messages can be validated at the
     * port boundary rather than trusting every object with a string `type`.
     */
    const INBOUND_MESSAGE_TYPES = Object.freeze([
        'configUpdate',
        'navigate',
        'engage',
        'refresh',
    ]);
    /**
     * Name of the `runtime.connect` pipe each content script opens to the
     * background relay for native-initiated inbound commands. The background
     * only accepts pipes under this exact name; versioning the name keeps a
     * future protocol evolution from cross-talking with an older background.
     */
    const INBOUND_PIPE_NAME = 'spatial-nav-inbound-v1';

    /**
     * Abstract Messaging Adapter Interface
     *
     * Defines the contract for native messaging implementations.
     * Allows spatial navigation to work with different webview hosts:
     * - GeckoView (WebExtension API)
     * - react-native-webview (postMessage bridge)
     * - WKWebView (webkit.messageHandlers)
     * - Android WebView (JavascriptInterface)
     */
    const log$4 = createLogger('Messaging');
    /**
     * Base class with common functionality for messaging adapters.
     */
    class BaseMessagingAdapter {
        constructor() {
            this._state = 'disconnected';
            this.messageCallbacks = new Set();
            this.eventHandlers = {};
        }
        get state() {
            return this._state;
        }
        onMessage(callback) {
            this.messageCallbacks.add(callback);
            return () => {
                this.messageCallbacks.delete(callback);
            };
        }
        on(events) {
            this.eventHandlers = { ...this.eventHandlers, ...events };
        }
        /**
         * Dispatch a message to all registered callbacks.
         */
        dispatchMessage(message) {
            for (const callback of this.messageCallbacks) {
                try {
                    callback(message);
                }
                catch (error) {
                    log$4.error('callback error', error);
                }
            }
            try {
                this.eventHandlers.onMessage?.(message);
            }
            catch (error) {
                log$4.error('event handler error', error);
            }
        }
        /**
         * Update connection state and emit events.
         */
        setState(newState) {
            const oldState = this._state;
            this._state = newState;
            if (oldState !== newState) {
                if (newState === 'connected') {
                    this.eventHandlers.onConnect?.();
                }
                else if (newState === 'disconnected' && oldState === 'connected') {
                    this.eventHandlers.onDisconnect?.();
                }
            }
        }
        /**
         * Emit an error event.
         */
        emitError(error) {
            this._state = 'error';
            this.eventHandlers.onError?.(error);
        }
    }

    /**
     * Native-messaging app identifiers — the COMPLETE, hard-coded allowlist of
     * GeckoView host applications this extension will exchange native messages
     * with.
     *
     * SECURITY: this set is frozen and compile-time only. It MUST NOT be derived
     * from any page-visible surface. A page-writable `window.spatialNavConfig
     * .nativeAppId` previously let hostile web content reroute all outbound native
     * traffic to an attacker-registered host (fixed in commit d23e1ab); keeping the
     * allowlist in one frozen constant preserves that invariant while still letting
     * the extension run under more than one host. To add support for a new host,
     * append its registered native-messaging app id here and rebuild — nothing at
     * runtime can extend this set.
     *
     * Order matters: it is the probe order used by the background relay and the
     * content-script fallback. The first host that answers is locked in for the
     * remainder of the session (only one host is registered on any given device,
     * so the others reject without delivering the message).
     */
    const NATIVE_APP_IDS = Object.freeze(['flutter_geckoview', 'react-native-geckoview']);

    /**
     * Native-host sender: selects which GeckoView host to talk to from the
     * hard-coded {@link NATIVE_APP_IDS} allowlist, with probe-and-lock.
     *
     * Used by both the background relay and the content-script `sendNativeMessage`
     * fallback so the host-selection policy lives in exactly one place.
     *
     * SECURITY: candidate app ids come only from the compile-time allowlist — never
     * from page-controlled input (see messaging/native-app-ids.ts). The probe sends
     * the real message; because only one host is registered on a given device, the
     * others reject WITHOUT delivering, so probing cannot leak a message to an
     * unintended host.
     */
    /**
     * Create a stateful native sender. The returned function probes the allowlist
     * in order on first use and locks onto the first host whose promise resolves;
     * subsequent calls reuse the locked host.
     *
     * Failure semantics mirror the raw primitive:
     *  - A SYNCHRONOUS throw from the first/locked attempt propagates synchronously
     *    (a broken API is fatal — we do not probe past it).
     *  - An ASYNCHRONOUS rejection means "this host isn't registered" and advances
     *    to the next candidate.
     *
     * @param appIds - candidate ids in probe order (defaults to the full allowlist;
     *                 overridable only for tests).
     */
    function createNativeSender(appIds = NATIVE_APP_IDS) {
        let resolvedAppId = null;
        let probe = null;
        const sendToNative = function (sendNative, message) {
            // Host already locked — reuse it directly.
            if (resolvedAppId !== null) {
                return sendNative(resolvedAppId, message);
            }
            // A probe is already in flight: wait for the lock, then send our OWN
            // message to the chosen host. Do not start a second probe.
            if (probe !== null) {
                return probe.then((result) => result.ok ? sendNative(result.appId, message) : Promise.reject(result.error));
            }
            const [firstAppId, ...remainingAppIds] = appIds;
            if (!firstAppId) {
                return Promise.reject(new Error('createNativeSender: empty native app id allowlist'));
            }
            // We are the first caller: probe the allowlist with our message. The
            // first attempt runs synchronously so a synchronous throw propagates.
            let chain = sendNative(firstAppId, message).then((response) => {
                resolvedAppId = firstAppId;
                return response;
            });
            // Remaining candidates are tried only on async rejection.
            for (const appId of remainingAppIds) {
                chain = chain.catch(() => sendNative(appId, message).then((response) => {
                    resolvedAppId = appId;
                    return response;
                }));
            }
            // Publish the lock for any sends that arrive while this probe runs.
            // `chain` already set `resolvedAppId` before it resolves, so concurrent
            // callers read the locked id; on total failure they get the same error
            // and we reset so the next send re-probes. The onRejected handler also
            // consumes `chain`'s rejection, so the first caller's returned `chain` is
            // the only place the error surfaces (handled by that caller).
            probe = chain.then(() => ({ ok: true, appId: resolvedAppId }), (error) => {
                probe = null;
                return { ok: false, error };
            });
            // The first caller gets the probe's own response (and a synchronous
            // throw above already propagated before `probe` was assigned).
            return chain;
        };
        sendToNative.getLockedAppId = () => resolvedAppId;
        return sendToNative;
    }

    /**
     * Runtime schema validation for native-messaging payloads.
     *
     * The compile-time protocol types in `types.ts` are erased before messages
     * cross the WebExtension structured-clone boundary. This module is the
     * runtime counterpart for the security-sensitive outbound path: it accepts
     * only known protocol types, requires security-relevant fields, drops unknown
     * keys, and bounds attacker-influenced strings/objects before anything is
     * forwarded to a native application.
     */
    const MAX_URL_LENGTH = 2048;
    const MAX_VERSION_LENGTH = 128;
    const MAX_DEBUG_DEPTH = 3;
    const MAX_DEBUG_KEYS = 32;
    const MAX_DEBUG_ARRAY_ITEMS = 32;
    const MAX_DEBUG_STRING_LENGTH = 256;
    const MAX_COORDINATE = 100000;
    const MAX_TIMESTAMP = 4102444800000; // 2100-01-01, catches swapped/overflowed units.
    const DIRECTIONS = new Set(['up', 'down', 'left', 'right']);
    const MODALITIES = new Set(['touch', 'hardware-nav']);
    function hasControlCharacters(value) {
        for (let i = 0; i < value.length; i++) {
            const code = value.charCodeAt(i);
            if (code <= 0x1f || (code >= 0x7f && code <= 0x9f))
                return true;
        }
        return false;
    }
    function isRecord(value) {
        return typeof value === 'object' && value !== null && !Array.isArray(value);
    }
    function isCleanString(value, maxLength) {
        return typeof value === 'string' && value.length <= maxLength && !hasControlCharacters(value);
    }
    function isValidTimestamp(value) {
        return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_TIMESTAMP;
    }
    function copyTimestamp(input, output) {
        if (!('timestamp' in input) || input.timestamp === undefined)
            return true;
        if (!isValidTimestamp(input.timestamp))
            return false;
        output.timestamp = input.timestamp;
        return true;
    }
    /**
     * Copy a bounded JSON-like value. Functions, symbols, bigint, class instances,
     * cycles, and deep/oversized structures are rejected rather than reflected
     * into a native IPC payload. The return sentinel distinguishes an absent or
     * unsupported value from a valid explicit `undefined` is unnecessary because
     * undefined itself is unsupported at the structured schema boundary.
     */
    const UNSUPPORTED = Symbol('unsupported-debug-value');
    function boundedDebugValue(value, depth, seen) {
        if (value === null || typeof value === 'boolean')
            return value;
        if (typeof value === 'number')
            return Number.isFinite(value) ? value : UNSUPPORTED;
        if (typeof value === 'string') {
            return isCleanString(value, MAX_DEBUG_STRING_LENGTH) ? value : UNSUPPORTED;
        }
        if (depth >= MAX_DEBUG_DEPTH || seen.has(value))
            return UNSUPPORTED;
        if (Array.isArray(value)) {
            if (value.length > MAX_DEBUG_ARRAY_ITEMS)
                return UNSUPPORTED;
            seen.add(value);
            const out = [];
            for (const item of value) {
                const copied = boundedDebugValue(item, depth + 1, seen);
                if (copied === UNSUPPORTED) {
                    seen.delete(value);
                    return UNSUPPORTED;
                }
                out.push(copied);
            }
            seen.delete(value);
            return out;
        }
        if (!isRecord(value))
            return UNSUPPORTED;
        const keys = Object.keys(value);
        if (keys.length > MAX_DEBUG_KEYS)
            return UNSUPPORTED;
        seen.add(value);
        const out = Object.create(null);
        for (const key of keys) {
            if (!isCleanString(key, MAX_DEBUG_STRING_LENGTH)) {
                seen.delete(value);
                return UNSUPPORTED;
            }
            const copied = boundedDebugValue(value[key], depth + 1, seen);
            if (copied === UNSUPPORTED) {
                seen.delete(value);
                return UNSUPPORTED;
            }
            out[key] = copied;
        }
        seen.delete(value);
        return out;
    }
    function copyDebug(input, output) {
        if (!('debug' in input) || input.debug === undefined)
            return true;
        if (!isRecord(input.debug))
            return false;
        const copied = boundedDebugValue(input.debug, 0, new Set());
        if (copied === UNSUPPORTED || !isRecord(copied))
            return false;
        output.debug = copied;
        return true;
    }
    function validCoordinate(value) {
        return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_COORDINATE;
    }
    function baseMessage(input, type) {
        if (!OUTBOUND_MESSAGE_TYPES.includes(type))
            return null;
        const output = { type };
        if (!copyTimestamp(input, output))
            return null;
        if ('tabId' in input && input.tabId !== undefined) {
            if (typeof input.tabId !== 'number' ||
                !Number.isInteger(input.tabId) ||
                input.tabId < 0 ||
                input.tabId > Number.MAX_SAFE_INTEGER) {
                return null;
            }
            output.tabId = input.tabId;
        }
        return output;
    }
    /**
     * Validate and normalize an outbound native message.
     *
     * Unknown keys are deliberately omitted from the returned object. Callers must
     * forward the returned message rather than the original attacker-influenced
     * object.
     */
    function sanitizeOutboundMessage(value) {
        if (!isRecord(value) || typeof value.type !== 'string') {
            return { ok: false, reason: 'message must be an object with a string type' };
        }
        const type = value.type;
        const output = baseMessage(value, type);
        if (!output)
            return { ok: false, reason: 'unknown message type' };
        switch (type) {
            case 'spatialNavInit': {
                if (!isCleanString(value.version, MAX_VERSION_LENGTH)) {
                    return { ok: false, reason: 'spatialNavInit.version must be a bounded string' };
                }
                if (!isCleanString(value.url, MAX_URL_LENGTH)) {
                    return { ok: false, reason: 'spatialNavInit.url must be a bounded control-free string' };
                }
                if (!isValidTimestamp(value.timestamp)) {
                    return { ok: false, reason: 'spatialNavInit.timestamp must be a finite epoch millis value' };
                }
                output.version = value.version;
                output.url = value.url;
                output.timestamp = value.timestamp;
                break;
            }
            case 'focusExit': {
                if (typeof value.direction !== 'string' || !DIRECTIONS.has(value.direction)) {
                    return { ok: false, reason: 'focusExit.direction must be up/down/left/right' };
                }
                output.direction = value.direction;
                if ('inTrap' in value && value.inTrap !== undefined) {
                    if (typeof value.inTrap !== 'boolean') {
                        return { ok: false, reason: 'focusExit.inTrap must be boolean' };
                    }
                    output.inTrap = value.inTrap;
                }
                break;
            }
            case 'inputModalityChange': {
                if (typeof value.modality !== 'string' || !MODALITIES.has(value.modality)) {
                    return { ok: false, reason: 'inputModalityChange.modality is invalid' };
                }
                output.modality = value.modality;
                break;
            }
            case 'simulateClick': {
                if (!validCoordinate(value.x) || !validCoordinate(value.y)) {
                    return { ok: false, reason: 'simulateClick coordinates must be finite viewport pixels' };
                }
                output.x = value.x;
                output.y = value.y;
                if (!copyDebug(value, output)) {
                    return { ok: false, reason: 'simulateClick.debug is not a bounded plain object' };
                }
                break;
            }
            default:
                return { ok: false, reason: 'unknown message type' };
        }
        return { ok: true, message: output };
    }
    /**
     * Stricter inbound type/field validation for native-originated messages.
     * Native hosts are trusted, but validating the boundary prevents a confused or
     * compromised host from smuggling extension outbound commands back into the
     * content-script command dispatcher.
     */
    function isValidInboundMessage(value) {
        if (!isRecord(value) || typeof value.type !== 'string')
            return false;
        if (!INBOUND_MESSAGE_TYPES.includes(value.type))
            return false;
        switch (value.type) {
            case 'configUpdate':
                return isRecord(value.config);
            case 'navigate':
                return typeof value.direction === 'string' && DIRECTIONS.has(value.direction);
            case 'engage':
            case 'refresh':
                return true;
            default:
                return false;
        }
    }

    /**
     * GeckoView Messaging Adapter
     *
     * Uses `runtime.sendNativeMessage()` for reliable probe-and-lock outbound
     * delivery. Once the allowlisted host is known, the adapter opens a direct
     * `runtime.connectNative()` port so native-initiated commands can flow back
     * into the content script. If no native direct channel is usable, outbound
     * messages fall back to the extension background relay via `runtime.sendMessage`.
     *
     * Transport routing (corrected after review): in GeckoView a content script's
     * direct `runtime.sendNativeMessage` is delivered to the SESSION-level message
     * delegate (`session.webExtensionController.setMessageDelegate`), NOT the
     * extension-level delegate (`extension.setMessageDelegate`) that the README
     * integration registers. The extension-level delegate receives the BACKGROUND
     * script's native sends. Outbound therefore defaults to the background relay
     * (`runtime.sendMessage`), which reaches the documented delegate; the direct
     * session transport is an explicit opt-in for hosts that genuinely register a
     * session delegate. Without a session delegate direct sends can stay pending
     * indefinitely — no rejection ever arrives — so the default never uses them.
     * Rejection of the first-choice transport falls through to the other for that
     * message rather than retrying the same broken transport forever.
     *
     * Inbound (native-initiated) commands arrive on the `runtime.connect` pipe to
     * the background relay: the probe-locked `connectNative` control port lives in
     * the background because the relay path never runs probe-and-lock in the
     * content script. The direct session-level port below remains for hosts that
     * register a session delegate and opt into the direct transport.
     *
     * Reconnect strategy:
     *   - Each disconnect/transport failure schedules a retry with exponential backoff
     *   - Backoff is capped at MAX_RECONNECT_DELAY_MS (30s) to prevent
     *     unbounded growth on a flapping native side
     *   - Outbound queue is bounded at MAX_QUEUE_SIZE so a long disconnect
     *     can't blow up memory
     *   - Queue flushing processes at most the messages present when the flush
     *     began, so synchronous requeueing cannot livelock the content script
     *
     * @see https://firefox-source-docs.mozilla.org/mobile/android/geckoview/consumer/web-extensions.html
     */
    const log$3 = createLogger('Messaging');
    /**
     * Safe accessor for the WebExtension `browser` global. In standalone/test
     * environments the global may be entirely absent — `typeof` guards against
     * `ReferenceError` that would otherwise be thrown by direct access.
     */
    function getBrowser() {
        if (typeof browser !== 'undefined')
            return browser;
        return undefined;
    }
    /** Cap reconnect backoff so a flapping native peer doesn't push delay to infinity. */
    const MAX_RECONNECT_DELAY_MS = 30000;
    /** Initial reconnect backoff (doubled on each failure, capped at MAX_RECONNECT_DELAY_MS). */
    const INITIAL_RECONNECT_DELAY_MS = 1000;
    /** Maximum reconnect attempts before giving up entirely. */
    const MAX_RECONNECT_ATTEMPTS = 6;
    /**
     * How long a freshly opened inbound pipe must survive before it counts as
     * connectivity proof. `runtime.connect` returns a port object synchronously
     * even when the background behind it is dying — the failure only arrives as an
     * async disconnect — so the open alone proves nothing. Without a dwell, a
     * crash-looping background would reset the backoff every cycle: unbounded 1s
     * retries with an init resend attached to each (adversarial-review round 3.5).
     */
    const STABILITY_DWELL_MS = 5000;
    /** Outbound queue size — drops oldest message past this. */
    const MAX_QUEUE_SIZE = 100;
    /**
     * GeckoView WebExtension messaging adapter.
     *
     * Outbound delivery is one-shot first because `sendNativeMessage` provides a
     * reliable success/failure signal for probe-and-lock. The persistent native
     * port is established only after that lock exists, avoiding blind delivery to
     * the wrong allowlist candidate.
     */
    class GeckoViewMessagingAdapter extends BaseMessagingAdapter {
        isDirectTransportPreferred() {
            if (this.preferDirectNativeTransport)
                return true;
            try {
                return this.dynamicDirectTransportPreference?.() === true;
            }
            catch {
                // A probe failure must never break message delivery —
                // fall back to the relay default (fail-safe for delivery,
                // and input sent unattributed is refused at strict hosts
                // rather than misrouted).
                return false;
            }
        }
        constructor(options = {}) {
            super();
            this.id = 'geckoview';
            this.name = 'GeckoView WebExtension';
            this.port = null;
            this.inboundPipe = null;
            this.messageQueue = [];
            this.reconnectAttempts = 0;
            this.reconnectTimer = null;
            this.pipeStabilityTimer = null;
            this.portStabilityTimer = null;
            this.manuallyDisconnected = false;
            /** Distinguishes the first pipe open (no prime needed) from a reopen. */
            this.pipeHasConnected = false;
            /** Probe-and-lock sender over the hard-coded native-app-id allowlist. */
            this.sendToNative = createNativeSender();
            this.preferDirectNativeTransport = options.preferDirectNativeTransport === true;
            this.onInboundPipeReconnected = options.onInboundPipeReconnected;
            this.dynamicDirectTransportPreference = options.dynamicDirectTransportPreference;
        }
        isAvailable() {
            const b = getBrowser();
            return (b?.runtime !== undefined &&
                (typeof b.runtime.sendNativeMessage === 'function' || typeof b.runtime.sendMessage === 'function'));
        }
        async connect() {
            if (!this.isAvailable()) {
                const error = new Error('GeckoView WebExtension API not available');
                this.emitError(error);
                throw error;
            }
            this.manuallyDisconnected = false;
            this.setState('connecting');
            try {
                // If an earlier one-shot send already locked the native host, open
                // the bidirectional port now. Otherwise the first successful send
                // establishes the lock and opens the port from its `.then` handler.
                this.establishNativePort();
                // Inbound control-plane pipe to the background relay. This is the
                // channel native-initiated commands actually arrive on in the
                // default (relay-first) configuration: the background owns the
                // probe-locked connectNative control port and rebroadcasts
                // validated commands here. The direct session port above remains
                // for hosts that genuinely register a session-level delegate.
                const pipeOpened = this.openInboundPipe();
                this.setState('connected');
                // Do not reset the retry counter merely because the local connect()
                // call completed. When no native host is registered the first queued
                // send fails asynchronously; resetting here would make the backoff
                // cap ineffective and retry forever. Proof comes from exactly two
                // sources: a successful native/relay response (the send paths), or
                // a port/pipe SURVIVING the stability dwell — never the open alone,
                // because both runtime.connect and runtime.connectNative return
                // their port synchronously regardless of peer health. Each arm
                // lives inside the genuinely-new-open path of its own establish
                // method, so repeated connect() cycles cannot extend probation.
                this.flushQueue();
                debugLog(log$3, this.port
                    ? 'connected to native host port'
                    : pipeOpened
                        ? 'inbound pipe open; using one-shot native messaging outbound'
                        : 'using one-shot native messaging');
            }
            catch (error) {
                this.emitError(error);
                throw error;
            }
        }
        disconnect() {
            this.manuallyDisconnected = true;
            if (this.reconnectTimer) {
                clearTimeout(this.reconnectTimer);
                this.reconnectTimer = null;
            }
            if (this.pipeStabilityTimer) {
                clearTimeout(this.pipeStabilityTimer);
                this.pipeStabilityTimer = null;
            }
            if (this.portStabilityTimer) {
                clearTimeout(this.portStabilityTimer);
                this.portStabilityTimer = null;
            }
            const port = this.port;
            this.port = null;
            const pipe = this.inboundPipe;
            this.inboundPipe = null;
            try {
                port?.disconnect?.();
            }
            catch {
                // A broken port must not prevent local teardown.
            }
            try {
                pipe?.disconnect?.();
            }
            catch {
                // Same for the inbound relay pipe.
            }
            this.messageQueue = [];
            this.reconnectAttempts = 0;
            this.setState('disconnected');
            debugLog(log$3, 'disconnected');
        }
        send(message) {
            const stamped = {
                ...message,
                timestamp: message.timestamp ?? Date.now(),
            };
            const validation = sanitizeOutboundMessage(stamped);
            if (!validation.ok) {
                // Invalid messages are programmer/protocol errors. Never queue them:
                // retrying cannot make an invalid payload valid, and queueing it
                // would let it crowd out valid messages.
                log$3.warn(`dropping invalid outbound message: ${validation.reason}`);
                return false;
            }
            const fullMessage = validation.message;
            // Resolve transport availability BEFORE the persistent-port fast path:
            // the port is opened under the direct-transport preference, and a later
            // runtime opt-out (configUpdate preferDirectNativeTransport:false) must
            // reroute outbound sends back to the relay. The port itself stays open
            // — native-initiated inbound traffic may still arrive on it — but
            // outbound honors the live preference rather than the preference that
            // happened to hold when the port was established.
            const b = getBrowser();
            const runtime = b?.runtime;
            const directAvailable = typeof runtime?.sendNativeMessage === 'function';
            const relayAvailable = typeof runtime?.sendMessage === 'function';
            // Prefer the persistent native port once it exists. It is opened only
            // after probe-and-lock has selected the registered allowlisted host.
            // When the preference has since reverted to relay and the relay exists,
            // fall through to the transport chain instead; when the relay does not
            // exist the port remains the only working transport regardless of
            // preference.
            if (this.port && (this.isDirectTransportPreferred() || !relayAvailable)) {
                try {
                    this.port.postMessage(fullMessage);
                    return true;
                }
                catch (error) {
                    warnThrottled(log$3, 'native-port-send-failed', 10000, 'native port send failed, falling back', error);
                    this.port = null;
                }
            }
            // Transport order. The background relay reaches the EXTENSION-level
            // message delegate — the one the documented integration registers —
            // so it is the default. The direct session transport reaches the
            // SESSION-level delegate; without one, sends can stay pending forever
            // with no rejection, so it is used only on explicit opt-in or when it
            // is the only transport that exists at all.
            const chain = [];
            if (this.isDirectTransportPreferred() && directAvailable) {
                chain.push({ name: 'direct-native', attempt: () => this.attemptDirectNative(fullMessage) });
            }
            if (relayAvailable) {
                chain.push({ name: 'background-relay', attempt: () => this.attemptRelay(fullMessage) });
            }
            if (chain.length === 0 && directAvailable) {
                chain.push({ name: 'direct-native', attempt: () => this.attemptDirectNative(fullMessage) });
            }
            const first = chain[0];
            if (first) {
                // First-choice rejection falls through to the other transport for
                // this message — retrying the same broken transport forever was
                // the delivery black hole. Only when every transport fails does
                // the message queue for reconnect.
                let attempt = first.attempt();
                for (const fallback of chain.slice(1)) {
                    attempt = attempt.catch((err) => {
                        warnThrottled(log$3, 'transport-fallback', 10000, `${first.name} failed, trying ${fallback.name}`, err);
                        return fallback.attempt();
                    });
                }
                attempt.catch((err) => {
                    warnThrottled(log$3, 'all-transports-failed', 10000, 'every outbound transport failed, requeueing', err);
                    this.queueMessage(fullMessage);
                    this.scheduleReconnect();
                });
                return true;
            }
            // Not connected — queue.
            this.queueMessage(fullMessage);
            return false;
        }
        /**
         * Semantic-rejection observer for native responses. A resolved send proves
         * DELIVERY either way — but the host may have deliberately refused to act
         * (e.g. `unrouted_input` when no unique view accepts actuation input).
         * That distinction must be visible: silently treating it as plain success
         * hides dropped input exactly where operators look for it. The response
         * payloads are typed constant strings by host contract, never user data,
         * so logging the value does not leak content. Never throws: semantic
         * rejection is NOT a transport failure and must not trigger failover —
         * rejected input must never be replayed into a different transport.
         */
        reportTypedRejection(response) {
            // The try/catch makes "never throws" structural rather than incidental:
            // production responses cross the structured-clone boundary (which strips
            // accessors), but a same-realm/proxied response with a throwing getter
            // must not escape either — a throw here would failover into replaying
            // input the host already refused, the exact hazard this observer exists
            // to prevent.
            try {
                const raw = response?.error;
                if (typeof raw !== 'string' || raw.length === 0)
                    return;
                // Truncate rather than drop over-long payloads (the least
                // trustworthy input deserves observability most), and scrub control
                // characters so a hostile or buggy host cannot forge log lines —
                // same precedent as the background relay's sanitizeErrorText.
                let clean = '';
                const bounded = raw.slice(0, 64);
                for (let i = 0; i < bounded.length; i++) {
                    const code = bounded.charCodeAt(i);
                    clean += code <= 0x1f || (code >= 0x7f && code <= 0x9f) ? ' ' : bounded[i];
                }
                log$3.warn(`native host refused delivered input: ${clean}${raw.length > 64 ? '…' : ''}`);
            }
            catch {
                // Observability must never become a reliability surface.
            }
        }
        /**
         * Direct one-shot native send. This path performs host probe-and-lock;
         * after it succeeds we can safely open connectNative() to the locked id
         * for native-initiated inbound commands. Rejects on any failure so the
         * caller can fall through to the relay transport.
         */
        async attemptDirectNative(fullMessage) {
            const runtime = getBrowser()?.runtime;
            if (typeof runtime?.sendNativeMessage !== 'function') {
                throw new Error('sendNativeMessage unavailable');
            }
            const sendNative = (appId, msg) => runtime.sendNativeMessage(appId, msg);
            const response = await this.sendToNative(sendNative, fullMessage);
            this.reconnectAttempts = 0;
            this.reportTypedRejection(response);
            this.establishNativePort();
        }
        /**
         * Relay through background.ts — reaches the extension-level delegate that
         * the documented integration registers. Inbound native pushes require
         * connectNative and are unavailable on this transport. Rejects when the
         * relay reports or itself encounters failure so the caller can fall
         * through to the direct transport.
         */
        async attemptRelay(fullMessage) {
            const runtime = getBrowser()?.runtime;
            if (typeof runtime?.sendMessage !== 'function') {
                throw new Error('sendMessage unavailable');
            }
            const response = runtime.sendMessage(fullMessage);
            if (!response || typeof response.then !== 'function') {
                // Fire-and-forget environments give no delivery signal — treat as
                // sent rather than falsely failing over into a duplicate, but do
                // NOT reset the retry counter: nothing here proves connectivity.
                return;
            }
            const relayResponse = (await response);
            if (relayResponse?.success === true) {
                this.reconnectAttempts = 0;
                // The background relay forwards the native resolution verbatim in
                // nativeUser — a typed rejection rides it even though delivery
                // succeeded. Surface it; never throw (no replay into failover).
                this.reportTypedRejection(relayResponse.nativeUser);
                return;
            }
            throw new Error(typeof relayResponse?.error === 'string'
                ? relayResponse.error
                : 'background relay reported failure');
        }
        /**
         * Open the direct native port after the probe-and-lock sender has selected
         * a host. Returns false when ports are unsupported or connection fails;
         * one-shot outbound messaging remains usable in that case.
         */
        establishNativePort() {
            if (this.port)
                return true;
            const runtime = getBrowser()?.runtime;
            const appId = this.sendToNative.getLockedAppId();
            if (!runtime?.connectNative || !appId)
                return false;
            try {
                const port = runtime.connectNative(appId);
                if (!port ||
                    typeof port.postMessage !== 'function' ||
                    !port.onMessage?.addListener ||
                    !port.onDisconnect?.addListener) {
                    throw new Error('connectNative returned an invalid port');
                }
                port.onMessage.addListener((message) => {
                    if (!isValidInboundMessage(message)) {
                        log$3.warn('dropping malformed or unknown inbound message');
                        return;
                    }
                    this.handleMessage(message);
                });
                port.onDisconnect.addListener(() => {
                    this.handleDisconnect();
                });
                this.port = port;
                // Same probationary proof as the pipe: the open alone is synchronous
                // bookkeeping, not peer health. Only a port that survives the dwell
                // flattens the backoff.
                this.armStabilityReset('nativePort');
                debugLog(log$3, 'connected native port', appId);
                return true;
            }
            catch (error) {
                debugLog(log$3, 'connectNative unavailable for locked host', error);
                return false;
            }
        }
        /**
         * Probationary connectivity proof: reset the reconnect backoff only if the
         * port/pipe that just opened is still this adapter's live one when the
         * dwell elapses. A flap (open → rapid drop) cancels the reset by identity,
         * so a crash-looping peer converges to MAX_RECONNECT_ATTEMPTS instead of
         * retrying at minimum delay forever. BOTH connect-returning objects need
         * this — `runtime.connect` AND `runtime.connectNative` return a port
         * synchronously regardless of peer health, so neither open proves anything
         * by itself (adversarial-review rounds 3.5).
         */
        armStabilityReset(kind) {
            const isPipe = kind === 'pipe';
            if (isPipe && this.pipeStabilityTimer) {
                clearTimeout(this.pipeStabilityTimer);
                this.pipeStabilityTimer = null;
            }
            if (!isPipe && this.portStabilityTimer) {
                clearTimeout(this.portStabilityTimer);
                this.portStabilityTimer = null;
            }
            const subject = isPipe ? this.inboundPipe : this.port;
            if (!subject)
                return;
            const timer = setTimeout(() => {
                if (isPipe) {
                    this.pipeStabilityTimer = null;
                }
                else {
                    this.portStabilityTimer = null;
                }
                const live = isPipe ? this.inboundPipe : this.port;
                if (live === subject)
                    this.reconnectAttempts = 0;
            }, STABILITY_DWELL_MS);
            if (isPipe) {
                this.pipeStabilityTimer = timer;
            }
            else {
                this.portStabilityTimer = timer;
            }
        }
        /**
         * Open the inbound relay pipe to the extension background. The background
         * owns the probe-locked `connectNative` control port (the only delegate
         * proven to answer) and rebroadcasts validated native-initiated commands
         * onto these per-frame pipes; this is the channel `navigate`/`engage`/
         * `configUpdate`/`refresh` actually arrive on in the default relay-first
         * configuration. Returns false where `runtime.connect` is unavailable —
         * outbound messaging is unaffected either way.
         */
        openInboundPipe() {
            if (this.inboundPipe)
                return true;
            const runtime = getBrowser()?.runtime;
            if (typeof runtime?.connect !== 'function')
                return false;
            try {
                const pipe = runtime.connect({ name: INBOUND_PIPE_NAME });
                if (!pipe || typeof pipe.postMessage !== 'function' || !pipe.onMessage?.addListener) {
                    throw new Error('runtime.connect returned an invalid port');
                }
                pipe.onMessage.addListener((message) => {
                    if (!isValidInboundMessage(message)) {
                        log$3.warn('dropping malformed or unknown inbound message');
                        return;
                    }
                    this.handleMessage(message);
                });
                pipe.onDisconnect.addListener(() => {
                    // Identity compare: a stale fire from a retired pipe must not
                    // null a live replacement.
                    const wasPipe = this.inboundPipe === pipe;
                    if (wasPipe)
                        this.inboundPipe = null;
                    if (wasPipe && !this.manuallyDisconnected) {
                        // The background restarted (non-persistent) or the pipe
                        // broke. Ride the same bounded backoff as the outbound
                        // reconnect path rather than leaving inbound dead until
                        // the next outbound failure happens to trigger it.
                        debugLog(log$3, 'inbound pipe disconnected');
                        this.scheduleReconnect();
                    }
                });
                this.inboundPipe = pipe;
                // Probationary connectivity proof: a STABLE pipe must not accumulate
                // backoff against the next genuine drop (PR #82 review), but the
                // open alone proves nothing (see STABILITY_DWELL_MS) — the
                // reset lands only if this pipe survives the dwell. Arming here,
                // only on a genuinely new open, keeps repeated connect() cycles
                // from extending the probation indefinitely.
                this.armStabilityReset('pipe');
                // A reopen means the background behind the pipe was restarted —
                // its probe-lock is empty and the control plane is dead until
                // outbound traffic re-primes it. The first open needs no prime:
                // page init sends spatialNavInit on its own. Firing for every
                // reopen (not only proven restarts) is safe because init is
                // idempotent host-side by construction.
                if (this.pipeHasConnected) {
                    try {
                        this.onInboundPipeReconnected?.();
                    }
                    catch {
                        // A subscriber exception must not break the transport open.
                    }
                }
                this.pipeHasConnected = true;
                debugLog(log$3, 'inbound relay pipe open');
                return true;
            }
            catch (error) {
                debugLog(log$3, 'inbound relay pipe unavailable', error);
                return false;
            }
        }
        handleMessage(message) {
            debugLog(log$3, 'message received', message?.type);
            this.dispatchMessage(message);
        }
        handleDisconnect() {
            if (this.manuallyDisconnected) {
                debugLog(log$3, 'native port disconnected after manual teardown');
                return;
            }
            debugLog(log$3, 'native port disconnected');
            this.port = null;
            this.setState('disconnected');
            this.scheduleReconnect();
        }
        scheduleReconnect() {
            if (this.reconnectTimer)
                return;
            if (this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
                warnThrottled(log$3, 'max-reconnect-attempts', 30000, `max reconnect attempts (${MAX_RECONNECT_ATTEMPTS}) reached — giving up`);
                return;
            }
            this.reconnectAttempts++;
            // Exponential backoff capped at MAX_RECONNECT_DELAY_MS.
            const exponentialDelay = INITIAL_RECONNECT_DELAY_MS * Math.pow(2, this.reconnectAttempts - 1);
            const cappedDelay = Math.min(exponentialDelay, MAX_RECONNECT_DELAY_MS);
            debugLog(log$3, `reconnect attempt ${this.reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS} in ${cappedDelay}ms`);
            this.reconnectTimer = setTimeout(() => {
                this.reconnectTimer = null;
                this.connect().catch((error) => {
                    warnThrottled(log$3, 'reconnect-failed', 10000, 'reconnect failed', error);
                });
            }, cappedDelay);
        }
        queueMessage(message) {
            this.messageQueue.push(message);
            if (this.messageQueue.length > MAX_QUEUE_SIZE) {
                const dropped = this.messageQueue.shift();
                debugLog(log$3, 'queue full, dropped oldest message', dropped?.type);
            }
        }
        flushQueue() {
            // Snapshot the initial length. `send()` may synchronously requeue a
            // failed message; without this bound the while-loop can chase its own
            // tail forever and freeze the content-script event loop.
            const initialLength = this.messageQueue.length;
            for (let i = 0; i < initialLength; i++) {
                const message = this.messageQueue.shift();
                if (!message)
                    break;
                this.send(message);
            }
        }
    }

    /**
     * No-op Messaging Adapter
     *
     * A silent adapter for environments without native messaging support.
     * All operations succeed silently without side effects.
     *
     * Use cases:
     * - Standalone web pages without native host
     * - Testing/development environments
     * - Graceful degradation when native messaging unavailable
     */
    const log$2 = createLogger('Messaging');
    /**
     * No-op messaging adapter that silently accepts all messages.
     */
    class NoopMessagingAdapter extends BaseMessagingAdapter {
        constructor(verbose = false) {
            super();
            this.id = 'noop';
            this.name = 'No-op (Standalone)';
            this._verbose = verbose;
        }
        isAvailable() {
            // Always available as a fallback
            return true;
        }
        async connect() {
            this.setState('connected');
            if (this._verbose) {
                infoLog(log$2, 'noop adapter connected (no-op mode)');
            }
        }
        disconnect() {
            this.setState('disconnected');
            if (this._verbose) {
                infoLog(log$2, 'noop adapter disconnected');
            }
        }
        send(message) {
            if (this._verbose) {
                debugLog(log$2, 'noop adapter message dropped', message.type);
            }
            return true;
        }
    }

    /**
     * Input modality watcher — pointer/touch detection.
     *
     * Owned by the extension as of v3.1. Listens for real
     * `pointerdown` / `touchstart` events on `document` (capture phase, passive)
     * and reports `inputModalityChange: touch` to the native host whenever the
     * extension's locally-tracked `state.lastReportedModality` is currently
     * `hardware-nav` — i.e. when the user has been using the D-pad or arrow keys
     * and now switches back to touch.
     *
     * Filter: `event.isTrusted === false` returns early so synthetic events
     * dispatched by `dispatchFullPointerSequence` in `navigation/handlers.ts`
     * (the Enter/Space → simulated-click sequence) don't flip modality back to
     * touch every time the user activates an element with the D-pad. The browser
     * engine sets `isTrusted` itself; page JS cannot spoof it from a content
     * script's vantage.
     *
     * Back-compat: in addition to the proper `inputModalityChange` outbound
     * message, the watcher writes the legacy `flutter-modality-control:touch`
     * title-channel postback so wrappers older than the plugin-side handler can
     * still consume the signal. The title is restored on the next tick. Slated
     * for removal one extension release after all consuming apps have a Dart
     * handler for `inputModalityChange`.
     */
    const log$1 = createLogger('Main');
    /**
     * Title-prefix used to postback modality changes via `document.title`.
     *
     * Keep in lockstep with the `_controlTitlePrefix` the host app's focus-style
     * manager reads off this title channel.
     */
    const MODALITY_TITLE_PREFIX = 'flutter-modality-control:';
    /**
     * Default postback implementation: emits via `postToNative` AND writes the
     * back-compat title channel. `main.ts` builds this around its module-scoped
     * messaging adapter.
     */
    function buildDefaultModalityPostback(postToNative, documentRef = typeof document !== 'undefined' ? document : undefined) {
        let titleWriteGeneration = 0;
        return (modality) => {
            postToNative({ type: 'inputModalityChange', modality });
            if (!documentRef)
                return;
            try {
                const prev = documentRef.title;
                const controlTitle = `${MODALITY_TITLE_PREFIX}${modality}`;
                const generation = ++titleWriteGeneration;
                documentRef.title = controlTitle;
                setTimeout(() => {
                    try {
                        // Do not clobber a title written by the page or by a newer
                        // modality postback after this control pulse was queued.
                        if (generation === titleWriteGeneration && documentRef.title === controlTitle) {
                            documentRef.title = prev;
                        }
                    }
                    catch {
                        // ignore title-write failures on detached docs
                    }
                }, 0);
            }
            catch {
                // Title write blocked (e.g., sandboxed iframe).
            }
        };
    }
    const NATIVE_CLICK_MODALITY_WINDOW_MS = 1000;
    const NATIVE_CLICK_ECHO_WINDOW_MS = 150;
    const NATIVE_CLICK_MODALITY_TOLERANCE_CSS_PX = 4;
    function eventClientPoint(event) {
        const mouse = event;
        if (typeof mouse.clientX === 'number' &&
            Number.isFinite(mouse.clientX) &&
            typeof mouse.clientY === 'number' &&
            Number.isFinite(mouse.clientY)) {
            return { x: mouse.clientX, y: mouse.clientY };
        }
        const touchEvent = event;
        const touch = touchEvent.touches?.[0];
        if (touch &&
            typeof touch.clientX === 'number' &&
            Number.isFinite(touch.clientX) &&
            typeof touch.clientY === 'number' &&
            Number.isFinite(touch.clientY)) {
            return { x: touch.clientX, y: touch.clientY };
        }
        return null;
    }
    /**
     * Correlate a trusted pointer/touch event against the pending native
     * activation tap. The match is deliberately narrow (time + coordinate) and
     * cosmetic in impact: page script cannot create trusted input, while a real
     * user touch that wins the same narrow race simply keeps hardware modality
     * until the next trusted pointer event. The first match opens a short echo
     * window covering the tap's pointerdown/touchstart sibling pair; after the
     * echo closes the record is consumed.
     */
    function consumePendingNativeClick(event, state) {
        const pending = state.pendingNativeClick;
        if (!pending)
            return false;
        const now = intrinsicNow();
        if (now === null ||
            pending.requestedAt === null ||
            now < pending.requestedAt ||
            now - pending.requestedAt > NATIVE_CLICK_MODALITY_WINDOW_MS) {
            if (now !== null &&
                pending.requestedAt !== null &&
                now - pending.requestedAt > NATIVE_CLICK_MODALITY_WINDOW_MS) {
                state.pendingNativeClick = null;
            }
            return false;
        }
        const point = eventClientPoint(event);
        if (!point)
            return false;
        if (Math.abs(point.x - pending.x) > NATIVE_CLICK_MODALITY_TOLERANCE_CSS_PX ||
            Math.abs(point.y - pending.y) > NATIVE_CLICK_MODALITY_TOLERANCE_CSS_PX) {
            return false;
        }
        if (pending.matchedAt == null) {
            // First correlated event of the tap sequence — open the short echo
            // window that covers its pointerdown/touchstart sibling.
            pending.matchedAt = now;
            return true;
        }
        if (now - pending.matchedAt <= NATIVE_CLICK_ECHO_WINDOW_MS) {
            return true;
        }
        // The tap sequence is over; a same-coordinate event this much later is a
        // new, genuine touch. Consume the record so it cannot exempt anything else.
        state.pendingNativeClick = null;
        return false;
    }
    const watchedDocuments = new WeakSet();
    /**
     * Install the `pointerdown` / `touchstart` watcher on `document`.
     *
     * Idempotent: subsequent calls against the same document are no-ops. The
     * guard is a module-local WeakSet rather than a page-writable window marker,
     * so library-mode pages cannot pre-set the marker and silently disable trusted
     * modality reporting. A genuine document swap naturally uses a new Document
     * key; isolated-world duplicates remain present but inert through handler-id
     * checks inside the listener.
     *
     * @returns `true` if the watcher was newly attached, `false` if a prior
     *   install was detected (no-op).
     */
    function setupInputModalityWatcher$1(state, postback, options = {}) {
        const win = (options.windowRef ?? (typeof window !== 'undefined' ? window : undefined));
        const doc = options.documentRef ?? (typeof document !== 'undefined' ? document : undefined);
        if (!doc || !win)
            return false;
        if (watchedDocuments.has(doc))
            return false;
        watchedDocuments.add(doc);
        const handlePointer = (e) => {
            // Synthetic events from `dispatchEvent` are stamped `isTrusted:
            // false` by the engine — including the click-activation sequence in
            // `handlers.ts:dispatchFullPointerSequence`. Page JS cannot spoof
            // this from a content-script's vantage. We deliberately do NOT
            // rewrite the synthetic events' `pointerType` because page-side
            // tap handlers inspect it to recognise a touch activation.
            if (e.isTrusted === false)
                return;
            if (!isCurrentInstall(state.handlerId))
                return;
            if (consumePendingNativeClick(e, state)) {
                debugLog(log$1, 'native activation tap correlated; preserving hardware-nav modality');
                return;
            }
            // ALWAYS hide on a trusted pointer — even when modality is already
            // 'touch'. A touch-only session otherwise never ran the hide at all,
            // so a ring painted by any other path stayed up. Only the modality
            // transition + postback below are throttled. The synchronous hide is
            // also the extension-local belt-and-braces for the wrapper-side gate
            // race: host re-creation and asynchronous wrapper attribute writes
            // cannot leave chevrons visible after a real touch.
            hideOverlay(state);
            hidePreviewElements(state);
            if (state.lastReportedModality === 'touch')
                return;
            state.lastReportedModality = 'touch';
            setHostModality('touch');
            postback('touch');
        };
        doc.addEventListener('pointerdown', handlePointer, { passive: true, capture: true });
        doc.addEventListener('touchstart', handlePointer, { passive: true, capture: true });
        debugLog(log$1, 'input modality watcher installed');
        return true;
    }

    /**
     * GeckoView Spatial Navigation — content-script entry point.
     *
     * Orchestrates initialization of all spatial navigation modules. Loaded by the
     * WebExtension manifest as a content script (`run_at: document_end`).
     *
     * Init pipeline (see {@link initSpatialNavigation}):
     *   1. Load and validate user config
     *   2. Build global state
     *   3. Connect background-script port for native messaging
     *   4. Install overlay + accessibility announcer
     *   5. Discover focusables and attach observers
     *   6. Attach keyboard handlers
     *   7. Install WICG polyfill
     *   8. Wire blur/visibility/exit listeners
     *
     * @see https://drafts.csswg.org/css-nav-1/
     * @see https://firefox-source-docs.mozilla.org/mobile/android/geckoview/consumer/web-extensions.html
     */
    const log = createLogger('Main');
    /**
     * Host-bridge CustomEvents are inherently page-dispatchable: GeckoView hosts
     * send them through page JavaScript, so the extension cannot authenticate them
     * with `isTrusted`. Their effects are therefore treated as unprivileged and
     * rate-limited so hostile content cannot use them as a synchronous scoring/CPU
     * amplifier. Legitimate bridge events are transition signals, not high-frequency
     * input, so a 500ms minimum interval does not affect normal operation.
     */
    const HOST_BRIDGE_MIN_INTERVAL_MS = 500;
    // R30-01: null is the never-stamped sentinel — monotonic time starts near
    // zero at navigation, so zero-init would read as stamped-at-time-origin and
    // wrongly throttle the first genuine action inside each interval.
    let lastClearSuppressBridgeAt = null;
    let lastEngageOverlayBridgeAt = null;
    /** Timestamp of the last engage-driven scan that still produced no focusables. */
    let lastEmptyEngageScanAt = null;
    /** Minimum gap between engage-driven scans when the result keeps coming back empty. */
    const EMPTY_ENGAGE_RESCAN_COOLDOWN_MS = 5000;
    const STYLE_ID = 'spatnav-focus-styles';
    const OVERLAY_HOST_ID = 'spatnav-focus-host';
    const VERSION = '3.3.0';
    // Debounce window for the pageshow re-init handler. Below this threshold we
    // treat consecutive events as the same logical navigation.
    const PAGESHOW_DEBOUNCE_MS = 100;
    let messagingAdapter = null;
    /**
     * Connect to native layer via a MessagingAdapter.
     *
     * The adapter owns connection lifecycle, reconnect backoff, and the port
     * abstraction. This function only wires response routing into the spatial
     * navigation state.
     */
    function connectMessaging(state) {
        if (messagingAdapter)
            return messagingAdapter;
        // Pick an adapter based on which WebExtension bridge (if any) is available.
        const adapter = typeof browser !== 'undefined' && browser?.runtime
            ? new GeckoViewMessagingAdapter({
                // The inbound pipe only reopens after the non-persistent
                // background behind it restarted — and a fresh background has
                // no probe-lock, so native-initiated commands (engage/
                // navigate) silently stop arriving until unrelated outbound
                // traffic re-primes it. Re-sending init IS that prime:
                // idempotent host-side (every page load sends one), and its
                // relay success re-establishes the lock and the control port
                // (PR #82 review).
                onInboundPipeReconnected: () => {
                    postToNative({
                        type: 'spatialNavInit',
                        version: state.version,
                        url: location.href,
                        timestamp: Date.now(),
                    });
                },
                // Live transport consult. The composition root owns the
                // config dependency so the messaging bundle stays
                // graph-neutral; the adapter calls this per send, so a
                // host pushing `preferDirectNativeTransport` through the
                // trusted configUpdate patch takes effect without a
                // rebuild or reconnect.
                dynamicDirectTransportPreference: () => isHostPatchFlagEnabled('preferDirectNativeTransport'),
            })
            : new NoopMessagingAdapter();
        messagingAdapter = adapter;
        adapter.onMessage((message) => handleNativeResponse(message, state));
        adapter.connect().catch((e) => {
            debugLog(log, 'native connection failed', e.message);
        });
        return adapter;
    }
    /** Schedule the overlay on the active element when it is scan-eligible. */
    function repaintActiveFocusable(state) {
        const active = getActiveElement();
        if (active &&
            active !== document.body &&
            active !== document.documentElement &&
            active instanceof HTMLElement &&
            Array.isArray(state.focusableElements) &&
            state.focusableElements.indexOf(active) !== -1) {
            scheduleOverlayUpdate(active, state);
            return true;
        }
        return false;
    }
    /**
     * Shared engagement mechanics for the legacy DOM bridge and the authenticated
     * native `engage` command. This function deliberately does NOT stamp modality:
     * only trusted key input or a validated native-port command may do that. All
     * painting still passes through `scheduleOverlayUpdate`, so the modality gate
     * remains authoritative even when page script dispatches the compatibility
     * bridge itself.
     */
    function engageOverlayFocus(state) {
        if (repaintActiveFocusable(state))
            return;
        if (focusInitialElement(true, state)) {
            // Focus events normally perform this scheduling, but doing it here as
            // well makes the command deterministic in engines/embedding harnesses
            // where programmatic focus notification ordering differs. Duplicate
            // scheduling coalesces through the single rAF timer.
            repaintActiveFocusable(state);
        }
    }
    /**
     * Apply a native runtime config patch and make it effective immediately.
     *
     * @internal exported for integration tests; production callers should use the
     * native `configUpdate` message rather than calling this directly.
     */
    function applyNativeConfigUpdate(config, state) {
        if (!config || typeof config !== 'object' || Array.isArray(config))
            return null;
        const priorVisibilityMode = state.config.visibilityMode;
        // Validate host input, then merge it into extension-owned state. Never
        // round-trip through page-controlled window config slots after init.
        const validated = applyNativeRuntimeConfigPatch(config);
        state.config = mergeValidatedConfig({ ...state.config }, validated);
        refreshOverlayConfig(state.config, state);
        // Observer lifecycle is config-driven too. Refreshing scan membership
        // alone would leave disabled mutation/virtual observers firing forever
        // (and would never enable newly requested observers after startup).
        if (state.config.observeMutations === false) {
            detachMutationObserver(state);
        }
        else {
            attachMutationObserver(state);
        }
        if (state.config.observeVirtualContainers === false) {
            detachVirtualScrollSentinels(state);
        }
        else {
            attachVirtualScrollSentinels(state);
        }
        if (state.config.enableAria && !state.announcer) {
            setupAccessibilityAnnouncer(state);
        }
        // Config keys such as focusGroups, iframeSupport, minElementSize,
        // and traversal flags affect scan membership. Runtime updates are
        // rare, so pay one bounded rescan here instead of waiting for an
        // unrelated mutation to make the new policy visible.
        refreshFocusables(state);
        state.dirty = true;
        state.precomputedTargets = null;
        if (state.config.visibilityMode !== priorVisibilityMode) {
            // Visibility-mode changes are runtime focus-policy changes, not just
            // stylesheet swaps. Under the default gate a touch focus may never have
            // painted; opting into `always` must reveal it, and opting back into
            // hardware-only must re-apply the gate. Hide first so a stale visible
            // class cannot survive a mode transition with no eligible focus.
            hideOverlay(state);
            hidePreviewElements(state);
            scheduleRetainedFocusOverlayUpdate(state);
        }
        return validated;
    }
    /**
     * Handle responses from native layer.
     *
     * @internal exported for integration tests; production input should arrive
     * through the validated native messaging port rather than direct calls.
     */
    function handleNativeResponse(message, state) {
        if (!message || !message.type)
            return;
        // Direct native ports can outlive the content-script world that opened
        // them. Commands are state-changing, so stale installations must not
        // navigate/rescan in parallel with the active one.
        if (!isCurrentInstall(state.handlerId))
            return;
        switch (message.type) {
            case 'configUpdate': {
                const cfg = message.config;
                const validated = applyNativeConfigUpdate(cfg, state);
                if (validated) {
                    infoLog(log, 'Config updated from native', validated);
                }
                break;
            }
            case 'navigate': {
                const dir = message.direction;
                if (dir && directionByName[dir]) {
                    // Native port navigation is host hardware input even when the
                    // host does not dispatch key events through the page.
                    setHardwareNavModality(state);
                    const moved = moveInDirection(directionByName[dir], null, state);
                    if (!moved) {
                        // Contained/silent boundaries retain web focus. Reveal that
                        // focus now that authenticated hardware input arrived; real
                        // exits remain protected by the suppression flag.
                        scheduleRetainedFocusOverlayUpdate(state);
                    }
                }
                break;
            }
            case 'engage': {
                // Authenticated first-press engagement. Unlike the compatibility
                // DOM bridge, this command is delivered only through the validated
                // native port, so it may attest hardware modality before focus is
                // engaged and painted.
                setHardwareNavModality(state);
                if (state.overlaySuppressed) {
                    clearOverlaySuppression(state);
                }
                if (!Array.isArray(state.focusableElements) || state.focusableElements.length === 0) {
                    refreshFocusables(state);
                }
                engageOverlayFocus(state);
                break;
            }
            case 'refresh':
                refreshFocusables(state);
                break;
            default:
                debugLog(log, 'Unknown message type', message.type);
        }
    }
    /**
     * Send a message to the native layer via the active messaging adapter.
     */
    function postToNative(message) {
        return messagingAdapter?.send(message) ?? false;
    }
    /**
     * Install the in-page pointer/touch watcher around the active messaging
     * adapter. Delegates to `core/modality_watcher.ts` so the watcher's
     * filtering + back-compat title-channel logic is testable in isolation.
     */
    function setupInputModalityWatcher(state) {
        setupInputModalityWatcher$1(state, buildDefaultModalityPostback((msg) => {
            postToNative(msg);
        }));
    }
    /**
     * Install WICG-compatible APIs on global objects.
     *
     * Idempotent: each method is feature-detected, so existing browser-native
     * implementations (or earlier polyfill installs) are not clobbered.
     */
    function installWICGPolyfill(state) {
        if (!window.navigate) {
            window.navigate = function (dir) {
                const direction = directionByName[dir];
                if (direction) {
                    // The WICG-facing API is page-callable in injected/library
                    // deployments. It may move DOM focus, but boundary crossings
                    // must not become an unauthenticated native focusExit/analytics
                    // amplifier; trusted key and native-command paths use the
                    // default notification behavior instead.
                    moveInDirection(direction, null, state, { notifyOnBoundary: false });
                }
            };
        }
        if (!Element.prototype.spatialNavigationSearch) {
            Element.prototype.spatialNavigationSearch = function (dir, _options = {}) {
                const direction = directionByName[dir];
                if (!direction)
                    return null;
                const el = this;
                const index = state.focusableElements.indexOf(el);
                if (index === -1)
                    return null;
                const candidate = findDirectionalCandidate(index, direction, state);
                if (!candidate) {
                    debugLog(log, `spatialNavigationSearch: no candidate for ${direction.name}`);
                }
                return candidate?.data.element ?? null;
            };
        }
        if (!Element.prototype.focusableAreas) {
            const selector = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';
            Element.prototype.focusableAreas = function (options = { mode: 'visible' }) {
                // Bounded lazy scan (page-callable API): cap elements visited and
                // matches collected so a pathological subtree can't force a full
                // materialization here either.
                const all = [];
                walkElementsBounded(this, { nodes: MAX_SCAN_NODES }, (el) => {
                    if (all.length < MAX_FOCUSABLE_NODES && el.matches(selector))
                        all.push(el);
                });
                if (options.mode === 'all')
                    return all;
                return all.filter((el) => {
                    const style = window.getComputedStyle(el);
                    if (style.visibility === 'hidden' || style.display === 'none')
                        return false;
                    const rect = el.getBoundingClientRect();
                    return rect.width > 0 && rect.height > 0;
                });
            };
        }
        if (!Element.prototype.getSpatialNavigationContainer) {
            Element.prototype.getSpatialNavigationContainer = function () {
                // Walk ancestors looking for an explicit focus group, a CSS-marked
                // navigation container, or a scroll container. Falls back to the
                // document root.
                // eslint-disable-next-line @typescript-eslint/no-this-alias
                let walker = this;
                const MAX_CONTAINER_ANCESTORS = 64;
                for (let depth = 0; walker && walker !== document.documentElement && depth < MAX_CONTAINER_ANCESTORS; depth++) {
                    if (walker.hasAttribute('data-focus-group'))
                        return walker;
                    const style = window.getComputedStyle(walker);
                    const overflow = (style.overflow + style.overflowX + style.overflowY).toLowerCase();
                    if (overflow.includes('auto') || overflow.includes('scroll'))
                        return walker;
                    walker = getShadowAwareParent(walker);
                }
                return document.documentElement;
            };
        }
        debugLog(log, 'WICG polyfill installed');
    }
    /**
     * Re-attach DOM-tied resources after a same-document SPA navigation.
     *
     * Why we need this: when GeckoView swaps the document during pageshow, the
     * styles, overlay host, and observer instances are torn off the DOM, but the
     * window-level event listeners survive. This rebuilds the DOM-side state in
     * place rather than letting the page run with broken visuals.
     */
    function reinitializeAfterPageshow(state) {
        const config = state.config;
        const hasStyle = !!document.getElementById(STYLE_ID);
        const hasOverlayHost = !!document.getElementById(OVERLAY_HOST_ID);
        const overlayAttached = !!state.overlayHost && !!document.body && document.body.contains(state.overlayHost);
        debugLog(log, 'pageshow audit', {
            readyState: document.readyState,
            hasStyle,
            hasOverlayHost,
            overlayAttached,
            focusableCount: state.focusableCount,
        });
        const needsStyles = !hasStyle;
        const needsOverlay = !hasOverlayHost || !overlayAttached;
        if (!needsStyles && !needsOverlay) {
            debugLog(log, 'pageshow: DOM intact, no re-init needed');
            return;
        }
        debugLog(log, 'pageshow: re-initializing', { needsStyles, needsOverlay });
        // Re-stamp the handler-id on the new documentElement. The window-level
        // keydown listener captured the original handlerId in closure and short-
        // circuits when the DOM attribute disagrees — without this restamp the
        // listener would silently drop every keystroke after a document swap.
        // Re-stamping is a resurrection channel, so it is gated here as well as
        // at the pageshow listener: a superseded or never-verified world must not
        // rebuild itself into the document no matter which caller future refactors
        // add.
        if (!mayRepairInstallation(state.handlerId)) {
            debugLog(log, 'pageshow: repair refused — installation superseded or never verified');
            return;
        }
        document.documentElement.setAttribute(HANDLER_ID_ATTR, String(state.handlerId));
        if (needsOverlay) {
            state.overlayHost = null;
            state.overlay = null;
        }
        if (needsStyles) {
            ensureStyles();
        }
        if (needsOverlay) {
            ensureOverlay(config, state);
        }
        if (state.mutationObserver) {
            state.mutationObserver.disconnect();
            state.mutationObserver = null;
        }
        attachMutationObserver(state);
        if (state.virtualSentinelObserver) {
            state.virtualSentinelObserver.disconnect();
            state.virtualSentinelObserver = null;
        }
        attachVirtualScrollSentinels(state);
        refreshFocusables(state);
        showOverlay(null, state);
        // If BFCache/navigation swapped in a fresh Document object, the watcher
        // re-attaches here; if the same document survived, setup is idempotently
        // skipped because its existing listeners survived with it.
        setupInputModalityWatcher(state);
    }
    /**
     * Run the full initialization pipeline.
     *
     * Multiple init attempts can occur if GeckoView re-injects the content
     * script: each call gets fresh state and a new handler ID. Stale handlers from
     * prior injections short-circuit themselves via the DOM-level `data-spatnav-handler-id`
     * attribute (set by `attachHandlers` in `navigation/handlers.ts`). That event-level guard is
     * the dedup mechanism — we deliberately do **not** also gate at the init level,
     * because past attempts to do so left stale handlers attached after navigation.
     */
    function initSpatialNavigation() {
        // Bump the global init counter so the debug API can surface multi-injection issues.
        window.__SPATIAL_NAV_INIT_COUNT__ = (window.__SPATIAL_NAV_INIT_COUNT__ || 0) + 1;
        const initAttempt = window.__SPATIAL_NAV_INIT_COUNT__;
        debugLog(log, `init attempt #${initAttempt}`, {
            url: location.href.substring(0, 100),
            readyState: document.readyState,
            hasBody: !!document.body,
            isTop: window === window.top,
        });
        // Skip iframes — only the top-level frame should host navigation, otherwise
        // analytics/tracking iframes also load the extension and double-handle keys.
        if (window !== window.top) {
            debugLog(log, 'Skipping iframe', window.location.href.substring(0, 80));
            return;
        }
        // GeckoView fires multiple document states during navigation. Wait for a
        // real document with a body before initializing.
        if (location.href === 'about:blank') {
            debugLog(log, 'Skipping about:blank');
            return;
        }
        if (document.readyState === 'loading' && !document.body) {
            debugLog(log, 'Skipping loading document without body');
            return;
        }
        document.documentElement.setAttribute('data-spatnav-init', String(initAttempt));
        window.__SPATIAL_NAV_INIT_COMPLETE__ = true;
        // 1. Load + validate configuration
        const config = getConfig();
        // 2. Initialize global state
        const state = getState(config);
        state.version = VERSION;
        state.runtime = detectRuntimeContext();
        infoLog(log, `runtime mode: ${formatRuntimeLabel(state.runtime)}`, state.runtime);
        infoLog(log, `init v${state.version}`, location.href);
        // 3. Connect to background script for native messaging
        connectMessaging(state);
        // 4. Send native message to confirm initialization
        postToNative({
            type: 'spatialNavInit',
            version: state.version,
            url: location.href,
            timestamp: Date.now(),
        });
        // 5. Setup visual overlay
        ensureStyles();
        ensureOverlay(config, state);
        // 6. Setup accessibility announcer
        setupAccessibilityAnnouncer(state);
        // 7. Discover focusable elements
        refreshFocusables(state);
        // 8. Attach virtual scroll sentinels
        attachVirtualScrollSentinels(state);
        if (state.instrumentation) {
            const active = getActiveElement();
            state.instrumentation.lastActive = describeElement(active);
            state.instrumentation.activeIndex = state.currentIndex;
        }
        // 9. Attach event handlers.
        // Reset handlersAttached so a fresh handler ID supersedes any stale handler
        // from a prior injection (see comment on initSpatialNavigation).
        state.handlersAttached = false;
        attachHandlers(state);
        // Capture this installation's id for non-keyboard listeners too. Isolated
        // worlds cannot see each other's module state, but they share the DOM;
        // bridge/pageshow listeners from stale injections must stay inert for the
        // same reason stale keydown handlers do.
        const installedHandlerId = state.handlerId;
        // 10. Attach mutation observer
        attachMutationObserver(state);
        // 11. Initialize debug API — gated on build-time DEBUG so the production
        // bundle does not expose `window.spatialNavDebug` (page-callable navigation
        // control) or write focused-element descriptions into `document.title`.
        // Terser dead-code-eliminates the whole call in release builds. Mirrors the
        // `isDebugActive()` gate in core/overlay.ts.
        {
            initDebugApi(state);
        }
        // 12. Install WICG polyfill
        installWICGPolyfill(state);
        // 13. Expose public API
        window.spatialNavState = state;
        window.showSpatialNavOverlay = (element) => showOverlay(element, state);
        // 14. Install legacy aliases with deprecation warnings (removed in v4)
        installLegacyDeprecations(state, (element) => showOverlay(element, state));
        // 15. Don't auto-focus initial element — wait for user navigation from the
        //     host app. Auto-focusing causes a ghost overlay before the user
        //     enters web content.
        showOverlay(null, state);
        state.initialized = true;
        infoLog(log, 'initialization complete');
        // 16. Install the input-modality watcher (`pointerdown` + `touchstart`).
        //     Reports touch transitions to the native host so consumer wrappers
        //     can hide their focus ring. The wrapper's previous
        //     `runJavaScript`-based install is now redundant.
        setupInputModalityWatcher(state);
        // 17. Hide overlay when focus leaves the document (e.g., returning to address bar).
        // Stale injections must stay inert here too: unlike keyboard/bridge listeners
        // these otherwise have no guard and accumulate across GeckoView re-injection.
        // All installation guards in this module route through the latch-aware
        // shared isCurrentInstall: raw string compares would re-validate on stamp
        // replay (reviving listeners the supersession latch retired) and never
        // contribute observations to the latch.
        window.addEventListener('blur', (event) => {
            if (event.isTrusted === false)
                return;
            if (isCurrentInstall(installedHandlerId))
                suppressOverlay(state, 'window.blur');
        });
        document.addEventListener('visibilitychange', (event) => {
            if (event.isTrusted === false)
                return;
            if (isCurrentInstall(installedHandlerId) && document.hidden)
                suppressOverlay(state, 'document.hidden');
        });
        // `spatialNavigationExit` is an outbound notification for hosts, not an
        // inbound command channel. The suppression/recovery state transition is
        // performed internally by movement.ts before that event is dispatched;
        // consuming the page-dispatchable event here would let hostile content
        // hide the ring at will.
        // Cross-world bridge for the wrapper's `engage-on-transition` hook.
        //
        // The WebExtension content script runs in an isolated JS world —
        // the host's `runJavaScript` (page main world) can't read
        // `window.spatialNavState` or call `window.showSpatialNavOverlay`.
        // They share the same `document`, though, so a CustomEvent fired
        // from the host on `document` IS received here.
        //
        // The host fires this on a touch → hardwareNav transition when the
        // first-press-swallow flag is armed. Without it, the first press
        // from a state where the WebView has no DOM-focused element (cold
        // boot / fresh page / address-bar → WebView focus traversal) flips
        // modality + sets data-ring=visible but the actual
        // #spatnav-focus-overlay element stays display:none. The user
        // would see no ring on the first press and would need to press
        // again to trigger a key dispatch + recovery.
        //
        // Semantics:
        //   - If a real focusable is already DOM-focused: show the ring on
        //     it (preserves "tap a link, press Down, see ring on tapped
        //     element" UX).
        //   - Otherwise: focus the FIRST focusable. The window-level
        //     `focus` capture-listener in `attachHandlers` picks up the
        //     event and triggers `scheduleOverlayUpdate` → `showOverlay`,
        //     putting the ring on the first element.
        // `spatnav-clear-suppress` — lightweight bridge fired by the host on
        // EVERY `notifyHardwareNavActivity` (touch → hardwareNav AND
        // hardwareNav → hardwareNav). Just clears stale `overlaySuppressed`
        // without trampling focus. Needed because `engage-overlay` only fires
        // on the touch → hardwareNav transition (to avoid refocusing the
        // first focusable when the user is mid-navigation), but a prior
        // `window.blur` (host address bar got focus) sets `suppressed = true`
        // and never auto-recovers. If the user comes back to the WebView via
        // D-pad while modality was already hardwareNav, engage doesn`t fire,
        // suppress stays true, the HUD shows "suppressed", and the next
        // `scheduleOverlayUpdate` is silently early-returned.
        document.addEventListener('spatnav-clear-suppress', () => {
            if (!isCurrentInstall(installedHandlerId))
                return;
            // R28-01: bridge rate limits run on the intrinsic clock — these gates
            // are the only bound on page-dispatchable bridge events, and a
            // redefined Date.now could reset them to zero-cost amplification.
            // Null clock fails toward throttled (the event is dropped).
            const now = intrinsicNow();
            if (now === null ||
                (lastClearSuppressBridgeAt !== null &&
                    now - lastClearSuppressBridgeAt < HOST_BRIDGE_MIN_INTERVAL_MS))
                return;
            lastClearSuppressBridgeAt = now;
            // This bridge is page-dispatchable, so it is not input attestation and
            // is never consulted for activation/navigation trust or modality state.
            // It only clears suppression and requests an ordinary repaint; the
            // scheduler's modality gate decides whether that repaint may appear.
            if (state.overlaySuppressed) {
                // log.warn (preserved in prod) — the load-bearing transition
                // when the user returns to the WebView after a `window.blur`
                // (Flutter focus left the WebView temporarily).
                log.warn('spatnav-clear-suppress: clearing stale overlaySuppressed');
                clearOverlaySuppression(state);
            }
            try {
                repaintActiveFocusable(state);
            }
            catch (e) {
                log.warn('spatnav-clear-suppress re-paint error', e);
            }
        });
        document.addEventListener('spatnav-engage-overlay', () => {
            if (!isCurrentInstall(installedHandlerId))
                return;
            const now = intrinsicNow();
            if (now === null ||
                (lastEngageOverlayBridgeAt !== null &&
                    now - lastEngageOverlayBridgeAt < HOST_BRIDGE_MIN_INTERVAL_MS))
                return;
            lastEngageOverlayBridgeAt = now;
            // Page-dispatchable compatibility bridge: never modality attestation.
            // Hosts that swallow the first hardware press must migrate to the
            // authenticated native-port `engage` command; here we only perform the
            // focus mechanics and let the scheduler's modality gate decide whether
            // anything may paint.
            try {
                if (state.overlaySuppressed) {
                    // log.warn (preserved in prod) — load-bearing recovery from
                    // a stale window.blur/document.hidden suppression.
                    log.warn('engage-overlay: clearing stale overlaySuppressed');
                    clearOverlaySuppression(state);
                }
                const focusables = state.focusableElements;
                if (!Array.isArray(focusables) || focusables.length === 0) {
                    // Empty-result rescan amplification guard: on a page that
                    // legitimately has no focusables the list stays empty, so every
                    // accepted bridge event (2Hz) would otherwise pay a full bounded
                    // scan forever. Genuine DOM changes already trigger the mutation
                    // observer's own refresh — this cooldown only covers recovery
                    // edge cases, so a multi-second gap loses nothing.
                    if (lastEmptyEngageScanAt === null ||
                        now - lastEmptyEngageScanAt >= EMPTY_ENGAGE_RESCAN_COOLDOWN_MS) {
                        lastEmptyEngageScanAt = now;
                        refreshFocusables(state);
                    }
                }
                const list = state.focusableElements;
                if (!Array.isArray(list) || list.length === 0) {
                    debugLog(log, 'engage-overlay: no focusables to engage');
                    return;
                }
                engageOverlayFocus(state);
            }
            catch (e) {
                log.warn('engage-overlay handler error', e);
            }
        });
        // 18. Re-initialize on page navigation
        let lastPageshowTime = null;
        window.addEventListener('pageshow', (event) => {
            // Synthetic pageshow events must not become a page-controlled rescan
            // amplifier. Real BFCache/navigation pageshow events are trusted;
            // happy-dom test events leave isTrusted undefined and remain allowed.
            if (event.isTrusted === false)
                return;
            // Same-world re-injection shares module state, so an older listener can
            // always tell it is not the newest even when a document swap erased the
            // DOM stamp. Isolated-world re-injection cannot be distinguished after
            // the stamp is lost; allowing the surviving installation(s) to repair
            // the document is preferable to leaving every listener permanently
            // inert. When a stamp is present, exact mismatch still means stale.
            if (installedHandlerId !== state.handlerId)
                return;
            // Re-stamping is a resurrection channel: a superseded world must never
            // revive itself, so repair requires the latch-aware repair gate — the
            // world must be currently valid, never superseded, and positively
            // self-verified. The raw foreign-stamp check below remains as
            // belt-and-braces for the pre-observation replay window (documented
            // in SECURITY.md).
            if (!mayRepairInstallation(installedHandlerId))
                return;
            const stampedHandlerId = document.documentElement.getAttribute(HANDLER_ID_ATTR);
            if (stampedHandlerId !== null && stampedHandlerId !== String(installedHandlerId)) {
                // A foreign stamp observation must pass through the latch-aware
                // guard even on the repair path — otherwise a stale world can
                // observe the current installation's stamp here without ever
                // latching, and a later replay of its own recorded id would pass
                // mayRepairInstallation on the next genuine pageshow.
                isCurrentInstall(installedHandlerId);
                return;
            }
            // R29-05: the re-initialisation debounce bounds a full scan path, so
            // it runs on the intrinsic clock like every other interval gate —
            // a forward-jumping wall clock otherwise coalesces nothing. Null
            // clock: treat as debounced — re-initialisation is a recovery
            // mechanism, and skipping it in a clockless embedding is the
            // conservative direction consistent with the bridge throttles above.
            const now = intrinsicNow();
            if (now === null || (lastPageshowTime !== null && now - lastPageshowTime < PAGESHOW_DEBOUNCE_MS)) {
                debugLog(log, 'pageshow debounced');
                return;
            }
            lastPageshowTime = now;
            reinitializeAfterPageshow(state);
        });
    }
    // Gate auto-init so tests can import this module without side effects. Uses the
    // build-time NODE_ENV (Rollup folds it to "production"/"development" in shipped
    // bundles, so auto-init always runs in the content script) rather than a
    // page-reachable global. The test runner sets NODE_ENV=test (see package.json).
    //
    // Initialization is deferred rather than run synchronously at module
    // evaluation. That yield makes the documented browser integration actually
    // usable: a following inline <script> (or a module consumer's top-level code)
    // can call `SpatialNavigation.applyPreset()` / set `spatialNavConfig` before
    // the first authoritative config snapshot.
    //
    // A bare `setTimeout(0)` turned out to be INSUFFICIENT for parser-inserted
    // documents: the HTML parser may yield to the event loop after executing a
    // synchronous external script, so the zero-timer can fire BEFORE the very next
    // inline <script> runs — the exact integration pattern this deferral exists to
    // support (verified against Chromium: config assigned in the immediately
    // following inline script was silently ignored). While the document is still
    // loading we therefore init on DOMContentLoaded instead, which by definition
    // runs after every parser-inserted synchronous script. Post-load injection
    // (content scripts, async/deferred bundles, module consumers) keeps the
    // one-task yield, which is all that pattern needs.
    {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', () => initSpatialNavigation(), { once: true });
        }
        else {
            setTimeout(initSpatialNavigation, 0);
        }
    }

    exports.CONFIG_PRESETS = CONFIG_PRESETS;
    exports.applyNativeConfigUpdate = applyNativeConfigUpdate;
    exports.applyPreset = applyPreset;
    exports.getConfig = getConfig;
    exports.handleNativeResponse = handleNativeResponse;
    exports.initSpatialNavigation = initSpatialNavigation;
    exports.updateConfig = updateConfig;

    return exports;

})({});
//# sourceMappingURL=spatial_navigation.debug.js.map
