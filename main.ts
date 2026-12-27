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

import {
    getConfig,
    directionByName,
    applyNativeRuntimeConfigPatch,
    isHostPatchFlagEnabled,
    mergeValidatedConfig,
    type DirectionName,
    type PartialSpatialNavConfig,
} from './core/config';
import { getState, type SpatialNavState } from './core/state';
import {
    ensureStyles,
    ensureOverlay,
    hideOverlay,
    refreshOverlayConfig,
    setHardwareNavModality,
    showOverlay,
} from './core/overlay';
import { hidePreviewElements } from './core/preview';
import { scheduleOverlayUpdate, scheduleRetainedFocusOverlayUpdate } from './utils/focus-helpers';
import { intrinsicNow } from './utils/intrinsic';
import {
    refreshFocusables,
    getActiveElement,
    describeElement,
    attachVirtualScrollSentinels,
    detachVirtualScrollSentinels,
    setupAccessibilityAnnouncer,
    focusInitialElement,
    walkElementsBounded,
    MAX_SCAN_NODES,
    MAX_FOCUSABLE_NODES,
} from './utils/dom';
import { attachHandlers, HANDLER_ID_ATTR } from './navigation/handlers';
import { attachMutationObserver, detachMutationObserver } from './utils/observer';
import { initDebugApi } from './utils/debug';
import { detectRuntimeContext, formatRuntimeLabel } from './utils/runtime';
import { moveInDirection } from './navigation/movement';
import { findDirectionalCandidate } from './core/scoring';
import { createLogger, DEBUG, debugLog, infoLog } from './utils/logger';
import { installLegacyDeprecations } from './utils/deprecation';
import { clearOverlaySuppression, suppressOverlay } from './utils/focus-helpers';
import { getShadowAwareParent } from './utils/dom-walk';
import { isCurrentInstall, mayRepairInstallation } from './utils/installation';
import { GeckoViewMessagingAdapter, NoopMessagingAdapter } from './messaging';
import type { MessagingAdapter, InboundMessage } from './messaging';
import {
    setupInputModalityWatcher as installModalityWatcher,
    buildDefaultModalityPostback,
} from './core/modality_watcher';
import type { FocusableAreasOptions, SpatialNavigationSearchOptions } from './globals';

// The bundle is both an auto-initializing content script and the package's
// browser/module public entrypoint. Re-export the pre-initialization config
// primitives so `SpatialNavigation.applyPreset(...)` / module callers can use
// the documented preset API without reaching into an internal subpath.
export { applyPreset, updateConfig, getConfig, CONFIG_PRESETS } from './core/config';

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
let lastClearSuppressBridgeAt: number | null = null;
let lastEngageOverlayBridgeAt: number | null = null;
/** Timestamp of the last engage-driven scan that still produced no focusables. */
let lastEmptyEngageScanAt: number | null = null;
/** Minimum gap between engage-driven scans when the result keeps coming back empty. */
const EMPTY_ENGAGE_RESCAN_COOLDOWN_MS = 5000;

const STYLE_ID = 'spatnav-focus-styles';
const OVERLAY_HOST_ID = 'spatnav-focus-host';
const VERSION = '3.3.0';

// Debounce window for the pageshow re-init handler. Below this threshold we
// treat consecutive events as the same logical navigation.
const PAGESHOW_DEBOUNCE_MS = 100;

let messagingAdapter: MessagingAdapter | null = null;

/**
 * Connect to native layer via a MessagingAdapter.
 *
 * The adapter owns connection lifecycle, reconnect backoff, and the port
 * abstraction. This function only wires response routing into the spatial
 * navigation state.
 */
function connectMessaging(state: SpatialNavState): MessagingAdapter {
    if (messagingAdapter) return messagingAdapter;

    // Pick an adapter based on which WebExtension bridge (if any) is available.
    const adapter: MessagingAdapter =
        typeof browser !== 'undefined' && browser?.runtime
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
                  dynamicDirectTransportPreference: () =>
                      isHostPatchFlagEnabled('preferDirectNativeTransport'),
              })
            : new NoopMessagingAdapter();
    messagingAdapter = adapter;

    adapter.onMessage((message) => handleNativeResponse(message, state));

    adapter.connect().catch((e) => {
        debugLog(log, 'native connection failed', (e as Error).message);
    });

    return adapter;
}

/** Schedule the overlay on the active element when it is scan-eligible. */
function repaintActiveFocusable(state: SpatialNavState): boolean {
    const active = getActiveElement() as HTMLElement | null;
    if (
        active &&
        active !== document.body &&
        active !== document.documentElement &&
        active instanceof HTMLElement &&
        Array.isArray(state.focusableElements) &&
        state.focusableElements.indexOf(active) !== -1
    ) {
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
function engageOverlayFocus(state: SpatialNavState): void {
    if (repaintActiveFocusable(state)) return;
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
export function applyNativeConfigUpdate(
    config: unknown,
    state: SpatialNavState
): PartialSpatialNavConfig | null {
    if (!config || typeof config !== 'object' || Array.isArray(config)) return null;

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
    } else {
        attachMutationObserver(state);
    }
    if (state.config.observeVirtualContainers === false) {
        detachVirtualScrollSentinels(state);
    } else {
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
export function handleNativeResponse(message: InboundMessage, state: SpatialNavState): void {
    if (!message || !message.type) return;
    // Direct native ports can outlive the content-script world that opened
    // them. Commands are state-changing, so stale installations must not
    // navigate/rescan in parallel with the active one.
    if (!isCurrentInstall(state.handlerId)) return;

    switch (message.type) {
        case 'configUpdate': {
            const cfg = (message as InboundMessage & { config?: unknown }).config;
            const validated = applyNativeConfigUpdate(cfg, state);
            if (validated) {
                infoLog(log, 'Config updated from native', validated);
            }
            break;
        }

        case 'navigate': {
            const dir = (message as InboundMessage & { direction?: DirectionName }).direction;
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
function postToNative(message: {
    type: 'spatialNavInit' | 'focusExit' | 'inputModalityChange';
    [key: string]: unknown;
}): boolean {
    return messagingAdapter?.send(message) ?? false;
}

/**
 * Install the in-page pointer/touch watcher around the active messaging
 * adapter. Delegates to `core/modality_watcher.ts` so the watcher's
 * filtering + back-compat title-channel logic is testable in isolation.
 */
function setupInputModalityWatcher(state: SpatialNavState): void {
    installModalityWatcher(
        state,
        buildDefaultModalityPostback((msg) => {
            postToNative(msg);
        })
    );
}

/**
 * Install WICG-compatible APIs on global objects.
 *
 * Idempotent: each method is feature-detected, so existing browser-native
 * implementations (or earlier polyfill installs) are not clobbered.
 */
function installWICGPolyfill(state: SpatialNavState): void {
    if (!window.navigate) {
        window.navigate = function (dir: DirectionName): void {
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
        Element.prototype.spatialNavigationSearch = function (
            this: Element,
            dir: DirectionName,
            _options: SpatialNavigationSearchOptions = {}
        ): Element | null {
            const direction = directionByName[dir];
            if (!direction) return null;

            const el = this as HTMLElement;
            const index = state.focusableElements.indexOf(el);
            if (index === -1) return null;

            const candidate = findDirectionalCandidate(index, direction, state);
            if (!candidate) {
                debugLog(log, `spatialNavigationSearch: no candidate for ${direction.name}`);
            }
            return candidate?.data.element ?? null;
        };
    }

    if (!Element.prototype.focusableAreas) {
        const selector =
            'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

        Element.prototype.focusableAreas = function (
            this: Element,
            options: FocusableAreasOptions = { mode: 'visible' }
        ): Element[] {
            // Bounded lazy scan (page-callable API): cap elements visited and
            // matches collected so a pathological subtree can't force a full
            // materialization here either.
            const all: Element[] = [];
            walkElementsBounded(this, { nodes: MAX_SCAN_NODES }, (el) => {
                if (all.length < MAX_FOCUSABLE_NODES && el.matches(selector)) all.push(el);
            });
            if (options.mode === 'all') return all;

            return all.filter((el) => {
                const style = window.getComputedStyle(el);
                if (style.visibility === 'hidden' || style.display === 'none') return false;
                const rect = el.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0;
            });
        };
    }

    if (!Element.prototype.getSpatialNavigationContainer) {
        Element.prototype.getSpatialNavigationContainer = function (this: Element): Element {
            // Walk ancestors looking for an explicit focus group, a CSS-marked
            // navigation container, or a scroll container. Falls back to the
            // document root.
            // eslint-disable-next-line @typescript-eslint/no-this-alias
            let walker: Element | null = this;
            const MAX_CONTAINER_ANCESTORS = 64;
            for (
                let depth = 0;
                walker && walker !== document.documentElement && depth < MAX_CONTAINER_ANCESTORS;
                depth++
            ) {
                if (walker.hasAttribute('data-focus-group')) return walker;
                const style = window.getComputedStyle(walker);
                const overflow = (style.overflow + style.overflowX + style.overflowY).toLowerCase();
                if (overflow.includes('auto') || overflow.includes('scroll')) return walker;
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
function reinitializeAfterPageshow(state: SpatialNavState): void {
    const config = state.config;

    const hasStyle = !!document.getElementById(STYLE_ID);
    const hasOverlayHost = !!document.getElementById(OVERLAY_HOST_ID);
    const overlayAttached =
        !!state.overlayHost && !!document.body && document.body.contains(state.overlayHost);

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
        ensureStyles(config);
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
export function initSpatialNavigation(): void {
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
    ensureStyles(config);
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
    if (DEBUG) {
        initDebugApi(state);
    }

    // 12. Install WICG polyfill
    installWICGPolyfill(state);

    // 13. Expose public API
    window.spatialNavState = state;
    window.showSpatialNavOverlay = (element: HTMLElement | null) => showOverlay(element, state);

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
        if (event.isTrusted === false) return;
        if (isCurrentInstall(installedHandlerId)) suppressOverlay(state, 'window.blur');
    });

    document.addEventListener('visibilitychange', (event) => {
        if (event.isTrusted === false) return;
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
        if (!isCurrentInstall(installedHandlerId)) return;
        // R28-01: bridge rate limits run on the intrinsic clock — these gates
        // are the only bound on page-dispatchable bridge events, and a
        // redefined Date.now could reset them to zero-cost amplification.
        // Null clock fails toward throttled (the event is dropped).
        const now = intrinsicNow();
        if (
            now === null ||
            (lastClearSuppressBridgeAt !== null &&
                now - lastClearSuppressBridgeAt < HOST_BRIDGE_MIN_INTERVAL_MS)
        )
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
        } catch (e) {
            log.warn('spatnav-clear-suppress re-paint error', e);
        }
    });

    document.addEventListener('spatnav-engage-overlay', () => {
        if (!isCurrentInstall(installedHandlerId)) return;
        const now = intrinsicNow();
        if (
            now === null ||
            (lastEngageOverlayBridgeAt !== null &&
                now - lastEngageOverlayBridgeAt < HOST_BRIDGE_MIN_INTERVAL_MS)
        )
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
                if (
                    lastEmptyEngageScanAt === null ||
                    now - lastEmptyEngageScanAt >= EMPTY_ENGAGE_RESCAN_COOLDOWN_MS
                ) {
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
        } catch (e) {
            log.warn('engage-overlay handler error', e);
        }
    });

    // 18. Re-initialize on page navigation
    let lastPageshowTime: number | null = null;
    window.addEventListener('pageshow', (event) => {
        // Synthetic pageshow events must not become a page-controlled rescan
        // amplifier. Real BFCache/navigation pageshow events are trusted;
        // happy-dom test events leave isTrusted undefined and remain allowed.
        if (event.isTrusted === false) return;
        // Same-world re-injection shares module state, so an older listener can
        // always tell it is not the newest even when a document swap erased the
        // DOM stamp. Isolated-world re-injection cannot be distinguished after
        // the stamp is lost; allowing the surviving installation(s) to repair
        // the document is preferable to leaving every listener permanently
        // inert. When a stamp is present, exact mismatch still means stale.
        if (installedHandlerId !== state.handlerId) return;
        // Re-stamping is a resurrection channel: a superseded world must never
        // revive itself, so repair requires the latch-aware repair gate — the
        // world must be currently valid, never superseded, and positively
        // self-verified. The raw foreign-stamp check below remains as
        // belt-and-braces for the pre-observation replay window (documented
        // in SECURITY.md).
        if (!mayRepairInstallation(installedHandlerId)) return;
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
if (process.env.NODE_ENV !== 'test') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => initSpatialNavigation(), { once: true });
    } else {
        setTimeout(initSpatialNavigation, 0);
    }
}
