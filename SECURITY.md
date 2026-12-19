# Security Policy

## Supported versions

Security fixes are backported only to the latest minor release in each major version line.

| Version | Supported | Notes                                                                                                                        |
| ------- | --------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 3.2.x   | ✅        | Active — latest minor. Carries all prior hardening plus react-native-geckoview host support (see [CHANGELOG](CHANGELOG.md)). |
| 3.1.x   | ⚠️        | Superseded by 3.2.x. Upgrade to 3.2.x for ongoing support.                                                                   |
| 3.0.x   | ⚠️        | Superseded. 3.0.1 contains the eight hardening fixes; upgrade to 3.2.x.                                                      |
| 3.0.0   | ❌        | CSS injection, DoS, and info-disclosure surfaces were fixed in 3.0.1. Do not deploy.                                         |
| < 3.0   | ❌        | Internal pre-public builds embedded in flutter-geckoview. Not supported standalone.                                          |

## Reporting a vulnerability

Please report security issues **privately** so a fix can be prepared before public disclosure.

### Preferred: GitHub Security Advisories

Open a private advisory at:
<https://github.com/dart-technologies/spatial-navigation-geckoview/security/advisories/new>

GitHub will notify the maintainers privately, and we can collaborate on a fix and a CVE assignment from the same thread.

### Alternative: email

If you cannot use GitHub Security Advisories, email **security@dart-technologies.com** with:

- A description of the vulnerability and its impact
- A minimal reproduction (extension build + a victim page if applicable)
- The affected version range (e.g., "3.0.0, 3.0.1 not tested")
- Whether you intend to publish a CVE / blog post and on what timeline

### What to expect

- **Acknowledgement** within **3 business days**.
- **Triage + severity assessment** within **7 business days** (CVSS 3.1 if applicable).
- **Patch release** for high/critical issues within **30 days** of triage.
- **Public disclosure** coordinated with the reporter — typically 90 days after the fix is available or sooner if the issue is already public.
- **Credit** in the release notes if you want it (anonymous reports are also fine).

## In scope

The extension ships as both an npm package (`@dart-technologies/spatial-navigation-geckoview`) and a loadable WebExtension under `extension/`. Both are in scope for:

- **Content-script trust boundary violations** — anything that lets a page hijack the extension's privileged context, native-messaging pipe, or background script.
- **Shadow-DOM / overlay injection** — CSS, HTML, or script injection through config values, message payloads, or overlay rendering paths.
- **Prototype pollution** in the spatial-navigation hot path (config validation, scoring, geometry, observers).
- **DoS** triggered by malicious config or message payloads (extreme numeric values, oversized arrays, deeply nested objects).
- **Information disclosure** via debug logs, native messages, or `web_accessible_resources` that should not be reachable from a page context.
- **Native messaging exfiltration** — anything that lets a page reroute messages to an attacker-controlled host.

## Out of scope

- Vulnerabilities in GeckoView, Firefox, or the WebExtension runtime itself — please report those directly to [Mozilla](https://www.mozilla.org/en-US/security/).
- Bugs that require physically modifying the user's device or the installed extension package.
- Social-engineering scenarios where the user is tricked into installing a malicious build of this extension.
- Performance issues that don't constitute a denial-of-service (page jank, slow scrolling, etc.).
- Vulnerabilities in `flutter-geckoview` host apps that don't originate in this extension — report those to the [flutter-geckoview](https://github.com/dart-technologies/flutter-geckoview/security) advisory channel.

## Hardening surface

v3.0.1 and later explicitly hardened these surfaces. New reports against these areas are very welcome — we may have missed cases.

- **Config validation** (`core/config.ts`) — type checking, enum allowlists, numeric clamping, array length caps, color-string allowlist.
- **Native messaging** (`messaging/`) — host ids come from a frozen compile-time allowlist (`native-app-ids.ts`), never page config; probe-and-lock host selection; frozen direction lookup tables; inbound/outbound message-shape validation plus an outbound `type` allowlist and foreign-sender check on the background relay.
- **Focus-group maps** (`core/state.ts`, `utils/dom.ts`) — page-controlled `data-focus-group` ids key a null-prototype map (`Object.create(null)`), closing a prototype-chain DoS.
- **Overlay rendering** (`core/overlay.ts`) — color values pass through `parseColor()` before reaching the shadow-DOM stylesheet.
- **State isolation** (`core/state.ts`) — module-cache-only reads; `window.spatialNavState` is publish-only.
- **Build-time gating** (`utils/logger.ts`, `main.ts`, build config) — `DEBUG` and `SPATIAL_NAV_DEBUG` are tree-shaken from production bundles, including the page-callable debug API; the debug bundle is not in `web_accessible_resources`.
- **DOM/event amplification guards** (`utils/dom-walk.ts`, `utils/observer.ts`, `utils/focus-helpers.ts`, `main.ts`) — bounded lazy DOM walks, capped mutation buffering/starvation windows, trusted-event checks, focus-rescan throttles, preview-computation throttles, and host-bridge rate limits.
- **Trusted native activation** (`navigation/click_utils.ts`, `navigation/handlers.ts`) — viewport hit-test validation, descendant verification, occlusion fallback to untrusted activation, strict hit-identity revalidation (at both the document-tree and composed-hit level) after every synchronous page-visible side effect, composed hit resolution through open shadow roots with frame/embed/object exclusion at every level (a native MotionEvent is never spent where hit-testing cannot prove a same-document recipient — embedded browsing contexts are a different principal and their content is unreachable to the vetting logic), device-pixel-ratio checks, and bounded physical coordinates before any native `simulateClick` message.
- **Frame surface** (`extension/manifest.json`) — the privileged content script is injected only into top-level frames, and `web_accessible_resources` remains empty.

## Integrator security notes

- **Native click injection is coordinate-based and inherently time-of-check/time-of-use limited.** The extension hit-tests immediately before sending, suppresses occluded points, and revalidates hit identity after every synchronous page-visible side effect (hover prime, focus). However, the MotionEvent is injected asynchronously after IPC, and a hostile page can compute or observe the pending coordinates and rearrange layout from a microtask/timer that is guaranteed to run before injection completes. No content-script-side check can close that window: verification and physical injection can never be atomic across a process boundary, so a determined hostile page can always substitute what a coordinate-based click lands on. This is an architectural property of coordinate injection, not an implementation defect. Consequently native clicks exist for FUNCTIONAL compatibility with isTrusted-gating pages and must never be treated as a security boundary: hosts should inject promptly, treat these clicks as user-gesture-equivalent, and apply their own confirmation for sensitive native actions (downloads, payments, permission grants) rather than trusting the click's target.
- **Closed shadow roots are platform-invisible, and a frame hidden in one is the one cross-principal click path inspection cannot close.** Open shadow trees are fully descended and verified, but a hostile page can attach a CLOSED shadow root to any ordinary built-in container (div/span/…) — indistinguishable from no shadow root at all — containing a cross-origin iframe over the click point. No content-script inspection can detect this, so a determined hostile page can still route a native MotionEvent into a victim frame it controls the placement of. Two bounds keep this proportional: victim sites that disallow framing (X-Frame-Options/frame-ancestors) are immune regardless, and hosts already must treat these clicks as user-gesture-equivalent and apply their own confirmation for sensitive native actions — the click is a compatibility gesture, never an authorization signal. Hosts handling especially sensitive surfaces should consider disabling native click injection entirely; the feature exists only for functional compatibility with isTrusted-gating pages.
- **Same-origin click redirection is bounded by the page's own pre-existing power.** Activation targets are hit-tested and frame embeds are never trusted-click recipients, but within a single document a hostile page can always arrange what occupies any coordinate (planted decorative children, closed shadow roots on ordinary built-in elements — which no inspection can detect). Menu-toggle escalation therefore uses a composed-tree-aware, fail-closed subtree proof, yet no such proof can be complete. The residual is not a privilege gain for the attacker: the trusted keydown that triggers activation already grants the page transient user activation, so same-origin gesture-gated behavior (popups, media, fullscreen) is available to it with or without the extension. What the extension refuses to add on top of that is cross-principal delivery (frame embeds) and deterministic synchronous substitution (closed by strict hit revalidation). Hosts must still treat native clicks as user-gesture-equivalent and confirm sensitive actions themselves, per the note above.
- **The legacy `flutter-modality-control:*` document-title channel is page-spoofable.** It exists only for compatibility. New host code should consume schema-validated native `inputModalityChange` messages and must not make security decisions from the title channel.
- **`spatnav-clear-suppress` / `spatnav-engage-overlay` are cross-world CustomEvents and cannot be authenticated.** The extension treats their effects as unprivileged and rate-limits them; hosts must not use them to carry secrets or security decisions.
- **`spatialNavigationExit` is outbound-only.** Hosts may listen for it, but the extension does not consume page-dispatched copies as commands; overlay suppression/recovery is driven internally before the notification is emitted.
- **The stale-installation guard is DOM-stamped and therefore page-visible.** Isolated content-script worlds cannot coordinate through memory, so the active installation id is stamped on `documentElement`. Every guard in every listener routes through the latch-aware `isCurrentInstall`: once a world observes a foreign stamp it is permanently superseded, and rewriting the stamp back to its recorded id never revives it. The pageshow repair path (which re-stamps after genuine GeckoView document swaps) is gated separately and harder: only a currently-valid, never-superseded, positively self-verified world may re-stamp. One residual is inherent to DOM-only identity: a page that rewrites the stamp to a recorded stale id _before the stale world ever observes the foreign stamp_ prevents that world from latching, so it can still believe itself current and participate in repair. The impact is bounded — every competing world is the same extension code, keypress handling stays single-owner through the atomic `data-spatnav-event-lock` attribute, and a page can already deny navigation outright by deleting the stamp — so the residual buys an attacker nothing beyond nuisance-level control of which same-code instance drives navigation in its own page. Closing it fully would require the newest-installation signal to arrive over a page-inaccessible channel (e.g. a background-issued generation nonce), a protocol change deliberately deferred. Hosts should treat this whole surface as a nuisance-level CPU cost, not a trust boundary.
- **Multiple simultaneously-open modal dialogs** are resolved with a last-in-composed-order heuristic because platforms do not expose the top-layer stack. Single-modal pages (the overwhelming case) are exact; pathologically reordered stacked modals could mis-scope the implicit-inert candidate filtering until the next scan — an availability-only effect, never an integrity one. Shadow-hosted dialogs in OPEN shadow trees are discovered regardless of the focusable shadow-traversal policy, since browser inertness does not depend on host configuration; shadow-internal `showModal()` mutations are invisible to document-level observers platform-wide, so those transitions converge at the next scan rather than immediately. This includes the extension's own overlay host shadow tree: a page can reach it because the root is open (debug tooling and host integrations inspect it), and content planted there is as invisible as any other shadow-internal content — an availability-only effect bounded by the host's aria-hidden inertness for scan candidacy.
- **Native hosts remain part of the trusted computing base.** Inbound `navigate`, `refresh`, and `configUpdate` commands are schema-checked, but a compromised native host can still drive navigation and configuration. Keep host-side native-messaging handlers locked to the intended extension id and validate their own inputs.

- **Heuristic menu-structure detection is DOM-tree based by design.** Activation heuristics for folding menus (`closest('.folder-parent')` and similar walks in `navigation/menu_toggle.ts`) intentionally use light-DOM structure: they are experience conveniences, not containment proofs, and mis-detection fails toward ordinary activation behavior rather than toward any trust decision. Compositional components that distribute menu items through slots may see degraded menu-toggle heuristics; containment proofs proper (trusted-click hit validation, focus-trap membership, modal scoping, focus groups) are all flat-tree coherent and unaffected.

## Acknowledgements

We thank everyone who has reported security issues responsibly. Reporters who wish to be credited will be listed in the release notes for the patch that addresses their report.
