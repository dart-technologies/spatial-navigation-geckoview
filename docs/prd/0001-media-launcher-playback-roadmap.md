# PRD 0001 — Media Launcher Playback: Remote-First Navigation

|              |                                                                                                 |
| ------------ | ----------------------------------------------------------------------------------------------- |
| **Status**   | Draft for review                                                                                |
| **Author**   | Devin (Dart Software Factory)                                                                   |
| **Date**     | 2026-12-19                                                                                      |
| **Product**  | `@dart-technologies/spatial-navigation-geckoview`                                               |
| **Baseline** | v3.2.0 + hardening arc (main @ `0ffbe70`, incl. the baseline hardening patch)                   |
| **Scope**    | Next sprint (detailed) + versioning roadmap through two subsequent major releases (directional) |

---

## 1. Context and thesis

Spatial navigation is the load-bearing input layer of every screen a
remote control touches. The extension today is a _general-purpose_
WICG-compatible spatial navigation engine — geometrically accurate,
hardened to an adversarial standard, and form-factor aware (the `tv`
preset). But "general purpose" means the specific interaction patterns of
**media launcher playback** — the dominant use case for GeckoView hosts on
Android TV and AAOS — have never been designed for as a first-class
workload.

The thesis of this roadmap: **the remote is not a keyboard.** A handheld
D-pad remote differs from keyboard input in ways the current architecture
treats as edge cases rather than the primary design constraint:

1. **Held keys are the norm, not the exception.** Users hold Right to
   glide across a rail; they hold Down to scan a list. Genuine key-repeat
   is the dominant input frequency — and today the anti-amplification
   suppression (50 ms same-key threshold, written to bound trusted-input
   amplification) eats genuine hardware repeats whole.
2. **There are only five buttons that matter** — Up/Down/Left/Right/OK —
   plus a small media-key cluster (play/pause, fast-forward, rewind, stop)
   whose semantics are _positional_, not navigational: play/pause must work
   no matter where focus sits.
3. **Content outnumbers viewport 100:1.** Rails are long, virtualized, and
   lazy. Navigation across virtualization boundaries is the defining
   correctness problem of media browsing, and it is barely a solved problem
   anywhere in the industry.
4. **Playback is a mode, not a page.** Transport overlays appear and
   vanish on timers; focus is constantly being invalidated by the UI
   itself. The extension already survives hostile invalidation — the
   playback overlay is the _benign_ version of the same problem and should
   reuse the same machinery deliberately.

Nothing in this document proposes weakening the hardening posture. Every
feature ships through the same gate: Devin Review convergence, mutation-
proven regression tests, real-browser e2e, and the full exit-code gate.

## 2. Goals and non-goals

### Goals (next sprint)

- **G1.** Held-key navigation is smooth and correct on genuine hardware
  repeat — without weakening the trusted-input cost bound the suppression
  exists to enforce.
- **G2.** Long-press is a first-class, distinguishable input gesture for
  both activation keys (context menus on tiles) and directional keys
  (accelerated traversal).
- **G3.** Rail ergonomics match platform expectations: per-rail focus
  memory, correct edge behavior, scroll alignment that keeps the focused
  tile in the visible band without jank.
- **G4.** Playback-overlay focus recovery is deterministic: when the
  transport overlay hides the focused control, focus lands somewhere
  sensible and returns correctly on re-show.
- **G5.** A media-launcher reference fixture exercises all of the above in
  real Chromium e2e — the bar this project set is real-browser proof, and
  the sprint output must meet it.

### Goals (roadmap)

- **G6.** A media-input protocol surface so GeckoView hosts can route
  Android remote keycodes (media keys, colored keys) into the page with
  documented semantics.
- **G7.** Virtualization-aware navigation: correct directional behavior
  when candidates leave/enter the DOM across rail scrolling.
- **G8.** AAOS-specific integration patterns documented and proven in an
  automotive emulator lane.

### Non-goals

- **N1. Playback itself.** Media decoding, ExoPlayer/Media3 integration,
  DRM, media sessions — the launcher app and host own playback; the
  extension owns _navigation and input semantics_ only.
- **N2. Voice/search input.** Deliberately out of scope for the major
  releases covered here; noted as a 5.0-era consideration.
- **N3. Touch interaction quality.** Touch already works; the remote is
  the unsupported input class, and this roadmap is unapologetically
  remote-first.
- **N4. TV web-platform emulation.** The extension does not polyfill TV
  media APIs; pages targeting the launcher use case use standard web
  platform surfaces.

## 3. Personas and use cases

### Personas

- **Riley — the viewer.** Sits ten feet from the screen, holds the remote,
  navigates by feel. Never sees a cursor. Forgives nothing: one swallowed
  keypress or one focus jump to nowhere and the app "feels broken."
- **Marisol — the launcher developer.** Builds the media launcher as a web
  app inside the GeckoView host. Wants platform-convergent behavior
  (Android TV users already know how rails behave) without writing
  navigation logic.
- **Gordon — the host integrator.** Embeds GeckoView in the Android/AAOS
  shell, owns keycode routing from the input system to the web layer.
  Wants a documented contract, not a behavior they must reverse-engineer.

### Use cases

**UC1 — Rail browsing (home launcher).** Riley scrolls vertically to a
rail ("Continue Watching"), then horizontally across twenty tiles. The
rail remembers his position when he leaves and returns vertically. At the
rail's end, focus either stops or wraps per the launcher's design — and
holding Right glides across tiles at a comfortable, accelerating rhythm
rather than stuttering or jumping.

**UC2 — Entering playback.** Riley presses OK on a tile. Playback starts
full-screen. The transport overlay is hidden. He presses any D-pad key:
the overlay appears _with focus already on the primary control_
(play/pause). After five idle seconds the overlay hides; focus does not
strand — it returns to a defined resting state. When he presses Back, he
lands on the exact tile he started from, scroll position intact.

**UC3 — Seek and transport.** On the seek bar, Left/Right seek by
increments; _holding_ accelerates. Play/pause works from the media key
even when focus is on the episode list. Fast-forward/rewind keys step
through standard speed tiers (2×/4×/10×) without focus ever leaving the
transport zone.

**UC4 — Long-press context actions.** Riley long-presses OK on a tile and
gets the context menu (remove from row, more like this). The long-press is
distinguishable from repeated short presses — three quick OK presses never
trigger it, one held press always does.

**UC5 — Live catalog density.** The launcher renders thousands of tiles
across dozens of virtualized rails. Riley's traversal never stalls, never
loses focus into an unrendered region, and never selects a tile that has
been recycled out from under him.

**UC6 — Automotive passenger display (AAOS).** The same launcher runs in
the car's rear-seat or parked-front display. Input arrives through the
vehicle's rotary controller or touchpad-with-focus semantics rather than a
handheld remote — the same navigation contract holds because the host
maps input into the documented protocol.

## 4. Sprint scope — detailed requirements

Duration assumption: one sprint (~2–3 weeks of factory capacity). Every
requirement carries acceptance criteria verifiable in the project's
existing gate discipline.

### R1 — Genuine hardware repeat must survive amplification suppression

**Problem.** `RAPID_REPEAT_THRESHOLD_MS = 50` suppresses same-key events
arriving within 50 ms of the previous one, for navigation and activation
keys. Android key-repeat for a held D-pad key typically starts after a
~400–500 ms delay and then fires every 25–50 ms — meaning the current
suppression treats _genuine held-key input as hostile input_ and swallows
most of it. Rail gliding (UC1) is effectively broken on real hardware
today.

**Corrected threat model (amendment).** The suppression does not meaningfully
defend against synthetic `new KeyboardEvent(...)` amplification — those events
carry `isTrusted === false` and are dropped upstream of the threshold
entirely. What it actually bounds is cost amplification from _trusted_ input:
host-pipeline duplicate dispatch, hardware contact bounce, and injected-but-
trusted key streams from embedding layers. Any of those can arrive faster
than navigation costs can absorb. The fix must discriminate genuine held-key
repeat within the trusted channel, not remove the bound.

**Design.** Browsers and embedded platforms set `KeyboardEvent.repeat =
true` on genuine auto-repeated key events; hostile synthetic dispatch
(`new KeyboardEvent(...)`) defaults `repeat` to false _and is already
untrusted at the dispatch level_. The discrimination architecture:

1. Events with `repeat === true` bypass the rapid-repeat suppression —
   they are the platform's own attestation of held-key state.
2. The suppression continues to apply to `repeat === false` bursts — the
   population where trusted-channel amplification actually lives (hardware
   bounce, host duplicate dispatch, injected-but-trusted streams); synthetic
   events never reach it, having been dropped upstream as untrusted.
3. Verify `repeat` semantics in lanes of ascending fidelity: the
   Playwright/Chromium e2e harness first (validates the engine-side
   contract), then the Android TV emulator lane at M3.3.3 (validates the
   Android input pipeline → GeckoView injection path, which runs the same
   input code as physical devices). If the embedded chain drops the flag
   — unverifiable until the emulator lane runs — the host integration
   contract must specify injection flags, and **the direction-key
   rate-limiting fallback design is mandatory, not optional**: the ship
   decision cannot depend on emulator-unverified assumptions.
4. **Sequencing constraint (load-bearing).** The residual
   `timeSinceLast === 0` hole in the coalesced-clock path must be closed
   only _with or after_ this discrimination lands: closing it first makes
   genuine held-key input on coarsened-clock embeds suppress _harder_
   than today. The dt===0 acceptance criterion is part of this
   requirement precisely because the two changes share a landing order.
5. The hostile-input analysis must be re-adjudicated in writing: does
   trusting `repeat` re-open anything? (Answer to verify: hostile pages
   cannot set `repeat: true` into a _trusted_ event chain — synthetic
   events are already excluded from privileged behavior wholesale; the
   suppression specifically protects cost amplification from _trusted_
   rapid input, so the residual is a user holding a key very fast, which
   is the use case itself.)

**Acceptance criteria.**

- In real Chromium e2e: a simulated held Right key (keydown at 40 ms
  intervals with `repeat: true`) advances focus across ≥ 10 consecutive
  tiles without loss.
- The rapid-input suppression regression tests (written in the
  trusted-input rounds) continue to pass unmodified in behavior:
  `repeat: false` bursts remain suppressed.
- Written adjudication of the trust analysis lands in the commit message
  and the skill if it generalizes.

### R2 — Long-press as a first-class gesture

**Problem.** Nothing distinguishes "OK held for 800 ms" from "OK pressed
thrice." Launchers universally use long-press for context menus (UC4);
today integrators must reimplement detection per-page against key events
the extension partially consumes.

**Design.** Extension-level long-press detection with an event surface,
not a page-level reinvention. **Corrected premise (amendment): activation
fires on keyDOWN today, not keyup** — so "keyup before threshold = ordinary
activation" is not a design option without a migration decision, and the
two shapes must be adjudicated explicitly:

- **Option (a) — keyup migration:** activation moves from keydown to keyup
  for activation keys, making pre-threshold keyup the natural ordinary-
  activation path. Cost: changes the activation timing contract every
  integrator currently observes; transient user activation state (which
  gates platform APIs like fullscreen and playback) must be verified to
  survive the keyup boundary in Chromium _and_ Gecko desktop before this
  shape is implementable — **that experiment is a blocking task, not a
  checkbox.**
- **Option (b) — concurrent gesture:** activation stays on keydown; a
  long-press that crosses threshold retroactively labels the gesture, and
  the page learns to ignore the initial activation for held presses. Cost:
  the activation side effect already happened — acceptable for context
  menus that replace state, wrong for irreversible actions.
- **Decision required (owner, §8):** the recommendation is keyup-migration
  as opt-in via `longPressThresholdMs > 0` (default `0` = off in v3.3.0,
  preserving keydown activation), evaluating a platform-convergence default
  for v4.0 pending the experiment. Do not commit the `tv` preset to global
  keyup activation in this sprint.

Whichever shape: when an activation key is held past threshold, dispatch a
cancellable `spatialNavigationLongPress` CustomEvent at the focused element
with the original key identity — once per hold, at threshold crossing, with
repeat events in between not re-firing it. `longPressThresholdMs` clamps to
200–3000 ms, default 600 ms when enabled.

- Directional long-press does _not_ emit this event; directional holding
  is accelerated traversal (R1), and conflating the two would misfire
  context menus during rail glides.
- Cancellation triggers — the timer dies without firing on: `blur` of the
  held element, `visibilitychange`, focus moving for any reason, Escape/Back
  keydown, DOM disconnect of the target, or installation supersession. Each
  is a regression test; a long-press that outlives its context is the
  gesture equivalent of a stranded write.
- `preventDefault` semantics are specified: a cancelled long-press event
  suppresses nothing retroactively under option (b) and suppresses keyup
  activation under option (a) — the exact contract follows the activation
  decision and must be written into the implementation PR description.
- Null-clock polarity: when the intrinsic monotonic clock is unavailable,
  detection must fail toward ordinary activation (never brick pressing OK)
  — a timer that cannot measure time does not exist, and the keydown path
  proceeds exactly as if long-press were disabled. Same polarity class as
  the null-sentinel migration in the baseline hardening patch.
- The detection state machine must respect the existing event-lock
  ownership machinery (one installation, atomic lock) and the hostile-input
  rules (synthetic keydown/keyup pairs cannot simulate holds — the existing
  trusted-event gates already cover this; extend the regression tests).
- Timer hygiene: the long-press timer uses the intrinsic monotonic clock
  domain — this is exactly the writer/reader coherence class the factory
  distilled; the implementation must pass a clock-domain review checklist
  before merge.

**Acceptance criteria.**

- Unit: threshold-crossing fires exactly once per hold; pre-threshold
  keyup fires never; rapid short presses never fire it; keyup after
  threshold does not double-fire.
- Real-browser e2e: long-press on a fixture tile opens the fixture's
  context menu; three rapid presses do not.
- Clock-domain field-centric audit included in the PR description.

### R3 — Rail ergonomics package

**Problem.** Pieces exist (focus groups with `remember`, boundary modes,
snap-aware scroll alignment via CSS properties) but they have never been
integrated, validated, or documented as a rail architecture. Marisol
should get correct rail behavior from markup patterns, not bespoke wiring.

**Design.**

1. **Rail markup contract** — document and validate the canonical
   pattern. Corrected example (amendment — the original draft was
   non-functional on two counts): `remember` is inert without
   `enterMode=last`, and `boundary=contain` is direction-agnostic, so it
   traps vertical escape — the opposite of rail ergonomics. The contract
   is "contain horizontally, free vertically," which requires the
   axis-scoped boundary below:

   ```
   data-focus-group="rail-N;boundary=contain-x;enterMode=last"
   ```

   **Axis-scoped containment is elevated from "investigate" to a required
   mini-RFC for M3.3.1 (amendment).** Recommended shape: extend the
   `boundary` enum with `contain-x`/`contain-y` (single attribute, minimal
   parser change) rather than adding `boundaryX=` keys — it composes with
   the existing chain-walk machinery without a second lookup dimension,
   and the v4.0 schema can relabel later. The mini-RFC lands inside the
   sprint PR; if the semantics fork grows past one new mode, defer to the
   4.0 config schema instead.

2. **Edge behavior verification** — at rail end with `boundary=contain-x`,
   focus stays horizontally but vertical exit works; with wrap, focus wraps
   to the rail start. The scroll-integrity half of this concern is already
   closed: the baseline hardening patch scoped scroll-snap alignment to the
   snap container with the cross axis pinned `nearest` (horizontal rail
   steps can no longer vertically re-center the page) — the sprint verifies
   that behavior end-to-end in launcher geometry rather than assuming it.
3. **Scroll alignment** — validate the scoped snap-alignment path (post-
   hardening patch: container-scoped, physical-axis, ownership-aware)
   against real launcher geometry: partially-visible peek tiles must be
   reachable without double-press; the scroll must settle predictably so
   tile N+1 is always the geometric winner of Right.
4. **Focus memory on return** — vertical re-entry into a rail restores
   the remembered tile (exists via `enterMode=last`); verify under
   virtualization where the remembered tile may have been recycled out
   of the DOM and back — identity must be element-identity, not index
   memory (document the limitation: position-identity memory under full
   virtualization is v5.0.0 scope — see the roadmap section).

**Acceptance criteria.**

- Real-browser fixture: three rails × eight tiles, vertical movement
  preserves per-rail memory, horizontal containment is exact, peek tile
  reachable in one press from rail start.
- The rail markup contract lands in `docs/` with a copy-paste example.

### R4 — Playback-overlay focus recovery

**Problem.** Transport overlays appear/disappear on idle timers. The
extension already recovers when focused elements vanish (`ensureValidFocus`
machinery) — but the _correct_ playback behavior is more specific:
overlay-show should seize focus onto the primary control; overlay-hide
should return focus to a defined resting state; and a media-key press
with hidden overlay should both show it _and_ act.

**Design.** Integrator-facing focus orchestration primitives rather than
extension-internal magic: the launcher controls its overlay lifecycle.
Corrected premises (amendment):

- **`ensureValidFocus` is lazy today** — recovery runs when the next
  keypress finds focus invalid, not when invalidation happens. The
  recovery contract must be specified explicitly: lazy recovery means
  focus can sit invisible between hide and the next input; proactive
  recovery (on mutation-observer convergence) costs scan work on every
  overlay cycle. Sprint decision required, with lazy-plus-documented-
  sequencing as the recommended baseline and proactive as opt-in.
- **A div-based playback overlay is not trapped.** `focusTrapDetection`
  is `:modal` enforcement plus heuristic close-control detection — unless
  the overlay uses `showModal()` or declarative group containment, arrows
  can navigate out of it onto the dimmed background. The markup contract
  must say which, and the fixture must use the documented pattern.
- **`focusRestingElement` needs validation rules**, not just a selector:
  selector-complexity cap and length cap (the hostile-input discipline
  applies to config surfaces too), extension-chrome exclusion, and an
  eligibility check at use time — a resting element that is itself
  ineligible must degrade to ordinary recovery, not strand focus harder.

What the extension must guarantee is (a) deterministic focus recovery
when the focused control becomes ineligible under the specified recovery
contract, (b) correct modal/trap behavior while the overlay is visible
_given the documented markup pattern_, (c) documented sequencing so the
launcher's show/hide code triggers scan convergence without racing the
mutation debounce. Sprint scope is validation + documentation + fixing
the gaps the validation exposes — with one deliberate feature: the
`focusRestingElement` config defining where focus rests when nothing else
is valid (playback surface root), validated as above.

**Acceptance criteria.**

- Real-browser fixture: overlay auto-hide/show cycle driven by a timer;
  focus never strands on an invisible control; re-show lands on the
  primary control in one keypress.
- Documented integrator sequencing in `docs/` (show → scan convergence →
  focus assertion).

### R5 — Media-launcher reference fixture and e2e suite

**Problem.** The e2e fixtures are feature-oriented, not use-case-oriented.
The sprint's regression-proof artifact is a realistic launcher fixture.

**Design.** A new `e2e/fixtures/launcher.html`: three virtualized-ish
rails (one RTL, exercising physical-direction correctness), a playback
detail page with auto-hiding transport overlay (CSS-hidden cycles _and_
rapid show/hide cycling, the benign-invalidating stress shape), a native
range-input seek bar, a context-menu long-press surface, a
duplicate-group-ID virtualization swap lane (rail re-rendered with the
same group id and recycled element identities — the memory-under-
recreation validation), an `Alt+ArrowLeft` pass-through assertion, and
remote-key simulation helpers. The fixture becomes the permanent home of
media-launcher e2e and the reference integration Marisol copies. Bundle-
size headroom note: fixtures are served unminified in the e2e lane and do
not count against extension bundle budgets, but the _production code_ the
sprint adds (pass-through, long-press, axis boundaries) does — expect one
audit-trailed budget bump and pre-announce it in the sprint PR.

**Acceptance criteria.**

- All R1–R4 and R6 acceptance tests live in this fixture.
- Fixture does not geometrically perturb the existing behavior fixture
  (the lesson from the slotted-modal addition — new file, not new
  sections).

### R6 — Slider pass-through and playback-mode input contract (amendment)

**Problem.** UC3's core interaction is impossible today: arrow keys on a
seek bar are swallowed into spatial navigation, so a native
`input[type=range]` can never receive the Left/Right that _is_ its seek
operation. The adjudicated defect shape (from the adversarial review):
range inputs report editable for activation purposes (correctly killing
Enter/Space activation) while the arrow path never consults editability
at all — adding range to the non-editable list fixes nothing; the correct
fix is an arrow-path pass-through for slider semantics. Additionally:
media keys (play/pause, FF/RW, stop) and the Back key have no documented
contract at all.

**Design.**

1. **Slider pass-through** — when the focused element is
   `input[type=range]`, `role=slider`, or `role=spinbutton`, arrow keys
   on the control's value axis pass through to the control unconsumed;
   the cross axis still navigates away. The threat adjudication is
   written: passing through is safe because the control's own key handling
   is the platform's, not the page's.
2. **Media-key non-interception contract** — media keys are positional,
   not navigational: the extension never consumes them, and the host
   routing table (4.0 protocol work) documents which keycodes reach the
   page. Sprint scope: document the non-interception guarantee and verify
   no handler path touches them.
3. **Back-key return contract** — Back from playback returns to the
   origin tile with scroll position intact, relying on rail memory (R3)
   plus browser-history or host-routing semantics documented per lane.
   Sprint scope: specify the contract and validate the memory half in the
   fixture; host routing of the Back keycode itself is 4.0 protocol scope.

**Acceptance criteria.**

- Real-browser fixture: arrows on a range seek bar move the slider value
  (verify `input` events), cross-axis arrows navigate away normally.
- Media keys dispatched at the fixture page arrive at page listeners
  unconsumed in every focus state.
- Modifier-chord regression (already shipped in the baseline hardening
  patch): `Alt+ArrowLeft` reaches the page unconsumed — pinned in the
  fixture.

## 5. Versioning roadmap

The sprint's output is additive and backward-compatible. The majors are
where the architecture consolidates.

### v3.3.0 — "Remote ergonomics" (end of next sprint)

Additive minor. Contents: R1–R6 above. No breaking changes; config keys
are additive; the messaging protocol is untouched. Release gate: full
factory gate + Devin Review convergence, per policy.

**Milestones:**

- M3.3.1 (week 1): R1 + R2 landed with regression proofs.
- M3.3.2 (week 2): R3 + R4 + R6 validation, gaps fixed.
- M3.3.3 (week 3): R5 fixture complete, review convergence, release.

### v4.0.0 — "Media input architecture" (following quarter)

Breaking major. The theme: input semantics become explicit architecture
rather than emergent behavior.

**Candidate breaking changes (each requires its own mini-RFC before commit):**

- **Messaging protocol v2.** New outbound types for playback-relevant
  events (`focusZoneChange`, `playbackOverlayState`); inbound command
  surface for host-driven key routing with an explicit key-routing table
  — which Android keycodes reach the page, which the host intercepts,
  which the extension consumes. Versioned protocol negotiation replaces
  probe-and-lock-only host detection.
- **Config schema v2.** Preset composition instead of single-preset
  selection (`applyPreset(['tv', 'media-launcher'], overrides)`);
  removal of legacy spellings (`enter=` in favor of `enterMode=`);
  deprecated config keys dropped with a documented migration.
- **Long-press/gesture API generalization** — the sprint's single
  long-press event becomes a configurable gesture surface (press-and-hold
  tiers, repeat acceleration curves).

**Milestones:**

- M4.1: protocol v2 mini-RFC + host integration spec published for review.
- M4.2: config schema v2 + migration guide.
- M4.3: implementation complete behind the versioned protocol.
- M4.4: reference host (flutter-geckoview) integration proven in a real
  app; review convergence; release.

### v5.0.0 — "Catalog-scale navigation" (subsequent)

Breaking major. The theme: correctness and performance when content
vastly outnumbers viewport — the unsolved problem of media browsing.

**Directional scope (expected to refine during 4.x operation):**

- **Virtualization-aware navigation.** Position-identity memory
  independent of element identity (rails remember _positions_, restoring
  the correct re-rendered element); predictive candidate handling at
  virtualization boundaries; integration contracts for the major
  virtualization libraries.
- **Catalog-scale performance architecture.** Incremental scoring
  rather than full re-evaluation; scan partitioning across frames;
  navigation latency targets at 10k+ tile density with measurement
  infrastructure in CI.
- **Input modality unification.** Rotary controllers, touchpad-focus,
  and remote input unified under one navigation contract (the AAOS use
  case generalizes).

**Milestones:** to be drafted in the 4.0 post-release retrospective —
this PRD deliberately does not over-commit a two-major horizon.

## 6. Metrics and success criteria

- **Remote input fidelity:** zero swallowed genuine held-key repeats in
  the reference fixture at hardware-realistic repeat rates.
- **Navigation latency:** the existing benchmark proves single-call
  cost bounds in happy-dom — directional move < 50 ms and refresh < 200
  ms at 1k focusables (corrected from an earlier p95 claim — the harness
  measures wall-clock single calls, not distributions, and happy-dom is
  not a rendering engine). No p95 claim survives honest reading of the
  current infrastructure. A real-browser latency measurement harness —
  Playwright-driven keypress-to-focus-paint timing across percentiles —
  is an R5 fixture deliverable of this sprint; catalog-density targets
  belong to the 5.0 measurement harness built on it.
- **Focus correctness:** zero focus-strand events across the playback
  overlay lifecycle fixture in CI.
- **Integrator effort:** a launcher implementing rails + playback overlay
  against the documented contracts requires zero custom navigation code —
  validated by building exactly such a fixture using only public API.

## 7. Risks and mitigations

| Risk                                                                                      | Mitigation                                                                                                                                                                                          |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `event.repeat` is not faithfully delivered through the Android → GeckoView input pipeline | Verify in the Chromium harness first, then the ATV emulator lane at M3.3.3 (R1 step 3); if absent, the host contract specifies injection flags — do not ship heuristic guesswork                    |
| Repeat bypass re-opens amplification costs                                                | Written trust adjudication in R1; the benchmark gate measures scan cost; rate-limiting fallback designed before merge                                                                               |
| Long-press conflicts with existing rapid-repeat suppression and event locking             | The state machine is designed against the locking machinery explicitly; adversarial review round required before merge                                                                              |
| Axis-scoped boundary addition (`contain-x`/`contain-y`) complicates group semantics       | Mini-RFC inside the sprint PR; if semantics fork grows past one new mode, defer to 4.0 config schema                                                                                                |
| Virtualization promises leak into sprint scope                                            | Sprint validates memory under _re-creation_ only; true position-identity memory is explicitly 5.0                                                                                                   |
| Automotive input heterogeneity                                                            | AAOS validation coverage and contract correctness pulled forward into v4.0 per owner resolution (open question 3); input-model _unification_ remains a later theme — validate, don't abstract early |

## 8. Open questions for the owner

~~1. **Host keycode inventory.**~~ **Resolved (owner decision, 2026-12-25 —
audit executed empirically against both host trees).** The inventory is no
longer hypothetical: `react-native-geckoview` handles DPAD×4/ENTER plus the
AAOS rotary surface (SYSTEM_NAVIGATION×4, NAVIGATE_PREVIOUS/NEXT, ROTATE)
and exposes host-configurable media-transport interception
(`interceptedMediaCommands`); `flutter_geckoview` **consumes DPAD/ENTER/
HOME natively** and re-injects navigation into JS — keys never reach the
page as platform keyevents on that host. The load-bearing consequence for
v4.0: R1's repeat-discrimination assumes trusted `repeat:true` keydowns
reach the page, which holds only where the host does not consume-and-
re-inject — and re-injected keys are exactly the "host-pipeline injection"
residual in the R1 threat model. **The v4.0 input contract must therefore
specify injection-fidelity requirements per host surface (repeat flags,
timestamps, trustedness) rather than assuming platform delivery, and the
contract documentation is surface-aware from v4.0 — AAOS hosts must not
integrate against assumptions the roadmap later breaks.** The media-key
routing table (4.0 M4.1) is written against this inventory.
~~2. **Reference launcher.**~~ **Resolved (owner decision, 2026-12-25):**
the fixture remains the regression reference — hermetic, mutation-proven,
CI-runnable, zero-navigation-code proof of API sufficiency. The soak gate
(RELEASING.md) designates the hosts' real launcher surfaces as the
integration-fidelity reference. No second synthetic reference is built;
the two lanes answer the two different questions.
~~3. **AAOS priority.**~~ **Resolved (owner decision, 2026-12-25): pulled
forward.** The automotive passenger-display case does not wait for the
5.0 era. Consequences: AAOS enters the v4.0 validation sequence (emulator
lane per the machine constraints, with the documented AAOS flake
mitigations — same-binary control runs, widened assertion windows), and
the surface-aware input contract of resolution 1 becomes the integration
surface AAOS hosts build against. Rotary-heterogeneity _unification_
remains a later design theme; what pulls forward is validation coverage
and contract correctness, not premature input-model abstraction.
~~4. **Breaking-change appetite.**~~ **Resolved (owner decision, 2026-12-25):
single v4.0 major.** Config schema and messaging protocol break together;
the migration guide is scoped to the two known hosts (the shim investment
of a split does not pay at n=2, and the atomic break keeps the design
coherent). Revisit only if a third integrator appears before v4.0 ships.
~~5. **Hardware access.**~~ **Resolved (owner decision):** no physical
Android TV rig exists. Validation ceiling is lanes of ascending
fidelity: happy-dom unit tests (logic), Playwright Chromium e2e
(engine-accurate input semantics), and the **Android TV emulator lane**
— which closes most of the hardware gap because the input pipeline code
path (Android InputReader → View dispatch → GeckoView injection) is
identical in emulator and physical devices; only physical remote/CEC
delivery quirks escape, and those are peripheral to the design
questions. Per machine constraints (one emulator at a time, 8 GB), the
emulator lane is a scripted-but-manual milestone checkpoint at M3.3.3
and M4.4 — never a per-PR gate. Consequences already applied in-line:
R1's repeat-flag verification uses the emulator lane at M3.3.3 with the
rate-limiting fallback mandatory; the transient-user-activation
experiment (R2) runs in Chromium + Gecko desktop with no Android
dependency; host-injection timestamp behavior becomes an emulator-lane
test case (adb-injected rapid keyevents, observed delivered
timestamps).

## 9. Process notes

- Every feature ships through the factory gate: Devin Review convergence
  (reviewer of record), mutation-proven regression tests, real-browser
  e2e, exit-code-authoritative full gate. No exceptions for "UX-only"
  features — the flat-tree coherence arc demonstrated that UX paths are
  where coherence defects live.
- The clock-domain checklist (field-centric writer audit, zero-init
  polarity, capture realm) applies to R2 by design and any future
  timer-bearing feature.
- This PRD itself was drafted against the merged post-hardening baseline
  (`2619770`) and amended after the baseline hardening patch (`0ffbe70`)
  landed the scroll-snap scoping, modifier pass-through, and input-handling
  corrections referenced throughout; accurate as of 2026-12-25.
