# Changelog

All notable changes to the Spatial Navigation for GeckoView extension will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [3.4.0] — 2026-12-28

### Added

- **Modality-aware engagement control plane with authenticated native-port `engage`.** Hosts that swallow the first hardware press while entering web content no longer lose it blindly: the extension now distinguishes touch from hardware navigation, gates spatial engagement on modality and visibility, and accepts an authenticated `engage` command over the native port — the command attests hardware input and asks the extension to engage focus without relying on a page-dispatchable DOM bridge event. The control plane rides a background-owned probe-locked `connectNative` port with per-frame pipe rebroadcast, the first genuinely bidirectional host→page channel on GeckoView's extension-level delegate architecture. Port lifecycle is subscriber-scoped (teardown when the last frame pipe dies, reopen on subscriber arrival), post-restart control-plane recovery re-primes through pipe-reconnect init, and connectivity proof is probationary: neither `runtime.connect` nor `connectNative` returning a port proves peer health, so only a port surviving the 5s identity-checked stability dwell flattens the reconnect backoff — a crash-looping host peer converges to the retry cap instead of minimum-delay retries forever.
- **Host-configurable direct session transport for input attribution.** New `preferDirectNativeTransport` config key: multi-view hosts can now route input messages (`simulateClick`/`focusExit`) to the owning view, which is impossible through the background relay because the relay reaches the extension-level delegate with no `sender.session` attribution. The key is host trust-domain configuration — honored only in the trusted native runtime patch channel, never in page-supplied `spatialNavConfig`, and merged over the constructor opt-in per send. Security polarity is fail-safe in both directions: a page enabling the flag only adds attribution, and a page disabling it degrades its own input to refused-unattributed at strict hosts rather than gaining anything. Runtime opt-out is honored live (established direct ports stay open for inbound traffic while outbound reroutes to the relay). The two enablement paths and their bootstrap contract — static opt-in for session-delegate-only hosts, runtime opt-in via `configUpdate` for hosts registering both delegate levels — are documented in the README.

### Changed

- **Fail-safe modality visibility gating.** `visibilityMode` now defaults to `'hardware-nav-only'`; touch input can no longer repaint the spatial-navigation ring or chevrons merely because a wrapper-injected CSS gate was blocked by page CSP. The extension stamps `data-modality`/`data-ring` on its overlay host, gates overlay painting in its own compartment, hides ring/previews on every trusted pointer, and preserves `visibilityMode: 'always'` as the explicit leanback/D-pad-only opt-out. Trusted host-native key input and validated native-port `navigate` commands engage hardware modality; page-synthetic key events remain rejected by the input trust boundary.

### Fixed

- **Typed native rejections surface instead of hiding in delivery success.** The relay already forwarded native resolutions verbatim in `nativeUser`, but the adapter only ever checked `success` — a typed rejection such as `unrouted_input` (the host's fail-closed signal when no unique view accepts actuation input) was invisible exactly where operators look for dropped input. Both transports — the direct `sendNativeMessage` path and the relay `nativeUser` path — now inspect resolutions through a shared observer. Semantics are precise: a resolved send still proves delivery, so the reconnect-backoff reset stands (the host answered); the observer only logs, never throws, because semantic refusal is not a transport failure and rejected input must never be replayed into failover. Logged values are host-contract typed constant strings, never user content.
- **Native vertical range inputs no longer have reversed D-pad behavior.** `input[type=range]` orientation detection now follows the engine's rendered axis: Gecko honors physical `orient` values and resolves logical/default axes against vertical/sideways CSS writing modes, while modern engines without the Gecko-only attribute use writing modes (plus legacy `slider-vertical` appearance). No `aria-orientation` is required. Arrows on the native control's real value axis pass through while cross-axis arrows remain spatial navigation; custom `role=slider` controls continue to use `aria-orientation`, and spinbuttons remain vertical by platform convention.

## [3.3.0] — 2026-12-26

Post-3.2.0 hardening, tooling, documentation, and v3.3.0 remote ergonomics (R1+R2, additive and backward-compatible — both features are inert unless input carries `repeat: true` or the host opts into `longPressThresholdMs`).

### Added

- **Repeat discrimination (v3.3.0 R1).** Key events carrying the platform's held-key attestation (`KeyboardEvent.repeat === true`) now bypass the 50ms rapid-repeat suppression. Genuine held-key input — the dominant input frequency of a handheld D-pad remote, firing every 25–50ms — previously stuttered at half rate as the suppression alternately swallowed the stream. The `repeat === false` burst suppression is unchanged: synthetic events never reach it (dropped upstream as untrusted), so the residual bound covers trusted-channel amplification (hardware bounce, host duplicate dispatch, injected-but-trusted streams). The dt===0 coalesced-clock hole is closed in the same change per the PRD sequencing constraint: same-tick duplicates are now suppressible, safe to do only because genuine repeats are immune via the discrimination. See `docs/prd/0001-media-launcher-playback-roadmap.md` R1 for the full trust adjudication.
- **Long-press gesture surface (v3.3.0 R2).** New `longPressThresholdMs` config (default `0` = disabled; positive values floor at 200, ceiling 3000). When enabled, activation-key handling migrates from keydown to keyup so a hold can be measured; crossing the threshold dispatches a cancellable `spatialNavigationLongPress` CustomEvent (bubbles; `detail: {key, duration, target}`) once per hold at the focused element. A `preventDefault()`ed event suppresses keyup activation (the page owns the outcome); an unhandled long-press degrades to ordinary activation. Cancellation triggers — focus moving, blur of the held element, `visibilitychange`, Escape/BrowserBack keydown, DOM disconnect of the target, installation supersession — abort the gesture without firing or activating. Null-clock polarity: when no honest monotonic reading exists, detection falls back to ordinary keydown activation rather than bricking the input path.
- **Axis-scoped focus-group containment (v3.3.0 R3).** The `boundary` enum gains `contain-x` and `contain-y`: axis-scoped containment confines movement on one axis while leaving the cross axis free — the canonical rail contract (contained horizontally, free to exit vertically). Resolution is direction-aware everywhere containment is consumed: candidate scoping, wrap blocking, and `canExit` all consult the movement axis, with a shared frozen `VALID_BOUNDARY_MODES` set backing the constructor, specified-options tracking, and the attribute parser so the declarative markup path cannot drift from the programmatic one. See `docs/rails.md` for the canonical rail markup contract.
- **Resting-element recovery (v3.3.0 R4).** New `focusRestingElement` config (string selector, default `''` = disabled): where focus rests when no other recovery path is valid — e.g. the playback surface root after a transport overlay hides. Consulted after position-hint recovery and before the generic fallback (the precedence rationale is documented in `navigation/movement.ts`: hint expiry is shorter than overlay idle timers, so resting is the first live candidate for the overlay lifecycle). Selectors are validated — 128-char cap, the hardened complexity scanner, extension-chrome exclusion — and eligibility is checked at use time, degrading to ordinary recovery rather than stranding focus. Recovery remains lazy per the adjudicated contract: the invalidating keypress recovers AND navigates in one dispatch, so there is no dead first press.
- **Slider pass-through and playback input contract (v3.3.0 R6).** Arrow keys on a focused `input[type=range]`, `role=slider`, or `role=spinbutton` now pass through unconsumed on the control's value axis — a native seek bar can finally receive the Left/Right that IS its seek operation (UC3 was impossible). The cross axis still navigates away, `aria-orientation="vertical"` inverts the value axis, and spinbuttons default to vertical. Pass-through is evaluated before rapid-repeat suppression, so input the extension does not own is never even rate-limited. Media-key non-interception and the Back-key memory contract are documented in `docs/rails.md`.
- **Media-launcher reference fixture (v3.3.0 R5).** `e2e/fixtures/launcher.html` is the sprint's regression-proof artifact: three rails (LTR, RTL, and a virtualization swap lane with recycled element identities), a playback detail surface with CSS-hidden and rapid-cycling overlay stress shapes, a native range seek bar, long-press context surface, and media-key/Alt-chord non-interception witnesses — using only the public API, the integrator-effort acceptance criterion. The real-browser e2e suite (`e2e/launcher.spec.ts`) covers all R1–R4/R6 acceptance tests and is mutation-proven end-to-end: parser reversion, resting neutering, and slider neutering each fail their discriminating tests against the built bundle.
- **Real-browser latency harness.** `launcher.html` instruments keypress-to-focus-paint latency pipeline-side (window-capture keydown before the extension's own listener — the only registration point that survives `stopImmediatePropagation` on consumed keys — plus focusin and double-rAF paint approximation). The spec collects percentile distributions; catalog-density targets are 5.0 scope per the PRD. Reference measurement on the fixture rails: p50 ≈ 25ms, p95 ≈ 33ms (frame-bound by the double-rAF floor).

### Security

- **Compile-time relay-type guard.** `SimulateClickMessage` now extends the `OutboundMessage` union, so omitting a new outbound type from the `OUTBOUND_MESSAGE_TYPES` allowlist fails type-checking instead of being silently dropped by the background relay at runtime.
- **Fully bounded element-scoped DOM scans.** The last page-scanning paths that still materialized a full match list now use the shared budget-bounded `walkElementsBounded` walker instead of `querySelectorAll`: the element-rooted scans in `utils/dom.ts` and the media-shrink scan in `core/geometry.ts` (`calculateVisualRect`). The walker was extracted to `utils/dom-walk.ts` so `core/geometry.ts` can share it without an import cycle. No discovery path now builds an unbounded NodeList from page-controlled DOM.
- **Auto-init gated at build time.** The content script's auto-initialization is now gated on build-time `NODE_ENV` (folded out of the production bundle) rather than a page-reachable `__SPATNAV_NO_AUTO_INIT__` global, removing a page-controllable toggle over the extension's startup.
- **Runtime IPC schema validation.** Native outbound messages are normalized through `messaging/schema.ts`: unknown keys are dropped, message types/directions/modalities are allowlisted, coordinates/timestamps/strings are bounded, and debug objects are depth/key/array/size bounded before copying. Inbound native commands are type-checked before dispatch.
- **Trusted-click confused-deputy hardening.** Native `simulateClick` injection is used only when a viewport hit-test proves the selected point belongs to the target (or a descendant); occluded or untestable points fall back to ordinary untrusted DOM activation. Device-pixel-ratio and physical-coordinate inputs are finite-range validated.
- **Input/event amplification guards.** Synthetic key, focus, pointer, and host-bridge events cannot trigger privileged behavior. Focus-driven rescans are limited to unknown focus targets and throttled; repeated page-initiated focus cycling cannot turn every animation frame into four directional scoring passes; host-bridge CustomEvents are rate-limited; mutation buffering is capped and cannot be starved forever by a continuously mutating page.
- **Reduced frame injection surface.** The native-messaging-capable content script is limited to top-level frames (`all_frames: false`) rather than every embedded iframe.
- **Dependency audit gate.** `npm run audit:check` now fails on any unreviewed vulnerability instead of silently accepting all moderate findings. The two known TypeDoc/minimatch moderate advisories are narrow, exact exceptions; any new advisory, severity, dependency path, or compatible fix fails the gate for review.
- **Reserved-node normalization.** The accessibility announcer (`#spatnav-announcer`) is normalized even when reusing a pre-existing node, so a page-precreated element at the reserved extension id cannot strip its live-region semantics or visually expose announcement content.

### Fixed

- **Page configuration invisible in real WebExtension installs (the Xray defect).** In Gecko, content scripts see the page window through Xray vision, which hides page-defined expandos — so `window.spatialNavConfig` set by the host page never reached the extension when installed as a real WebExtension: `longPressThresholdMs`, `focusRestingElement`, presets, every page-provided option silently no-oped (same-world script inclusion never exposed the boundary). Configuration is now resolved through `window.wrappedJSObject` where present, with merged values written back to both worlds, and runtime/native patches folded in from extension-owned memory. Mutation-proven regression coverage; validated end-to-end on-device in the ATV soak (`longPressThresholdMs: 250` armed measured holds with readable event detail).

### Changed

- **Supply-chain & release tooling.** Added OpenSSF Scorecard and dependency-review CI workflows (with a Scorecard badge in the README), and a `scripts/release.mjs` helper that bumps every version site, dates this changelog, syncs the lockfile + manifest, and rebuilds bundles.
- **TypeScript strictness.** Enabled `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes` and updated source/tests accordingly. Corrected `PartialSpatialNavConfig` so nested `iframeSupport`/`focusGroups` patches are genuinely partial.
- **Runtime config source of truth.** After initialization, scoring and CSS-navigation decisions read the validated state config rather than mutable global config. Native `configUpdate` payloads are revalidated, deep-merged one level for nested objects, copied into state, and trigger a bounded focusables rescan so scan-affecting keys take effect immediately.
- **Focus-group correctness.** `focusGroups.enabled` is now meaningful and defaults to `true` as documented; `enabled: false` suppresses attribute discovery/membership. `boundary=contain` uses the group's DOM container boundary, so nested child-group members inside the container remain reachable while outside elements stay blocked. The documented `enterMode=last` spelling is accepted in addition to the legacy `enter=last`.
- **Messaging reconnect correctness.** Reconnect backoff is reset only by evidence of native connectivity, not merely by a local `connect()` call, making the six-attempt cap effective when no host is registered. Explicit background-relay `success: false` responses requeue messages instead of silently dropping them.
- **Focus tracking correctness.** Trusted focus events synchronize `state.currentIndex` to the actual focused element before overlay/preview work, preventing stale directional state after touch or programmatic focus changes.
- **Pre-init config assignment race closed.** Initialization now runs on `DOMContentLoaded` while the document is still loading (falling back to a one-task yield for post-load injection). A bare `setTimeout(0)` was insufficient: the HTML parser may yield to the event loop after executing a synchronous external script, so the zero-timer could fire before the immediately-following inline `<script>` — the documented integration pattern — causing `window.spatialNavConfig` assignments to be silently ignored (verified against Chromium with a regression-tested e2e fixture).
- **Production diagnostic volume.** The `suppressOverlay` operational warning is now throttled (1s minimum interval), matching the existing `scheduleOverlayUpdate` throttle, so edge-exit loops cannot flood the console in release builds.
- **Debug bundle budget recalibration.** The unminified debug bundle budget was raised 380K→450K after verifying the growth (327K→419K vs git HEAD) is fully explained by the hardening/feature additions themselves — the TypeScript source tree is now larger than the bundle it produces, and each module appears exactly once. Production budgets were unchanged and still pass.
- **Dependency/toolchain updates.** Updated Playwright, TypeScript, ESLint, Rollup, tsx, happy-dom, c8, serve, and terser; retained narrow lockfile overrides for reviewed transitive advisories. Bundle budgets were deliberately raised only for the schema-validated background relay and the unminified debug bundle.

### Documentation

- **Published API reference.** The TypeDoc API reference is now generated and deployed to GitHub Pages on every push to `main` (`.github/workflows/docs.yml`), linked from the README and docs index. The docs build is warning-free.
- **Architecture & ADRs.** Added [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) (component map, the two outbound message paths, native-host selection, trust boundaries) and [`docs/adr/0001-commit-built-bundles.md`](docs/adr/0001-commit-built-bundles.md) (rationale for committing built bundles).
- **Host input contract and validation record.** [`docs/rails.md`](docs/rails.md) now carries the empirically validated input contract: keycode→key translation per surface, the Android Back/Escape filtering rule, the trusted-input requirement for both host integration shapes (raw platform delivery vs consume-and-re-inject with repeat-count fidelity), Android-view-focus delivery preconditions, and repeat-fidelity requirements. [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md) documents the config channel per install shape, and [`docs/atv-checkpoint-validation.md`](docs/atv-checkpoint-validation.md) records the on-device ATV validation lane — including the full both-host soak matrix (held-key traversal, long-press, overlay lifecycle, seek pass-through) that gated this release.

## [3.2.0] — 2026-06-05

A security-hardening release plus multi-host support. No breaking changes to web-page API; the only removal is the **debug API in production builds** (see Security). All changes are additive for host integrators.

### Added

- **`react-native-geckoview` host support.** Native messaging now targets a hard-coded allowlist — `flutter_geckoview` and `react-native-geckoview` — selected at runtime by probe-and-lock (the first host that responds is reused for the session). A single bundle works under either host with no configuration. New `messaging/native-app-ids.ts` (frozen allowlist) and `messaging/native-host.ts` (`createNativeSender` probe-and-lock helper, shared by `background.ts` and `messaging/geckoview.ts`). The allowlist is compile-time only and never read from page input, preserving the `d23e1ab` anti-rerouting guarantee.

### Security

- **Focus-group prototype-chain DoS (MEDIUM).** A page with `data-focus-group="__proto__"` (or `constructor`, `hasOwnProperty`, …) made `state.focusGroups[id]` resolve to an inherited `Object.prototype` member; the truthy result skipped group creation and then threw an uncaught `TypeError` on `group.addMember`, aborting **every** keypress and disabling spatial navigation for the page. `state.focusGroups` is now a null-prototype map (`Object.create(null)` in `core/state.ts` and `utils/dom.ts`).
- **Debug API removed from production bundle (MEDIUM).** `initDebugApi` (which installs page-callable `window.spatialNavDebug` / `flutterFocusDebug` and writes focused-element descriptions into `document.title`) is now gated behind build-time `DEBUG` in `main.ts`, matching the existing `core/overlay.ts` HUD gate. Terser strips it from release builds; it remains available in the debug bundle.
- **IPC boundary hardening (defense-in-depth).** The background relay now drops messages whose `type` is not a known `OUTBOUND_MESSAGE_TYPES` value and rejects a definitively foreign `sender`; relay logs now carry the message **type** only, not full message/response bodies. The GeckoView adapter validates inbound native-port messages with an `isInboundMessage` type guard before dispatch.

### Changed

- **Supply-chain hygiene.** Removed the redundant, unmaintained `yarn.lock`; `package-lock.json` (used by `npm ci` in CI) is the single source of truth. Added a CI bundle-freshness gate (`git diff --exit-code -- extension/` after build) so the committed extension bundles cannot drift from source, and pinned the third-party `softprops/action-gh-release` Action to a commit SHA.
- **Bounded DOM scans.** Every page-scanning path in `utils/dom.ts` — `findFocusablesDeep` (shadow), the non-shadow `refreshFocusables` scan, the iframe-support scan, `getSnapPoints`, and `detectVirtualContainers` (virtual-scroll sentinel setup) — now walks the DOM lazily via a shared, budget-bounded walker (`walkElementsBounded`) instead of `querySelectorAll` / `slot.assignedElements`, and the focusable-candidate list is capped before the per-node `getComputedStyle` pass. A hostile page can no longer force a full DOM enumeration or match-list allocation on any of these paths.
- **Pruned never-implemented outbound message types.** `focusChange`, `tabClosed`, `extensionInstalled`, and `extensionUpdated` were declared in the protocol surface but never sent by the extension nor handled by any host. The live extension→native types are now exactly `spatialNavInit`, `focusExit`, `inputModalityChange`, and `simulateClick`.

### Documentation

- Slimmed the README: the safe-range clamping reference moved to a new [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md) and the library comparison to [`docs/COMPARISON.md`](docs/COMPARISON.md), with a new [`docs/README.md`](docs/README.md) index. Synced the README feature list, migration notes, and `SECURITY.md` supported-versions table with this release, and corrected the build-script descriptions, bundle sizes, and `CONTRIBUTING.md` coverage thresholds.

## [3.1.0] — 2026-05-15

A feature release focused on input-modality awareness, smarter boundary behavior, and visual-rect accuracy on real-world sites. **One default behavior change**: `boundaryScrollBehavior` now defaults to `'scroll'` (was effectively `'exit'` in 3.0.x). Set `boundaryScrollBehavior: 'exit'` in `window.spatialNavConfig` to preserve the legacy behavior. All other changes are additive.

### Added

- **Input modality watcher** (`core/modality_watcher.ts`). The extension now owns pointer/touch detection: it listens for trusted `pointerdown`/`touchstart` and posts `inputModalityChange` to the native host whenever the user transitions between hardware D-pad/arrow and touch. Replaces the host-app side modality detection previously implemented in `focus_style_manager.dart`. Also writes a legacy `flutter-modality-control:touch` title-channel postback for back-compat with older host wrappers.
- **`visibilityMode`** config key with `'always'` (default) and `'hardware-nav-only'` modes. `'hardware-nav-only'` hides the shadow-DOM overlay subtree until the host sets `data-modality="hardware-nav"` and `data-ring="visible"` attributes on the overlay host. Useful for apps that only want the focus ring visible during keyboard/D-pad navigation.
- **`boundaryScrollBehavior`** config key with `'scroll'` (default), `'exit'`, and `'none'` modes. Replaces the previous always-`focusExit` behavior at scroll-container boundaries. `'scroll'` scrolls the container instead of emitting `focusExit`; `'exit'` preserves 3.0.x behavior; `'none'` does neither.
- **`overlayInnerGlowOpacity`** config key (0–1, default `0.16`). Tunes the inner glow intensity independent of `overlayGlowOpacity` (outer glow).
- **`enableFocusPulse`** config key (default `false`). Adds a subtle CSS pulse animation to the focus ring on each navigation event.
- **`.snap` class on the overlay** for instant cross-viewport jumps. The CSS transition is removed when the overlay needs to jump a large distance (e.g., from one virtual-scroll page to another) to avoid the focus ring "flying" across the screen.
- **`clearOverlaySuppression(state)`** helper in `utils/focus-helpers.ts`. Atomically clears both the `overlaySuppressed` flag and the `suppressRecoveryTimer`, eliminating an orphan-timer race that could leave the overlay hidden indefinitely.
- **`CHEVRON_RING_GAP`** constant (14px) in `core/preview.ts`. Replaces the previous size-proportional chevron gap that grew with overlay size — chevrons now sit a uniform 14px from the focus ring.
- **pageshow modality re-attach** in `main.ts`. After BFCache restore, the modality watcher is reinstalled and the `HANDLER_ID_ATTR` is re-stamped on focusables.
- **`InputModalityChangeMessage`** type in `messaging/types.ts`. Outbound message shape: `{ type: 'inputModalityChange', modality: 'touch' | 'hardware-nav' }`.

### Changed

- **Pass-1 alignment weight raised 10 → 200** in `core/scoring.ts`. Fixes a class of bugs where a horizontal carousel would prefer the title sibling below an item over the next item in the same row. The increased weight makes the scoring prefer same-axis candidates more strongly.
- **`utils/observer.ts` now full-refreshes on `aria-hidden`/`hidden` attribute mutations** (previously only on `style`/`class`). Fixes React re-mount races where the overlay would hide momentarily during reconciliation.
- **Double-`focusExit` collapsed to a single event.** `navigation/movement.ts:MoveInDirectionOptions.notifyOnBoundary` is now used to gate the second-attempt retry path so analytics receive one `focusExit` per user input.
- **`core/geometry.ts` visual-rect logic** now shrinks the focus ring to a dominant media child when one exists, expands it to fit overflowing logo-style content, and clips it to any ancestor `overflow: hidden` wrapper. Fixes the Squarespace "logo overflows its container" case where the focus ring was huge and off-screen.
- **`rollup.config.js` now emits `e2e/fixtures/spatial-navigation.js`** in addition to `dist/` and `extension/`. Keeps the Playwright fixture in sync with the production bundle automatically.

### Fixed

- `utils/deprecation.ts` setter bug — the deprecation shim was writing to `window['__<name>_value']` instead of updating the closure variable, so writes to deprecated globals were silently lost. Setters now correctly update closure state.
- `utils/logger.ts` DEBUG token replacement — the rollup-replace plugin's literal token replacement now applies to the production bundle correctly, so DEBUG-gated branches tree-shake as expected.

### Migration

Public API is backward-compatible with 3.0.1. The one behavior shift is the `boundaryScrollBehavior` default — apps that depended on the previous always-`focusExit` behavior at scroll boundaries should set `boundaryScrollBehavior: 'exit'` in `window.spatialNavConfig` before upgrading. See [`docs/MIGRATION.md`](docs/MIGRATION.md#v301--v310) for full guidance.

## [3.0.1] — 2026-05-15

A hygiene + security hardening release. No public API changes; default behavior shifts noted under **Behavior changes**. Bundled eight security fixes after the initial hygiene work — see **Security** below.

### Security

Eight hardening fixes addressing CSS injection, DoS, prototype pollution, telemetry exfiltration, and info-disclosure surfaces. All fixes are server- and client-side compatible with existing v3.0.0 deployments — no API or configuration changes required.

- **`d23e1ab`** — Pin native-messaging app id to the hard-coded `flutter_geckoview` constant in both [`background.ts`](background.ts) and [`messaging/geckoview.ts`](messaging/geckoview.ts); strip `nativeAppId` from user-supplied config. Prevents a hostile page from rerouting telemetry to an attacker-controlled native messaging host.
- **`48ace4b`** — Remove `spatial_navigation.debug.js` from `web_accessible_resources` in `manifest.json`. The debug bundle exposed the extension UUID and debug bundle source on `moz-extension://<uuid>/spatial_navigation.debug.js`, allowing fingerprinting and easier reverse-engineering.
- **`cf0c889`** — Validate `disabledColor` config value against an explicit color-syntax allowlist (`#rgb`, `#rrggbb`, `rgb()`, `rgba()`, `hsl()`, `hsla()`, named colors). Stops shadow-DOM CSS injection via crafted strings like `red; --x: url(http://attacker)`.
- **`89faa8c`** — Stop reading `window.spatialNavState` back into the module. State is now a module-private singleton; `window.spatialNavState` is publish-only (for debugging/legacy compatibility). Prevents a page that pre-populates `window.spatialNavState` from hijacking the overlay target or focusables list.
- **`fb92346`** — Clamp all numeric config values (`overlapThreshold`, `gridAlignmentTolerance`, `outlineWidth`, `overlayZIndex`, `boundaryDebounceMs`, `virtualScrollDebounceMs`, etc.) to safe ranges via `NUMBER_RANGES` in `core/config.ts`. Prevents DoS via extreme values (e.g., `overlayZIndex: 2^53` or `overlapThreshold: -Infinity`).
- **`810b97d`** — Convert direction-name lookup tables (`DIRECTION_BY_NAME`, `OPPOSITE_DIRECTION`) to `Object.create(null)` + `Object.freeze`. Closes a prototype-pollution attack surface where `Object.prototype.constructor` lookups could be hijacked.
- **`d25d69f`** — Gate the runtime `SPATIAL_NAV_DEBUG` / `flutterSpatialNavDebug` flag behind build-time `DEBUG`. Production bundles now ignore the runtime flag entirely; only `spatial_navigation.debug.js` honors it. Stops info-disclosure of focus geometry, candidate selection internals, and timing data on production deployments.
- **`ae9562e`** — Cap `virtualContainerSelectors` array length to 32 entries and each entry length to 256 chars. Prevents DoS via a malicious config that supplies millions of selectors to `document.querySelectorAll`.

### Behavior changes (review before upgrading)

- **Debug logging is OFF by default in production builds.** v3.0.0 hardcoded `flutterSpatialNavDebug = true` in `main.ts`, which kept full `console.log` chains running on every keystroke. Production bundles now strip `console.log/info/debug` at build time and the runtime flag defaults off.
  - **Opt back in:** `window.SPATIAL_NAV_DEBUG = true` (or the legacy `window.flutterSpatialNavDebug = true`) before the script loads.
- **Default focus indicator color changed from `#FFC107` (amber, 1.6:1 contrast on white) to `#1565C0` (blue 800, ~5.4:1).** The amber default failed WCAG 2.1 non-text contrast (3:1 minimum). To keep the old color: `window.spatialNavConfig = { color: '#FFC107' }`.
- **Overlay now has `role="presentation"` and `aria-hidden="true"`.** Screen readers no longer try to announce the overlay (which is decorative chrome — focus is communicated via the actual focused element).
- **Legacy `window.flutterFocusState` and `window.flutterShowOverlay` now warn on first access.** They will be removed in v4. Use `window.spatialNavState` and `window.showSpatialNavOverlay` instead.

### Added

- **Config presets** — `applyPreset('tv' | 'phone' | 'tablet' | 'kiosk', overrides?)` for common form factors. See `core/config.ts` (`CONFIG_PRESETS`).
- **Config schema validation** — `validateUserConfig()` checks every key against its declared type and rejects malformed values with a logger warning instead of silently corrupting state. Runs automatically inside `getConfig()` and `updateConfig()`.
- **Bounded reconnect backoff** in `GeckoViewMessagingAdapter`: capped at 30s and 6 attempts (was unbounded `delay * attempts`).
- **Subpath exports actually built**: `dist/core.{js,esm.js}` and `dist/messaging.{js,esm.js}` now exist, matching the package.json `exports` claims.
- **Build-time NODE_ENV replacement** via `@rollup/plugin-replace` so production bundles tree-shake `DEBUG`-gated code.
- **Bundle size budgets** enforced in CI by `scripts/check-bundle-size.mjs`.
- **Coverage reporting** via `c8` (`npm run test:coverage`).
- **Integration tests for messaging adapters** (`__tests__/messaging.test.ts`) and the config validator + presets (`__tests__/validation.test.ts`).
- **GitHub config**: bug/feature issue templates, PR template, Dependabot, CodeQL workflow.
- **TypeDoc** for API docs (`npm run docs`).
- **ESLint + Prettier + .editorconfig + Husky pre-commit + commitlint**.
- **Conventional Commits enforcement** via commitlint (matches the README's existing claim).
- **`SCORING_CONSTANTS`** exported from `core/config.ts`. Score weights are now named constants (`SAME_GROUP_BONUS`, `GRID_BONUS`, etc.) with documented hierarchy. See `docs/SCORING.md`.
- **`safeGetBoundingClientRect()`** in `core/geometry.ts` — defensive wrapper for detached-node throws.
- **`utils/deprecation.ts`** module that wires legacy globals through `Object.defineProperty` getters to fire a single warning per legacy name.
- **WCAG-conforming default contrast** (see Behavior changes).
- **ARIA role on overlay** (see Behavior changes).

### Changed

- **TypeScript `strict: true`** (was `strict: false` with only `noImplicitAny: true`). Fixed all 6 resulting type errors.
- **Logger is now load-bearing** — every source file routes through `createLogger(...)` instead of bare `console.log`. Production bundles emit zero `console.log/info/debug` calls; `console.warn`/`console.error` preserved.
- **Removed `(window as any)` casts** across the codebase in favor of properly extended `Window` interface declarations in `globals.d.ts`.
- **Removed ~14 commented-out `if ((window as any).flutterSpatialNavDebug) console.log(...)` blocks** in `core/scoring.ts` and elsewhere.
- **`main.ts` refactored**: 526 lines → split into `initSpatialNavigation()`, `reinitializeAfterPageshow()`, `installWICGPolyfill()`, `connectToBackground()`. Removed the `"REMOVED: DOM and window guards were causing stale handlers"` apology comment — kept the design rationale as the docstring on `initSpatialNavigation`.
- **`navigation/handlers.ts` refactored**: split out `handleActivationKey`, `dispatchHoverPrime`, `dispatchFullPointerSequence`, `applyClickFeedback` helpers. Tag/input lookups extracted to `Set` constants.
- **Magic numbers extracted to named constants** throughout (`RAPID_REPEAT_THRESHOLD_MS`, `SLOW_REFRESH_THRESHOLD_MS`, `POSITION_HINT_EXPIRY_MS`, `MAX_RECONNECT_DELAY_MS`, etc.).
- **CI hardened**: separate `lint`, `test` (matrix), `coverage`, `build`, `audit`, `visual-tests` jobs. Adds `npm run format:check`, `npm run typecheck:tests`, `npm audit --omit=dev --audit-level=high`, bundle-size budget enforcement, and CodeQL on a separate workflow.

### Removed

- Dead duplicate `calculateDistance(rect1, rect2)` in `core/geometry.ts` (only the multi-method version in `core/scoring.ts` is used).
- Duplicate `FocusGroup` interface in `core/state.ts` (canonical class lives in `core/focus_group.ts`; `state.ts` re-exports it as a type alias).
- Hardcoded debug-by-default and dead commented-out debug blocks (see Changed).

### Documentation

- New: [`docs/SCORING.md`](docs/SCORING.md) — scoring weights and the design rationale.
- New: [`docs/MIGRATION.md`](docs/MIGRATION.md) — v2 → v3 migration notes and the v3.0.0 → v3.0.1 deltas above.
- README updated for new defaults, presets, and accurate config table.

## [3.0.0]

Initial public release.

### Core Features

- **WICG API Compatibility**: Implements standard spatial navigation APIs
  - `window.navigate(direction)` - Programmatic navigation
  - `Element.prototype.spatialNavigationSearch(direction)` - Find next target
  - `Element.prototype.focusableAreas(options)` - Get focusable descendants
  - `Element.prototype.getSpatialNavigationContainer()` - Get navigation container
  - **Runtime CSS custom property reading**:
    - `--spatial-navigation-contain: contain` - Creates navigation boundary
    - `--spatial-navigation-action: focus | scroll` - Override default behavior
    - `--spatial-navigation-function: grid` - Use grid-aligned scoring

- **Geometric Spatial Navigation**: Multi-pass scoring algorithm
  - Three-pass selection with progressively relaxed constraints
  - Configurable distance functions: euclidean, manhattan, projected
  - Grid mode scoring for aligned layouts (BBC LRUD-inspired)
  - Overlap threshold support for flexible hit detection
  - Wrap navigation at container boundaries

- **Focus Groups**: Navigation regions with boundary control
  - `data-focus-group` attribute for defining regions
  - Nested hierarchies via dot-notation IDs (`sidebar.menu.item1`)
  - Boundary modes: exit, contain, wrap, stop
  - Enter modes: default, first, last (with memory)
  - Option inheritance from parent groups
  - `GroupPath` utilities for hierarchy traversal

- **Visual Focus Overlay**: Animated amber outline with directional previews
  - Customizable color, width, and z-index
  - Click animation on Enter key press
  - Direction indicators showing next targets

### Platform Integration

- **Messaging Adapter Pattern**: Abstracted native messaging for cross-platform support
  - `MessagingAdapter` interface for platform-agnostic communication
  - `GeckoViewMessagingAdapter` for WebExtension API
  - `NoopMessagingAdapter` for standalone/testing environments
  - Factory function with auto-detection (`createMessagingAdapter()`)
  - Connection-based messaging with automatic reconnection

- **Native Messaging Protocol**:
  - `spatialNavInit` - Extension initialization notification
  - `focusChange` - Focus movement events
  - `focusExit` - Boundary reached events
  - `configUpdate` - Runtime configuration from native
  - `navigate` / `refresh` - Native-initiated commands

### Advanced Features

- **CSS Scroll Snap Integration**: Enhanced navigation for snap containers
  - `getScrollSnapInfo()` - Detect scroll-snap-type on containers
  - `getScrollSnapAlign()` - Read scroll-snap-align from children
  - `findScrollSnapContainer()` - Find nearest snap container
  - Auto-enable grid mode for mandatory snap containers
  - Optimal scrollIntoView options based on snap alignment

- **Shadow DOM Traversal**: Works with Web Components
  - Configurable via `traverseShadowDom` option
  - Handles slotted content and nested shadow roots
  - O(1) duplicate detection with Set<Element>

- **Virtual Scroll Detection**: Automatic refresh for infinite lists
  - Detects React Virtualized, YouTube, Twitter patterns
  - IntersectionObserver-based sentinel watching
  - Configurable debounce timing

- **Accessibility (ARIA)**: Screen reader support
  - ARIA live region announcements
  - `enableAria`, `announceNavigation`, `announceBoundaries` options
  - Accessible element descriptions

- **Focus Trap Detection**: Modal/dialog awareness
  - Detects `[role="dialog"]`, `[aria-modal="true"]`, framework dialogs
  - Reports escape affordances in events

- **Framework-Aware Refresh**: React/Vue/Angular optimization
  - `requestIdleCallback` scheduling
  - Deferred DOM updates
  - Candidate pre-computation in background

### Developer Experience

- **Strict TypeScript**: Fully typed codebase
  - `noImplicitAny: true` enforcement
  - Type definitions for all public APIs
  - ES Module and CommonJS builds

- **Tree-Shakeable Logging**: Production-optimized debug output
  - `createLogger(namespace)` factory
  - `DEBUG` flag for compile-time elimination
  - `measurePerformance()` decorator

- **Multiple Output Formats**:
  - UMD bundle for general usage (~20KB)
  - ES Module for modern bundlers
  - IIFE for GeckoView extension
  - Debug bundle with source maps (~50KB)

- **GitHub Packages Ready**:
  - Scoped package: `@dart-technologies/spatial-navigation-geckoview`
  - GitHub Actions CI/CD workflows
  - Subpath exports for modular imports

### Configuration Options

| Option                     | Type    | Default       | Description                  |
| -------------------------- | ------- | ------------- | ---------------------------- |
| `color`                    | string  | `'#FFC107'`   | Focus highlight color        |
| `outlineWidth`             | number  | `3`           | Outline width in pixels      |
| `autoRefocus`              | boolean | `true`        | Recover focus when lost      |
| `observeMutations`         | boolean | `true`        | Watch for DOM changes        |
| `observeScroll`            | boolean | `true`        | Update on scroll             |
| `traverseShadowDom`        | boolean | `false`       | Recurse into Shadow DOM      |
| `observeVirtualContainers` | boolean | `true`        | Detect virtual scroll        |
| `enableAria`               | boolean | `false`       | Enable ARIA announcements    |
| `focusTrapDetection`       | boolean | `false`       | Detect modals/dialogs        |
| `precomputeCandidates`     | boolean | `true`        | Background pre-computation   |
| `scoringMode`              | string  | `'geometric'` | Algorithm: geometric or grid |
| `distanceFunction`         | string  | `'euclidean'` | Distance calculation method  |
| `overlapThreshold`         | number  | `0`           | Pixels of overlap allowed    |
| `gridAlignmentTolerance`   | number  | `20`          | Grid alignment tolerance     |
| `wrapNavigation`           | boolean | `false`       | Wrap at boundaries           |
| `useCSSProperties`         | boolean | `true`        | Read CSS custom properties   |
