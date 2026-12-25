#!/usr/bin/env node
/**
 * Android TV emulator checkpoint — v3.3.0 milestone validation lane.
 *
 * SCRIPTED-BUT-MANUAL per the PRD validation strategy: this is never a CI gate.
 * It drives the mechanical parts (adb presence, keyevent injection, timing
 * probes) and emits a structured observation protocol for the parts only a
 * human pairing a host app can verify (GeckoXray detail visibility, repeat
 * flags as delivered through the real pipeline).
 *
 * Prerequisites:
 *   - one Android TV emulator running (machine constraint: ONE at a time)
 *   - a GeckoView host app (flutter_geckoview / react-native-geckoview test
 *     harness) installed and foregrounded, serving the launcher fixture or
 *     an instrumented test page with key-event logging
 *
 * Usage: node scripts/atv-emulator-checkpoint.mjs [--phase N]
 */

import { spawnSync } from 'node:child_process';

const phaseArg = process.argv.indexOf('--phase');
let onlyPhase = null;
if (phaseArg >= 0) {
    const phaseValue = process.argv[phaseArg + 1];
    const parsedPhase = Number(phaseValue);
    // Number('')/Number('  ') are 0 — a blank argument must not silently
    // validate as phase 0 and skip the input probes.
    if (!phaseValue?.trim() || !Number.isInteger(parsedPhase) || parsedPhase < 0 || parsedPhase > 3) {
        console.error(`Invalid --phase value: ${phaseValue} — expected an integer 0-3.`);
        process.exit(1);
    }
    onlyPhase = parsedPhase;
}

function adb(args, capture = true) {
    const r = spawnSync('adb', args.split(' '), { encoding: 'utf8', timeout: 15000 });
    if (r.error) throw new Error(`adb ${args}: ${r.error.message}`);
    if (r.status !== 0) {
        // An offline emulator or failed injection must FAIL the checkpoint —
        // reporting DONE on input that never happened is exactly the false-
        // validation shape this lane exists to prevent.
        const detail = r.stderr.trim() || (r.signal ? `signal ${r.signal}` : `exit ${r.status}`);
        throw new Error(`adb ${args}: ${detail}`);
    }
    return capture ? r.stdout.trim() : r;
}

const results = [];
function record(item, status, evidence) {
    results.push({ item, status, evidence });
    console.log(`  [${status}] ${item}${evidence ? ` — ${evidence}` : ''}`);
}

console.log('=== ATV emulator checkpoint — v3.3.0 M3.3.3 ===\n');

// ---------- Phase 0: environment ----------
if (onlyPhase === null || onlyPhase === 0) {
    console.log('Phase 0 — environment verification');
    try {
        const devices = adb('devices');
        const lines = devices.split('\n').filter((l) => l.includes('\t'));
        if (lines.length === 0) {
            record('emulator present', 'FAIL', 'no adb devices — start the ATV emulator first');
            console.log(`
  Bootstrap (one-time, verified 2026-12-25 on this machine — boot to
  launcher in ~80s, keyevent injection confirmed):
    ~/Library/Android/sdk/cmdline-tools/latest/bin/sdkmanager "system-images;android-36;google-tv;arm64-v8a"
    ~/Library/Android/sdk/cmdline-tools/latest/bin/avdmanager create avd -n ATV_36 -k "system-images;android-36;google-tv;arm64-v8a" -d "tv_1080p"
    ~/Library/Android/sdk/emulator/emulator -avd ATV_36 -gpu swiftshader_indirect

  TRAP: homebrew's sdkmanager/avdmanager (/opt/homebrew/bin) resolves system
  images against /opt/homebrew/share/android-commandlinetools — NOT the real
  SDK at ~/Library/Android/sdk. Images installed via the wrong binary land in
  the wrong root and avdmanager cannot see them. Use the SDK's own binaries:
  ~/Library/Android/sdk/cmdline-tools/latest/bin/{sdkmanager,avdmanager}
  Machine rules: one emulator at a time, never -gpu host.
`);
            process.exit(1);
        }
        if (lines.length > 1) {
            record(
                'single emulator',
                'FAIL',
                `${lines.length} devices — machine constraint is one at a time`
            );
            process.exit(1);
        }
        record('single emulator', 'PASS', lines[0].split('\t')[0]);
        const model = adb('shell getprop ro.product.model');
        record('device model', 'INFO', model);
    } catch (e) {
        record('adb available', 'FAIL', e.message);
        process.exit(1);
    }
}

// ---------- Phase 1: input pipeline probe ----------
// Validates: repeat flags + timestamps survive Android InputReader → View
// dispatch → GeckoView injection. The host app must log key events with
// repeat/timeStamp; this script injects the input side.
if (onlyPhase === null || onlyPhase === 1) {
    console.log('\nPhase 1 — input pipeline probe (repeat flags + timestamps)');
    console.log('  Injecting a HELD dpad-right: long-press keyevent injection.');
    console.log('  OBSERVE in the host key-event log:');
    console.log('    1. first keydown repeat:false, subsequent keydowns repeat:true');
    console.log('    2. repeat cadence ~50ms (Android default) — well inside the suppression window');
    console.log('    3. event.timeStamp monotonically increasing, non-zero deltas\n');
    // KEYCODE_DPAD_RIGHT = 22, long-press injects down+hold+up
    adb('shell input keyevent --longpress 22');
    record('held-key injection', 'DONE', 'verify repeat flags + timestamps in host log — MANUAL');
    console.log('  MANUAL CHECKPOINT: does the host log show repeat:true on held-key repeats?');
    console.log('    YES → R1 discrimination validated through the real pipeline.');
    console.log(
        '    NO  → host contract must specify injection flags (PRD risk table) — do not ship heuristic guesswork.\n'
    );
}

// ---------- Phase 2: rapid injection / timestamp coarsening ----------
if (onlyPhase === null || onlyPhase === 2) {
    console.log('\nPhase 2 — rapid adb injection (dt===0 coalesced-clock probe)');
    console.log('  Injecting 10 discrete dpad-right keyevents at maximum adb cadence.');
    console.log('  OBSERVE delivered event.timeStamp deltas in the host log:');
    console.log('    - distinct non-zero deltas → coalesced clocks are not in play on this lane');
    console.log('    - same-timestamp duplicates → the dt===0 closure (R1) is load-bearing here\n');
    for (let i = 0; i < 10; i++) {
        adb('shell input keyevent 22');
    }
    record('rapid injection burst', 'DONE', 'compare delivered timestamps in host log — MANUAL');
}

// ---------- Phase 3: cross-world CustomEvent detail ----------
if (onlyPhase === null || onlyPhase === 3) {
    console.log('\nPhase 3 — Gecko Xray CustomEvent.detail visibility');
    console.log('  The v3.3.0 page-facing events (navbeforefocus, navnotarget,');
    console.log('  spatialNavigationExit, spatialNavigationLongPress) pass detail through');
    console.log('  a cloneInto adapter in extension world. Chromium cannot validate this —');
    console.log('  it is same-world there. Gecko confirmation is THIS lane.');
    console.log('  OBSERVE on a page listening for spatialNavigationLongPress:');
    console.log('    - event.detail.key / .duration / .target are READABLE (not undefined)');
    console.log('    - no Xray wrapper error in logcat');
    console.log('  Trigger: hold Enter on a focusable with longPressThresholdMs enabled.\n');
    // HONEST LIMITATION: `input keyevent --longpress` does not parameterize hold
    // duration, and some images deliver repeat-marked keydowns followed by keyup
    // without a threshold-length gap — adb exposes no timed-hold primitive for
    // keys. The observation MUST therefore include the delivered down-to-up
    // duration in the host key log: if it is under the configured
    // longPressThresholdMs, this probe is inconclusive and the hold must be
    // performed with a physical/longer injection method before sign-off.
    adb('shell input keyevent --longpress 66'); // KEYCODE_ENTER
    record('long-press injection', 'DONE', 'verify detail visibility AND delivered hold duration — MANUAL');
}

console.log('\n=== checkpoint summary ===');
for (const r of results) console.log(`  [${r.status}] ${r.item}`);
console.log(
    '\nManual observations outstanding — record them in the milestone notes before release sign-off.'
);
