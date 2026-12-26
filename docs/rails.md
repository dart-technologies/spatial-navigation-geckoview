# Rail ergonomics contract (v3.3.0)

The canonical media-launcher rail — horizontal containment, vertical freedom,
position memory:

```html
<div data-focus-group="rail-1;boundary=contain-x;enterMode=last">
  <!-- tiles as focusable members -->
</div>
```

- `boundary=contain-x` confines horizontal movement to the rail container
  while vertical escape stays free — the rail contract "contain horizontally,
  free vertically". `contain-y` is the inverse (vertical lists). `contain`
  remains direction-agnostic confinement.
- `enterMode=last` is required for position memory: vertical re-entry restores
  the remembered tile. (`remember` without `enterMode=last` is inert — the
  pre-v3.3.0 documentation error.)
- Edge behavior: at rail end with `contain-x`, focus stays horizontally but
  vertical exit works. With `boundary=wrap`, focus wraps within the rail
  container only.
- Scroll integrity: snap alignment is container-scoped (post-hardening), so
  horizontal rail steps never vertically re-center the page.

## Media keys

Media keys (play/pause, fast-forward, rewind, stop) are positional, not
navigational: the extension never consumes them. Handler paths intercept only
directional keys, Enter/Space, and (when enabled) activation holds — media
keycodes pass through to page listeners in every focus state. Back-key return
to the origin tile relies on rail memory (`enterMode=last`) plus host routing
of the Back keycode (v4.0 protocol scope).

## Slider pass-through

On `input[type=range]`, `role=slider`, and `role=spinbutton`, value-axis arrows
pass through to the control unconsumed (seeking is the control's own
operation); cross-axis arrows navigate away. `aria-orientation="vertical"`
inverts the value axis on custom slider controls; spinbuttons are vertical by
platform convention. Native range inputs follow the engine's rendered axis
instead. Gecko honors
`orient="horizontal"`/`"vertical"` as physical overrides and resolves the
default inline axis (or explicit `orient="block"` block axis) against
vertical/sideways CSS writing modes. Engines without the Gecko-only `orient`
attribute ignore it: writing modes decide, with legacy `slider-vertical`
appearance remaining vertical — no ARIA orientation is required.

## Input contract (v3.3.0, empirically validated on ATV)

### Keycode-to-key translation

Hosts deliver Android keycodes through GeckoView's input pipeline; Gecko
translates them into DOM `KeyboardEvent.key` values. The extension's
behavioral contract is keyed to these translations:

| Android keycode                          | DOM `key`                 | Extension behavior                                        |
| ---------------------------------------- | ------------------------- | --------------------------------------------------------- |
| `KEYCODE_DPAD_UP/DOWN/LEFT/RIGHT`        | `ArrowUp/Down/Left/Right` | Directional navigation (consumed when a move occurs)      |
| `KEYCODE_ENTER`, `KEYCODE_DPAD_CENTER`   | `Enter`                   | Activation; held press arms long-press when configured    |
| `KEYCODE_ESCAPE`                         | `Escape`                  | Cancels an armed long-press hold                          |
| `KEYCODE_BACK`                           | —                         | **Filtered by Gecko before content dispatch** — see below |
| Media keycodes (play/pause, FF/RW, stop) | `MediaPlayPause` etc.     | Never consumed — positional, not navigational             |

**Android Back**: GeckoView deliberately filters `KEYCODE_BACK` before
content dispatch, so web content never sees it as a DOM key. Hosts that want
Back to reach the extension (e.g. as a long-press cancel or navigation
signal) must translate it to `KEYCODE_ESCAPE` before the event enters Gecko —
this is what flutter-geckoview's `injectKeyEvent` does. Hosts that keep
Android Back for native navigation need do nothing.

### Trusted-input requirement

The extension ignores untrusted input by design: page-world
`new KeyboardEvent(...)` dispatch (the pre-v3.3.0 flutter host shape) is
`isTrusted=false` and is treated as hostile/irrelevant script noise. Keys
must enter through a real input pipeline:

- **Raw platform delivery** (react-native-geckoview): physical/adb-injected
  keys traverse Android view dispatch into GeckoView natively.
- **Consume-and-re-inject** (flutter-geckoview): the platform view consumes
  physical DPAD keydowns to prevent Android focus traversal escaping the web
  surface; the host re-injects them through `injectKeyEvent`, which dispatches
  real Android `KeyEvent`s into GeckoView's `onKeyDown`/`onKeyUp`. Re-injection
  must preserve the platform `repeatCount` (held-key auto-repeat is how
  multi-step traversal is distinguished from duplicate-key abuse) and must
  send the paired key-up.

### Delivery preconditions (empirically mapped on ATV)

Platform-delivered input reaches web content only when **Android-view focus**
sits inside the GeckoView — which is decoupled from web-content focus and not
visible in the a11y tree. Practical consequences measured on-device:

- After typing in a native url-input, keystrokes continue to type into it
  until focus leaves — keys never reach the page.
- Native chrome (back/reload buttons) holding Android focus consumes DPAD
  keys for native traversal; DPAD_CENTER activates the focused button.
- **Touch-mode absorption**: the first DPAD press after any touch interaction
  is partially consumed exiting touch mode (down lost, up may arrive).
  Sacrificial priming presses are mandatory in test lanes.
- A bare `repeat=true` keydown with no witnessed sequence start is a valid
  continuation, not an anomaly — sequence-start logic must tolerate it.

Test-lane canary: inject a key the extension never consumes (e.g.
`KEYCODE_A`). If it does not arrive at page listeners, the lane is measuring
Android chrome focus, not the web pipeline — no behavioral conclusion is
valid until the canary passes.

### Repeat fidelity

Android represents held-key auto-repeat as repeated `ACTION_DOWN` events with
increasing `repeatCount`; Gecko surfaces them as trusted keydowns with
`repeat=true`. The framework's initial repeat delay is ~400ms on ATV
(measured exactly). Each repeat keydown navigates one step — this is the
held-key traversal contract. Hosts re-injecting keys must not collapse the
repeat count to zero: the extension uses it to distinguish genuine
auto-repeat from synthetic duplicate keydowns.
