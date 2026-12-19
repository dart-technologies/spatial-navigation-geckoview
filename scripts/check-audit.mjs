#!/usr/bin/env node
/**
 * Dependency-audit gate with explicit, narrow security exceptions.
 *
 * `npm audit --audit-level=high` silently accepts every moderate finding,
 * including future unrelated regressions. This gate instead fails on every
 * vulnerability except the individually reviewed TypeDoc/minimatch chain
 * documented below. Any new advisory — even in the same package — fails the
 * gate until a human reviews it and updates the exception list.
 */

import { spawnSync } from 'node:child_process';

const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const result = spawnSync(npmCommand, ['audit', '--json'], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
});

if (result.error) {
    console.error('Unable to run `npm audit` at all — the audit did not complete:');
    console.error(String(result.error));
    process.exit(2);
}

let report;
try {
    report = JSON.parse(result.stdout);
} catch (error) {
    console.error('Unable to parse `npm audit --json` output.');
    console.error(result.stderr || result.stdout || String(error));
    process.exit(2);
}

// Fail closed on an incomplete audit. When npm itself errors (registry
// unreachable, audit endpoint failure, lockfile problems), `npm audit --json`
// prints an error object — valid JSON with an `error` key and NO
// `vulnerabilities` key. Treating that as an empty report would pass the gate
// on an audit that never ran (CWE-636). A completed audit always carries the
// `vulnerabilities` object, even when empty — its absence is proof the report
// is not an audit result.
if (report && typeof report === 'object' && 'error' in report) {
    console.error('`npm audit` did not complete — refusing to pass the gate on a missing report:');
    console.error(report.error?.summary || report.error?.message || JSON.stringify(report.error));
    if (result.stderr) console.error(result.stderr);
    process.exit(2);
}
if (
    !report ||
    typeof report !== 'object' ||
    typeof report.vulnerabilities !== 'object' ||
    report.vulnerabilities === null
) {
    console.error(
        '`npm audit` output is not a vulnerability report (no `vulnerabilities` key) — audit incomplete.'
    );
    if (result.stderr) console.error(result.stderr);
    process.exit(2);
}

const vulnerabilities = report.vulnerabilities;

/**
 * Reviewed exceptions (2026-12): TypeDoc 0.28.x depends on a nested minimatch
 * line covered by two moderate advisories. The only `npm audit fix` is a
 * breaking TypeDoc downgrade to 0.23.x, and forcing minimatch 11.x into
 * TypeDoc's nested dependency breaks TypeDoc (`mini.matchOne is not a
 * function`). TypeDoc is a docs-generation dev tool; these findings are not
 * shipped in extension/runtime bundles. Keep the predicate narrow so any new
 * advisory, package path, severity, or non-major fix requires fresh review.
 */
const REVIEWED_MINIMATCH_ADVISORIES = new Set([
    'https://github.com/advisories/GHSA-g3hv-75wg-m249',
    'https://github.com/advisories/GHSA-c859-jr93-m5j4',
]);

function objectAdvisories(via) {
    return Array.isArray(via) ? via.filter((entry) => entry && typeof entry === 'object') : [];
}

function isReviewedMinimatchException(vuln) {
    if (vuln.severity !== 'moderate') return false;
    if (vuln.isDirect !== false) return false;
    if (!Array.isArray(vuln.nodes) || vuln.nodes.length !== 1) return false;
    if (vuln.nodes[0] !== 'node_modules/typedoc/node_modules/minimatch') return false;
    if (!Array.isArray(vuln.effects) || vuln.effects.length !== 1 || vuln.effects[0] !== 'typedoc') {
        return false;
    }

    const advisories = objectAdvisories(vuln.via);
    return (
        advisories.length > 0 &&
        advisories.every(
            (advisory) =>
                advisory.name === 'minimatch' &&
                advisory.severity === 'moderate' &&
                REVIEWED_MINIMATCH_ADVISORIES.has(advisory.url)
        )
    );
}

function isReviewedTypedocException(vuln) {
    if (vuln.severity !== 'moderate') return false;
    if (vuln.isDirect !== true) return false;
    if (!Array.isArray(vuln.nodes) || vuln.nodes.length !== 1 || vuln.nodes[0] !== 'node_modules/typedoc') {
        return false;
    }
    if (!Array.isArray(vuln.via) || vuln.via.length !== 1 || vuln.via[0] !== 'minimatch') return false;

    // The exception is justified only while the automated fix is a breaking
    // downgrade. If a compatible fix appears this predicate stops matching and
    // the gate fails, forcing remediation instead of quietly preserving the exception.
    return (
        vuln.fixAvailable && vuln.fixAvailable.name === 'typedoc' && vuln.fixAvailable.isSemVerMajor === true
    );
}

function isReviewedException(name, vuln) {
    if (name === 'minimatch') return isReviewedMinimatchException(vuln);
    if (name === 'typedoc') return isReviewedTypedocException(vuln);
    return false;
}

const unreviewed = [];
const reviewed = [];
for (const [name, vuln] of Object.entries(vulnerabilities)) {
    if (isReviewedException(name, vuln)) {
        reviewed.push(`${name} (${vuln.severity})`);
    } else {
        unreviewed.push({ name, vuln });
    }
}

if (reviewed.length > 0) {
    console.log(`Reviewed audit exceptions present: ${reviewed.join(', ')}`);
}

if (unreviewed.length > 0) {
    console.error('\nUnreviewed dependency vulnerabilities found:');
    for (const { name, vuln } of unreviewed) {
        const advisories = objectAdvisories(vuln.via)
            .map((advisory) => `${advisory.title || advisory.name}: ${advisory.url}`)
            .join('; ');
        console.error(
            `- ${name}: ${vuln.severity}; nodes=${(vuln.nodes || []).join(', ') || 'unknown'}${advisories ? `; ${advisories}` : ''}`
        );
    }
    console.error(
        '\nRemediate the finding or add a narrowly scoped, reviewed exception in scripts/check-audit.mjs.'
    );
    process.exit(1);
}

console.log('Dependency audit passed: no unreviewed vulnerabilities.');
