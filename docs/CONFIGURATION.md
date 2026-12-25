# Configuration reference

All options are set via `window.spatialNavConfig` and validated against a schema —
malformed values are dropped with a warning rather than silently corrupting state.
The everyday options, their types, and defaults live in the
[README Configuration section](../README.md#configuration). This page is the deep
reference for the **safe-range clamping** and **per-field validation** the
validator applies.

## Safe-range clamping (3.0.1+, extended in 3.1.0)

Every numeric config value is clamped to a safe range at config read time.
Out-of-range values are corrected to the nearest bound. This stops a malicious
config from making the overlay invisible, off-screen, or paint-thread-prohibitive,
or from setting observer debounces / cache timeouts to hostile extremes.

### Visual styling

| Option                    | Min   | Max          | Default      |
| ------------------------- | ----- | ------------ | ------------ |
| `outlineWidth`            | `1`   | `20`         | `3`          |
| `outlineOffset`           | `0`   | `50`         | `3`          |
| `overlayZIndex`           | `1`   | `2147483644` | `2147483644` |
| `arrowScale`              | `0.1` | `4`          | `1.0`        |
| `safeAreaMargin`          | `0`   | `200`        | `12`         |
| `overlayScrimOpacity`     | `0`   | `1`          | `0.06`       |
| `overlayGlowOpacity`      | `0`   | `1`          | `0.35`       |
| `overlayGlowBlur`         | `0`   | `64`         | `14`         |
| `overlayInnerGlowOpacity` | `0`   | `1`          | `0.16`       |

### Observers and timers _(3.1+)_

| Option                   | Min | Max     | Default |
| ------------------------ | --- | ------- | ------- |
| `mutationDebounce`       | `0` | `5000`  | `100`   |
| `scrollThreshold`        | `0` | `1000`  | `8`     |
| `virtualScrollDebounce`  | `0` | `5000`  | `150`   |
| `precomputeCacheTimeout` | `0` | `60000` | `500`   |
| `longPressThresholdMs`   | `0` | `3000`  | `0`     |
| `intersectionThreshold`  | `0` | `1`     | `0`     |

`focusRestingElement` (v3.3.0+, string selector, default `''` = disabled):
where focus rests when no other recovery path is valid — e.g. the playback
surface root. Validation: 128-char cap, complexity cap (reusing the hardened
selector scanner), extension-chrome selectors rejected; eligibility checked at
use time, degrading to ordinary recovery rather than stranding focus.

`longPressThresholdMs` (v3.3.0+) enables the long-press gesture surface. `0`
(default) disables it and preserves keydown activation exactly as v3.2.x. Any
positive value enables **keyup-migration mode** — activation moves from keydown
to keyup so a hold can be measured — with values in `(0, 200)` floored to `200`.
When a held activation key crosses the threshold, a cancellable
`spatialNavigationLongPress` CustomEvent (bubbles, `detail: {key, duration,
target}`) dispatches at the focused element once per hold; a `preventDefault()`
on that event suppresses keyup activation (the page owns the outcome), while an
unhandled long-press degrades to ordinary activation. Cancellation triggers —
focus moving, blur of the held element, `visibilitychange`, Escape/BrowserBack,
DOM disconnect, installation supersession — abort the gesture without firing or
activating. See `docs/prd/0001-media-launcher-playback-roadmap.md` R2 for the
activation-timing decision record.

`scrollThreshold` is **deprecated and a no-op**: retained for config compatibility only — scroll handling no longer consults it (see `navigation/handlers.ts`). It will be removed in the next major version.

### Scoring _(3.1+)_

| Option                   | Min | Max    | Default |
| ------------------------ | --- | ------ | ------- |
| `overlapThreshold`       | `0` | `4096` | `0`     |
| `gridAlignmentTolerance` | `0` | `4096` | `20`    |
| `minElementSize`         | `0` | `4096` | `1`     |

## Field validation

`color` and `disabledColor` are parsed into validated integer RGB triples by
`parseColor()`. Accepted input forms are `#rgb`, `#rrggbb`, numeric
`rgb(r, g, b)`/`rgba(r, g, b, a)`, and the legacy comma-separated `r, g, b`
triple. Strings that do not match those forms fall back to the default — they
cannot inject arbitrary CSS into the shadow-DOM `:host` block.

`virtualContainerSelectors` is capped at **32 entries**; each entry is capped at
**256 characters**. Excess entries are dropped with a warning. At scan time at
most **64 matching virtual containers** are instrumented (each otherwise costs
up to three sentinel observations). Focus-group discovery is likewise capped at
**512 group containers per refresh**. These bounds prevent DoS via hostile
selector/group density and avoid full-match-list materialization.

`iframeSupport` and `focusGroups` nested objects are field-validated _(3.1+)_:
unknown keys are dropped and `focusMethod`/`boundaryBehavior` enums are checked
against allowlists. Free-form nested data is depth/key/array/string bounded and
copied into null-prototype objects before use.

`focusGroups.enabled` defaults to `true`, matching the documented behavior that
`data-focus-group` attributes work without additional setup. Setting it to
`false` disables group discovery and membership while leaving ordinary spatial
navigation intact.

Runtime config updates should come through the native `configUpdate` channel.
They are revalidated, deep-merged one level for nested objects, copied into the
initialized state config, and followed by a bounded focusables rescan. Mutating
`window.spatialNavConfig` after initialization is not the authoritative runtime
path for scoring/CSS-navigation decisions; set the global before the content
script initializes instead.
