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

import { directionByKey, directionByName, type DirectionMap } from '../core/config';
import { updatePreviewTargets } from '../core/preview';
import { updateEntryGeometry, safeGetBoundingClientRect } from '../core/geometry';
import { moveInDirection, ensureValidFocus } from './movement';
import { refreshFocusables, getActiveElement, describeElement } from '../utils/dom';
import { findDirectionalCandidate, type NavigationCandidate } from '../core/scoring';
import { safeGetAttr, safeTagWithId } from '../utils/json';
import { HANDLER_ID_ATTR, isCurrentInstall } from '../utils/installation';
import { markInternalAttributeMutation } from '../utils/observer';
import { createLogger, debugLog } from '../utils/logger';
import type { SpatialNavState } from '../core/state';
import {
    clampToViewport,
    isFrameLikeElement,
    isHitWithinTarget,
    pickClickPoint,
    resolveComposedHit,
} from './click_utils';
import {
    intrinsicDocumentHitTest,
    intrinsicNodeContains,
    intrinsicMatches,
    intrinsicTagNameGet,
    intrinsicDevicePixelRatio,
    intrinsicViewportSize,
    intrinsicNow,
    intrinsicComputedStyle,
    intrinsicStyleProperty,
    intrinsicAttr,
} from '../utils/intrinsic';
import { walkComposedElementsBounded } from '../utils/dom-walk';
import { setHardwareNavModality } from '../core/overlay';
import { isMenuToggleElement, tryCloseOpenMenuToggle } from './menu_toggle';
import type { BrowserRuntime } from '../globals';
import type { SimulateClickMessage } from '../messaging/types';

import {
    scheduleOverlayUpdate,
    scheduleRetainedFocusOverlayUpdate,
    storePositionHint,
} from '../utils/focus-helpers';
import { toPageVisibleDetail } from '../utils/events';
export { scheduleOverlayUpdate, storePositionHint };

const log = createLogger('Handlers');

interface PreviewTargets {
    up: NavigationCandidate | null;
    down: NavigationCandidate | null;
    left: NavigationCandidate | null;
    right: NavigationCandidate | null;
}

// --- Constants -------------------------------------------------------------

/** Discard rapid same-key repeats fired within this many milliseconds. */
const RAPID_REPEAT_THRESHOLD_MS = 50;

/** Throttle for refreshing the focusable cache during keydown bursts. */
const REFRESH_THROTTLE_MS = 150;

/** Click-animation pulse duration. */
const CLICK_ANIMATION_MS = 150;

/** DOM attributes used for cross-world coordination. */
export { HANDLER_ID_ATTR };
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
export function handleKeyDown(event: KeyboardEvent, state: SpatialNavState): void {
    if (!event) return;

    // Page-dispatched KeyboardEvents are untrusted. Treating them as user input
    // would let hostile page JS use the extension as a confused deputy: one
    // synthetic Enter keydown could be upgraded into a trusted native click.
    // Real Gecko/GeckoView input is trusted; happy-dom does not implement the
    // property at all, so only an explicit false is rejected.
    if (event.isTrusted === false) {
        debugLog(log, `ignoring untrusted keydown: ${event.key}`);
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
    if (
        (directionByKey[event.key] !== undefined || event.key === 'Enter' || event.key === ' ') &&
        (event.ctrlKey || event.altKey || event.metaKey)
    ) {
        debugLog(log, `modifier chord passed through: ${event.key}`);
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
        debugLog(log, `stale handler blocked: my=${myHandlerId} current=${currentDomHandlerId}`);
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
        debugLog(log, `event lock hit: ${eventLockKey}`);
        return;
    }

    try {
        document.documentElement.setAttribute(EVENT_LOCK_ATTR, eventLockKey);
    } catch {
        // A throwing setAttribute on documentElement skips locking for this
        // event rather than escaping the keydown listener (R19-03).
    }

    const clearLock = () => {
        try {
            const lockValue = document.documentElement.getAttribute(EVENT_LOCK_ATTR);
            if (lockValue !== eventLockKey) return;
            document.documentElement.removeAttribute(EVENT_LOCK_ATTR);
        } catch {
            // Ignore — DOM may be detached during unload.
        }
    };

    if (typeof queueMicrotask === 'function') {
        queueMicrotask(clearLock);
    } else {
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
    const timeSinceLast =
        repeatNow !== null && state.lastRepeatKeyTime !== null ? repeatNow - state.lastRepeatKeyTime : null;

    debugLog(log, `keydown #${callCount} key="${event.key}" handler=${myHandlerId} since=${timeSinceLast}ms`);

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
                debugLog(log, `slider pass-through: ${event.key}`);
                return;
            }
        }
    }

    // 4. Drop rapid same-key repeats — likely synthetic-event duplicates.
    // Scope the filter to keys this handler can consume. Applying it to typing
    // keys would swallow fast legitimate input such as a double letter inside
    // a text field; ordinary typing must always continue to the page.
    const isNavigationOrActivationKey =
        directionByKey[event.key] !== undefined || event.key === 'Enter' || event.key === ' ';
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
    if (
        isNavigationOrActivationKey &&
        event.key === state.lastRepeatKey &&
        event.repeat !== true &&
        (repeatNow === null ||
            (timeSinceLast !== null && timeSinceLast >= 0 && timeSinceLast < RAPID_REPEAT_THRESHOLD_MS))
    ) {
        debugLog(log, `rapid repeat blocked: "${event.key}" within ${timeSinceLast}ms`);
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
    if (!direction) return;

    // We're committed to handling a directional key; mark hardware-nav so the
    // pointer watcher resumes transition reporting, and suppress duplicate
    // same-target handlers without interfering with ordinary typing keys.
    // Host-native injected keys count too (see the Enter/Space branch).
    setHardwareNavModality(state);
    event.stopImmediatePropagation();

    debugLog(log, `directional key: ${event.key}`);

    // R28-02: the keypress refresh throttle runs on the intrinsic clock —
    // null stays throttled for the time-based path; genuine dirty state
    // always refreshes regardless.
    const now = intrinsicNow();
    const lastRefresh = state.lastRefreshTime || 0;
    if (state.dirty || (now !== null && now - lastRefresh > REFRESH_THROTTLE_MS)) {
        refreshFocusables(state);
        if (now !== null) state.lastRefreshTime = now;
        state.dirty = false;
    }

    if (state.focusables.length === 0) {
        refreshFocusables(state);
        const forcedNow = intrinsicNow();
        if (forcedNow !== null) state.lastRefreshTime = forcedNow;

        if (state.focusables.length === 0) {
            debugLog(log, 'no focusable elements found');
            // Block default to keep focus from escaping to the address bar.
            event.preventDefault();
            event.stopPropagation();
            return;
        }
    }

    const validActive = ensureValidFocus(state);
    if (!validActive) {
        log.warn('unable to recover focus — aborting navigation');
        event.preventDefault();
        event.stopPropagation();
        return;
    }

    const currentActive = validActive as HTMLElement;
    const currentIndex = currentActive ? state.focusableElements.indexOf(currentActive) : -1;
    debugLog(log, `current focus: ${describeElement(currentActive)} (index=${currentIndex})`);

    const dirMap = directionByName as DirectionMap;
    // Directional chevrons require all four candidates. When previews are
    // disabled, computing them on every keypress would quadruple scoring work
    // for no observable benefit; movement below computes only the requested
    // direction.
    const targets = (state.previewEnabled
        ? updatePreviewTargets(currentIndex, findDirectionalCandidate, dirMap, state)
        : { up: null, down: null, left: null, right: null }) as unknown as PreviewTargets;
    debugLog(log, 'next targets', {
        up: targets.up?.data ? describeElement(targets.up.data.element) : null,
        down: targets.down?.data ? describeElement(targets.down.data.element) : null,
        left: targets.left?.data ? describeElement(targets.left.data.element) : null,
        right: targets.right?.data ? describeElement(targets.right.data.element) : null,
    });

    debugLog(log, `moving direction: ${direction.name}`);

    // First attempt — silent on boundary so we don't fire focusExit
    // twice per user keypress. The retry below carries the boundary
    // notification (sendFocusExit + spatialNavigationExit dispatch +
    // overlay suppression) — see `MoveInDirectionOptions.notifyOnBoundary`
    // for the analytics-cluster motivation.
    const moved = moveInDirection(direction, event, state, { notifyOnBoundary: false });
    const afterActive = getActiveElement();

    if (!moved) {
        debugLog(log, 'movement failed — retrying with forced refresh');
        refreshFocusables(state);
        // refreshFocusables already stamped the scan in the intrinsic domain;
        // no second stamp here — a re-write in the wrong clock domain was the
        // R29-01 mixed-domain defect.

        // Retry attempt — this one DOES notify on boundary, so the
        // single user keypress produces at most one focusExit.
        const retryMoved = moveInDirection(direction, event, state, { notifyOnBoundary: true });
        if (!retryMoved) {
            debugLog(log, `boundary reached: ${direction.name}`);
            state.lastBoundary = direction.name;
            // A contained boundary intentionally retains focus. If that focus
            // was established by touch, no ring exists yet; entering hardware
            // modality must reveal it even though no focus event fires. True
            // focus exits stay suppressed by `notifyOnBoundary` above.
            scheduleRetainedFocusOverlayUpdate(state);
            event.preventDefault();
            event.stopPropagation();
        } else {
            debugLog(log, 'retry succeeded');
            const newActive = getActiveElement();
            if (newActive) scheduleOverlayUpdate(newActive as HTMLElement, state);
        }
    } else {
        debugLog(log, `new focus: ${describeElement(afterActive)}`);
        if (afterActive) scheduleOverlayUpdate(afterActive as HTMLElement, state);
    }
}

// =============================================================================
// Enter / Space activation
// =============================================================================

function isEditableElement(element: Element): boolean {
    // Fail-soft (R17-02): these reads are attacker-overridable — a throwing
    // element degrades to non-editable (the activation path), never escaping
    // the keydown handler.
    try {
        const tagName = typeof element.tagName === 'string' ? element.tagName.toLowerCase() : '';
        const htmlElement = element as HTMLElement;
        const inputElement = element as HTMLInputElement;
        return (
            htmlElement.isContentEditable ||
            tagName === 'textarea' ||
            (tagName === 'input' && !NON_EDITABLE_INPUT_TYPES.has(inputElement.type || ''))
        );
    } catch {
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
export const INTERACTIVE_DESCENDANT_SELECTOR =
    'a[href], button, input, select, textarea, summary, label, iframe, frame, object, embed, fencedframe, portal, webview, video[controls], audio[controls], [contenteditable], [tabindex], [role="button"], [role="link"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="tab"], [role="option"], [role="switch"], [role="checkbox"], [role="radio"], [role="treeitem"], [role="combobox"], [role="listbox"], [role="textbox"], [role="searchbox"], [role="slider"], [role="spinbutton"]';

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
function isSafeToggleEscalation(toggle: Element, focused: Element): boolean {
    let safe = true;
    const budget = { nodes: 1000 };
    walkComposedElementsBounded(toggle, budget, (el) => {
        if (el === focused) return undefined;
        // Intrinsic identity/classification reads (R22-01/R24-01): a lying
        // tagName hides custom-element status (muse verified end-to-end: an
        // own tagName getter returning 'DIV' on a truthful my-widget re-
        // enabled escalation) and a lying matches hides interactive
        // descendants — either reopens the redirection this scan exists to
        // prevent. Unverifiable reads disqualify (fail closed).
        let tagName: string;
        const tagGet = intrinsicTagNameGet();
        try {
            const raw =
                typeof tagGet === 'function' ? tagGet.call(el) : ((el as HTMLElement).tagName as unknown);
            tagName = typeof raw === 'string' ? raw.toLowerCase() : '';
        } catch {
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
    if (budget.nodes <= 0) return false;
    return safe;
}

// ---------------------------------------------------------------------------
// Long-press gesture surface (v3.3.0 R2)
// ---------------------------------------------------------------------------
// Keyup-migration mode is active when `config.longPressThresholdMs > 0`:
// activation moves from keydown to keyup so a hold can be measured. The
// machine is purely event-driven — the threshold is measured by the timer
// itself, never by comparing clock readings — so there is no writer/reader
// clock-coherence surface beyond the informational `duration` detail field.
// Cancellation triggers (each regression-tested): focus moving for any
// reason, blur of the held element, visibilitychange, Escape/Back keydown,
// DOM disconnect of the target, installation supersession, and hold
// supersession by a new activation keydown. A cancelled hold is simply
// cleared: the orphaned keyup then passes through harmlessly because the
// keydown's preventDefault already disarmed native activation.

type SliderControlKind = 'range' | 'slider' | 'spinbutton';
type CssSupportsWindow = { CSS?: { supports?: (condition: string) => boolean } };

/**
 * Slider-semantics controls (v3.3.0 R6). Native ranges follow their rendered
 * orient/writing-mode axis; custom sliders use aria-orientation, and
 * spinbuttons are vertical by platform convention.
 */
function sliderControlKind(el: Element): SliderControlKind | null {
    try {
        const tag = typeof el.tagName === 'string' ? el.tagName.toLowerCase() : '';
        // tag+type detection rather than instanceof: constructor identity is
        // realm-fragile (and absent in test harnesses), while the attribute
        // reflection is the platform contract the control itself honors.
        if (tag === 'input' && (el as HTMLInputElement).type === 'range') return 'range';
        const role = el.getAttribute('role');
        return role === 'slider' || role === 'spinbutton' ? role : null;
    } catch {
        return null;
    }
}

function sliderValueAxisIsHorizontal(el: Element, kind: SliderControlKind): boolean {
    try {
        if (kind === 'spinbutton') return false;
        if (kind === 'range') {
            const style = intrinsicComputedStyle(el);
            if (style === null) return true;
            const writingMode = intrinsicStyleProperty(style, 'writing-mode') ?? '';
            const verticalWriting = /^(vertical|sideways)-/.test(writingMode);
            const orientHonored =
                (window as unknown as CssSupportsWindow).CSS?.supports?.('-moz-orient: vertical') === true;
            if (orientHonored) {
                // Mirror nsRangeFrame::IsHorizontal where orient exists.
                const orient = intrinsicAttr(el, 'orient');
                if (orient === 'vertical') return false;
                if (orient === 'horizontal') return true;
                return verticalWriting === (orient === 'block');
            }
            const appearance =
                intrinsicStyleProperty(style, 'appearance') ||
                intrinsicStyleProperty(style, '-webkit-appearance');
            return !verticalWriting && appearance !== 'slider-vertical';
        }
        return intrinsicAttr(el, 'aria-orientation') !== 'vertical';
    } catch {
        return true;
    }
}

/**
 * Clear any active hold: cancel the pending timer and drop the record.
 * Idempotent — safe to call from every cancellation trigger.
 */
function cancelLongPressHold(state: SpatialNavState): void {
    const hold = state.longPressHold;
    if (!hold) return;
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
function fireLongPress(state: SpatialNavState, handlerId: number): void {
    const hold = state.longPressHold;
    if (!hold) return;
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
    let event: CustomEvent;
    try {
        event = new CustomEvent('spatialNavigationLongPress', {
            cancelable: true,
            bubbles: true,
            detail: toPageVisibleDetail({ key: hold.key, duration, target: hold.target }),
        });
    } catch {
        // Hostile CustomEvent constructor — the gesture surface degrades to
        // ordinary activation rather than throwing inside a timer.
        return;
    }
    try {
        hold.target.dispatchEvent(event);
    } catch {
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
function beginLongPressHold(
    event: KeyboardEvent,
    state: SpatialNavState,
    target: Element,
    handlerId: number
): void {
    event.preventDefault();
    // Supersede any existing hold — two activation keys cannot hold at once;
    // the newer press owns the gesture surface.
    cancelLongPressHold(state);
    const now = intrinsicNow();
    const hold = {
        key: event.key,
        target,
        timerId: null as ReturnType<typeof setTimeout> | null,
        fired: false,
        suppressActivation: false,
        startTime: now,
    };
    state.longPressHold = hold;
    const threshold = state.config.longPressThresholdMs;
    hold.timerId = setTimeout(() => {
        // The timer only fires while this record is still the active hold —
        // cancellation clears the timer, and supersession replaces the record.
        if (state.longPressHold !== hold) return;
        fireLongPress(state, handlerId);
    }, threshold);
}

/**
 * Keyup resolution of an active hold. Consumes the keyup whenever a hold
 * existed (the gesture lifecycle is ours end-to-end); passes through
 * untouched when none did, so non-migration behavior is bit-identical.
 */
export function handleKeyUp(event: KeyboardEvent, state: SpatialNavState, handlerId: number): void {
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
        debugLog(log, `long-press activation suppressed: "${hold.key}" was preventDefaulted`);
        return;
    }
    // Focus or connectivity drift since keydown aborts the gesture rather
    // than activating whatever context the input has drifted into.
    if (!hold.target.isConnected || getActiveElement() !== hold.target) {
        debugLog(log, `long-press keyup aborted: target drifted`);
        return;
    }
    setHardwareNavModality(state);
    handleActivationKey(event, state, handlerId);
}

function handleActivationKey(event: KeyboardEvent, state: SpatialNavState, handlerId: number): void {
    const activeElement = getActiveElement();
    if (!activeElement) return;

    let tagName: string;
    try {
        tagName = typeof activeElement.tagName === 'string' ? activeElement.tagName.toLowerCase() : '';
    } catch {
        return; // unreadable active element — no safe activation decision (R17-02)
    }
    const htmlElement = activeElement as HTMLElement;
    const isEditable = isEditableElement(activeElement);

    if (isEditable) return;

    const href = safeGetAttr(activeElement, 'href');
    const role = safeGetAttr(activeElement, 'role');
    const ariaHasPopup = safeGetAttr(activeElement, 'aria-haspopup');
    const ariaExpanded = safeGetAttr(activeElement, 'aria-expanded');

    debugLog(log, `${event.key === ' ' ? 'SPACE' : 'ENTER'} on ${describeElement(activeElement)}`, {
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
    const INTERACTIVE_TOGGLE_SELECTOR =
        'a, button, summary, input, select, [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="option"], [role="switch"], [role="checkbox"], [role="radio"]';
    let actionElement: Element = activeElement;
    try {
        const menuToggle = (activeElement as HTMLElement).closest?.('[aria-haspopup], [aria-expanded]');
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
                } catch {
                    ancestryVerified = false;
                }
            }
            const toggleIsInteractive = intrinsicMatches(menuToggle, INTERACTIVE_TOGGLE_SELECTOR);
            if (
                ancestryVerified &&
                toggleIsInteractive === true &&
                (menuToggle === activeElement || isSafeToggleEscalation(menuToggle, activeElement))
            ) {
                actionElement = menuToggle;
            }
        }
    } catch {
        // ignore
    }

    let actionTag: string;
    try {
        // Guarded per R18-03: the escalated action element is as attacker-
        // controlled as the active element — an unreadable tag degrades to
        // the empty tag (non-native activation path), never escapes.
        actionTag = typeof actionElement.tagName === 'string' ? actionElement.tagName.toLowerCase() : '';
    } catch {
        actionTag = '';
    }
    const actionRole = safeGetAttr(actionElement, 'role');
    const isMenuToggle = isMenuToggleElement(actionElement);

    // Native click is needed for elements that gate behavior on Trusted events:
    // anchors without href, role=button divs/spans, custom interactive elements,
    // or media (lightboxes/players). See NATIVE_CLICK_TAGS.
    const wantsNativeClick =
        (actionTag === 'a' && safeGetAttr(actionElement, 'href') === null) ||
        NATIVE_CLICK_TAGS.has(actionTag) ||
        actionRole === 'button';

    // `browser` (Firefox) and `chrome` (Chromium) may both be undeclared in
    // standalone/test environments — use globalThis lookup so a missing global
    // doesn't throw ReferenceError.
    const g = globalThis as { browser?: { runtime?: BrowserRuntime }; chrome?: { runtime?: BrowserRuntime } };
    const runtimeApi = g.browser?.runtime ?? g.chrome?.runtime;
    const canRequestNativeClick = !!runtimeApi && typeof runtimeApi.sendMessage === 'function';

    if (isMenuToggle) {
        // Call-site containment (R22-05): a close-path failure must not kill
        // the whole activation — the untrusted JS-click fallback is the
        // ordinary outcome for elements without an open menu.
        let didClose: boolean;
        try {
            didClose = tryCloseOpenMenuToggle({
                actionElement,
                state,
                event,
                handlerId,
            });
        } catch {
            didClose = false;
        }
        if (didClose) return;
    }

    const useNativeClick = canRequestNativeClick && wantsNativeClick;

    debugLog(log, `click strategy: ${useNativeClick ? 'NATIVE' : 'JS .click()'}`, {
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
    const actionCenter = clampToViewport(
        actionRect.left + actionRect.width / 2,
        actionRect.top + actionRect.height / 2
    );
    // Routed through the intrinsic hit-test (R21-01): an own fake
    // elementFromPoint on document could substitute a benign in-target hit for
    // the real occluding/frame one at the very entry of the proof.
    let initialHitRaw: Element | null;
    const docHitTest = intrinsicDocumentHitTest();
    try {
        initialHitRaw =
            typeof docHitTest === 'function'
                ? docHitTest.call(document, actionCenter.x, actionCenter.y)
                : document.elementFromPoint(actionCenter.x, actionCenter.y);
    } catch {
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
    const clickTarget =
        isHitWithinTarget(initialHit, actionElement) && !isFrameLikeElement(initialHit)
            ? initialHit
            : actionElement;

    const picked = pickClickPoint(clickTarget);
    const x = picked.x;
    const y = picked.y;

    debugLog(log, 'hit-test', {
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
    const canUseTrustedNativeClick =
        useNativeClick &&
        picked.withinTarget &&
        Number.isFinite(picked.x) &&
        Number.isFinite(picked.y) &&
        !isFrameLikeElement(actionElement) &&
        !isFrameLikeElement(clickTarget) &&
        !isFrameLikeElement(picked.hit);

    if (useNativeClick && !canUseTrustedNativeClick) {
        log.warn('native click suppressed: target point is occluded or untestable; using untrusted JS click');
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
        log.warn('native click suppressed: devicePixelRatio unverifiable; using untrusted JS click');
    }
    // trustedClickReady folds DPR availability into the trusted gate — a
    // derived const so TS's aliased-condition narrowing of runtimeApi and
    // cachedDpr survives into the delivery block.
    const trustedClickReady = canUseTrustedNativeClick && cachedDpr !== null;
    if (trustedClickReady) {
        dispatchHoverPrime(clickTarget, commonOptions);
        if (typeof htmlElement.focus === 'function') htmlElement.focus();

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
            log.warn(
                'native click suppressed: target moved during hover/focus prime; using untrusted JS click'
            );
        }
    }

    if (trustedClickReady && primeRevalidated) {
        debugLog(log, 'requesting native MotionEvent injection');

        // Convert CSS px → physical px for Android MotionEvent. Uses the
        // pre-prime cached value (R22-02) — no page-visible reads after
        // revalidation.
        const dpr = cachedDpr;
        const finalX = x * dpr;
        const finalY = y * dpr;
        debugLog(log, 'native injection request', {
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
            if (
                !Number.isFinite(finalX) ||
                !Number.isFinite(finalY) ||
                finalX < 0 ||
                finalY < 0 ||
                finalX > 100_000 ||
                finalY > 100_000 ||
                physWidth === null ||
                physHeight === null ||
                finalX > physWidth ||
                finalY > physHeight
            ) {
                throw new Error('native click coordinate outside safe bounds');
            }

            const message: SimulateClickMessage = {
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
                        .then((response: unknown) => {
                            debugLog(log, 'background relay success (promise)', response);
                        })
                        .catch((error: unknown) => {
                            clearPendingNativeClick();
                            log.error('background relay failed (promise)', error);
                        });
                }
            } else {
                // Chrome: callback API
                sendMessage(message, (response: unknown) => {
                    const error = runtimeApi.lastError;
                    if (error) {
                        clearPendingNativeClick();
                        log.error('background relay failed (lastError)', error);
                    } else {
                        debugLog(log, 'background relay success (callback)', response);
                    }
                });
            }
        } catch (e) {
            state.pendingNativeClick = null;
            log.warn('native injection unavailable, falling back to JS .click()', e);
            try {
                if (typeof (clickTarget as HTMLElement).click === 'function') {
                    (clickTarget as HTMLElement).click();
                } else {
                    htmlElement.click();
                }
            } catch {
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
        if (typeof (clickTarget as HTMLElement).click === 'function') {
            (clickTarget as HTMLElement).click();
        } else {
            htmlElement.click();
        }
    } catch {
        htmlElement.click();
    }

    applyClickFeedback(state, htmlElement);
    event.preventDefault();
    event.stopPropagation();
}

interface MouseEventOptions {
    bubbles: boolean;
    cancelable: boolean;
    view: Window;
    clientX: number;
    clientY: number;
    buttons: number;
    detail: number;
}

interface PointerEventOptions extends MouseEventOptions {
    pointerId: number;
    pointerType: string;
    isPrimary: boolean;
    button: number;
    pressure: number;
}

function dispatchHoverPrime(target: Element, opts: MouseEventOptions): void {
    if (typeof PointerEvent === 'function') {
        const pointerHover: PointerEventOptions = {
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

function dispatchFullPointerSequence(
    target: Element,
    activeElement: HTMLElement,
    opts: MouseEventOptions
): void {
    if (typeof PointerEvent === 'function') {
        const pointerBase: PointerEventOptions = {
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
    if (typeof activeElement.focus === 'function') activeElement.focus();
    target.dispatchEvent(new MouseEvent('mouseup', opts));

    if (typeof PointerEvent === 'function') {
        const pointerUp: PointerEventOptions = {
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

function applyClickFeedback(state: SpatialNavState, activeElement: HTMLElement): void {
    if (!state.overlay) return;
    state.overlay.classList.remove('click-animate');
    void state.overlay.offsetWidth; // force reflow so the animation restarts
    state.overlay.classList.add('click-animate');
    const pressedClassWasPresent = activeElement.classList.contains('spatnav-pressed');
    markInternalAttributeMutation(activeElement, 'class');
    activeElement.classList.add('spatnav-pressed');
    setTimeout(() => {
        if (state.overlay) state.overlay.classList.remove('click-animate');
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
export function attachScrollListener(state: SpatialNavState): void {
    const config = state.config;

    if (config.observeScroll === false) {
        debugLog(log, 'scroll listener disabled by config');
        return;
    }
    if (state.scrollListenerAttached) {
        debugLog(log, 'scroll listener already attached');
        return;
    }

    const scrollPositions = new WeakMap<Window | Element, { scrollY: number; scrollX: number }>();
    let scrollTimer: number | null = null;

    window.addEventListener(
        'scroll',
        (event) => {
            // This listener is singleton-per-state (`state.scrollListenerAttached`
            // is never reset on same-world re-init), so it deliberately reads the
            // live state id: same-world re-stamping keeps the singleton active,
            // while a cross-world stale closure retains its old id and stays inert.
            if (!isCurrentInstall(state.handlerId)) return;
            if (state.config.observeScroll === false) return;
            if (scrollTimer) return;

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

                let currentScrollY: number;
                let currentScrollX: number;
                if (target === window) {
                    currentScrollY = window.scrollY;
                    currentScrollX = window.scrollX;
                } else if ((target as Element).scrollTop !== undefined) {
                    currentScrollY = (target as Element).scrollTop;
                    currentScrollX = (target as Element).scrollLeft;
                } else {
                    scrollTimer = null;
                    return;
                }

                const hadCachedPosition = scrollPositions.has(target as Window | Element);
                const cached = scrollPositions.get(target as Window | Element) || {
                    scrollY: currentScrollY,
                    scrollX: currentScrollX,
                };
                const deltaY = Math.abs(currentScrollY - cached.scrollY);
                const deltaX = Math.abs(currentScrollX - cached.scrollX);
                scrollPositions.set(target as Window | Element, {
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
                    const active = getActiveElement() as HTMLElement | null;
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
                            debugLog(
                                log,
                                `scroll listener: update dY=${deltaY} dX=${deltaX} rectT=${rect.top.toFixed(1)} VPh=${window.innerHeight} suppressed=${state.overlaySuppressed} active=${safeTagWithId(active)}`
                            );

                            scheduleOverlayUpdate(active, state);
                        }
                    } else {
                        debugLog(
                            log,
                            `scroll listener: NO active focusable hasActive=${!!active} currentIndex=${state.currentIndex}`
                        );
                    }
                }

                scrollTimer = null;
            });
        },
        {
            capture: true, // Catch overflow:auto sub-scrollers in capture phase
            passive: true, // Don't block scrolling
        }
    );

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
export function attachHandlers(state: SpatialNavState): void {
    if (state.handlersAttached) {
        debugLog(log, 'state already has handlers, skipping');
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
    const existingCounter =
        Number.isFinite(parsedCounter) && parsedCounter >= 0 && parsedCounter < 1_000_000 ? parsedCounter : 0;
    const newCounter = existingCounter + 1;
    try {
        document.documentElement.setAttribute(HANDLER_COUNTER_ATTR, String(newCounter));
    } catch {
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
    const unknownFocusRecovery = new WeakSet<Element>();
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
    window.addEventListener(
        'keydown',
        function (e) {
            if (!isCurrentInstall(capturedHandlerId)) {
                return;
            }
            handleKeyDown(e, state);
        },
        true
    );

    // Long-press keyup resolution (v3.3.0 R2). Attached unconditionally like
    // keydown; the handler itself no-ops unless a hold is active, so
    // non-migration installations see bit-identical behavior.
    window.addEventListener(
        'keyup',
        function (e) {
            if (!isCurrentInstall(capturedHandlerId)) {
                return;
            }
            handleKeyUp(e, state, capturedHandlerId);
        },
        true
    );

    // Long-press cancellation triggers that arrive as their own events:
    // focus moving anywhere (the 'focus' listener below covers focusin
    // semantics in capture phase), blur of the held element, and page
    // visibility loss. Each is cheap and idempotent — cancelLongPressHold
    // no-ops when no hold exists.
    window.addEventListener(
        'blur',
        function (e) {
            if (!isCurrentInstall(capturedHandlerId)) return;
            if (state.longPressHold && e.target === state.longPressHold.target) {
                cancelLongPressHold(state);
            }
        },
        true
    );
    document.addEventListener('visibilitychange', function () {
        if (!isCurrentInstall(capturedHandlerId)) return;
        if (document.hidden) {
            cancelLongPressHold(state);
        }
    });

    window.addEventListener(
        'focus',
        function (e) {
            // Synthetic focus events are page-controlled and must not be able
            // to force repeated full DOM rescans through the extension.
            if (e.isTrusted === false) return;
            if (!isCurrentInstall(capturedHandlerId)) return;
            const target = e.target;
            if (target === window || target === document) return;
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
            const targetElement = (getActiveElement() as HTMLElement | null) ?? (target as HTMLElement);
            let targetIndex = state.focusableElements.indexOf(targetElement);
            const recoveryAllowed =
                (state.dirty || !unknownFocusRecovery.has(targetElement)) &&
                (state.dirty || focusRecoveryMisses < MAX_FOCUS_RECOVERY_MISSES);
            if (
                targetIndex === -1 &&
                recoveryAllowed &&
                now !== null &&
                now - (state.lastRefreshTime || 0) > REFRESH_THROTTLE_MS
            ) {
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
                } else {
                    focusRecoveryMisses = 0;
                }
            }
            // Tapping or programmatically moving focus must not leave the
            // spatial index pointed at the previous element; chevron previews
            // and the next directional press are relative to the actual focus.
            if (targetIndex !== -1) state.currentIndex = targetIndex;
            scheduleOverlayUpdate(targetElement, state);
        },
        true
    );

    attachScrollListener(state);

    state.handlersAttached = true;
}
