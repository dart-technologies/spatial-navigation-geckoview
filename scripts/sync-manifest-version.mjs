#!/usr/bin/env node
/**
 * Keep extension/manifest.json's `version` in lockstep with package.json.
 *
 * The WebExtension manifest version must match the published npm version
 * so users always know what build they have. Run after every build.
 */

import { readFileSync, writeFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const manifestPath = 'extension/manifest.json';
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

if (manifest.version === pkg.version) {
    console.log(`[manifest] version already in sync (${pkg.version})`);
    process.exit(0);
}

// Surgical replacement of the version field only. A full JSON.stringify
// rewrite re-expands arrays prettier collapses, breaking `format:check` on
// every release (observed cutting v3.3.0).
const before = readFileSync(manifestPath, 'utf8');
const previous = manifest.version;
const versionField = new RegExp(`("version"\\s*:\\s*")${previous.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(")`);
if (!versionField.test(before)) {
    console.error(`[manifest] could not locate version field "${previous}" for surgical update`);
    process.exit(1);
}
writeFileSync(manifestPath, before.replace(versionField, `$1${pkg.version}$2`));
console.log(`[manifest] version ${previous} → ${pkg.version}`);
