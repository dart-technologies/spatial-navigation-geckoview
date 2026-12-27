/**
 * Integration tests for messaging adapters.
 *
 * Covers the cross-platform contract: factory detection, NoopMessagingAdapter
 * always-available behaviour, and GeckoViewMessagingAdapter's validated
 * sendNative/connectNative/background-relay lifecycle. WebExtension runtime
 * APIs are mocked so tests run under plain Node.
 */

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
    NoopMessagingAdapter,
    GeckoViewMessagingAdapter,
    createMessagingAdapter,
    detectPlatform,
} from '../messaging';
import type { OutboundMessage, InboundMessage } from '../messaging';
import { sanitizeOutboundMessage } from '../messaging/schema';
import {
    applyNativeRuntimeConfigPatch,
    resetNativeRuntimeConfigPatchForTests,
    isHostPatchFlagEnabled,
} from '../core/config';

/**
 * Construct the adapter the way main.ts does in production: the dynamic
 * transport preference is injected by the composition root so the messaging
 * bundle stays graph-neutral. Tests exercising config-driven transport
 * selection must use this wiring — a bare adapter has no config consult.
 */
function productionWiredAdapter(): GeckoViewMessagingAdapter {
    return new GeckoViewMessagingAdapter({
        dynamicDirectTransportPreference: () => isHostPatchFlagEnabled('preferDirectNativeTransport'),
    });
}

// ---------------------------------------------------------------------------
// Test harness
// ---------------------------------------------------------------------------

interface MockListener<T> {
    handlers: ((arg: T) => void)[];
    addListener(cb: (arg: T) => void): void;
    fire(arg: T): void;
}

function makeListener<T>(): MockListener<T> {
    return {
        handlers: [],
        addListener(cb) {
            this.handlers.push(cb);
        },
        fire(arg) {
            for (const h of [...this.handlers]) h(arg);
        },
    };
}

interface MockPort {
    name: string;
    sent: unknown[];
    disconnect?: () => void;
    onMessage: MockListener<unknown>;
    onDisconnect: MockListener<void>;
    postMessage: (m: unknown) => void;
}

function makePort(name = 'flutter_geckoview'): MockPort {
    const sent: unknown[] = [];
    const onMessage = makeListener<unknown>();
    const onDisconnect = makeListener<void>();
    return {
        name,
        sent,
        onMessage,
        onDisconnect,
        postMessage(m) {
            sent.push(m);
        },
    };
}

interface MockBrowserRuntime {
    connectNative?: (appId: string) => MockPort;
    connect?: (options: { name: string }) => MockPort;
    sendNativeMessage?: (appId: string, message: unknown) => Promise<unknown>;
    sendMessage?: (msg: unknown, callback?: (response: unknown) => void) => Promise<unknown> | undefined;
    onMessage?: { addListener: (cb: unknown) => void };
}

const globalScope = globalThis as { browser?: { runtime: MockBrowserRuntime } };

function withMockBrowser(runtime: MockBrowserRuntime, fn: () => void | Promise<void>): Promise<void> {
    const prior = globalScope.browser;
    globalScope.browser = { runtime };
    try {
        const result = fn();
        if (result instanceof Promise) {
            return result.finally(() => {
                if (prior === undefined) delete globalScope.browser;
                else globalScope.browser = prior;
            });
        }
        if (prior === undefined) delete globalScope.browser;
        else globalScope.browser = prior;
        return Promise.resolve();
    } catch (e) {
        if (prior === undefined) delete globalScope.browser;
        else globalScope.browser = prior;
        throw e;
    }
}

function validInit(): OutboundMessage {
    return {
        type: 'spatialNavInit',
        version: '3.2.0',
        url: 'https://example.test/',
    } as OutboundMessage;
}

async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Drive the first successful one-shot send that unlocks connectNative. */
async function unlockNativePort(adapter: GeckoViewMessagingAdapter): Promise<void> {
    assert.equal(adapter.send(validInit()), true);
    await settle();
    await settle();
}

// ---------------------------------------------------------------------------
// NoopMessagingAdapter
// ---------------------------------------------------------------------------

describe('NoopMessagingAdapter', () => {
    test('reports available even with no host', () => {
        const a = new NoopMessagingAdapter();
        assert.equal(a.isAvailable(), true);
    });

    test('connect transitions state to connected', async () => {
        const a = new NoopMessagingAdapter();
        const states: string[] = [];
        a.on({ onConnect: () => states.push('connected') });
        await a.connect();
        assert.equal(a.state, 'connected');
        assert.deepEqual(states, ['connected']);
    });

    test('disconnect transitions to disconnected', async () => {
        const a = new NoopMessagingAdapter();
        await a.connect();
        const states: string[] = [];
        a.on({ onDisconnect: () => states.push('disconnected') });
        a.disconnect();
        assert.equal(a.state, 'disconnected');
        assert.deepEqual(states, ['disconnected']);
    });

    test('send always returns true (silent acceptance)', () => {
        const a = new NoopMessagingAdapter();
        assert.equal(a.send({ type: 'spatialNavInit' } as OutboundMessage), true);
    });

    test('onMessage returns an unsubscribe function', () => {
        const a = new NoopMessagingAdapter();
        const calls: InboundMessage[] = [];
        const unsubscribe = a.onMessage((m) => calls.push(m));
        assert.equal(typeof unsubscribe, 'function');
        unsubscribe();
    });
});

// ---------------------------------------------------------------------------
// GeckoViewMessagingAdapter
// ---------------------------------------------------------------------------

describe('GeckoViewMessagingAdapter', () => {
    let port: MockPort;

    beforeEach(() => {
        port = makePort();
    });

    afterEach(() => {
        delete globalScope.browser;
    });

    test('isAvailable reports false when browser is undefined', () => {
        delete globalScope.browser;
        const a = new GeckoViewMessagingAdapter();
        assert.equal(a.isAvailable(), false);
    });

    test('isAvailable reports true for sendMessage or sendNativeMessage runtimes', async () => {
        await withMockBrowser({ sendMessage: () => undefined }, () => {
            assert.equal(new GeckoViewMessagingAdapter().isAvailable(), true);
        });
        await withMockBrowser({ sendNativeMessage: async () => undefined }, () => {
            assert.equal(new GeckoViewMessagingAdapter().isAvailable(), true);
        });
    });

    test('first send probes with sendNativeMessage, locks host, then opens connectNative port', async () => {
        const nativeSent: Array<{ appId: string; message: unknown }> = [];
        const connectedApps: string[] = [];
        await withMockBrowser(
            {
                sendNativeMessage: async (appId, message) => {
                    nativeSent.push({ appId, message });
                    return undefined;
                },
                connectNative: (appId) => {
                    connectedApps.push(appId);
                    return port;
                },
            },
            async () => {
                const a = new GeckoViewMessagingAdapter();
                await a.connect();
                assert.equal(a.state, 'connected');
                assert.deepEqual(connectedApps, [], 'connectNative is not attempted before host lock-in');

                await unlockNativePort(a);

                assert.equal(nativeSent.length, 1);
                assert.equal(nativeSent[0]!.appId, 'flutter_geckoview');
                assert.deepEqual(connectedApps, ['flutter_geckoview']);

                assert.equal(
                    a.send({ type: 'inputModalityChange', modality: 'hardware-nav' } as OutboundMessage),
                    true
                );
                assert.equal(port.sent.length, 1, 'subsequent valid sends use the locked native port');
                assert.equal(nativeSent.length, 1, 'port path does not duplicate through sendNativeMessage');
            }
        );
    });

    test('queued message flushes after connect without livelocking when requeued', async () => {
        delete globalScope.browser;
        const a = new GeckoViewMessagingAdapter();
        assert.equal(a.send(validInit()), false, 'no runtime queues the valid message');

        await withMockBrowser(
            {
                sendMessage: () => {
                    throw new Error('relay down');
                },
            },
            async () => {
                // If flushQueue loops over messages it synchronously requeues, this
                // connect never completes. Successful completion is the regression assertion.
                await a.connect();
                assert.equal(a.state, 'connected');
                a.disconnect();
            }
        );
    });

    test('local connect completion does not reset the retry backoff counter', async () => {
        await withMockBrowser({ sendMessage: () => undefined }, async () => {
            const a = new GeckoViewMessagingAdapter();
            (a as unknown as { reconnectAttempts: number }).reconnectAttempts = 3;

            await a.connect();

            assert.equal(
                (a as unknown as { reconnectAttempts: number }).reconnectAttempts,
                3,
                'asynchronous send failure must not be mistaken for proof of native connectivity'
            );
            a.disconnect();
        });
    });

    test('background relay success=false requeues instead of silently dropping the message', async () => {
        await withMockBrowser(
            { sendMessage: async () => ({ success: false, error: 'native unavailable' }) },
            async () => {
                const a = new GeckoViewMessagingAdapter();
                await a.connect();

                assert.equal(a.send(validInit()), true);
                await settle();
                await settle();

                assert.equal((a as unknown as { messageQueue: unknown[] }).messageQueue.length, 1);
                assert.equal((a as unknown as { reconnectAttempts: number }).reconnectAttempts, 1);
                a.disconnect();
            }
        );
    });

    test('default transport is the background relay — a never-settling direct send is never used', async () => {
        // The documented integration registers the EXTENSION-level delegate,
        // which only the relay reaches. Direct content-script sends route to
        // the session delegate — absent in documented hosts — where they can
        // stay pending forever. Regression test for the review finding: with
        // BOTH methods exposed, the adapter must not even attempt the direct
        // transport by default.
        let directAttempts = 0;
        const relayed: unknown[] = [];
        await withMockBrowser(
            {
                sendNativeMessage: async () => {
                    directAttempts++;
                    return new Promise(() => {}); // never settles — the documented-host black hole
                },
                sendMessage: async (msg) => {
                    relayed.push(msg);
                    return { success: true };
                },
            },
            async () => {
                const a = new GeckoViewMessagingAdapter();
                await a.connect();
                assert.equal(a.send(validInit()), true);
                await settle();
                await settle();
                assert.equal(relayed.length, 1, 'the init message must reach the working relay');
                assert.equal((relayed[0] as { type: string }).type, 'spatialNavInit');
                assert.equal(
                    directAttempts,
                    0,
                    'the pending-forever session transport must not be probed by default'
                );
                a.disconnect();
            }
        );
    });

    test('direct rejection falls through to the relay for that message', async () => {
        // Opted-into-direct deployments still recover when the session
        // transport definitively fails — rejection must not retry the same
        // broken transport forever.
        const relayed: unknown[] = [];
        await withMockBrowser(
            {
                sendNativeMessage: async () => {
                    throw new Error('session delegate absent');
                },
                sendMessage: async (msg) => {
                    relayed.push(msg);
                    return { success: true };
                },
            },
            async () => {
                const a = new GeckoViewMessagingAdapter({ preferDirectNativeTransport: true });
                await a.connect();
                assert.equal(a.send(validInit()), true);
                await settle();
                await settle();
                await settle();
                assert.equal(relayed.length, 1, 'the rejected direct send must fall through to the relay');
                assert.equal(
                    (a as unknown as { messageQueue: unknown[] }).messageQueue.length,
                    0,
                    'a relay-delivered message must not also queue'
                );
                a.disconnect();
            }
        );
    });

    test('opt-in prefers the direct transport when both methods exist', async () => {
        let directAttempts = 0;
        let relayAttempts = 0;
        await withMockBrowser(
            {
                sendNativeMessage: async () => {
                    directAttempts++;
                    return undefined;
                },
                sendMessage: async () => {
                    relayAttempts++;
                    return { success: true };
                },
            },
            async () => {
                const a = new GeckoViewMessagingAdapter({ preferDirectNativeTransport: true });
                await a.connect();
                assert.equal(a.send(validInit()), true);
                await settle();
                await settle();
                assert.ok(directAttempts > 0, 'opted-in direct transport must be attempted first');
                assert.equal(relayAttempts, 0, 'relay must not duplicate a successful direct send');
                a.disconnect();
            }
        );
    });

    test('trusted config patch enables the direct transport without constructor opt-in', async () => {
        // FGV-S-04 upstream half: a host that registers session-level
        // delegates enables the attributed transport through the validated
        // config patch channel rather than constructor wiring — the adapter
        // must consult the live patch per send.
        resetNativeRuntimeConfigPatchForTests();
        try {
            applyNativeRuntimeConfigPatch({ preferDirectNativeTransport: true });
            let directAttempts = 0;
            let relayAttempts = 0;
            await withMockBrowser(
                {
                    sendNativeMessage: async () => {
                        directAttempts++;
                        return undefined;
                    },
                    sendMessage: async () => {
                        relayAttempts++;
                        return { success: true };
                    },
                },
                async () => {
                    const a = productionWiredAdapter();
                    await a.connect();
                    assert.equal(a.send(validInit()), true);
                    await settle();
                    await settle();
                    assert.ok(directAttempts > 0, 'patched config must prefer the direct transport');
                    assert.equal(relayAttempts, 0, 'relay must not duplicate a successful direct send');
                    a.disconnect();
                }
            );
        } finally {
            resetNativeRuntimeConfigPatchForTests();
        }
    });

    test('absent config patch keeps the relay-first default', async () => {
        resetNativeRuntimeConfigPatchForTests();
        let directAttempts = 0;
        let relayAttempts = 0;
        await withMockBrowser(
            {
                sendNativeMessage: async () => {
                    directAttempts++;
                    return undefined;
                },
                sendMessage: async () => {
                    relayAttempts++;
                    return { success: true };
                },
            },
            async () => {
                const a = productionWiredAdapter();
                await a.connect();
                assert.equal(a.send(validInit()), true);
                await settle();
                await settle();
                assert.ok(relayAttempts > 0, 'default must prefer the relay transport');
                assert.equal(directAttempts, 0, 'direct must not be attempted before the relay by default');
                a.disconnect();
            }
        );
    });

    test('config patch applied after construction takes effect for subsequent sends', async () => {
        // The control-plane configUpdate lands after adapter construction in
        // every real deployment — the consult must be per-send, not cached.
        resetNativeRuntimeConfigPatchForTests();
        try {
            let directAttempts = 0;
            let relayAttempts = 0;
            await withMockBrowser(
                {
                    sendNativeMessage: async () => {
                        directAttempts++;
                        return undefined;
                    },
                    sendMessage: async () => {
                        relayAttempts++;
                        return { success: true };
                    },
                },
                async () => {
                    const a = productionWiredAdapter();
                    await a.connect();
                    assert.equal(a.send(validInit()), true);
                    await settle();
                    await settle();
                    assert.equal(directAttempts, 0, 'pre-patch sends use the relay');
                    const relayBefore = relayAttempts;
                    assert.ok(relayBefore > 0);

                    applyNativeRuntimeConfigPatch({ preferDirectNativeTransport: true });
                    assert.equal(a.send(validInit()), true);
                    await settle();
                    await settle();
                    assert.ok(directAttempts > 0, 'post-patch sends must prefer the direct transport');
                    assert.equal(relayAttempts, relayBefore, 'relay must not duplicate the patched send');
                    a.disconnect();
                }
            );
        } finally {
            resetNativeRuntimeConfigPatchForTests();
        }
    });

    test('runtime opt-out reroutes established-port sends back to the relay', async () => {
        // PR #84 review BUG finding: once the direct transport established the
        // persistent native port, the port fast-path ran before the transport
        // selector, so a later configUpdate preferDirectNativeTransport:false
        // was silently ignored — outbound kept flowing to the session delegate
        // the host just opted out of. The port stays open for inbound, but
        // outbound must honor the live preference.
        resetNativeRuntimeConfigPatchForTests();
        try {
            const port = makePort();
            let relayAttempts = 0;
            applyNativeRuntimeConfigPatch({ preferDirectNativeTransport: true });
            await withMockBrowser(
                {
                    sendNativeMessage: async () => undefined,
                    connectNative: () => port,
                    sendMessage: async () => {
                        relayAttempts++;
                        return { success: true };
                    },
                },
                async () => {
                    const a = productionWiredAdapter();
                    await a.connect();
                    await unlockNativePort(a);
                    // The unlock send itself rides the one-shot channel; the
                    // persistent port is established asynchronously underneath
                    // it, so the NEXT send is the first port-carried one.
                    assert.equal(a.send(validInit()), true);
                    await settle();
                    await settle();
                    assert.equal(port.sent.length, 1, 'opted-in sends use the established port');
                    const relayAtOptIn = relayAttempts;

                    applyNativeRuntimeConfigPatch({ preferDirectNativeTransport: false });
                    assert.equal(a.send(validInit()), true);
                    await settle();
                    await settle();
                    assert.equal(port.sent.length, 1, 'post-opt-out sends must bypass the direct port');
                    assert.ok(
                        relayAttempts > relayAtOptIn,
                        'post-opt-out sends must route through the relay'
                    );

                    // And back: re-opting-in restores the port path without a rebuild.
                    applyNativeRuntimeConfigPatch({ preferDirectNativeTransport: true });
                    assert.equal(a.send(validInit()), true);
                    await settle();
                    await settle();
                    assert.equal(port.sent.length, 2, 're-opt-in restores the established port path');
                    a.disconnect();
                }
            );
        } finally {
            resetNativeRuntimeConfigPatchForTests();
        }
    });

    test('established port remains the transport when relay does not exist, regardless of opt-out', async () => {
        // Boundary control for the opt-out fix: on a host with no extension-level
        // delegate the relay does not exist, so the direct port is the only
        // working transport — opt-out must not strand delivery entirely.
        resetNativeRuntimeConfigPatchForTests();
        try {
            const port = makePort();
            applyNativeRuntimeConfigPatch({ preferDirectNativeTransport: true });
            await withMockBrowser(
                {
                    sendNativeMessage: async () => undefined,
                    connectNative: () => port,
                },
                async () => {
                    const a = productionWiredAdapter();
                    await a.connect();
                    await unlockNativePort(a);
                    assert.equal(a.send(validInit()), true);
                    await settle();
                    await settle();
                    assert.equal(port.sent.length, 1, 'harness check: send reaches the established port');

                    applyNativeRuntimeConfigPatch({ preferDirectNativeTransport: false });
                    assert.equal(a.send(validInit()), true);
                    await settle();
                    await settle();
                    assert.equal(
                        port.sent.length,
                        2,
                        'with no relay available the port remains the only transport'
                    );
                    a.disconnect();
                }
            );
        } finally {
            resetNativeRuntimeConfigPatchForTests();
        }
    });

    test('non-boolean patch values are rejected by validation and never enable direct transport', async () => {
        resetNativeRuntimeConfigPatchForTests();
        try {
            // Truthy non-boolean: the validator must drop it (validated output
            // omits the key), so the transport stays relay-first.
            applyNativeRuntimeConfigPatch({ preferDirectNativeTransport: 1 as unknown as boolean });
            let directAttempts = 0;
            let relayAttempts = 0;
            await withMockBrowser(
                {
                    sendNativeMessage: async () => {
                        directAttempts++;
                        return undefined;
                    },
                    sendMessage: async () => {
                        relayAttempts++;
                        return { success: true };
                    },
                },
                async () => {
                    const a = productionWiredAdapter();
                    await a.connect();
                    assert.equal(a.send(validInit()), true);
                    await settle();
                    await settle();
                    assert.ok(relayAttempts > 0, 'invalid patch must not change the transport');
                    assert.equal(directAttempts, 0);
                    a.disconnect();
                }
            );
        } finally {
            resetNativeRuntimeConfigPatchForTests();
        }
    });

    test('successful native send resets the retry backoff counter', async () => {
        await withMockBrowser({ sendNativeMessage: async () => undefined }, async () => {
            const a = new GeckoViewMessagingAdapter();
            await a.connect();
            (a as unknown as { reconnectAttempts: number }).reconnectAttempts = 3;

            assert.equal(a.send(validInit()), true);
            await settle();
            await settle();

            assert.equal((a as unknown as { reconnectAttempts: number }).reconnectAttempts, 0);
            a.disconnect();
        });
    });

    test('disconnect closes the native port when the runtime port supports it', async () => {
        let disconnected = 0;
        const disconnectingPort = {
            ...port,
            disconnect: () => {
                disconnected++;
            },
        };
        await withMockBrowser(
            {
                sendNativeMessage: async () => undefined,
                connectNative: () => disconnectingPort,
            },
            async () => {
                const a = new GeckoViewMessagingAdapter();
                await a.connect();
                await unlockNativePort(a);

                a.disconnect();

                assert.equal(disconnected, 1, 'native port must not keep delivering stale inbound commands');
            }
        );
    });

    test('inbound messages are dispatched to onMessage subscribers', async () => {
        await withMockBrowser(
            {
                sendNativeMessage: async () => undefined,
                connectNative: () => port,
            },
            async () => {
                const a = new GeckoViewMessagingAdapter();
                await a.connect();
                await unlockNativePort(a);

                const received: InboundMessage[] = [];
                a.onMessage((m) => received.push(m));

                port.onMessage.fire({ type: 'navigate', direction: 'down' });

                assert.equal(received.length, 1);
                assert.equal(received[0]!.type, 'navigate');
            }
        );
    });

    test('drops malformed, unknown, or outbound-shaped inbound messages at the port boundary', async () => {
        await withMockBrowser(
            {
                sendNativeMessage: async () => undefined,
                connectNative: () => port,
            },
            async () => {
                const a = new GeckoViewMessagingAdapter();
                await a.connect();
                await unlockNativePort(a);

                const received: InboundMessage[] = [];
                a.onMessage((m) => received.push(m));

                port.onMessage.fire(null);
                port.onMessage.fire('a string');
                port.onMessage.fire(42);
                port.onMessage.fire({ noType: true });
                port.onMessage.fire({ type: 123 });
                port.onMessage.fire({ type: 'not-a-real-inbound-type' });
                port.onMessage.fire({ type: 'simulateClick', x: 1, y: 2 });
                port.onMessage.fire({ type: 'navigate' });
                assert.equal(received.length, 0, 'malformed inbound messages are dropped');

                port.onMessage.fire({ type: 'refresh' });
                assert.equal(received.length, 1);
                assert.equal(received[0]!.type, 'refresh');

                port.onMessage.fire({ type: 'engage' });
                assert.equal(received.length, 2);
                assert.equal(received[1]!.type, 'engage');
            }
        );
    });

    test('production initialization opens the inbound relay pipe with both runtime APIs present and receives engage through it', async () => {
        // Review regression: in the default relay-first configuration the
        // content script never probes the session transport, so its own
        // connectNative never learns a host id — without the background-relay
        // pipe the authenticated `engage` command could never arrive at all.
        // Both runtime APIs are present here exactly as in production.
        const pipe = makePort('spatial-nav-inbound-v1');
        const connectNames: string[] = [];
        let connectNativeAttempts = 0;
        await withMockBrowser(
            {
                // The documented-host black hole: the session transport exists
                // but no session delegate ever settles a direct send.
                sendNativeMessage: async () => new Promise(() => {}),
                sendMessage: async () => ({ success: true }),
                connectNative: () => {
                    connectNativeAttempts++;
                    return port;
                },
                connect: ({ name }) => {
                    connectNames.push(name);
                    return pipe;
                },
            },
            async () => {
                const a = new GeckoViewMessagingAdapter();
                await a.connect();

                assert.deepEqual(
                    connectNames,
                    ['spatial-nav-inbound-v1'],
                    'connect() must open the versioned inbound pipe to the background relay'
                );
                assert.equal(
                    connectNativeAttempts,
                    0,
                    'no probe-lock exists in the relay-first path, so no direct port may be attempted'
                );

                const received: InboundMessage[] = [];
                a.onMessage((m) => received.push(m));
                pipe.onMessage.fire({ type: 'engage' });
                assert.equal(received.length, 1, 'engage must arrive through the relay pipe');
                assert.equal(received[0]!.type, 'engage');

                pipe.onMessage.fire({ type: 'navigate', direction: 'down' });
                assert.equal(received.length, 2);
                a.disconnect();
            }
        );
    });

    test('malformed inbound messages on the relay pipe are dropped at the same boundary', async () => {
        const pipe = makePort('spatial-nav-inbound-v1');
        await withMockBrowser(
            {
                sendMessage: async () => ({ success: true }),
                connect: () => pipe,
            },
            async () => {
                const a = new GeckoViewMessagingAdapter();
                await a.connect();
                const received: InboundMessage[] = [];
                a.onMessage((m) => received.push(m));

                pipe.onMessage.fire(null);
                pipe.onMessage.fire({ type: 'engage', extra: 'ignored-is-fine' });
                pipe.onMessage.fire({ type: 'spatialNavInit' });
                pipe.onMessage.fire({ type: 'navigate', direction: 'sideways' });
                assert.equal(received.length, 1, 'only the schema-valid engage may pass');
                assert.equal(received[0]!.type, 'engage');
                a.disconnect();
            }
        );
    });

    test('disconnect tears down the inbound relay pipe', async () => {
        const pipe = makePort('spatial-nav-inbound-v1');
        let disconnected = 0;
        pipe.disconnect = () => {
            disconnected++;
        };
        await withMockBrowser(
            {
                sendMessage: async () => ({ success: true }),
                connect: () => pipe,
            },
            async () => {
                const a = new GeckoViewMessagingAdapter();
                await a.connect();
                a.disconnect();
                assert.equal(disconnected, 1, 'the pipe must not keep delivering after teardown');
            }
        );
    });

    test('a dropped inbound pipe schedules reconnection instead of leaving inbound dead', async () => {
        const pipe = makePort('spatial-nav-inbound-v1');
        await withMockBrowser(
            {
                sendMessage: async () => ({ success: true }),
                connect: () => pipe,
            },
            async () => {
                const a = new GeckoViewMessagingAdapter();
                await a.connect();
                assert.equal((a as unknown as { reconnectAttempts: number }).reconnectAttempts, 0);

                pipe.onDisconnect.fire();

                assert.equal(
                    (a as unknown as { inboundPipe: unknown }).inboundPipe,
                    null,
                    'the dead pipe reference must be dropped'
                );
                assert.equal(
                    (a as unknown as { reconnectAttempts: number }).reconnectAttempts,
                    1,
                    'a pipe drop with no outbound traffic must still enter the bounded reconnect backoff'
                );
                a.disconnect();
            }
        );
    });

    test('a reopened inbound pipe fires onInboundPipeReconnected — never the first open', async () => {
        // PR #82 round-3: the pipe only reopens after the non-persistent
        // background behind it restarted, and a fresh background has no
        // probe-lock. This callback is main.ts's cue to re-send spatialNavInit
        // and re-prime the control plane; firing on the FIRST open would be a
        // duplicate init every page load.
        const pipes: ReturnType<typeof makePort>[] = [];
        let reconnects = 0;
        await withMockBrowser(
            {
                sendMessage: async () => ({ success: true }),
                connect: () => {
                    const p = makePort('spatial-nav-inbound-v1');
                    pipes.push(p);
                    return p;
                },
            },
            async () => {
                const a = new GeckoViewMessagingAdapter({
                    onInboundPipeReconnected: () => {
                        reconnects++;
                    },
                });
                await a.connect();
                assert.equal(reconnects, 0, 'the first pipe open is not a reconnect');

                pipes[0]!.onDisconnect.fire();
                await a.connect();
                assert.equal(reconnects, 1, 'a pipe reopen after a drop must fire exactly once');

                // A further connect with the pipe already open must not re-fire:
                // openInboundPipe returns early for a live pipe.
                await a.connect();
                assert.equal(reconnects, 1, 'a live pipe re-connect is not a reconnect');
                a.disconnect();
            }
        );
    });

    test('a stable pipe reopen resets the reconnect backoff after the dwell', async () => {
        // PR #82 round-3/3.5: in the relay-first configuration pipe survival
        // is the ONLY connectivity proof. runtime.connect returns a port even
        // when the background is dying, so the open alone proves nothing — the
        // reset is probationary and lands only after the pipe survives the
        // stability dwell.
        const pipes: ReturnType<typeof makePort>[] = [];
        await withMockBrowser(
            {
                sendMessage: async () => ({ success: true }),
                connect: () => {
                    const p = makePort('spatial-nav-inbound-v1');
                    pipes.push(p);
                    return p;
                },
            },
            async () => {
                const a = new GeckoViewMessagingAdapter();
                await a.connect();
                pipes[0]!.onDisconnect.fire();
                assert.equal((a as unknown as { reconnectAttempts: number }).reconnectAttempts, 1);

                await a.connect();
                assert.equal(
                    (a as unknown as { reconnectAttempts: number }).reconnectAttempts,
                    1,
                    'the open alone proves nothing — the reset must wait out the dwell'
                );
                await new Promise((r) => setTimeout(r, 5_100));
                assert.equal(
                    (a as unknown as { reconnectAttempts: number }).reconnectAttempts,
                    0,
                    'a pipe that survives the dwell is proven stable and flattens the backoff'
                );
                a.disconnect();
            }
        );
    });

    test('a pipe that drops inside its dwell never earns the reset', async () => {
        // Adversarial round 3.5: runtime.connect returns a port even when the
        // background behind it is dying, so the open alone proves nothing. If
        // the reset landed on open (or on a dead pipe's timer), a crash-looping
        // background would flatten the backoff every cycle — unbounded minimum-
        // delay retries with an init resend attached to each. The dwell must
        // withhold the reset for any pipe that does not survive it.
        const pipes: ReturnType<typeof makePort>[] = [];
        await withMockBrowser(
            {
                sendMessage: async () => ({ success: true }),
                connect: () => {
                    const p = makePort('spatial-nav-inbound-v1');
                    pipes.push(p);
                    return p;
                },
            },
            async () => {
                const a = new GeckoViewMessagingAdapter();
                await a.connect();
                pipes[0]!.onDisconnect.fire();
                // Seed a non-zero backoff directly (after the drop's own
                // increment): the question is whether anything clears it on
                // behalf of a pipe that did not survive the dwell.
                (a as unknown as { reconnectAttempts: number }).reconnectAttempts = 3;

                await new Promise((r) => setTimeout(r, 5_200));
                assert.equal(
                    (a as unknown as { reconnectAttempts: number }).reconnectAttempts,
                    3,
                    'a pipe that died inside the dwell must never flatten the backoff'
                );
                a.disconnect();
            }
        );
    });

    test('the direct native port earns its backoff reset only by surviving the dwell', async () => {
        // Adversarial round 3.5 follow-up: connectNative — like runtime.connect
        // — returns a port synchronously regardless of peer health, so the
        // direct-port open is no more connectivity proof than the pipe open.
        // The reset must be probationary on this path too.
        // The host dies with the port: the reconnect cycle must not be able to
        // reopen it, so the only timer in play is the dead port's own dwell.
        let connectNativeCalls = 0;
        await withMockBrowser(
            {
                sendNativeMessage: async () => undefined,
                connectNative: () => {
                    connectNativeCalls++;
                    if (connectNativeCalls > 1) throw new Error('native host gone');
                    return port;
                },
            },
            async () => {
                const a = new GeckoViewMessagingAdapter();
                await a.connect();
                await unlockNativePort(a);
                assert.ok(
                    (a as unknown as { port: unknown }).port,
                    'the direct port must be open for this test to mean anything'
                );

                // The port dies inside its dwell window; the disconnect's own
                // increment is then overwritten so the question is purely
                // whether anything CLEARS the backoff on a dead port's behalf.
                port.onDisconnect.fire();
                (a as unknown as { reconnectAttempts: number }).reconnectAttempts = 3;
                await new Promise((r) => setTimeout(r, 5_200));
                assert.equal(
                    (a as unknown as { reconnectAttempts: number }).reconnectAttempts,
                    3,
                    'a native port that died inside the dwell must never flatten the backoff'
                );
                a.disconnect();
            }
        );
    });

    test('a direct native port surviving the dwell flattens the backoff', async () => {
        await withMockBrowser(
            {
                sendNativeMessage: async () => undefined,
                connectNative: () => port,
            },
            async () => {
                const a = new GeckoViewMessagingAdapter();
                await a.connect();
                await unlockNativePort(a);
                (a as unknown as { reconnectAttempts: number }).reconnectAttempts = 3;
                await new Promise((r) => setTimeout(r, 5_200));
                assert.equal(
                    (a as unknown as { reconnectAttempts: number }).reconnectAttempts,
                    0,
                    'a stable native port is proven connectivity and must flatten the backoff'
                );
                a.disconnect();
            }
        );
    });

    test('a typed rejection in the direct native resolution is surfaced, not mistaken for failure or hidden', async () => {
        // Post-#82 host contract: unrouted input resolves with a typed error
        // payload. That is DELIVERY (the host answered — connectivity proven)
        // plus semantic refusal. The adapter must not throw (no failover —
        // rejected input must never be replayed) and must not hide it either.
        const warnings: string[] = [];
        const originalWarn = console.warn;
        console.warn = (...args: unknown[]) => {
            warnings.push(args.map(String).join(' '));
        };
        try {
            await withMockBrowser(
                {
                    sendNativeMessage: async () => ({ error: 'unrouted_input' }),
                },
                async () => {
                    const a = new GeckoViewMessagingAdapter();
                    await a.connect();
                    assert.equal(a.send(validInit()), true);
                    await settle();
                    await settle();
                    // Resolution with a typed error still proves delivery:
                    // the backoff counter is legitimately flat.
                    assert.equal((a as unknown as { reconnectAttempts: number }).reconnectAttempts, 0);
                    a.disconnect();
                }
            );
        } finally {
            console.warn = originalWarn;
        }
        assert.ok(
            warnings.some((w) => w.includes('unrouted_input')),
            'the typed rejection must be observable in logs'
        );
    });

    test('a typed rejection riding the relay nativeUser is surfaced without failover', async () => {
        const warnings: string[] = [];
        const originalWarn = console.warn;
        console.warn = (...args: unknown[]) => {
            warnings.push(args.map(String).join(' '));
        };
        try {
            await withMockBrowser(
                {
                    sendMessage: async () => ({
                        success: true,
                        nativeUser: { error: 'unrouted_input' },
                    }),
                },
                async () => {
                    const a = new GeckoViewMessagingAdapter();
                    await a.connect();
                    assert.equal(a.send(validInit()), true);
                    await settle();
                    await settle();
                    assert.equal(
                        (a as unknown as { reconnectAttempts: number }).reconnectAttempts,
                        0,
                        'delivered-but-refused still proves connectivity'
                    );
                }
            );
        } finally {
            console.warn = originalWarn;
        }
        assert.ok(
            warnings.some((w) => w.includes('unrouted_input')),
            'the relay-carried typed rejection must be observable in logs'
        );
    });

    test('invalid outbound protocol payloads are dropped instead of queued or sent', async () => {
        const nativeSent: unknown[] = [];
        await withMockBrowser(
            {
                sendNativeMessage: async (_app, message) => {
                    nativeSent.push(message);
                    return undefined;
                },
            },
            async () => {
                const a = new GeckoViewMessagingAdapter();
                await a.connect();
                assert.equal(
                    a.send({ type: 'focusExit', direction: 'sideways' } as unknown as OutboundMessage),
                    false
                );
                assert.equal(
                    a.send({ type: 'inputModalityChange', modality: 'mouse' } as unknown as OutboundMessage),
                    false
                );
                assert.equal(nativeSent.length, 0);
            }
        );
    });

    test('falls back to sendNativeMessage when native port send throws', async () => {
        const sentNative: unknown[] = [];
        await withMockBrowser(
            {
                connectNative: () => port,
                sendNativeMessage: async (_app, m) => {
                    sentNative.push(m);
                    return undefined;
                },
            },
            async () => {
                const a = new GeckoViewMessagingAdapter();
                await a.connect();
                await unlockNativePort(a);
                assert.equal(port.sent.length, 0, 'unlocking send itself used sendNativeMessage');

                port.postMessage = () => {
                    throw new Error('port closed');
                };

                a.send({ type: 'focusExit', direction: 'down' } as OutboundMessage);
                assert.equal(sentNative.length, 2, 'focusExit fell back to one-shot native send');
                a.disconnect();
            }
        );
    });

    test('per-adapter native sender locks the host across concurrent fallback sends', async () => {
        const calls: string[] = [];
        let release: () => void = () => {};
        const gate = new Promise<void>((r) => {
            release = r;
        });
        await withMockBrowser(
            {
                sendNativeMessage: (appId: string) => {
                    calls.push(appId);
                    return appId === 'react-native-geckoview'
                        ? gate.then(() => 'ok')
                        : Promise.reject(new Error('not registered'));
                },
            },
            async () => {
                const a = new GeckoViewMessagingAdapter();
                await a.connect();

                a.send(validInit());
                a.send({ type: 'focusExit', direction: 'down' } as OutboundMessage);
                a.send({ type: 'inputModalityChange', modality: 'hardware-nav' } as OutboundMessage);
                await settle();

                assert.equal(
                    calls.filter((c) => c === 'flutter_geckoview').length,
                    1,
                    'flutter probed once, not once per send'
                );

                release();
                await settle();
                await settle();

                assert.equal(calls.filter((c) => c === 'react-native-geckoview').length, 3);
            }
        );
    });

    test('disconnect clears queue and reconnect timer', async () => {
        await withMockBrowser({ sendMessage: () => undefined }, async () => {
            const a = new GeckoViewMessagingAdapter();
            await a.connect();
            a.disconnect();
            assert.equal(a.state, 'disconnected');
        });
    });

    test('emits error and rejects when no runtime is available', async () => {
        delete globalScope.browser;
        const a = new GeckoViewMessagingAdapter();
        const errors: Error[] = [];
        a.on({ onError: (e) => errors.push(e) });
        await assert.rejects(() => a.connect(), /not available/);
        assert.equal(errors.length, 1);
    });
});

// ---------------------------------------------------------------------------
// Runtime schema validation
// ---------------------------------------------------------------------------

describe('sanitizeOutboundMessage', () => {
    test('debug payload copying cannot mutate object prototypes via __proto__ keys', () => {
        const debug = Object.create(null);
        Object.defineProperty(debug, '__proto__', {
            value: { polluted: true },
            enumerable: true,
        });
        const result = sanitizeOutboundMessage({
            type: 'simulateClick',
            x: 1,
            y: 2,
            debug,
        });
        assert.equal(result.ok, true);
        if (result.ok) {
            const copied = (result.message as unknown as { debug: Record<string, unknown> }).debug;
            assert.equal(Object.getPrototypeOf(copied), null);
            assert.equal(({} as { polluted?: unknown }).polluted, undefined);
        }
    });
});

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

describe('createMessagingAdapter / detectPlatform', () => {
    afterEach(() => {
        delete globalScope.browser;
    });

    test('detectPlatform returns "standalone" with no native host', () => {
        delete globalScope.browser;
        assert.equal(detectPlatform(), 'standalone');
    });

    test('detectPlatform returns "geckoview" when browser.runtime.sendMessage exists', async () => {
        await withMockBrowser({ sendMessage: () => undefined }, () => {
            assert.equal(detectPlatform(), 'geckoview');
        });
    });

    test('createMessagingAdapter returns Noop for standalone', () => {
        delete globalScope.browser;
        const adapter = createMessagingAdapter();
        assert.equal(adapter.id, 'noop');
    });

    test('createMessagingAdapter returns GeckoView when bridge present', async () => {
        await withMockBrowser({ sendMessage: () => undefined }, () => {
            const adapter = createMessagingAdapter();
            assert.equal(adapter.id, 'geckoview');
        });
    });

    test('createMessagingAdapter respects forced platform', () => {
        const adapter = createMessagingAdapter({ platform: 'standalone' });
        assert.equal(adapter.id, 'noop');
    });
});
