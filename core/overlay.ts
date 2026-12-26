/**
 * Overlay management for GeckoView Spatial Navigation System
 *
 * Creates and manages Shadow DOM overlay for visual focus indicators.
 * Includes main focus overlay and directional preview elements.
 */

import type { SpatialNavConfig } from './config';
import { safeTagWithId } from '../utils/json';
import type { SpatialNavState } from './state';
import { calculateVisualRect } from './geometry';
import { formatRuntimeLabel } from '../utils/runtime';
import { createLogger, DEBUG, debugLog } from '../utils/logger';
import { isCurrentInstall } from '../utils/installation';
import { getBoundedTextContent } from '../utils/dom-walk';

const log = createLogger('Overlay');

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
function isDebugActive(): boolean {
    if (!DEBUG) return false;
    if (typeof window === 'undefined') return false;
    const w = window as { SPATIAL_NAV_DEBUG?: boolean; flutterSpatialNavDebug?: boolean };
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

interface RGB {
    r: number;
    g: number;
    b: number;
}

const MAX_LAYER_Z_INDEX = 2_147_483_644; // CSS max minus headroom for label/HUD layers.

function clampConfigNumber(value: unknown, min: number, max: number, fallback: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    return Math.min(Math.max(value, min), max);
}

function overlayZIndex(config: SpatialNavConfig): number {
    return clampConfigNumber(config.overlayZIndex, 1, MAX_LAYER_Z_INDEX, MAX_LAYER_Z_INDEX);
}

function safeAreaMargin(config: SpatialNavConfig | undefined): number {
    return clampConfigNumber(config?.safeAreaMargin, 0, 200, 0);
}

function outlineWidth(config: SpatialNavConfig): number {
    return clampConfigNumber(config.outlineWidth, 1, 20, 3);
}

function outlineOffset(config: SpatialNavConfig): number {
    return clampConfigNumber(config.outlineOffset, 0, 50, 3);
}

/**
 * Ensure CSS styles are injected into document head.
 * Removes default focus outlines since Shadow DOM provides visual indicator.
 */
export function ensureStyles(_config: SpatialNavConfig): void {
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
export function refreshOverlayConfig(config: SpatialNavConfig, state: SpatialNavState): void {
    const host = state.overlayHost;
    if (!host) return;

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
export function ensureOverlay(config: SpatialNavConfig, state: SpatialNavState): void {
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
        state.overlay = overlayRef as HTMLElement;
        updateRuntimeLabel(state);
        updateDebugHud(state);
    } else {
        log.error('failed to get overlay reference from shadow DOM');
    }
    if (host.shadowRoot) {
        const previewRef = host.shadowRoot.getElementById('focus-preview-layer');
        if (previewRef) {
            state.previewLayer = previewRef as HTMLElement;
            // The old preview children were removed with the old host. Do not
            // leave references to detached nodes for ensurePreviewElements().
            state.previewElements = null;
        }
    }
    state.overlayHost = host;
}

function updateRuntimeLabel(state: SpatialNavState): void {
    if (!state.overlay) return;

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

function updateDebugHud(state: SpatialNavState): void {
    const shadow = state.overlayHost?.shadowRoot;
    if (!shadow) return;

    const hud = shadow.getElementById(debugHudId) as HTMLElement | null;
    if (!hud) return;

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

function safeAttrString(element: HTMLElement, name: string): string | null {
    // getAttribute is attacker-overridable per element (R17-09): a throwing or
    // non-string return degrades to absent rather than breaking .slice/.trim.
    try {
        const v: unknown = element.getAttribute(name);
        return typeof v === 'string' ? v : null;
    } catch {
        return null;
    }
}

function getElementLabelText(element: HTMLElement): string {
    // Every attribute source is capped BEFORE use, not just after: this debug
    // path still runs on low-power hardware, and multi-megabyte attribute
    // strings are attacker-controlled input.
    const ATTR_TEXT_MAX = 256;

    const ariaLabel = safeAttrString(element, 'aria-label')?.slice(0, ATTR_TEXT_MAX).trim();
    if (ariaLabel) return ariaLabel;

    const ariaLabelledBy = safeAttrString(element, 'aria-labelledby')?.slice(0, 512).trim();
    if (ariaLabelledBy) {
        const ids = ariaLabelledBy.split(/\s+/).filter(Boolean).slice(0, 8);
        for (const id of ids) {
            const labelEl = document.getElementById(id);
            // Bounded extraction even though this path is debug-gated: debug
            // builds run on the same low-power hardware, and full textContent
            // materialization turned every focus move into a multi-megabyte
            // copy when labels pointed at a huge container.
            if (!labelEl) continue;
            const text = getBoundedTextContent(labelEl, 256, 64).trim();
            if (text) return text;
        }
    }

    const title = safeAttrString(element, 'title')?.slice(0, ATTR_TEXT_MAX).trim();
    if (title) return title;

    const alt = safeAttrString(element, 'alt')?.slice(0, ATTR_TEXT_MAX).trim();
    if (alt) return alt;

    const text = getBoundedTextContent(element, 256, 64).replace(/\s+/g, ' ').trim();
    if (text) return text;

    const role = safeAttrString(element, 'role')?.slice(0, 64).trim();
    if (role) return role;

    try {
        return typeof element.tagName === 'string' ? element.tagName.toLowerCase() : '';
    } catch {
        return '';
    }
}

function truncateLabel(text: string, maxChars: number): string {
    if (!text) return '';
    const normalized = text.replace(/\s+/g, ' ').trim();
    if (normalized.length <= maxChars) return normalized;
    return normalized.slice(0, Math.max(0, maxChars - 1)).trimEnd() + '…';
}

function updateFocusLabel(
    state: SpatialNavState,
    focusedElement: HTMLElement,
    overlayRect: { left: number; top: number; width: number; height: number }
): void {
    const shadow = state.overlayHost?.shadowRoot;
    if (!shadow) return;

    const label = shadow.getElementById(overlayLabelId) as HTMLElement | null;
    if (!label) return;

    /* c8 ignore next */ // production bundles fold the build-time DEBUG gate to a literal early return
    if (!isDebugActive()) {
        label.classList.remove('visible');
        return;
    }

    const textEl = label.querySelector('.sn-label-text') as HTMLElement | null;
    const runtimeEl = label.querySelector('.sn-label-runtime') as HTMLElement | null;
    const suppressedEl = label.querySelector('.sn-label-suppressed') as HTMLElement | null;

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
    const maxWidth = Math.min(
        Math.max(120, overlayRect.width - inset * 2),
        Math.max(120, (window?.innerWidth ?? 0) - safe * 2 - inset * 2)
    );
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
function clampByte(n: number, fallback: number): number {
    if (!Number.isFinite(n)) return fallback;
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
function parseColor(color: string | undefined, fallback: RGB = { r: 21, g: 101, b: 192 }): RGB {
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
        } else if (hex.length === 6) {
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
export function generateShadowCSS(config: SpatialNavConfig): string {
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

interface OverlayRenderBox {
    left: number;
    top: number;
    width: number;
    height: number;
    fullyOffViewport: boolean;
}

const MAX_OFFSCREEN_PX = 100_000;

function isFiniteRect(rect: DOMRect): boolean {
    return (
        Number.isFinite(rect.left) &&
        Number.isFinite(rect.top) &&
        Number.isFinite(rect.right) &&
        Number.isFinite(rect.bottom) &&
        Number.isFinite(rect.width) &&
        Number.isFinite(rect.height)
    );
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
function computeOverlayRenderBox(rect: DOMRect, config: SpatialNavConfig): OverlayRenderBox | null {
    if (!isFiniteRect(rect)) return null;

    const width = outlineWidth(config);
    const offset = outlineOffset(config);
    const outlineExtent = width + offset;
    const clampedLeft = Math.max(-outlineExtent, rect.left);
    const clampedTop = Math.max(-outlineExtent, rect.top);
    const clampedRight = Math.min(window.innerWidth + outlineExtent, rect.right);
    const clampedBottom = Math.min(window.innerHeight + outlineExtent, rect.bottom);
    const fullyOffViewport = clampedRight <= clampedLeft || clampedBottom <= clampedTop;
    const clampOffscreen = (value: number): number =>
        Math.min(Math.max(value, -MAX_OFFSCREEN_PX), MAX_OFFSCREEN_PX);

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
export function showOverlay(element: HTMLElement | null, state: SpatialNavState, pulse = false): void {
    if (!state.overlay || !element) {
        if (state.overlay) {
            state.overlay.classList.remove('visible');
        }
        setHostRing(state, false);
        const shadow = state.overlayHost?.shadowRoot;
        const label = shadow?.getElementById(overlayLabelId) as HTMLElement | null;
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
    const effectiveRadius = borderRadius && borderRadius !== '0px' ? borderRadius : '8px';

    const config = state.config;
    const renderBox = computeOverlayRenderBox(rect, config);
    if (!renderBox) {
        log.warn('showOverlay: non-finite visual rect — hiding overlay');
        overlay.classList.remove('visible');
        updateDebugHud(state);
        return;
    }
    const {
        left: renderLeft,
        top: renderTop,
        width: renderWidth,
        height: renderHeight,
        fullyOffViewport,
    } = renderBox;

    debugLog(
        log,
        // id sliced before interpolation (R13-03): the template string is
        // constructed per positioning pass in the shipped debug bundle
        // before the level check — a multi-megabyte id would copy per call.
        `overlay positioned on ${safeTagWithId(element)}`,
        {
            L: rect.left.toFixed(1),
            T: rect.top.toFixed(1),
            W: rect.width.toFixed(1),
            H: rect.height.toFixed(1),
        }
    );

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
    const jumped =
        overlayWasHidden ||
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
        width: renderWidth,
        height: renderHeight,
    });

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
                if (state.activeResizeObserver === ro) state.activeResizeObserver = null;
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
                if (!renderBox) return;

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
export function setHostModality(modality: 'touch' | 'hardware-nav'): void {
    const host = document.getElementById(overlayHostId);
    if (host) {
        host.setAttribute('data-modality', modality);
    }
}

/** Mark trusted hardware navigation in state and on the host CSS gate. */
export function setHardwareNavModality(state: SpatialNavState): void {
    state.lastReportedModality = 'hardware-nav';
    setHostModality('hardware-nav');
}

/** Stamp ring visibility onto the overlay host (see `setHostModality`). */
function setHostRing(state: SpatialNavState, visible: boolean): void {
    const host = state.overlayHost || document.getElementById(overlayHostId);
    if (host) {
        host.setAttribute('data-ring', visible ? 'visible' : 'hidden');
    }
}

/**
 * Hide the focus overlay.
 */
export function hideOverlay(state: SpatialNavState): void {
    if (state.overlay) {
        state.overlay.classList.remove('visible');
    }
    setHostRing(state, false);
    if (state.activeResizeObserver) {
        state.activeResizeObserver.disconnect();
        state.activeResizeObserver = null;
    }
    const shadow = state.overlayHost?.shadowRoot;
    const label = shadow?.getElementById(overlayLabelId) as HTMLElement | null;
    if (label) {
        label.classList.remove('visible');
    }
    updateDebugHud(state);
}
