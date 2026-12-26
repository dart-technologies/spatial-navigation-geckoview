/**
 * Background script for the Spatial Navigation extension.
 *
 * Acts as a bridge between the content script and the native layer. We need
 * this relay because direct `nativeMessaging` from content scripts can be
 * unreliable or restricted in some GeckoView configurations.
 *
 * Hardening:
 *  - Only known outbound message types (OUTBOUND_MESSAGE_TYPES) from the same
 *    extension are forwarded; anything else is dropped before reaching native.
 *  - The native host is chosen from the hard-coded NATIVE_APP_IDS allowlist by
 *    probe-and-lock — never from page-controlled input.
 *  - Log lines carry the message TYPE only, never the (potentially sensitive)
 *    message/response bodies.
 */

import { createLogger, debugLog } from './utils/logger';
import { createNativeSender } from './messaging/native-host';
import { isValidInboundMessage, sanitizeOutboundMessage } from './messaging/schema';
import { INBOUND_PIPE_NAME } from './messaging/types';
import type { BrowserPort, BrowserRuntime } from './globals';

const log = createLogger('Background');

/** Probe-and-lock native sender shared across all relayed messages. */
const sendToNative = createNativeSender();

interface SendResponse {
    (response: { success: boolean; nativeUser?: unknown; error?: string }): void;
}

/** Strip control characters and cap native error text before logs/responses. */
function sanitizeErrorText(error: unknown): string {
    const raw =
        error instanceof Error
            ? `${error.name}: ${error.message}`
            : typeof (error as { message?: string })?.message === 'string'
              ? (error as { message: string }).message
              : String(error);
    const boundedRaw = raw.slice(0, 256);
    let clean = '';
    for (let i = 0; i < boundedRaw.length; i++) {
        const code = boundedRaw.charCodeAt(i);
        clean += code <= 0x1f || (code >= 0x7f && code <= 0x9f) ? ' ' : boundedRaw[i];
    }
    return clean;
}

/**
 * Same-extension sender check. Rejects only a DEFINITE foreign sender: when the
 * runtime does not populate `id` (some GeckoView builds, test envs) we treat the
 * message as same-extension so the relay keeps working. `runtime.onMessage` is
 * not reachable by web pages without `externally_connectable` (not set), so this
 * is defense-in-depth.
 */
function isForeignSender(runtime: BrowserRuntime, sender: unknown): boolean {
    const senderId = (sender as { id?: string } | null)?.id;
    const ownId = (runtime as { id?: string }).id;
    return typeof senderId === 'string' && typeof ownId === 'string' && senderId !== ownId;
}

try {
    const runtime = browser?.runtime as BrowserRuntime | undefined;
    if (!runtime?.onMessage?.addListener) {
        log.warn('browser.runtime.onMessage unavailable — background relay inert');
    } else {
        // ------------------------------------------------------------------
        // Inbound control plane (native → content scripts).
        //
        // Mirrors the proven no_video_guard architecture in the sibling host:
        // the background opens ONE connectNative control port to the probe-
        // locked host — the only connectNative target whose delegate is known
        // to answer — and rebroadcasts validated inbound commands to the
        // per-frame `runtime.connect` pipes each content script opens. Without
        // this relay the adapter's inbound commands (navigate/engage/…) can
        // never arrive in the default configuration: outbound rides the relay
        // exactly because the content script's direct transport only reaches
        // session-level delegates, so probe-and-lock never runs in the content
        // script and its connectNative never learns a host id.
        //
        // KNOWN LIMITATION (cross-view broadcast): the runtime-global control
        // port carries no session identity, so commands reach every top-frame
        // content script of every webview in this runtime. Single-webview
        // hosts — the deployment reality for the TV/AAOS receivers this
        // extension targets — are unaffected; per-session command addressing
        // is tracked as host-side migration work in the consuming repos.
        // ------------------------------------------------------------------
        const framePipes = new Set<BrowserPort>();
        let controlPort: BrowserPort | null = null;
        let controlReconnectTimer: ReturnType<typeof setTimeout> | null = null;
        // Backoff mirrors the guard: reset only by a DELIVERED native message,
        // so a connect that immediately drops never flattens the curve.
        let controlRetryMs = 500;
        const CONTROL_RETRY_MAX_MS = 10_000;

        const broadcastToFrames = (message: unknown): void => {
            for (const pipe of [...framePipes]) {
                try {
                    pipe.postMessage(message);
                } catch {
                    // A dead pipe is forgotten rather than retried — the frame
                    // re-opens its pipe through its own reconnect cycle.
                    framePipes.delete(pipe);
                    // The throw path is a subscriber-loss path like any other:
                    // without this, a pipe whose death only ever surfaces as a
                    // postMessage throw would keep the control plane (and the
                    // non-persistent background) alive with zero audience.
                    if (framePipes.size === 0) teardownControlPort();
                }
            }
        };

        const scheduleControlReconnect = (): void => {
            if (controlReconnectTimer) return;
            // No audience, no control plane: with zero frame pipes a reconnect
            // would only hold the non-persistent background awake for nothing.
            if (framePipes.size === 0) return;
            const delay = controlRetryMs;
            controlRetryMs = Math.min(controlRetryMs * 2, CONTROL_RETRY_MAX_MS);
            controlReconnectTimer = setTimeout(() => {
                controlReconnectTimer = null;
                ensureControlPort();
            }, delay);
        };

        /**
         * Deliberate control-plane teardown — the inverse of the disconnect
         * path. Nulling BEFORE disconnect() turns the port's own disconnect
         * listener into a no-op through its identity comparison, so teardown
         * never re-triggers the reconnect it is cancelling.
         */
        const teardownControlPort = (): void => {
            if (controlReconnectTimer) {
                clearTimeout(controlReconnectTimer);
                controlReconnectTimer = null;
            }
            const port = controlPort;
            controlPort = null;
            try {
                port?.disconnect?.();
            } catch {
                // Teardown must never throw — the pipe lifecycle depends on it.
            }
        };

        function ensureControlPort(): void {
            if (controlPort) return;
            // Subscriber-scoped invariant: the control port exists only while
            // at least one frame pipe can receive its broadcasts. Besides being
            // pointless without an audience, an open native port pins the
            // non-persistent background in memory (PR #82 review).
            if (framePipes.size === 0) return;
            // Hoisted function declarations get no use-site narrowing, so
            // re-establish definedness locally.
            const rt = runtime;
            if (!rt || typeof rt.connectNative !== 'function') return;
            // Only ever connect to the probe-locked host: it is the one id
            // whose delegate is proven to answer, and Gecko QUEUES a connect
            // to an unregistered id indefinitely — probing blindly would pin
            // the control plane to a dead candidate forever.
            const appId = sendToNative.getLockedAppId();
            if (!appId) return;
            let port: BrowserPort;
            try {
                port = rt.connectNative(appId);
            } catch (e) {
                debugLog(log, 'control port connectNative threw', e);
                scheduleControlReconnect();
                return;
            }
            if (
                !port ||
                typeof port.postMessage !== 'function' ||
                !port.onMessage?.addListener ||
                !port.onDisconnect?.addListener
            ) {
                scheduleControlReconnect();
                return;
            }
            controlPort = port;
            port.onMessage.addListener((inbound: unknown) => {
                if (!isValidInboundMessage(inbound)) {
                    log.warn('dropping malformed or unknown inbound native message');
                    return;
                }
                // Stability proof — only a VALID delivered native message resets
                // backoff; a malformed stream from a broken host must not flatten it.
                controlRetryMs = 500;
                debugLog(log, `inbound native command: ${inbound.type}`);
                broadcastToFrames(inbound);
            });
            port.onDisconnect.addListener(() => {
                // Identity comparison doubles as the deliberate-teardown gate:
                // teardownControlPort nulls before disconnecting, so its fire
                // returns here without scheduling a reconnect.
                if (controlPort !== port) return;
                controlPort = null;
                scheduleControlReconnect();
            });
            debugLog(log, 'inbound control port open', appId);
        }

        runtime.onConnect?.addListener((port: BrowserPort) => {
            // Only this extension's own content-script pipes, and only the
            // versioned inbound channel — anything else sharing the runtime
            // never enters the broadcast set.
            if (port?.name !== INBOUND_PIPE_NAME) return;
            if (isForeignSender(runtime, port.sender)) {
                log.warn('dropping inbound pipe from foreign sender');
                return;
            }
            framePipes.add(port);
            // A subscriber arrived — the control plane has an audience again.
            // With a retained probe-lock this reopens immediately; without one
            // the next successful relay send establishes it (the content
            // script re-sends spatialNavInit on pipe reconnect for exactly
            // this reason).
            ensureControlPort();
            port.onDisconnect.addListener(() => {
                framePipes.delete(port);
                // Last subscriber gone: nobody can receive native commands, so
                // release the control port and let the non-persistent
                // background idle out (PR #82 review).
                if (framePipes.size === 0) teardownControlPort();
            });
        });

        runtime.onMessage.addListener((message: unknown, sender: unknown, sendResponse: SendResponse) => {
            const type = (message as { type?: unknown } | null)?.type;
            debugLog(log, `received message: ${typeof type === 'string' ? type : '<no-type>'}`);

            // Validate the complete runtime payload, not just the type. The
            // returned object is a narrowed copy with unknown keys omitted; the
            // original content-script-controlled object is never forwarded.
            const validation = sanitizeOutboundMessage(message);
            if (!validation.ok) {
                log.warn(`dropping invalid outbound message: ${validation.reason}`);
                sendResponse({ success: false, error: validation.reason });
                return true;
            }

            // Reject a definitively foreign sender.
            if (isForeignSender(runtime, sender)) {
                log.warn('dropping message from foreign sender');
                sendResponse({ success: false, error: 'sender not allowed' });
                return true;
            }

            try {
                const sendNative = runtime.sendNativeMessage;
                if (typeof sendNative !== 'function') {
                    log.error('sendNativeMessage unavailable on browser.runtime');
                    sendResponse({ success: false, error: 'sendNativeMessage unavailable' });
                    return true;
                }

                sendToNative(sendNative, validation.message)
                    .then((response: unknown) => {
                        debugLog(log, `native response for ${type}`);
                        // The lock is proven by this resolution: open (or
                        // re-open after a drop) the inbound control port.
                        ensureControlPort();
                        sendResponse({ success: true, nativeUser: response });
                    })
                    .catch((error: unknown) => {
                        const messageText = sanitizeErrorText(error);
                        log.error(`native relay error: ${messageText}`);
                        sendResponse({ success: false, error: messageText });
                    });
            } catch (e) {
                // Log the message only (never the raw error object) so the relay
                // cannot leak structured data attached to a thrown value — matches
                // the async `.catch` path above.
                const messageText = sanitizeErrorText(e);
                log.error(`exception relaying to native: ${messageText}`);
                sendResponse({ success: false, error: messageText });
            }

            // Returning true keeps the channel open for the async sendResponse.
            return true;
        });
        debugLog(log, 'background relay listener registered');
    }
} catch (e) {
    log.error('error registering relay listener', e);
}
