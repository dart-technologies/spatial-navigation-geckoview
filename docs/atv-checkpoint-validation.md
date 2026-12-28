# ATV emulator checkpoint — live validation record

First live execution of the scripted/manual ATV validation lane against a real
Android TV emulator and a real GeckoView host. Empirical results below replace
every assumption the v3.3.0 design phase had to make about pipeline delivery.

**Date**: 2026-12-25
**Device**: `ATV_36` AVD — `system-images;android-36;google-tv;arm64-v8a`, device
definition `tv_1080p`, software rendering (`-gpu swiftshader_indirect`)
**Host**: react-native-geckoview example, release APK built 2026-12-24,
`com.reactnative.geckoview.example`
**Engine**: GeckoView rv162 (`Mozilla/5.0 (X11; Linux x86_64; rv:162.0) Gecko/20100101 Firefox/162.0`)
**Probe**: `scripts/atv-probe/probe.html` served by `scripts/atv-probe/server.mjs`;
page-side listeners record what web content actually receives and POST
observations back to the server (`observations.jsonl`). No host instrumentation.

## Established empirically

### 1. Repeat flags propagate honestly to web content (R1 design premise: HOLDS)

`input keyevent --longpress KEYCODE_DPAD_*` produces trusted repeat sequences
visible to page listeners:

```
down ArrowLeft  repeat=false  ts=64897   ← initial press
down ArrowLeft  repeat=true   ts=65297   ← exactly +400ms (framework initial repeat delay)
up   ArrowLeft  repeat=false  ts=65305
```

- **All 22 observed key events carry `isTrusted=true`** — adb framework-level
  injection is indistinguishable from physical input at the page layer. The
  threat-model consequence stands as documented: injected input is a trusted
  input channel, not a forgery surface.
- **Initial repeat delay: exactly 400ms** on both measured long presses —
  consistent with the framework default key-repeat configuration.
- **`--longpress` holds ~400ms** — sufficient for exactly ONE repeat event.
  Multi-repeat cadence (repeat _rate_ after the initial delay) cannot be
  measured through this lane: see injection-path limits below.
- Distinct press cycles in rapid succession all carry `repeat=false` — the
  framework does not conflate separate presses with autorepeat.

### 2. Timestamps: ms-granular, ordered, shared clock domain

- `event.timeStamp` values are whole milliseconds — inherent to the Android
  pipeline (`KeyEvent.getEventTime()` is a millisecond `long` by platform API
  contract), not privacy coarsening. `performance.now()` in Gecko is likewise
  ms-rounded by default (Spectre-era mitigation), so both clocks sit at the
  same granularity.
- `timeStamp` and `performance.now()` share one time origin — deltas between
  the two at handler time are single-digit-to-tens of ms (delivery latency),
  never a domain offset. Repeat-cadence arithmetic on `timeStamp` is valid.
- Down/up pairs order correctly at 1–2ms spacing; no inversion or collapse.

### 3. Touch-mode absorption is real — first press after touch loses its DOWN

Confirmed the host-repo-documented platform behavior independently: after a
touch interaction, the first injected DPAD press is partially absorbed by the
system's touch-mode exit — the initial `down` never reaches web content while
a later repeat (or the up) does. Observed directly: a first-of-sequence
`repeat=true` down arriving with NO preceding `repeat=false` down for that key.

**Design consequence for R1's repeat discrimination**: repeat sequences can
be first observable mid-stream (a `repeat=true` with no witnessed sequence
start). Sequence-start logic must treat a bare `repeat=true` as a valid
continuation, never as an anomaly class of its own. Mitigation in driving:
sacrificial priming presses — but one prime is not always sufficient; two
primes spaced ~0.5–1.5s apart produced clean delivery in this lane.

### 4. Injection-path limits on unrooted production TV images

- Framework-level (`adb shell input keyevent`): works, trusted, but no
  duration control — `--longpress` is a fixed ~400ms hold.
- Kernel-level (`sendevent /dev/input/eventN`): **permission denied** — the
  device nodes are `root:input` and shell is not in the input group on the
  production google-tv image; `adb root` is refused ("cannot run as root in
  production builds"). Consumer TV hardware is also production — so
  kernel-level injection is unavailable in exactly the lane that matters.
  Full repeat-rate cadence measurement therefore requires one of: a physical
  device with a real remote (the reference measurement), an eng/userdebug
  image, or host-app-injected keys.

## Not yet measured — open checkpoint items

- **Phase 3 (Gecko Xray visibility of CustomEvent detail)**: requires the
  spatial-navigation extension installed as a real WebExtension in the host —
  same-world script inclusion cannot exercise the cross-world boundary. The
  example app does not auto-install it; `installWebExtension` exists in the
  host library. This is the same integration the soak gate needs, so the
  lanes unify: example-app extension install → phase 3 + soak in one build.
- **Media-key surface** (TV form-factor routing vs AAOS SystemUI) — not part
  of the scripted checkpoint phases but flagged in the Q1 inventory.

## Reproducing this lane

1. `node scripts/atv-probe/server.mjs` (port 8799 — the cleartext-permitted
   hermetic port the example's network security config already allows)
2. Boot: `~/Library/Android/sdk/emulator/emulator -avd ATV_36 -gpu swiftshader_indirect`
   (bootstrap commands in `scripts/atv-emulator-checkpoint.mjs` failure output)
3. `adb install -r` the example release APK; `adb shell am start -n
com.reactnative.geckoview.example/.MainActivity`
4. Drive the url-input: tap its center (~850,40 on tv_1080p), **clear the
   field first** (repeated KEYCODE_DEL — text appends otherwise), then
   `input text` the probe URL, ENTER. Field clearing is mandatory — learned
   the hard way: uncleared text concatenated into an invalid URL.
5. Inject keys per phase; read `scripts/atv-probe/observations.jsonl`.

Raw observations for this record: 22 key events, 12 downs, 3 repeat-downs,
100% trusted — preserved in `scripts/atv-probe/observations.jsonl` at lane
time (the file resets per server run; this narrative is the durable record).

---

## Second execution (2026-12-25, afternoon) — extension-install lane

**Host**: react-native-geckoview example rebuilt with the spatial-navigation
extension bundled (`assets/spatial_navigation/`, artifacts from current main)
and a startup `installWebExtension('spatial_navigation')` call — branch
`feat/spatial-nav-soak` in the host repo, committed locally.

### Established

1. **WebExtension install pipeline works end-to-end on ATV**: the example's
   event log shows `webExtMessage spatialNavInit` — the content script
   injected, initialized, and messaged the native host through the bridge.
   The library's first-class `ensureBuiltIn` path needs nothing beyond the
   asset bundle and one ref call.
2. **Loopback binding is compatible with the emulator lane**: the collector
   bound to `127.0.0.1` remains reachable as `10.0.2.2` from the guest —
   the hardening costs nothing.
3. **Android focus choreography is THE driving problem of this lane**:
   - After url-input navigation, Android focus can sit on native chrome
     (observed: `reload-button`) — every injected key then drives the native
     UI, not web content. A `--longpress DPAD_CENTER` in this state activates
     the focused native button (probably reloaded the page mid-experiment).
   - Tapping neutral page area blurs focus to `BODY` (focus trail evidence),
     and tapping a `tabindex` div does not reliably focus it in GeckoView.
   - When focus sits on BODY, directional presses produced no navigation and
     no recovery in this probe shape (lazy recovery is keyed to the
     extension's own invalidation tracking — see below).
4. **Key visibility asymmetry consistent with extension consumption**:
   DPAD_RIGHT events never appeared at document listeners while DPAD_DOWN
   events did — exactly the shape of an extension consuming keys it acts on
   and passing keys with no candidate (nothing below the pad row). Focus
   movement was not observed in the same window, so this is consistent-with,
   not proof-of.

### Open — the precise discriminator for next session

Navigation on-device is **unproven either way**. Two hypotheses remain:
(a) keys never reached the extension in the states tested (focus-choreography
noise), or (b) keys arrive and are consumed but navigation genuinely fails.
One cheap test discriminates: inject a key the extension never consumes
(e.g. `KEYCODE_A`). If it arrives at the probe's document listener, keys flow
into the page in that state — meaning the invisible arrows WERE consumed —
and frozen focus is a real navigation defect. If it doesn't arrive, the
states were choreography noise and the lane needs eval-driven focus control
(`document.querySelector('[data-id=p1]').focus()` through the devtools eval
bridge) before any behavioral verdict. The eval bridge is proven driving
infrastructure in the host's own e2e lanes (`evalOnce` in
`example/e2e/helpers.ts`); raw adb driving of it is possible but fragile —
the host's detox harness is the right tool when this lane resumes.

### Probe/server hardening landed in the same lane

Review-driven (PR #77 round 1): loopback-only bind, no truncate-at-startup
(failed second bind cannot erase a live collector), size-capped and
shape-validated writes, control-character scrubbing, beacon flush on
pagehide, activeElement polling oracle, focus-trail evidence channel.

---

## Third execution (2026-12-25, evening) — input-focus decoupling mapped; Xray evidence positive

### Positive results

1. **Gecko Xray cross-world detail delivery: POSITIVE evidence.** `navnotarget`
   events fired by the extension arrived at the page listener with
   `hasDetail: true` and all detail keys (`dir`, `relatedTarget`, `inTrap`)
   readable. Extension-originated CustomEvents cross the boundary with detail
   intact — the phase-3 mechanism works for this event type. (Long-press
   detail specifically remains untested — same mechanism, high confidence.)
2. **The extension processes real injected keys**: `navnotarget` twice in
   response to injected DPAD_RIGHT — the content script receives, consumes,
   and reasons over real pipeline input on-device.
3. **Tap-focus of tabindex targets works in GeckoView**: tapping directly on a
   pad produced a `focusin` for it — the first reliable focus control.
4. **Toolbar icons fixed** (host example, `feat/spatial-nav-soak`):
   dpad-transport rendered raw `\u{1F3AE}` text (bare JSX attribute doesn't
   evaluate escapes); intercept-media was 🛂 passport-control — now 🧲.
   Verified visually by screencap.

### The central finding: Android-view focus and web-content focus are decoupled, and injected keys follow the ANDROID-view focus

Mapped through direct uiautomator observation:

- After url-input navigation, focus can remain in the url-input — subsequent
  keys TYPE into it (observed: `?v=6` became `?v=6aa` when injecting KEYCODE_A;
  the soft keyboard appeared). Any KEYCODE discriminator must first verify
  where Android focus sits, or it measures the wrong pipeline.
- After KEYCODE_BACK, focus landed on the native `stop-button` — DPAD keys
  then drive native chrome, invisible to the page.
- After tapping inside web content, NO node in the Android a11y tree reports
  focused — GeckoView's internal focus is not bridged observably, and key
  delivery in this state was inconsistent: sometimes navnotarget fired
  (keys arrived), sometimes nothing arrived at all.
- Touch-mode absorption applies per tap: prime after every tap (confirmed
  again — unprimed series produced zero events, matching host-doc doctrine).

**This is the integration problem the hosts' keycode inventories predicted
(Q1)**: platform-delivered input reaches web content only when Android-view
focus is inside the GeckoView, and nothing in the driving stack guarantees or
signals that state. The RN host library does NOT consume DPAD natively
(verified: no dispatchKeyEvent interception in the library outside media
transport) — so delivery is raw platform behavior, with all its ambiguity.

### Correct lane design for the next iteration

Raw adb driving of this lane is deficit spending: each iteration rediscovers
a focus-choreography trap. The host repo's detox harness exists precisely
because these traps were mapped there (`dpad-transport.test.ts` documents the
priming requirement, attribute-poll oracles, touch-mode exit). The next
iteration should either run inside that harness or replicate its control:

1. Drive focus deterministically via the eval bridge —
   `document.querySelector('[data-id=p1]').focus()` — not taps.
2. Verify Android-view focus state before each injection series (uiautomator
   focused-node check); treat any native element holding it as lane noise.
3. Then the behavioral questions answer in one run: RIGHT from p1 → p2
   (navigation), longpress → detail readback (Xray phase 3 completion).

### Machine doctrine additions (learned this session)

- Emulator crashdata consent wedge: after force-kills, `emu-crash-*.db`
  consent flow can wedge startup at 0% CPU with no device attachment. Clear
  `/tmp/android-dartbot/emu-crash-*.db` + AVD `*.lock` before rebooting.
  Symptom signature: qemu process alive at 0.0 CPU, `adb devices` empty.
- Compiling while the emulator is resident (even without concurrent boot)
  wedged the UI pipeline under swap pressure on this 8GB box —
  `mCurrentFocus=null`, uiautomator null-root-node. The boot-vs-compile rule
  in the host docs should be read broader: gradle and a live emulator don't
  share this machine well at all. Swap was 3.8/5GB at the wedge.
- `input text` into the url-input must always be preceded by clearing
  (KEYCODE_DEL loop) AND followed by focus-state verification: retention of
  Android focus in the field silently redirects subsequent keystrokes.

---

## Fourth execution (2026-12-25, night) — delivery proven; keymapping anomaly is the live investigation

With disciplined priming, key delivery to the extension is now RELIABLE:
six injected DPAD_RIGHT presses produced six extension navnotarget events —
the content script receives, consumes, and reasons over real pipeline input.
The choreography question is closed for the post-navigation state.

**The live integration finding**: navigation never completes despite correct
geometry (four pads in a horizontal row, RIGHT pressed from p1). navnotarget
means the extension genuinely finds no candidate. The top clue is a
keymapping anomaly: injected KEYCODE_DPAD_RIGHT presses surface at document
listeners as ArrowDown KEYUPS — the keycode→key translation on the
google-tv image diverges from the assumed mapping. If Gecko translates the
injected dpads into keys the extension's direction map doesn't recognize as
'right', navnotarget-for-wrong-direction or directionless consumption is the
expected behavior — a host-integration input-contract issue, exactly the
class the v4.0 surface-aware contract (Q1 resolution) anticipates. Next:
capture the actual key values of consumed keydowns (probe can't see consumed
keys — needs extension-side logging or a debug build) and compare against
the desktop/Android key tables.

Secondary unresolved: the probe's dir capture didn't record (detail keys are
readable — Object.keys works — but the values didn't serialize). Possibly
Xray value-wrapping nuance; instrumentational, not fundamental.

Long-press end-to-end remains unproven — blocked behind the keymapping
investigation, since hold-arming requires a recognized activation key.

---

## Fifth execution (2026-12-25, night) — NAVIGATION PROVEN; keymapping "anomaly" was artifact; config-invisibility defect identified

### PROVEN: directional navigation works end-to-end on-device

Controlled single-direction series with per-run diffing (backup-then-inject,
never trust cumulative interpretation): focus moved **p1 → p2** on RIGHT,
visible directly in the poll trail. The full event lifecycle fired correctly:
`navnotarget` ×2 for upward presses with no candidate, `spatialNavigationExit`
at the downward boundary (exit-behavior default), `navbeforefocus` preceding
the successful move. Translation verdict correct for all directions:
DOWN→ArrowDown, LEFT→ArrowLeft, RIGHT→ArrowRight.

**The keymapping "anomaly" from the fourth execution was an analysis
artifact**: the append-only observations file accumulates across sessions,
and keyups from earlier DOWN presses were misattributed to later RIGHT
presses. Lesson encoded in the lane method: always diff against a pre-run
backup. No image-comparison lane is needed — the premise evaporated.

### DEFECT (integration, high-confidence): extension-world config invisibility

Evidence chain:

1. `spatialNavConfig = { longPressThresholdMs: 250 }` is set by the probe at
   parse time, before the content script can run.
2. Injected `--longpress DPAD_CENTER` produces correct Enter keyups — but
   they PASS THROUGH to document listeners unconsumed.
3. In keyup-migration mode (threshold > 0), `handleKeyUp` consumes the keyup
   whenever a hold existed. Passthrough = no hold was armed = threshold
   never loaded.
4. The codebase reads config via `globalScope.spatialNavConfig` and contains
   **no `wrappedJSObject` usage anywhere**. In Gecko, content scripts see the
   page window through Xray vision, which hides page-defined expandos — the
   host page's config object is invisible to the extension-world reader.

Consequence: ALL page-provided configuration silently no-ops when the
extension runs as a real WebExtension — long-press, focusRestingElement,
presets, everything. Same-world injection (Chromium lanes, flutter host's
JS-injection shape) never exposed this because there is no world boundary.
This is exactly the defect class the soak gate exists to catch, and it
affects AAOS and ATV identically (engine-level, not surface-level).
Probable fix shape: read through `window.wrappedJSObject` where present
(Gecko), plain window otherwise — plus an extension-install e2e lane so the
regression surface is permanent. Filed for v3.3.1 triage; the v3.3.0 release
correctly remains gated.

---

## Sixth execution (2026-12-25, late night) — LONG-PRESS PROVEN; config fix validated end-to-end

**Host/build discipline changed in this run**: cold-booted `ATV_36` with
`-no-snapshot` after a wedged boot (`input` service absent despite
`sys.boot_completed=1`), then fully uninstalled and reinstalled the example
APK rather than using `adb install -r`. The APK's embedded
`assets/spatial_navigation/spatial_navigation.js` hash matched the rebuilt
config-fixed extension artifact exactly before installation.

### Focus choreography is now reproducible

The decisive driving procedure, mapped empirically in this run:

1. Navigate to the probe through the url-input as before.
2. Inject one sacrificial `KEYCODE_DPAD_DOWN`. In the post-navigation state
   this lands Android-view focus on the native `back-button` (uiautomator
   confirms `focused=true`).
3. Inject a second `KEYCODE_DPAD_DOWN`. Focus leaves the native toolbar and
   enters GeckoView web content. Uiautomator then reports NO native focused
   node — the expected opaque state for GeckoView-internal focus.
4. Prove the state before drawing behavioral conclusions: `KEYCODE_A` arrives
   at the probe's document listener as trusted `down/up` key records. If `a`
   is invisible, the lane is measuring Android chrome focus, not the web
   pipeline.

This procedure removes the ambiguity that invalidated several earlier
long-press attempts. In one negative control, running DPAD keys while the
native `back-button` retained focus produced no web events and then a
`DPAD_CENTER` activation navigated back to `example.com` — product-correct
native behavior, misreadable as an extension failure without the focus
check.

### Cheap discriminator result, correctly interpreted

Setting the probe config to `longPressThresholdMs: 100` produced a long
press on the first controlled run: `hasDetail: true`, `key: Enter`,
`duration: 203`, `targetReadable: true`. The config validator clamps positive
values below 200 up to 200, so this was a 200ms-armed hold, not a 100ms one.
More importantly, the positive result already falsified the null-clock and
event-delivery hypotheses: no hold can arm when `intrinsicNow()` is null, and
no detail can be read back if timer dispatch or cross-world detail delivery
is broken.

### Production-threshold closure (250ms)

After restoring the probe to the production test value
`longPressThresholdMs: 250` and re-establishing focus through the procedure
above:

- two priming UP presses produced `navnotarget` events with readable detail
  (`dir: up`, keys `dir,relatedTarget,inTrap`);
- `--longpress KEYCODE_DPAD_CENTER` produced
  `spatialNavigationLongPress` with `hasDetail: true`, `key: Enter`,
  `duration: 253`, `targetReadable: true`;
- repeating the long press produced the same readable event with
  `duration: 252`;
- no Enter keyup appeared at the probe's document listener, confirming the
  extension consumed the keyup as keyup-migration mode requires;
- a following RIGHT press dispatched `navbeforefocus` with readable detail
  (`dir: right`, keys `dir,relatedTarget`) and focus moved **p1 → p2** in the
  poll trail.

### Diagnosis closed

All three hypothesized product-side failure branches are now falsified in a
real WebExtension install on-device:

1. **Config unseen / threshold zero**: falsified — the 250ms page-provided
   threshold armed repeated holds through the `wrappedJSObject` config fix.
2. **`intrinsicNow()` null in the Gecko content-script realm**: falsified —
   the hold armed and reported clock-derived durations of 252/253ms.
3. **Timer/event delivery or Xray detail readback broken**: falsified —
   the threshold timer fired and every asserted detail field crossed to the
   page listener.

The post-fix negative that motivated the debug-logcat plan is therefore not
evidence of a remaining product defect. It is best explained by the two lane
confounds corrected here: uncertain built-in-extension update state before
the full reinstall, and uncontrolled Android-view focus before the two-DOWN
focus-transfer procedure. Those confounds were not independently isolated in
this run, so the record should not claim which one dominated; the product
conclusion does not depend on separating them. No temporary extension-side
debug logging is needed unless this exact disciplined lane regresses.

### Input-support documentation verdict (owner question)

README claims Android TV + AAOS + D-pad/keyboard support. Empirically on
ATV: the core input contract holds — directional keys arrive trusted,
correctly translated, are consumed and reasoned over. No doc currently
specifies the expected keycode→key translation contract per surface, and
the config-invisibility defect means documented configuration does not
reach the extension in the WebExtension-install shape that the AAOS/ATV
host integrations use. Docs should gain: (1) the translation contract
expectation, (2) the delivery preconditions (Android-view focus discipline
documented here), (3) config-channel requirements per install shape.

---

## Seventh execution (2026-12-26) — FULL React Native host soak: every gate behavior in one controlled run

**Purpose**: close the release-gate soak matrix for the RN host end-to-end —
the sixth execution proved long-press and navigation but pre-dated the probe's
seek-slider and overlay-visibility channels, so held-key traversal, slider
pass-through, and overlay lifecycle still lacked on-device RN evidence.

**Probe instrumentation added this run** (same PR as this record): a
horizontal `input[type=range]` seek control below the pad row, a
`controlEvents` channel recording `input` events, and an `overlayStates`
channel polling the extension's shadow-DOM overlay visibility once per second.
Both channels flow through the existing schema-validated, size-capped
collector boundary.

**Artifact provenance verified before driving**: the installed APK was pulled
from the device and its embedded `assets/spatial_navigation/spatial_navigation.js`
SHA-256 matched the post-hardening upstream artifact exactly
(`bb007ecdd3066b68…dffe10fb37603`, upstream commit `86cc87b`). No rebuild was
needed — the evidence measures the exact release-candidate artifact.

### Results — the complete soak matrix

Driving procedure: url-input dance → two-DOWN focus transfer → `KEYCODE_A`
canary (positive delivery proof) → behavioral sequence. Every observation
below is diffed against a pre-run backup (append-only file discipline).

1. **Trusted delivery canary**: `a` keydown/up arrived `isTrusted=true` —
   keys flow into web content and non-spatial keys pass through unconsumed
   (host input-handling regression oracle).
2. **Directional navigation with readable detail**: seven `navbeforefocus`
   events, every one with `hasDetail: true` and readable `dir` +
   `relatedTarget` keys. Focus trail: p1→p2 (RIGHT), p4→p3→p2 (LEFT×2),
   p2→seek (DOWN), seek→p2 (UP).
3. **`navnotarget` correctness**: DOWN from p4 produced readable
   `navnotarget` (`dir: down`, keys `dir,relatedTarget,inTrap`) — geometrically
   correct, since p4 (x≈624–792) does not horizontally overlap the 420px-wide
   slider (x≈12–432). Negative space is navigated honestly.
4. **Long-press closure**: `spatialNavigationLongPress` with `hasDetail:
true`, `key: Enter`, `duration: 255` (threshold 250ms), `targetReadable:
true`. Zero Enter keyups passed to document listeners — keyup-migration
   consumption correct.
5. **Held-key traversal**: one `--longpress KEYCODE_DPAD_RIGHT` hold produced
   TWO `navbeforefocus` right events and a two-step focus trail p2→p3→p4,
   ~416ms apart — initial press plus framework auto-repeat each navigate,
   matching the 400ms initial-repeat-delay platform contract.
6. **Seek pass-through**: with the slider focused, value-axis RIGHT presses
   surfaced **keydown** at document listeners (unconsumed — consumed keys
   never appear), the control's own `input` events incremented the value
   40→41→42, focus stayed on the slider, and no nav events fired.
7. **Cross-axis exit**: UP from the horizontal slider navigated away to p2 —
   the control passes its value axis through without trapping focus.
8. **Overlay lifecycle**: `overlayStates` recorded the shadow-DOM overlay
   transitioning `visible: false → true` across the Xray boundary as focus
   navigation began — the overlay renders in the real WebExtension install.

### Verdict

The React Native host soak is **complete against the release-gate definition**:
held-key traversal, long-press, overlay lifecycle, seek-bar pass-through, and
host input-handling regression canaries all positive on-device against the
exact release-candidate artifact. Evidence archive:
`~/Library/Logs/atv-probe-archive/observations-full-soak-rn-20261226.jsonl`
(diff: `…-rundiff.jsonl`, machine summary: `summary-full-soak-rn-20261226.json`).

### Lane notes for future operators

- The probe server must be restarted after probe.html edits — kill by port
  (`lsof -iTCP:8799`), never reuse a zombie: it serves the file fresh per
  request but schema changes require the new server code. A zombie server
  from the previous night was found holding the port this run.
- Geometry matters when interpreting `navnotarget`: the seek slider only
  overlaps p1/p2 horizontally, so DOWN is a valid move only from those pads.
  Read `navnotarget` against the layout before treating it as a defect.

---

## Flutter host soak (2026-12-26) — second-host gate closed with a different integration shape

The Flutter host exercises the **consume-and-re-inject** shape the RN host
does not: `flutter_geckoview`'s platform view consumes physical DPAD keydowns
to keep Android focus traversal inside the web surface, so the host must
re-inject keys explicitly. This is the second integration risk the soak gate
was created for, and it caught a real defect: the host's legacy re-injection
synthesized page-world `KeyboardEvent`s via a `javascript:` URL — always
`isTrusted=false`, which the post-hardening extension correctly ignores.

**Host fix** (flutter-geckoview-private, branch `feat/spatial-nav-3-3-soak`,
commit `b7326e9`): `injectKeyEvent` now dispatches real Android `KeyEvent`s
directly into GeckoView's `onKeyDown`/`onKeyUp` input pipeline — trusted at
the DOM layer, no page-world script. The API gained `repeatCount` so held-key
auto-repeat fidelity survives re-injection; Android Back is translated to
Escape before entering Gecko (Gecko filters Android Back before content
dispatch). Bundled artifacts synchronized to upstream `86cc87b` — embedded
fallback artifact verified character-for-character (128301 chars), all three
asset copies hash-matched.

**Lane**: `example/integration_test/spatial_nav_injection_test.dart` driving
`example/assets/test_pages/spatial_nav_probe.html` on the same ATV_36
emulator over the cleartext-permitted hermetic port. **Result: 3/3 passed.**

Matrix evidence from the lane assertions:

1. Spatial-nav activation on initial HTTP page and re-activation after URL
   navigation.
2. Re-injected DPAD_RIGHT navigates p1→p2 — trusted input end-to-end through
   the consume-and-re-inject host shape.
3. `navbeforefocus` direction/target detail readable across the Xray boundary.
4. Enter long-press: readable detail, duration ≥ 200ms evidence, correct
   target identity, keyup consumed (zero Enter keyups at page listeners).
5. Zero untrusted page-world keydowns caused by the host re-injection path —
   the direct regression oracle for the original defect class.
6. Overlay visibility positive after navigation.
7. Held-key traversal: repeated ACTION_DOWN with increasing `repeatCount`
   traverses multiple elements in one held gesture.
8. Seek-slider pass-through: horizontal arrows on the focused slider
   increment its value and focus does not leave the control.

**Verdict**: both host soaks are now empirically complete against the
release-gate definition. The two hosts together cover both integration
shapes: raw platform delivery (RN) and consume-and-re-inject with
repeat-count fidelity (Flutter). Host-side contract documentation lives in
the Flutter repo README ("Host key re-injection contract"); the
extension-side input contract is in `docs/rails.md`.

## Eighth execution (2026-12-28) — v3.4.0 release-candidate soak: modality control plane round-trip on-device

Release-gate lane for the v3.4.0 cut (#82 engagement control plane, #83 typed
rejections, #84 direct session transport, #81 range-orientation axes). The
input pipeline is exactly what this release touches, so the soak reran the
full v3.3.0 matrix plus modality-gating evidence against the **exact release
artifact**: `extension/spatial_navigation.js` sha256
`1e0495d68736eebcc7e1e3b4981224053fedd936914ae36ef075246c4fce789f`, copied
into the RN example assets and verified byte-identical inside the built APK
before install (unzip-per-file hash match — no device pull needed). Fresh
uninstall+install on ATV_36; probe server schema extended this run (below).

### Instrumentation added this run

The paint gate for `visibilityMode: 'hardware-nav-only'` (default since #82)
lives in the host-element attributes
(`:host([data-modality="hardware-nav"][data-ring="visible"])`), not in the
overlay `visible` class the probe already read. The probe's overlay channel
now also captures `data-modality`/`data-ring`, and the collector schema
whitelists them. **Process confession**: the first drive produced old-shaped
records because only the page side was extended — the server's hardened
`REPORT_SCHEMAS` whitelisting dropped the new fields exactly as designed.
The schema coupling is a two-sided change every time; a stale-install
theory was tested and falsified (verified clean reinstall, same result)
before the real cause was found. Total cost ~10 minutes, no evidence lost.

### Results — regression matrix (all baseline-equivalent or better)

1. Trusted canary: injected `a` produced trusted keydown/keyup at the page;
   run census 19+ trusted key records, zero untrusted.
2. Navigation: 10× `navbeforefocus`, every one `hasDetail: true` with
   readable `{dir, relatedTarget}` through the Xray boundary.
3. Long-press on pad: `spatialNavigationLongPress` with `key: 'Enter'`,
   `duration: 253`, `targetReadable: true` at the 250ms production threshold.
4. Zero Enter keydowns/keyups passed through on pads across the entire run.
5. Held-RIGHT traversal: p2→p3→p4 in one hold — repeat discrimination (R1)
   delivering through the real pipeline.
6. Seek pass-through: horizontal RIGHTs on the focused slider incremented
   40→41→42 in the matrix and on through 54 during the checkpoint burst,
   keydowns visible at page listeners, focus never leaving the control —
   simultaneously the horizontal-axis regression spot-check for the #81
   orientation rework.
7. Cross-axis UP exit from the slider back to the pad row.
8. `navnotarget` at the bottom boundary double-fires per press — compared
   against the archived v3.3.0 soak observations, which show the identical
   doubling: **pre-existing baseline behavior, not a v3.4.0 delta**.

### Results — the v3.4.0 headline evidence: modality round-trip

The overlay-host attribute capture shows the full control-plane cycle in the
raw-delivery (RN) host shape:

| moment                  | modality       | ring      | trigger                   |
| ----------------------- | -------------- | --------- | ------------------------- |
| page load, pre-key      | `touch`        | `hidden`  | fail-safe initial posture |
| first trusted DPAD keys | `hardware-nav` | `visible` | hardware engagement       |
| trusted tap in page     | `touch`        | `hidden`  | pointer reversion         |
| DPAD keys again         | `hardware-nav` | `visible` | re-engagement             |

A lane trap bit exactly as documented during the reversion leg: the first
DPAD key after the tap was absorbed by Android touch-mode exit (the
sacrificial-prime rule — "prime after every tap"). The re-engagement
evidence was collected after re-establishing delivery with further DPAD
presses; no product anomaly, input-choreography artifact only.

### Results — checkpoint-script observations (structured, superseding manual)

`node scripts/atv-emulator-checkpoint.mjs` ran all phases against the probe
page, so its manual observation points are answered with structured records:

- **Phase 1 (repeat flags)**: held-key repeats arrive `repeat: true` — on a
  held letter key (`a`: first down repeat=false, next repeat=true) AND on a
  held ArrowRight at the slider (visible because pass-through doesn't
  consume). First-repeat cadence ~400ms at the Android framework rate.
- **Phase 2 (timestamp coarsening)**: the rapid-injection burst produced
  same-timestamp keydown/keyup pairs (`dt===0` deltas present in the
  delivered stream) — coalesced clocks are real on this lane, so the R1
  dt===0 closure is load-bearing here. The extension navigated correctly
  through the burst.
- **Phase 3 (Xray detail)**: readable detail on every navbeforefocus and
  the long-press, as above.
- **Baseline note, not a defect**: the checkpoint's Enter hold landed while
  the slider was focused, and the Enter keydown passed through without
  arming long-press. Cause: `range` is not in `NON_EDITABLE_INPUT_TYPES`,
  so the activation-consumption path deliberately skips it — the set is
  byte-identical between v3.3.0 and v3.4.0, so this is pre-existing
  behavior (activation keys never arm on slider controls). Whether a
  long-press gesture _should_ be available on sliders is a v4 product
  question, not a release regression.

### Verdict

v3.4.0 PASSES the host-soak gate in the raw-delivery host shape: zero
regressions against the v3.3.0 baseline matrix, and the release's headline
feature (modality-aware engagement) is validated end-to-end on-device
through the real Android InputReader → View dispatch → GeckoView pipeline.
The flutter-side evidence is the v1.9.0 validation program run against these
same upstream bytes (866 JVM tests, both emulator lanes, the R6 probe
oracle). Both integration shapes are covered; the release cut may proceed.

Lane hygiene: emulator and probe server stopped after the run; observations
archived outside the repo under `~/Library/Logs/atv-probe-archive/`.
