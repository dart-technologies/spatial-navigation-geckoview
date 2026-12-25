# Documentation

Reference and guides for `@dart-technologies/spatial-navigation-geckoview`.
Start at the [project README](../README.md) for features, install, and usage.

| Doc                                  | What's in it                                                                                        |
| ------------------------------------ | --------------------------------------------------------------------------------------------------- |
| [API reference][api]                 | Generated TypeDoc for the public API — published to GitHub Pages from `main`.                       |
| [ARCHITECTURE.md](ARCHITECTURE.md)   | Components, the two outbound message paths, native-host selection, trust boundaries, build outputs. |
| [CONFIGURATION.md](CONFIGURATION.md) | Safe-range clamping bounds and per-field config validation rules.                                   |
| [SCORING.md](SCORING.md)             | Candidate scoring algorithm — pass table, score formula, weight hierarchy.                          |
| [PRESETS.md](PRESETS.md)             | `applyPreset()` form-factor profiles (tv / phone / tablet / kiosk).                                 |
| [MIGRATION.md](MIGRATION.md)         | Version-to-version upgrade notes, newest first.                                                     |
| [COMPARISON.md](COMPARISON.md)       | How this extension compares to the WICG polyfill and Pathduck.                                      |

Design decisions are recorded under [`adr/`](adr/). Product roadmaps live
under [`prd/`](prd/) — currently [PRD 0001 — Media Launcher Playback](prd/0001-media-launcher-playback-roadmap.md).

- [Rails, sliders, and playback input contracts](rails.md) — canonical rail markup, slider pass-through, media-key and Back-key contracts (v3.3.0+)

[api]: https://dart-technologies.github.io/spatial-navigation-geckoview/

Project-level docs live at the repository root: [CONTRIBUTING.md](../CONTRIBUTING.md),
[RELEASING.md](../RELEASING.md), [SECURITY.md](../SECURITY.md), and
[CHANGELOG.md](../CHANGELOG.md).
