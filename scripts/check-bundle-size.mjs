#!/usr/bin/env node
/**
 * Bundle size budget check.
 *
 * Reads built artifacts in dist/ and asserts each one is under its budget.
 * Exits non-zero on a regression so CI can gate.
 *
 * Update the budgets after a deliberate increase (with PR justification).
 */

import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const DIST = 'dist';

/** Per-file budgets in bytes. Numbers are deliberate; bump with a PR comment. */
const BUDGETS = {
    // 130K→132K post-3.3.0 review-fix round (Devin Review PR #82): authenticated native-port
    // `engage` command for first-press-swallow hosts, native-tap echo-window correlation,
    // deferred-rAF modality re-verification, contained-boundary retained-focus repaint, and
    // de-privileging of the page-dispatchable compatibility bridges — +0.8K minified over the
    // 130K budget, duplication-free (shared retained-focus/engagement helpers).
    'spatial-navigation.js': 134_000, // UMD — 133K→134K (host-configurable direct session transport: dynamic per-send transport probe injected at the composition root — +0.3K minified over budget, config dependency inverted so the messaging bundle carries zero cost, single-instance verified) — 110K→112K post-3.2.0 (intrinsic-read captures for frame identity and modal connection probes, central attribute type validation, per-candidate geometry isolation — +269 bytes over budget across eight hardening rounds, minified delta verified small and duplication-free; mirrors the debug-bundle justification history below); 112K→114K (intrinsic containment proof chain — Node.prototype.contains capture, hit-test entry capture, revalidation re-proof — +253 bytes over budget, single-module verified); 114K→118K (child-traversal/ancestry/activeElement intrinsic captures with prototype-dispatch, harness-faithfulness migration — +1.9K minified over budget, all captures centralized in the single intrinsic module); 118K→120K (window-level intrinsic captures — devicePixelRatio/innerWidth/innerHeight dual-source own-or-prototype resolution, getComputedStyle capture, intrinsic createElement probe, physical-viewport delivery validation — +0.9K minified over budget, captures centralized in the one intrinsic module); 120K→122K (getPropertyValue capture, capture-provenance tracking, intrinsic time source — +0.3K minified over budget, single-instance verified); 122K→123K (slot-aware closest, flat-tree click containment, rendered-descendant walk — the pre-merge flat-tree coherence fixes — +0.1K minified over budget, single-module verified); 123K→125K post-merge (baseline hardening patch: intrinsic assignedNodes capture, modifier-chord pass-through, direction-scoped scroll-snap parsing, repeat-clock null sentinel, clockless-write guards, wrap-path scoring/containment parity — +0.5K minified over budget, capture centralized in the one intrinsic module, no duplication); 125K→129K v3.3.0 (R1 repeat discrimination + dt===0 coalesced-clock closure, R2 keyup-migration long-press state machine with cancellation triggers — +108 bytes minified over budget, event-driven design with no clock-comparison surface, single-instance verified; +0.2K further for the Devin-Review-mandated cloneInto cross-world detail adapter shared across all page-facing events); 132K→133K PR #82 round 3.5 (init re-prime wiring in connectMessaging — +252 bytes minified over budget across UMD/ESM/extension formats, single closure verified, the dwell itself lives in the messaging bundle)
    // ESM/GeckoView budgets track the same single-instance review-fix implementation as UMD
    // (+0.6K minified over the prior 130K budget in each format).
    'spatial-navigation.esm.js': 134_000, // ESM — same direct-transport feature as UMD (format parity, +0.3K over budget) — 122K→125K post-merge (same baseline hardening patch as the UMD budget — +1.3K minified over budget, single-instance verified); 125K→127K post-merge (containment region-root resolution through inheritance runs, writing-mode-aware snap axis mapping, container-scoped snap alignment with ownership interception/axis-participation/scale correction — Devin Review rounds 2-4 — +0.1K minified over budget, single-instance verified)
    'spatial-navigation.extension.js': 134_000, // GeckoView IIFE (production) — same direct-transport feature as UMD (format parity, +0.3K over budget) — 122K→125K post-merge (same baseline hardening patch — +1.3K minified over budget, single-instance verified); 125K→127K post-merge (same as ESM — +0.1K minified, single-instance verified)
    // 650K→660K post-3.3.0 review-fix round: the same review-fix implementation plus retained
    // design-rationale comments (+4.9K unminified), centralized in the shared engagement,
    // echo-correlation, and retained-focus helper paths.
    'spatial-navigation.debug.js': 673_000, // 671K→673K (PR #84 review round: host-only transport-key validation + opt-out rerouting — +0.5K unminified comments/logic, single-instance verified) 668K→671K (same direct-transport feature — +1.4K unminified over budget including design-rationale comments, single-instance verified) M3.3.2 debug-only bump to 645K (axis-scoped containment resolution, slider pass-through, resting-element recovery — comment-heavy design rationale, prod bundles fit the prior envelope) — debug bundle (sourcemap, no minify). 280K→320K in v3.1.0 (modality watcher + visual-rect); 320K→350K in v3.2.0 (native-host messaging, bounded DOM-scan walker); 350K→380K post-3.2.0 (strict TS, config/focus-group correctness, IPC schema validation, event-amplification guards); 380K→450K post-3.2.0 (mutation-buffer/framework scheduling hardening, focus-group inheritance/order hardening, bounded visual-rect media scan, click/menu trust-boundary hardening — unminified debug output retains all diagnostics stripped from prod, so growth outpaces the +14K minified prod delta; verified no module duplication in the bundle); 450K→475K post-3.2.0 (composed hit resolution for shadow-piercing frame exclusion, composed-tree escalation proof, installation repair gating, bounded trap close search — +4.3K over budget, each new module verified exactly once in the bundle, prod delta only +1K minified); 475K→490K post-3.2.0 (scan-cached modal architecture, structural mutation-ownership filter, documentElement-rooted observation, composed-aware escalation — +1.4K over budget, each new module verified exactly once, prod delta +2.5K minified); 490K→510K post-3.2.0 (per-element tampering isolation across scan/eligibility/incremental/sentinel/click paths, fail-soft descriptors, escape-proof selector validation — +4.5K over budget, each new module verified exactly once, prod delta within prior minified envelope); 510K→520K post-3.2.0 (centralized intrinsic-capture module, fail-closed composed-hit proof with containment verification, fail-soft diagnostic helpers — +4.7K over budget, single instance of each new module verified); 520K→530K post-3.2.0 (intrinsic matches/contains/activeElement captures, escalation proof verification, walker shadow-upgrade — +6.5K over budget, capture helpers centralized in one module); 530K→545K post-3.2.0 (ParentNode-mixin firstElementChild/nextElementSibling captures with Element/DocumentFragment/Document dispatch, parentElement/getRootNode/host captures, document activeElement capture — +10K unminified over budget, captures all centralized in the one intrinsic module, prod delta +1.9K minified); 545K→555K post-3.2.0 (attribute-read captures, pseudo-support probe cache, iteration-budget hardening — +3.9K unminified over budget, captures remain centralized, prod fit the prior 118K envelope); 555K→565K post-3.2.0 (dual-source window-intrinsic captures and delivery-validation hardening — +3.5K unminified over budget, capture helpers verified single-instance); 565K→572K post-3.2.0 (getPropertyValue/provenance/intrinsic-time captures — +1.6K unminified over budget, same single-module discipline); 572K→580K post-3.2.0 (intrinsic-clock migration of all security interval arithmetic — scan-stamp/lastMove writers, rapid-repeat suppression state, warning-throttle zero-init correction, pageshow debounce — +3.4K unminified over budget; intrinsic-clock split into its own module verified single-instance, peripheral background/messaging bundles shrunk back below prior budgets since they no longer drag the DOM capture machinery); 580K→585K post-3.2.0 (assignedSlot flat-tree capture and slot-aware ancestry hop, transport-fallback messaging chain — +1.6K unminified over budget, capture centralized in the one intrinsic module, prod bundles fit the prior envelope); 585K→590K post-3.2.0 (flat-tree group-membership resolver replacing the depth tracker, enclosing-chain registration, body-termination alignment — +1.9K unminified over budget, single instance of each new function verified, prod delta within the prior 122K envelope); 590K→598K post-3.2.0 (closestShadowAware helper, flat-tree trusted-click containment proof, rendered-descendant walk for trap close search — the pre-merge coherence sweep — +5K unminified over budget, helpers centralized in the one dom-walk module, prod delta +0.1K minified); 598K→620K post-merge (baseline hardening patch — +10.8K unminified over budget, of which ~45% of added source lines are retained comments/documentation in the unminified output, logic additions verified single-instance in the one intrinsic/dom-walk module discipline, prod delta +0.5K minified); 620K→640K v3.3.0 (R1+R2 remote ergonomics — keyup-migration state machine with cancellation triggers + repeat discrimination — unminified delta over budget dominated by retained design-rationale comments in the state machine, logic verified single-instance, prod delta +108 bytes minified); 660K→668K PR #82 round 3 (subscriber-scoped control-plane lifecycle + pipe-reconnect init re-priming — +1.5K unminified over budget, delta dominated by retained design comments in the lifecycle handlers, prod bundles unchanged within the prior envelope)
    'background.js': 7_000, // Tiny background relay; 5K→6K post-3.2.0 for runtime outbound schema validation; 6K→7K post-3.3.0 review-fix round (inbound control plane — probe-locked connectNative control port + per-frame pipe rebroadcast, mirroring the proven sibling-host guard pattern — +543 bytes minified, single-instance verified)
    'core.js': 60_000,
    'core.esm.js': 60_000,
    'messaging.js': 13_950, // 13.75K→13.95K (PR #84 review round: preference-aware persistent-port selection — +27 bytes over budget minified, single-branch verified) 12K→12.5K post-3.3.0 review-fix round (content-script inbound relay pipe — runtime.connect consumer + bounded reconnect integration — +198 bytes minified); 12.5K→13.5K PR #82 round 3.5 (probationary stability dwell generalized over pipe AND native port after the second-pass review found the same synchronous-open-is-not-proof defect on the connectNative path — dwell logic single-instance parameterized in the one adapter, adversarial-review-mandated); 13.5K→13.75K PR #83 hardening (typed-rejection observer control-char scrub + truncation + structural try/catch — adversarial-review-round items, same observer single-instance)
    'messaging.esm.js': 13_750, // 13.5K→13.75K (same review-round port-selection logic as messaging.js — format parity, +40 bytes over budget) same inbound-pipe implementation as messaging.js (single instance, format parity); round-3.5 generalized-dwell parity per messaging.js
};

let failed = false;
const rows = [];

const files = readdirSync(DIST).filter((f) => f.endsWith('.js'));
for (const file of files) {
    const path = join(DIST, file);
    const size = statSync(path).size;
    const budget = BUDGETS[file];

    if (budget == null) {
        rows.push({ file, size, budget: '—', status: 'no budget' });
        continue;
    }

    const utilization = ((size / budget) * 100).toFixed(1);
    const status = size <= budget ? `OK (${utilization}%)` : `OVER (${utilization}%)`;
    rows.push({ file, size, budget, status });

    if (size > budget) {
        failed = true;
    }
}

const fmt = (n) => (typeof n === 'number' ? `${(n / 1024).toFixed(1)}K` : n);
const widths = {
    file: Math.max(4, ...rows.map((r) => r.file.length)),
    size: 8,
    budget: 8,
    status: 14,
};

const pad = (s, w) => String(s).padEnd(w);
console.log(
    pad('file', widths.file) +
        '  ' +
        pad('size', widths.size) +
        '  ' +
        pad('budget', widths.budget) +
        '  ' +
        pad('status', widths.status)
);
console.log('-'.repeat(widths.file + widths.size + widths.budget + widths.status + 6));
for (const r of rows) {
    console.log(
        pad(r.file, widths.file) +
            '  ' +
            pad(fmt(r.size), widths.size) +
            '  ' +
            pad(fmt(r.budget), widths.budget) +
            '  ' +
            pad(r.status, widths.status)
    );
}

if (failed) {
    console.error(
        '\nBundle size regression. Bump the budget in scripts/check-bundle-size.mjs only after PR review.'
    );
    process.exit(1);
}
