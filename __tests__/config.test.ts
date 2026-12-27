/**
 * Tests for config module
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
    applyNativeRuntimeConfigPatch,
    getConfig,
    isHostPatchFlagEnabled,
    resetNativeRuntimeConfigPatchForTests,
    updateConfig,
    type PartialSpatialNavConfig,
} from '../core/config';

// Extend globalThis for test globals
declare global {
    var flutterSpatialNavConfig: PartialSpatialNavConfig | undefined;
    var spatialNavConfig: PartialSpatialNavConfig | undefined;
}

test('getConfig provides defaults', () => {
    globalThis.flutterSpatialNavConfig = undefined;
    const config = getConfig();
    assert.equal(config.autoRefocus, true);
    assert.equal(config.refocusStrategy, 'closest');
    assert.equal(config.observeIntersection, false);
    assert.equal(config.intersectionRootMargin, '200px');
    assert.equal(config.iframeSupport.enabled, false);
    assert.equal(
        config.focusGroups.enabled,
        true,
        'data-focus-group attributes work by default as documented'
    );
    assert.equal(config.iframeSupport.selector, 'iframe');
    assert.equal(config.overlayTheme, 'default');
    assert.equal(config.safeAreaMargin, 12);
    assert.equal(config.overlayScrimOpacity, 0.06);
    assert.equal(config.overlayGlowOpacity, 0.35);
    assert.equal(config.overlayGlowBlur, 14);
    // Phase C M-4/M-5/M-7/M-8 defaults
    assert.equal(config.overlayInnerGlowOpacity, 0.16);
    assert.equal(
        config.visibilityMode,
        'hardware-nav-only',
        'v3.3.0 fail-safe polarity: ring hidden unless a host opts into "always"'
    );
    assert.equal(config.enableFocusPulse, false);
    assert.equal(config.boundaryScrollBehavior, 'scroll', 'default flipped to scroll-on-boundary in v3.1');
});

test('getConfig: overlayInnerGlowOpacity honors override + clamps', () => {
    globalThis.flutterSpatialNavConfig = { overlayInnerGlowOpacity: 0 };
    assert.equal(getConfig().overlayInnerGlowOpacity, 0);

    globalThis.flutterSpatialNavConfig = { overlayInnerGlowOpacity: 0.5 };
    assert.equal(getConfig().overlayInnerGlowOpacity, 0.5);

    // Out-of-range value is clamped to the range max, not dropped.
    globalThis.flutterSpatialNavConfig = { overlayInnerGlowOpacity: 2 };
    assert.equal(getConfig().overlayInnerGlowOpacity, 1);

    globalThis.flutterSpatialNavConfig = { overlayInnerGlowOpacity: -1 };
    assert.equal(getConfig().overlayInnerGlowOpacity, 0);

    // Non-numeric value falls back to default.
    globalThis.flutterSpatialNavConfig = {
        overlayInnerGlowOpacity: 'pink' as unknown as number,
    };
    assert.equal(getConfig().overlayInnerGlowOpacity, 0.16);
});

test('getConfig: visibilityMode "hardware-nav-only" is accepted', () => {
    globalThis.flutterSpatialNavConfig = { visibilityMode: 'hardware-nav-only' };
    assert.equal(getConfig().visibilityMode, 'hardware-nav-only');

    globalThis.flutterSpatialNavConfig = { visibilityMode: 'always' };
    assert.equal(getConfig().visibilityMode, 'always');

    // Unknown string falls back to the (v3.3.0 fail-safe) default.
    globalThis.flutterSpatialNavConfig = {
        visibilityMode: 'something-else' as 'always',
    };
    assert.equal(getConfig().visibilityMode, 'hardware-nav-only');
});

test('getConfig: enableFocusPulse must be exactly `true` to enable', () => {
    globalThis.flutterSpatialNavConfig = { enableFocusPulse: true };
    assert.equal(getConfig().enableFocusPulse, true);

    globalThis.flutterSpatialNavConfig = { enableFocusPulse: false };
    assert.equal(getConfig().enableFocusPulse, false);

    // Truthy non-boolean does NOT enable — strict equality with `true`.
    globalThis.flutterSpatialNavConfig = {
        enableFocusPulse: 1 as unknown as boolean,
    };
    assert.equal(getConfig().enableFocusPulse, false);
});

test('getConfig: boundaryScrollBehavior accepts scroll / exit / none', () => {
    globalThis.flutterSpatialNavConfig = { boundaryScrollBehavior: 'exit' };
    assert.equal(getConfig().boundaryScrollBehavior, 'exit');

    globalThis.flutterSpatialNavConfig = { boundaryScrollBehavior: 'scroll' };
    assert.equal(getConfig().boundaryScrollBehavior, 'scroll');

    globalThis.flutterSpatialNavConfig = { boundaryScrollBehavior: 'none' };
    assert.equal(getConfig().boundaryScrollBehavior, 'none');

    // Unknown string falls back to default (scroll).
    globalThis.flutterSpatialNavConfig = {
        boundaryScrollBehavior: 'weird' as 'scroll',
    };
    assert.equal(getConfig().boundaryScrollBehavior, 'scroll');
});

test('getConfig respects overrides', () => {
    globalThis.flutterSpatialNavConfig = {
        color: '#ffffff',
        autoRefocus: false,
        refocusStrategy: 'first',
        observeIntersection: true,
        intersectionRootMargin: '50px',
        intersectionThreshold: 0.5,
        iframeSupport: {
            enabled: true,
            selector: 'iframe.chat-frame',
            focusMethod: 'contentWindow',
        },
        overlayTheme: 'high-contrast',
        safeAreaMargin: 24,
        overlayScrimOpacity: 0,
        overlayGlowOpacity: 0.8,
        overlayGlowBlur: 20,
    };

    const config = getConfig();
    assert.equal(config.color, '#ffffff');
    assert.equal(config.autoRefocus, false);
    assert.equal(config.refocusStrategy, 'first');
    assert.equal(config.observeIntersection, true);
    assert.equal(config.intersectionRootMargin, '50px');
    assert.equal(config.intersectionThreshold, 0.5);
    assert.equal(config.iframeSupport.enabled, true);
    assert.equal(config.iframeSupport.selector, 'iframe.chat-frame');
    assert.equal(config.iframeSupport.focusMethod, 'contentWindow');
    assert.equal(config.overlayTheme, 'high-contrast');
    assert.equal(config.safeAreaMargin, 24);
    assert.equal(config.overlayScrimOpacity, 0);
    assert.equal(config.overlayGlowOpacity, 0.8);
    assert.equal(config.overlayGlowBlur, 20);
});

test('updateConfig merges with existing values', () => {
    globalThis.flutterSpatialNavConfig = undefined;
    updateConfig({ observeIntersection: true, autoRefocus: false });
    const config = getConfig();
    assert.equal(config.observeIntersection, true);
    assert.equal(config.autoRefocus, false);

    updateConfig({ autoRefocus: true });
    const updated = getConfig();
    assert.equal(updated.observeIntersection, true);
    assert.equal(updated.autoRefocus, true);
});

test('updateConfig deep-merges nested runtime patches into the global effective config', () => {
    globalThis.flutterSpatialNavConfig = undefined;
    updateConfig({ focusGroups: { enabled: true, boundaryBehavior: 'wrap' } });
    updateConfig({ focusGroups: { enabled: false } });

    const config = getConfig();
    assert.equal(config.focusGroups.enabled, false, 'latest scalar value wins');
    assert.equal(
        config.focusGroups.boundaryBehavior,
        'wrap',
        'sibling nested value survives scalar-only patch'
    );
    assert.deepEqual(config.focusGroups.defaultRules, {}, 'nested defaults still materialize');
});

test('getConfig reads page config through wrappedJSObject (Gecko Xray boundary)', () => {
    // Gecko content-script semantics: the page's expandos live on the object
    // behind wrappedJSObject, NOT on the extension-visible global. A config
    // placed only there must still load — before the fix it was invisible and
    // every page-provided option silently no-oped in WebExtension installs.
    const g = globalThis as Record<string, unknown>;
    const prior = g.wrappedJSObject;
    try {
        globalThis.flutterSpatialNavConfig = undefined;
        g.spatialNavConfig = undefined;
        g.wrappedJSObject = { spatialNavConfig: { longPressThresholdMs: 250 } };
        assert.equal(
            getConfig().longPressThresholdMs,
            250,
            'config behind the Xray boundary must be visible to the reader'
        );
    } finally {
        if (prior === undefined) delete g.wrappedJSObject;
        else g.wrappedJSObject = prior;
    }
});

test('updateConfig writes merged config through the boundary scope', () => {
    const g = globalThis as Record<string, unknown>;
    const prior = g.wrappedJSObject;
    try {
        g.spatialNavConfig = undefined;
        const pageSide: Record<string, unknown> = {};
        g.wrappedJSObject = pageSide;
        updateConfig({ longPressThresholdMs: 300 });
        assert.equal(
            (pageSide.spatialNavConfig as PartialSpatialNavConfig | undefined)?.longPressThresholdMs,
            300,
            'page-side scope must receive the merged write so scripts see effective config'
        );
    } finally {
        if (prior === undefined) delete g.wrappedJSObject;
        else g.wrappedJSObject = prior;
        g.spatialNavConfig = undefined;
    }
});

// ---------------------------------------------------------------------------
// Host-only key trust-boundary regression matrix (PR #84 review, SEC finding)
// ---------------------------------------------------------------------------

test('preferDirectNativeTransport in page config is stripped — transport selection is host trust-domain', () => {
    // SEC regression: the visited page must never select the native transport.
    // On extension-only hosts direct sends can black-hole indefinitely, so a
    // page-controlled flip would degrade delivery of input the host otherwise
    // receives — a primitive the page does not otherwise possess.
    resetNativeRuntimeConfigPatchForTests();
    try {
        globalThis.flutterSpatialNavConfig = { preferDirectNativeTransport: true };
        assert.equal(
            getConfig().preferDirectNativeTransport,
            false,
            'page-supplied transport key must be stripped at validation'
        );
    } finally {
        globalThis.flutterSpatialNavConfig = undefined;
        resetNativeRuntimeConfigPatchForTests();
    }
});

test('preferDirectNativeTransport via the trusted native patch IS honored', () => {
    // Positive control for the strip test: the same key through the trusted
    // channel must work, proving the boundary is channel-based, not key-based.
    resetNativeRuntimeConfigPatchForTests();
    try {
        globalThis.flutterSpatialNavConfig = undefined;
        applyNativeRuntimeConfigPatch({ preferDirectNativeTransport: true });
        assert.equal(
            getConfig().preferDirectNativeTransport,
            true,
            'trusted native patch must carry the transport key'
        );
    } finally {
        resetNativeRuntimeConfigPatchForTests();
    }
});

test('preferDirectNativeTransport via updateConfig (page-side library primitive) is stripped', () => {
    // updateConfig writes the page-visible config slots — it is part of the
    // untrusted surface even though extension code invokes it, because its
    // output merges into slots the page controls.
    resetNativeRuntimeConfigPatchForTests();
    try {
        globalThis.flutterSpatialNavConfig = undefined;
        updateConfig({ preferDirectNativeTransport: true });
        assert.equal(
            getConfig().preferDirectNativeTransport,
            false,
            'updateConfig must not smuggle the host-only key into page slots'
        );
    } finally {
        globalThis.flutterSpatialNavConfig = undefined;
        resetNativeRuntimeConfigPatchForTests();
    }
});

test('page config attempting transport flip cannot override an explicit host opt-out', () => {
    // Composite control: host patches false, page attempts true — the merge
    // order already favors the patch, but the strip makes the page value
    // absent entirely, so this pins both mechanisms at once.
    resetNativeRuntimeConfigPatchForTests();
    try {
        applyNativeRuntimeConfigPatch({ preferDirectNativeTransport: false });
        globalThis.flutterSpatialNavConfig = { preferDirectNativeTransport: true };
        assert.equal(getConfig().preferDirectNativeTransport, false);
    } finally {
        globalThis.flutterSpatialNavConfig = undefined;
        resetNativeRuntimeConfigPatchForTests();
    }
});

test('host patch flag read is immune to hostile page config objects', () => {
    // PR #84 second-round SEC regression: the transport probe must read the
    // trusted patch straight from extension-owned memory. A page object whose
    // access throws (getter/Proxy) must not downgrade an explicit host opt-in
    // to the unattributed relay.
    resetNativeRuntimeConfigPatchForTests();
    try {
        applyNativeRuntimeConfigPatch({ preferDirectNativeTransport: true });
        const hostile = new Proxy(
            {},
            {
                get() {
                    throw new Error('page hostile read');
                },
                ownKeys() {
                    throw new Error('page hostile keys');
                },
            }
        );
        globalThis.spatialNavConfig = undefined;
        globalThis.flutterSpatialNavConfig = hostile as PartialSpatialNavConfig;
        assert.equal(
            isHostPatchFlagEnabled('preferDirectNativeTransport'),
            true,
            'hostile page config must not corrupt the extension-memory read'
        );
    } finally {
        globalThis.spatialNavConfig = undefined;
        globalThis.flutterSpatialNavConfig = undefined;
        resetNativeRuntimeConfigPatchForTests();
    }
});

test('host patch flag defaults false with no patch and never reads page slots', () => {
    resetNativeRuntimeConfigPatchForTests();
    // Isolation note: earlier tests exercising updateConfig/getConfig leave
    // validated objects in BOTH page slots (writeConfigSlots writes both).
    // Both must be cleared here — a leftover truthy spatialNavConfig would
    // shadow the flutter slot in any `a || b` read and mask a page-consulting
    // regression exactly the way the slots mask each other in production.
    globalThis.spatialNavConfig = undefined;
    globalThis.flutterSpatialNavConfig = undefined;
    assert.equal(isHostPatchFlagEnabled('preferDirectNativeTransport'), false);
    // Even a page object smuggling the key (stripped at validation anyway)
    // must not influence the extension-memory accessor.
    globalThis.flutterSpatialNavConfig = { preferDirectNativeTransport: true };
    assert.equal(
        isHostPatchFlagEnabled('preferDirectNativeTransport'),
        false,
        'page slots are not the patch layer — the accessor must not consult them'
    );
    // And through the primary slot, not just the legacy alias.
    globalThis.flutterSpatialNavConfig = undefined;
    globalThis.spatialNavConfig = { preferDirectNativeTransport: true };
    assert.equal(
        isHostPatchFlagEnabled('preferDirectNativeTransport'),
        false,
        'the primary slot is equally not the patch layer'
    );
    globalThis.spatialNavConfig = undefined;
});
