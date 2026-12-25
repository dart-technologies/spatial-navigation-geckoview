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
inverts the value axis; spinbuttons are vertical by convention.
