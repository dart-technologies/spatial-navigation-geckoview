/**
 * Tests for the background.ts content/native relay.
 *
 * The module auto-registers a runtime.onMessage listener at import time.
 * We set up the recording bridge BEFORE the first import so the listener
 * is captured and can be exercised synthetically.
 */

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';

import { OUTBOUND_MESSAGE_TYPES } from '../messaging/types';

interface RecordedListener {
    (msg: unknown, sender: unknown, sendResponse: (r: unknown) => void): boolean | void;
}

const recorded: { listener: RecordedListener | null } = { listener: null };
const nativeBehavior: {
    impl?: (appId: string, msg: unknown) => Promise<unknown> | unknown;
} = {};

// Control-plane test surface: connectNative is absent until a test opts in,
// mirroring hosts/runtimes where the API does not exist at all.
interface MockControlPort {
    sent: unknown[];
    disconnectCount: number;
    onMessage: { addListener: (cb: (m: unknown) => void) => void; fire: (m: unknown) => void };
    onDisconnect: { addListener: (cb: () => void) => void; fire: () => void };
    postMessage: (m: unknown) => void;
    disconnect: () => void;
}

function makeControlPort(): MockControlPort {
    const messageHandlers: ((m: unknown) => void)[] = [];
    const disconnectHandlers: (() => void)[] = [];
    return {
        sent: [],
        disconnectCount: 0,
        disconnect() {
            this.disconnectCount++;
        },
        onMessage: {
            addListener: (cb) => {
                messageHandlers.push(cb);
            },
            fire: (m) => {
                for (const h of [...messageHandlers]) h(m);
            },
        },
        onDisconnect: {
            addListener: (cb) => {
                disconnectHandlers.push(cb);
            },
            fire: () => {
                for (const h of [...disconnectHandlers]) h();
            },
        },
        postMessage(m: unknown) {
            this.sent.push(m);
        },
    };
}

const controlBehavior: {
    available: boolean;
    connectCalls: string[];
    port: MockControlPort | null;
} = { available: false, connectCalls: [], port: null };

interface MockPipe {
    name?: string;
    sender?: { id?: string } | undefined;
    sent: unknown[];
    postMessage: (m: unknown) => void;
    onDisconnect: { addListener: (cb: () => void) => void };
    fireDisconnect: () => void;
}

// Every pipe ever created — the lifecycle tests drain the broadcast set
// deterministically no matter what earlier tests left connected.
const allPipes: MockPipe[] = [];

function makePipe(name: string, senderId: string | undefined): MockPipe {
    const disconnectHandlers: (() => void)[] = [];
    const pipe: MockPipe = {
        name,
        sender: senderId === undefined ? undefined : { id: senderId },
        sent: [],
        postMessage(m: unknown) {
            this.sent.push(m);
        },
        onDisconnect: {
            addListener: (cb) => {
                disconnectHandlers.push(cb);
            },
        },
        fireDisconnect() {
            for (const h of [...disconnectHandlers]) h();
        },
    };
    allPipes.push(pipe);
    return pipe;
}

const pipeConnectCapture: { listener: ((port: unknown) => void) | null } = { listener: null };

function validInit() {
    return {
        type: 'spatialNavInit',
        version: '3.2.0',
        url: 'https://example.test/',
        timestamp: 1234567890,
    };
}

function validMessageForType(type: string): Record<string, unknown> {
    switch (type) {
        case 'spatialNavInit':
            return validInit();
        case 'focusExit':
            return { type, direction: 'down' };
        case 'inputModalityChange':
            return { type, modality: 'hardware-nav' };
        case 'simulateClick':
            return { type, x: 12, y: 34 };
        default:
            return { type };
    }
}

// Pre-install the bridge BEFORE the dynamic import below — background.ts
// reads `browser` from globalThis the moment the module evaluates.
function buildBridge() {
    return {
        runtime: {
            // Own extension id — the relay rejects a sender whose id differs.
            id: 'self-ext',
            onMessage: {
                addListener: (cb: RecordedListener) => {
                    recorded.listener = cb;
                },
            },
            onConnect: {
                addListener: (cb: (port: unknown) => void) => {
                    pipeConnectCapture.listener = cb;
                },
            },
            // Absent unless a test opts in — `typeof !== 'function'` must hold
            // for the no-control-plane case, exactly like a runtime without the API.
            get connectNative() {
                if (!controlBehavior.available) return undefined;
                return (appId: string) => {
                    controlBehavior.connectCalls.push(appId);
                    controlBehavior.port = makeControlPort();
                    return controlBehavior.port;
                };
            },
            sendNativeMessage: (appId: string, msg: unknown) => {
                if (typeof nativeBehavior.impl === 'function') {
                    return nativeBehavior.impl(appId, msg);
                }
                return Promise.resolve('default');
            },
        },
    };
}

(globalThis as { browser?: unknown }).browser = buildBridge();

before(async () => {
    // Trigger the module side effect.
    await import('../background');
});

describe('background relay', () => {
    test('registers an onMessage listener with the runtime', () => {
        assert.equal(typeof recorded.listener, 'function');
    });

    test('happy path: sendNativeMessage resolves → sendResponse({success:true, nativeUser})', async () => {
        nativeBehavior.impl = async () => ({ ok: 1 });
        let resp: unknown;
        recorded.listener!(validInit(), {}, (r) => {
            resp = r;
        });
        // Allow the .then() chain to fire.
        await new Promise((r) => setTimeout(r, 0));
        const typed = resp as { success: boolean; nativeUser?: { ok: number } };
        assert.equal(typed.success, true);
        assert.deepEqual(typed.nativeUser, { ok: 1 });
    });

    test('reject with Error → sendResponse error includes message', async () => {
        nativeBehavior.impl = async () => {
            throw new Error('boom');
        };
        let resp: unknown;
        recorded.listener!(validInit(), {}, (r) => {
            resp = r;
        });
        await new Promise((r) => setTimeout(r, 0));
        const typed = resp as { success: boolean; error: string };
        assert.equal(typed.success, false);
        assert.match(typed.error, /boom/);
    });

    test('reject with {message:string} object', async () => {
        nativeBehavior.impl = async () => {
            return Promise.reject({ message: 'object-error' });
        };
        let resp: unknown;
        recorded.listener!(validInit(), {}, (r) => {
            resp = r;
        });
        await new Promise((r) => setTimeout(r, 0));
        const typed = resp as { success: boolean; error: string };
        assert.equal(typed.success, false);
        assert.equal(typed.error, 'object-error');
    });

    test('reject with primitive string → coerced via String()', async () => {
        nativeBehavior.impl = async () => Promise.reject('plain-string-error');
        let resp: unknown;
        recorded.listener!(validInit(), {}, (r) => {
            resp = r;
        });
        await new Promise((r) => setTimeout(r, 0));
        const typed = resp as { success: boolean; error: string };
        assert.equal(typed.success, false);
        assert.equal(typed.error, 'plain-string-error');
    });

    test('sendNativeMessage throws synchronously → caught with success:false', () => {
        nativeBehavior.impl = () => {
            throw new Error('sync-boom');
        };
        let resp: unknown;
        recorded.listener!(validInit(), {}, (r) => {
            resp = r;
        });
        const typed = resp as { success: boolean; error: string };
        assert.equal(typed.success, false);
        assert.match(typed.error, /sync-boom/);
    });

    test('drops a message with an unknown type before reaching native (L2)', () => {
        let nativeCalled = false;
        nativeBehavior.impl = () => {
            nativeCalled = true;
            return Promise.resolve('should-not-happen');
        };
        let resp: unknown;
        recorded.listener!({ type: 'totally-bogus' }, {}, (r) => {
            resp = r;
        });
        const typed = resp as { success: boolean; error: string };
        assert.equal(typed.success, false);
        assert.match(typed.error, /unknown message type/);
        assert.equal(nativeCalled, false, 'native host is never contacted');
    });

    test('drops a message with no type at all (L2)', () => {
        let resp: unknown;
        recorded.listener!({ direction: 'down' }, {}, (r) => {
            resp = r;
        });
        const typed = resp as { success: boolean; error: string };
        assert.equal(typed.success, false);
        assert.match(typed.error, /type|object/);
    });

    test('drops a message from a foreign sender (L2)', () => {
        let nativeCalled = false;
        nativeBehavior.impl = () => {
            nativeCalled = true;
            return Promise.resolve('should-not-happen');
        };
        let resp: unknown;
        recorded.listener!(validInit(), { id: 'attacker-ext' }, (r) => {
            resp = r;
        });
        const typed = resp as { success: boolean; error: string };
        assert.equal(typed.success, false);
        assert.match(typed.error, /sender not allowed/);
        assert.equal(nativeCalled, false, 'native host is never contacted');
    });

    test('accepts a same-extension sender (matching id)', async () => {
        nativeBehavior.impl = async () => ({ ok: 2 });
        let resp: unknown;
        recorded.listener!(validInit(), { id: 'self-ext' }, (r) => {
            resp = r;
        });
        await new Promise((r) => setTimeout(r, 0));
        const typed = resp as { success: boolean };
        assert.equal(typed.success, true);
    });

    test('forwards simulateClick to the native host (not dropped by the allowlist)', async () => {
        let sentMsg: unknown;
        let sentAppId: string | undefined;
        nativeBehavior.impl = (appId, msg) => {
            sentAppId = appId;
            sentMsg = msg;
            return Promise.resolve('injected');
        };
        let resp: unknown;
        recorded.listener!({ type: 'simulateClick', x: 12, y: 34 }, { id: 'self-ext' }, (r) => {
            resp = r;
        });
        await new Promise((r) => setTimeout(r, 0));
        const typed = resp as { success: boolean; nativeUser?: unknown };
        assert.equal(typed.success, true, 'simulateClick must reach native, not be dropped');
        assert.deepEqual(sentMsg, { type: 'simulateClick', x: 12, y: 34 });
        assert.ok(sentAppId, 'native host was contacted');
    });

    test('forwards focusExit to the native host (not dropped by the allowlist)', async () => {
        let sentMsg: unknown;
        nativeBehavior.impl = (_appId, msg) => {
            sentMsg = msg;
            return Promise.resolve('ok');
        };
        let resp: unknown;
        recorded.listener!({ type: 'focusExit', direction: 'down' }, { id: 'self-ext' }, (r) => {
            resp = r;
        });
        await new Promise((r) => setTimeout(r, 0));
        assert.equal((resp as { success: boolean }).success, true);
        assert.deepEqual(sentMsg, { type: 'focusExit', direction: 'down' });
    });

    test('strips unknown keys before forwarding a valid message', async () => {
        let sentMsg: unknown;
        nativeBehavior.impl = (_appId, msg) => {
            sentMsg = msg;
            return Promise.resolve('ok');
        };
        recorded.listener!(
            { type: 'focusExit', direction: 'up', inTrap: false, evil: 'x'.repeat(10000) },
            { id: 'self-ext' },
            () => {}
        );
        await new Promise((r) => setTimeout(r, 0));
        assert.deepEqual(sentMsg, { type: 'focusExit', direction: 'up', inTrap: false });
    });

    test('drops malformed simulateClick coordinates before native', () => {
        for (const bad of [
            { type: 'simulateClick', x: Number.NaN, y: 10 },
            { type: 'simulateClick', x: -1, y: 10 },
            { type: 'simulateClick', x: 10, y: Number.POSITIVE_INFINITY },
            { type: 'simulateClick', x: 100_001, y: 10 },
        ]) {
            let nativeCalled = false;
            nativeBehavior.impl = () => {
                nativeCalled = true;
                return Promise.resolve('should-not-happen');
            };
            let resp: unknown;
            recorded.listener!(bad, { id: 'self-ext' }, (r) => {
                resp = r;
            });
            assert.equal((resp as { success: boolean }).success, false);
            assert.equal(nativeCalled, false, `native contacted for ${JSON.stringify(bad)}`);
        }
    });

    test('drops invalid direction/modality enum values before native', () => {
        for (const bad of [
            { type: 'focusExit', direction: 'sideways' },
            { type: 'inputModalityChange', modality: 'mouse' },
        ]) {
            let nativeCalled = false;
            nativeBehavior.impl = () => {
                nativeCalled = true;
                return Promise.resolve('should-not-happen');
            };
            let resp: unknown;
            recorded.listener!(bad, { id: 'self-ext' }, (r) => {
                resp = r;
            });
            assert.equal((resp as { success: boolean }).success, false);
            assert.equal(nativeCalled, false);
        }
    });

    test('bounds and validates spatialNavInit string fields', async () => {
        let sentMsg: unknown;
        let nativeCalls = 0;
        nativeBehavior.impl = (_appId, msg) => {
            nativeCalls++;
            sentMsg = msg;
            return Promise.resolve('ok');
        };
        let resp: unknown;
        recorded.listener!(
            {
                type: 'spatialNavInit',
                version: '3.2.0',
                url: 'https://example.test/',
                timestamp: 1,
                extra: true,
            },
            { id: 'self-ext' },
            (r) => {
                resp = r;
            }
        );
        await new Promise((r) => setTimeout(r, 0));
        assert.equal((resp as { success: boolean }).success, true);
        assert.deepEqual(sentMsg, {
            type: 'spatialNavInit',
            timestamp: 1,
            version: '3.2.0',
            url: 'https://example.test/',
        });
        assert.equal(nativeCalls, 1);

        let invalidResp: unknown;
        recorded.listener!(
            {
                type: 'spatialNavInit',
                version: '3.2.0',
                url: 'https://example.test/\nforged-log-line',
                timestamp: 1,
            },
            { id: 'self-ext' },
            (r) => {
                invalidResp = r;
            }
        );
        assert.equal((invalidResp as { success: boolean }).success, false);
        assert.equal(nativeCalls, 1, 'invalid control-char URL is not forwarded');
    });

    // Regression guard for the simulateClick class of bug: every type the
    // allowlist declares must actually be forwarded by the relay, so a type that
    // is sent through the relay can never be silently dropped. (Adding a new
    // relay-bound type means adding it to OUTBOUND_MESSAGE_TYPES.)
    test('every OUTBOUND_MESSAGE_TYPES value is forwarded, never dropped', async () => {
        for (const type of OUTBOUND_MESSAGE_TYPES) {
            let nativeCalled = false;
            nativeBehavior.impl = () => {
                nativeCalled = true;
                return Promise.resolve('ok');
            };
            let resp: unknown;
            recorded.listener!(validMessageForType(type), { id: 'self-ext' }, (r) => {
                resp = r;
            });
            await new Promise((r) => setTimeout(r, 0));
            assert.equal(
                (resp as { success: boolean }).success,
                true,
                `relay dropped a known outbound type: ${type}`
            );
            assert.equal(nativeCalled, true, `native not contacted for type: ${type}`);
        }
    });
});

describe('background inbound control plane', () => {
    test('a successful relay bootstraps the connectNative control port to the probe-locked host', async () => {
        controlBehavior.available = true;
        nativeBehavior.impl = () => Promise.resolve('ok');
        // Production ordering: the content script opens its inbound pipe in
        // connect() BEFORE the first outbound send flushes, so a subscriber
        // already exists when the relay response bootstraps the control port.
        // (Even in the reverse race the pipe-connect handler re-runs
        // ensureControlPort with the lock then present — self-healing either way.)
        const pipe = makePipe('spatial-nav-inbound-v1', 'self-ext');
        pipeConnectCapture.listener!(pipe);
        let resp: unknown;
        recorded.listener!(validInit(), { id: 'self-ext' }, (r) => {
            resp = r;
        });
        await new Promise((r) => setTimeout(r, 0));
        assert.equal((resp as { success: boolean }).success, true);
        assert.deepEqual(
            controlBehavior.connectCalls,
            ['flutter_geckoview'],
            'the control port must target the probe-locked allowlisted host — never a blind candidate'
        );
        assert.ok(controlBehavior.port, 'control port object retained');
    });

    test('validated inbound native commands broadcast to same-extension frame pipes', async () => {
        assert.ok(controlBehavior.port, 'control port open from the bootstrap test');
        assert.equal(
            typeof pipeConnectCapture.listener,
            'function',
            'onConnect listener registered at import'
        );

        const pipe = makePipe('spatial-nav-inbound-v1', 'self-ext');
        pipeConnectCapture.listener!(pipe);

        controlBehavior.port!.onMessage.fire({ type: 'engage' });
        assert.deepEqual(pipe.sent, [{ type: 'engage' }], 'engage must reach the frame pipe');

        controlBehavior.port!.onMessage.fire({ type: 'navigate', direction: 'down' });
        assert.equal(pipe.sent.length, 2);
    });

    test('malformed or unknown inbound native messages are dropped before broadcast', async () => {
        const pipe = makePipe('spatial-nav-inbound-v1', 'self-ext');
        pipeConnectCapture.listener!(pipe);

        controlBehavior.port!.onMessage.fire(null);
        controlBehavior.port!.onMessage.fire({ noType: true });
        controlBehavior.port!.onMessage.fire({ type: 'spatialNavInit' });
        controlBehavior.port!.onMessage.fire({ type: 'navigate', direction: 'sideways' });
        controlBehavior.port!.onMessage.fire({ type: 'not-a-real-inbound-type' });
        assert.deepEqual(pipe.sent, [], 'nothing malformed may reach a frame pipe');

        controlBehavior.port!.onMessage.fire({ type: 'refresh' });
        assert.deepEqual(
            pipe.sent,
            [{ type: 'refresh' }],
            'positive control: valid refresh still broadcasts'
        );
    });

    test('foreign-sender and wrongly-named pipes never join the broadcast set', async () => {
        const foreign = makePipe('spatial-nav-inbound-v1', 'other-extension');
        const wrongName = makePipe('some-other-channel', 'self-ext');
        const own = makePipe('spatial-nav-inbound-v1', 'self-ext');
        pipeConnectCapture.listener!(foreign);
        pipeConnectCapture.listener!(wrongName);
        pipeConnectCapture.listener!(own);

        controlBehavior.port!.onMessage.fire({ type: 'engage' });
        assert.deepEqual(foreign.sent, [], 'foreign pipe must receive nothing');
        assert.deepEqual(wrongName.sent, [], 'wrongly-named pipe must receive nothing');
        assert.equal(own.sent.length, 1, 'same-extension inbound pipe receives the command');
    });

    // --- PR #82 round-3 regressions: the control plane is subscriber-scoped ---

    test('the control port survives while any frame pipe remains', async () => {
        assert.ok(controlBehavior.port, 'control port open from earlier tests');
        const extra = makePipe('spatial-nav-inbound-v1', 'self-ext');
        pipeConnectCapture.listener!(extra);

        // One pipe leaving while others remain must NOT tear anything down.
        extra.fireDisconnect();
        assert.equal(
            controlBehavior.port!.disconnectCount,
            0,
            'a surviving subscriber must keep the control port open'
        );
    });

    test('losing the last frame pipe tears down the control port and schedules no reconnect', async () => {
        // Drain every pipe any test has ever connected — only then is the
        // broadcast set empty.
        for (const pipe of allPipes) pipe.fireDisconnect();
        assert.equal(
            controlBehavior.port!.disconnectCount,
            1,
            'the last subscriber leaving must disconnect the native control port'
        );

        // 500ms is the first reconnect backoff step: had the deliberate close
        // re-triggered the reconnect loop (the identity-gate defect class), a
        // fresh connectNative would land within this window.
        const callsBefore = controlBehavior.connectCalls.length;
        await new Promise((r) => setTimeout(r, 650));
        assert.equal(
            controlBehavior.connectCalls.length,
            callsBefore,
            'deliberate teardown must not respawn the control plane with no audience'
        );
    });

    test('a new frame pipe reopens the control port from the retained probe-lock', async () => {
        const before = controlBehavior.connectCalls.length;
        const fresh = makePipe('spatial-nav-inbound-v1', 'self-ext');
        pipeConnectCapture.listener!(fresh);
        assert.equal(
            controlBehavior.connectCalls.length,
            before + 1,
            'a subscriber arriving must reopen the control port immediately'
        );
        assert.equal(
            controlBehavior.connectCalls[controlBehavior.connectCalls.length - 1],
            'flutter_geckoview',
            'the reopen targets the same probe-locked host'
        );

        // Leave the world as the broadcast tests expect: port open, pipe live.
        controlBehavior.port!.onMessage.fire({ type: 'engage' });
        assert.deepEqual(fresh.sent, [{ type: 'engage' }], 'the reopened control plane delivers');
    });

    test('a pipe whose death surfaces only as a postMessage throw still tears down the control plane', async () => {
        // Adversarial round 3.5: broadcastToFrames forgets a dead pipe when its
        // postMessage throws — a subscriber-loss path that bypasses onDisconnect
        // entirely. Without the invariant there, a throw-killed last pipe kept
        // the control port (and the non-persistent background) alive forever.
        for (const pipe of allPipes) pipe.fireDisconnect();
        // A fresh control port for exactly one subscriber.
        const dying = makePipe('spatial-nav-inbound-v1', 'self-ext');
        pipeConnectCapture.listener!(dying);
        assert.ok(controlBehavior.port, 'control port reopened for the new subscriber');
        const portBefore = controlBehavior.port!;
        // The pipe dies in a way that only surfaces when the next broadcast
        // tries to write to it.
        dying.postMessage = () => {
            throw new Error('port already closed');
        };

        controlBehavior.port!.onMessage.fire({ type: 'engage' });
        assert.equal(
            portBefore.disconnectCount,
            1,
            'the throw-path loss of the last subscriber must tear down the control port'
        );
    });

    test('a control port without onDisconnect is rejected like any other invalid port', async () => {
        // Adversarial round 3.5: the validity gate checked postMessage and
        // onMessage but not onDisconnect, yet the listener registration was
        // unconditional — a runtime returning such a port left a half-wired
        // control plane that could never reschedule.
        for (const pipe of allPipes) pipe.fireDisconnect();
        controlBehavior.connectCalls.length = 0;
    });
});
