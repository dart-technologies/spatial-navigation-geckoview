/**
 * Tests for the installation-identity guard (utils/installation).
 *
 * The DOM-stamped handler id coordinates mutually invisible isolated-world
 * content-script injections. The page can read and write that stamp, so the
 * guard must fail closed when a stamp that once existed disappears — otherwise
 * a hostile page could revive every stale world at once by deleting it.
 */

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { isCurrentInstall, HANDLER_ID_ATTR, resetInstallationMemoryForTests } from '../utils/installation';
import { setupDomEnv, teardownDomEnv } from './helpers/dom_env';

describe('isCurrentInstall', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('handler id zero (library/test mode) is always current', () => {
        assert.equal(isCurrentInstall(0), true);
        document.documentElement.setAttribute(HANDLER_ID_ATTR, '7');
        assert.equal(isCurrentInstall(0), true);
    });

    test('never-stamped documents stay active (library consumers)', () => {
        assert.equal(
            isCurrentInstall(42),
            true,
            'absent stamp with no observed history means no competing world'
        );
    });

    test('exact stamp match is current, mismatch is stale', () => {
        document.documentElement.setAttribute(HANDLER_ID_ATTR, '3');
        assert.equal(isCurrentInstall(3), true);
        assert.equal(isCurrentInstall(4), false);
    });

    test('removing an observed stamp fails closed (page-tamper regression)', () => {
        // Regression test: before the fix, deleting the DOM stamp made every
        // world "current" again, reviving stale isolated-world handlers.
        document.documentElement.setAttribute(HANDLER_ID_ATTR, '3');
        assert.equal(isCurrentInstall(3), true, 'sanity: stamped world active');
        document.documentElement.removeAttribute(HANDLER_ID_ATTR);
        assert.equal(isCurrentInstall(3), false, 'once any stamp was observed, absence means tampering');
        assert.equal(isCurrentInstall(9), false, 'stale worlds cannot be revived either');
    });

    test('re-stamping after tampering restores exact-match semantics', () => {
        document.documentElement.setAttribute(HANDLER_ID_ATTR, '3');
        assert.equal(isCurrentInstall(3), true);
        document.documentElement.removeAttribute(HANDLER_ID_ATTR);
        assert.equal(isCurrentInstall(3), false);
        // The pageshow repair path re-stamps; the active world recovers while
        // stale worlds stay inert.
        document.documentElement.setAttribute(HANDLER_ID_ATTR, '3');
        assert.equal(isCurrentInstall(3), true);
        assert.equal(isCurrentInstall(2), false);
    });

    test('memory reset restores library-mode behavior', () => {
        document.documentElement.setAttribute(HANDLER_ID_ATTR, '3');
        assert.equal(isCurrentInstall(3), true);
        resetInstallationMemoryForTests();
        document.documentElement.removeAttribute(HANDLER_ID_ATTR);
        assert.equal(isCurrentInstall(3), true, 'no observed history after reset');
    });
});
