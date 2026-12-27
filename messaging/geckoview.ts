/**
 * GeckoView Messaging Adapter
 *
 * Uses `runtime.sendNativeMessage()` for reliable probe-and-lock outbound
 * delivery. Once the allowlisted host is known, the adapter opens a direct
 * `runtime.connectNative()` port so native-initiated commands can flow back
 * into the content script. If no native direct channel is usable, outbound
 * messages fall back to the extension background relay via `runtime.sendMessage`.
 *
 * Transport routing (corrected after review): in GeckoView a content script's
 * direct `runtime.sendNativeMessage` is delivered to the SESSION-level message
 * delegate (`session.webExtensionController.setMessageDelegate`), NOT the
 * extension-level delegate (`extension.setMessageDelegate`) that the README
 * integration registers. The extension-level delegate receives the BACKGROUND
 * script's native sends. Outbound therefore defaults to the background relay
 * (`runtime.sendMessage`), which reaches the documented delegate; the direct
 * session transport is an explicit opt-in for hosts that genuinely register a
 * session delegate. Without a session delegate direct sends can stay pending
 * indefinitely — no rejection ever arrives — so the default never uses them.
 * Rejection of the first-choice transport falls through to the other for that
 * message rather than retrying the same broken transport forever.
 *
 * Inbound (native-initiated) commands arrive on the `runtime.connect` pipe to
 * the background relay: the probe-locked `connectNative` control port lives in
 * the background because the relay path never runs probe-and-lock in the
 * content script. The direct session-level port below remains for hosts that
 * register a session delegate and opt into the direct transport.
 *
 * Reconnect strategy:
 *   - Each disconnect/transport failure schedules a retry with exponential backoff
 *   - Backoff is capped at MAX_RECONNECT_DELAY_MS (30s) to prevent
 *     unbounded growth on a flapping native side
 *   - Outbound queue is bounded at MAX_QUEUE_SIZE so a long disconnect
 *     can't blow up memory
 *   - Queue flushing processes at most the messages present when the flush
 *     began, so synchronous requeueing cannot livelock the content script
 *
 * @see https://firefox-source-docs.mozilla.org/mobile/android/geckoview/consumer/web-extensions.html
 */

import { BaseMessagingAdapter } from './adapter';
import { createLogger, debugLog, warnThrottled } from '../utils/logger';
import { createNativeSender } from './native-host';
import { isValidInboundMessage, sanitizeOutboundMessage } from './schema';
import { INBOUND_PIPE_NAME } from './types';
import type { OutboundMessage, InboundMessage } from './types';

const log = createLogger('Messaging');

interface BrowserPort {
    postMessage: (message: unknown) => void;
    disconnect?: () => void;
    onMessage: { addListener: (callback: (message: unknown) => void) => void };
    onDisconnect: { addListener: (callback: () => void) => void };
}

interface BrowserRuntime {
    sendMessage?: (message: unknown) => Promise<unknown> | undefined;
    sendNativeMessage?: (appId: string, message: unknown) => Promise<unknown>;
    connectNative?: (appId: string) => BrowserPort;
    connect?: (options: { name: string }) => BrowserPort;
}

declare const browser: { runtime?: BrowserRuntime } | undefined;

/**
 * Safe accessor for the WebExtension `browser` global. In standalone/test
 * environments the global may be entirely absent — `typeof` guards against
 * `ReferenceError` that would otherwise be thrown by direct access.
 */
function getBrowser(): { runtime?: BrowserRuntime } | undefined {
    if (typeof browser !== 'undefined') return browser;
    return undefined;
}

/** Cap reconnect backoff so a flapping native peer doesn't push delay to infinity. */
const MAX_RECONNECT_DELAY_MS = 30_000;

/** Initial reconnect backoff (doubled on each failure, capped at MAX_RECONNECT_DELAY_MS). */
const INITIAL_RECONNECT_DELAY_MS = 1_000;

/** Maximum reconnect attempts before giving up entirely. */
const MAX_RECONNECT_ATTEMPTS = 6;

/**
 * How long a freshly opened inbound pipe must survive before it counts as
 * connectivity proof. `runtime.connect` returns a port object synchronously
 * even when the background behind it is dying — the failure only arrives as an
 * async disconnect — so the open alone proves nothing. Without a dwell, a
 * crash-looping background would reset the backoff every cycle: unbounded 1s
 * retries with an init resend attached to each (adversarial-review round 3.5).
 */
const STABILITY_DWELL_MS = 5_000;

/** Outbound queue size — drops oldest message past this. */
const MAX_QUEUE_SIZE = 100;

/**
 * GeckoView WebExtension messaging adapter.
 *
 * Outbound delivery is one-shot first because `sendNativeMessage` provides a
 * reliable success/failure signal for probe-and-lock. The persistent native
 * port is established only after that lock exists, avoiding blind delivery to
 * the wrong allowlist candidate.
 */
export class GeckoViewMessagingAdapter extends BaseMessagingAdapter {
    readonly id = 'geckoview';
    readonly name = 'GeckoView WebExtension';

    private port: BrowserPort | null = null;
    private inboundPipe: BrowserPort | null = null;
    private messageQueue: OutboundMessage[] = [];
    private reconnectAttempts = 0;
    private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    private pipeStabilityTimer: ReturnType<typeof setTimeout> | null = null;
    private portStabilityTimer: ReturnType<typeof setTimeout> | null = null;
    private manuallyDisconnected = false;

    /**
     * When true, direct content-script `sendNativeMessage` (the SESSION-level
     * delegate transport) is preferred over the background relay. Only enable
     * for hosts that register a session-level message delegate — the documented
     * integration registers the extension-level delegate, which the session
     * transport never reaches.
     */
    private readonly preferDirectNativeTransport: boolean;

    /**
     * Dynamic transport-preference probe injected by the composition root
     * (main.ts), which owns the config dependency. Injection keeps this
     * module graph-neutral: the messaging entry bundle must not drag the
     * whole config module in for one boolean consult (a 10K regression for
     * messaging-only consumers). Consulted PER MESSAGE at send time so a
     * host enabling the transport through the control-plane `configUpdate`
     * channel takes effect for every subsequent outbound message, including
     * already-queued ones.
     */
    private readonly dynamicDirectTransportPreference: (() => boolean) | undefined;

    private isDirectTransportPreferred(): boolean {
        if (this.preferDirectNativeTransport) return true;
        try {
            return this.dynamicDirectTransportPreference?.() === true;
        } catch {
            // A probe failure must never break message delivery —
            // fall back to the relay default (fail-safe for delivery,
            // and input sent unattributed is refused at strict hosts
            // rather than misrouted).
            return false;
        }
    }

    /**
     * Fired when the inbound relay pipe reopens after a drop. The pipe only
     * drops when the non-persistent background died — and a fresh background
     * has no probe-lock, so native-initiated commands silently stop arriving
     * until outbound traffic re-primes it. The subscriber (main.ts) re-sends
     * spatialNavInit here: idempotent host-side (every page load sends one),
     * and its relay success re-establishes lock AND control port (PR #82 review).
     */
    private readonly onInboundPipeReconnected: (() => void) | undefined;

    /** Distinguishes the first pipe open (no prime needed) from a reopen. */
    private pipeHasConnected = false;

    constructor(
        options: {
            preferDirectNativeTransport?: boolean;
            onInboundPipeReconnected?: () => void;
            dynamicDirectTransportPreference?: () => boolean;
        } = {}
    ) {
        super();
        this.preferDirectNativeTransport = options.preferDirectNativeTransport === true;
        this.onInboundPipeReconnected = options.onInboundPipeReconnected;
        this.dynamicDirectTransportPreference = options.dynamicDirectTransportPreference;
    }

    /** Probe-and-lock sender over the hard-coded native-app-id allowlist. */
    private readonly sendToNative = createNativeSender();

    isAvailable(): boolean {
        const b = getBrowser();
        return (
            b?.runtime !== undefined &&
            (typeof b.runtime.sendNativeMessage === 'function' || typeof b.runtime.sendMessage === 'function')
        );
    }

    async connect(): Promise<void> {
        if (!this.isAvailable()) {
            const error = new Error('GeckoView WebExtension API not available');
            this.emitError(error);
            throw error;
        }

        this.manuallyDisconnected = false;
        this.setState('connecting');

        try {
            // If an earlier one-shot send already locked the native host, open
            // the bidirectional port now. Otherwise the first successful send
            // establishes the lock and opens the port from its `.then` handler.
            this.establishNativePort();
            // Inbound control-plane pipe to the background relay. This is the
            // channel native-initiated commands actually arrive on in the
            // default (relay-first) configuration: the background owns the
            // probe-locked connectNative control port and rebroadcasts
            // validated commands here. The direct session port above remains
            // for hosts that genuinely register a session-level delegate.
            const pipeOpened = this.openInboundPipe();
            this.setState('connected');
            // Do not reset the retry counter merely because the local connect()
            // call completed. When no native host is registered the first queued
            // send fails asynchronously; resetting here would make the backoff
            // cap ineffective and retry forever. Proof comes from exactly two
            // sources: a successful native/relay response (the send paths), or
            // a port/pipe SURVIVING the stability dwell — never the open alone,
            // because both runtime.connect and runtime.connectNative return
            // their port synchronously regardless of peer health. Each arm
            // lives inside the genuinely-new-open path of its own establish
            // method, so repeated connect() cycles cannot extend probation.
            this.flushQueue();
            debugLog(
                log,
                this.port
                    ? 'connected to native host port'
                    : pipeOpened
                      ? 'inbound pipe open; using one-shot native messaging outbound'
                      : 'using one-shot native messaging'
            );
        } catch (error) {
            this.emitError(error as Error);
            throw error;
        }
    }

    disconnect(): void {
        this.manuallyDisconnected = true;
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
        if (this.pipeStabilityTimer) {
            clearTimeout(this.pipeStabilityTimer);
            this.pipeStabilityTimer = null;
        }
        if (this.portStabilityTimer) {
            clearTimeout(this.portStabilityTimer);
            this.portStabilityTimer = null;
        }
        const port = this.port;
        this.port = null;
        const pipe = this.inboundPipe;
        this.inboundPipe = null;
        try {
            port?.disconnect?.();
        } catch {
            // A broken port must not prevent local teardown.
        }
        try {
            pipe?.disconnect?.();
        } catch {
            // Same for the inbound relay pipe.
        }
        this.messageQueue = [];
        this.reconnectAttempts = 0;
        this.setState('disconnected');
        debugLog(log, 'disconnected');
    }

    send(message: OutboundMessage): boolean {
        const stamped = {
            ...message,
            timestamp: message.timestamp ?? Date.now(),
        };
        const validation = sanitizeOutboundMessage(stamped);
        if (!validation.ok) {
            // Invalid messages are programmer/protocol errors. Never queue them:
            // retrying cannot make an invalid payload valid, and queueing it
            // would let it crowd out valid messages.
            log.warn(`dropping invalid outbound message: ${validation.reason}`);
            return false;
        }
        const fullMessage = validation.message;

        // Resolve transport availability BEFORE the persistent-port fast path:
        // the port is opened under the direct-transport preference, and a later
        // runtime opt-out (configUpdate preferDirectNativeTransport:false) must
        // reroute outbound sends back to the relay. The port itself stays open
        // — native-initiated inbound traffic may still arrive on it — but
        // outbound honors the live preference rather than the preference that
        // happened to hold when the port was established.
        const b = getBrowser();
        const runtime = b?.runtime;
        const directAvailable = typeof runtime?.sendNativeMessage === 'function';
        const relayAvailable = typeof runtime?.sendMessage === 'function';

        // Prefer the persistent native port once it exists. It is opened only
        // after probe-and-lock has selected the registered allowlisted host.
        // When the preference has since reverted to relay and the relay exists,
        // fall through to the transport chain instead; when the relay does not
        // exist the port remains the only working transport regardless of
        // preference.
        if (this.port && (this.isDirectTransportPreferred() || !relayAvailable)) {
            try {
                this.port.postMessage(fullMessage);
                return true;
            } catch (error) {
                warnThrottled(
                    log,
                    'native-port-send-failed',
                    10_000,
                    'native port send failed, falling back',
                    error
                );
                this.port = null;
            }
        }

        // Transport order. The background relay reaches the EXTENSION-level
        // message delegate — the one the documented integration registers —
        // so it is the default. The direct session transport reaches the
        // SESSION-level delegate; without one, sends can stay pending forever
        // with no rejection, so it is used only on explicit opt-in or when it
        // is the only transport that exists at all.
        const chain: Array<{ name: string; attempt: () => Promise<void> }> = [];
        if (this.isDirectTransportPreferred() && directAvailable) {
            chain.push({ name: 'direct-native', attempt: () => this.attemptDirectNative(fullMessage) });
        }
        if (relayAvailable) {
            chain.push({ name: 'background-relay', attempt: () => this.attemptRelay(fullMessage) });
        }
        if (chain.length === 0 && directAvailable) {
            chain.push({ name: 'direct-native', attempt: () => this.attemptDirectNative(fullMessage) });
        }

        const first = chain[0];
        if (first) {
            // First-choice rejection falls through to the other transport for
            // this message — retrying the same broken transport forever was
            // the delivery black hole. Only when every transport fails does
            // the message queue for reconnect.
            let attempt = first.attempt();
            for (const fallback of chain.slice(1)) {
                attempt = attempt.catch((err) => {
                    warnThrottled(
                        log,
                        'transport-fallback',
                        10_000,
                        `${first.name} failed, trying ${fallback.name}`,
                        err
                    );
                    return fallback.attempt();
                });
            }
            attempt.catch((err) => {
                warnThrottled(
                    log,
                    'all-transports-failed',
                    10_000,
                    'every outbound transport failed, requeueing',
                    err
                );
                this.queueMessage(fullMessage);
                this.scheduleReconnect();
            });
            return true;
        }

        // Not connected — queue.
        this.queueMessage(fullMessage);
        return false;
    }

    /**
     * Semantic-rejection observer for native responses. A resolved send proves
     * DELIVERY either way — but the host may have deliberately refused to act
     * (e.g. `unrouted_input` when no unique view accepts actuation input).
     * That distinction must be visible: silently treating it as plain success
     * hides dropped input exactly where operators look for it. The response
     * payloads are typed constant strings by host contract, never user data,
     * so logging the value does not leak content. Never throws: semantic
     * rejection is NOT a transport failure and must not trigger failover —
     * rejected input must never be replayed into a different transport.
     */
    private reportTypedRejection(response: unknown): void {
        // The try/catch makes "never throws" structural rather than incidental:
        // production responses cross the structured-clone boundary (which strips
        // accessors), but a same-realm/proxied response with a throwing getter
        // must not escape either — a throw here would failover into replaying
        // input the host already refused, the exact hazard this observer exists
        // to prevent.
        try {
            const raw = (response as { error?: unknown } | null)?.error;
            if (typeof raw !== 'string' || raw.length === 0) return;
            // Truncate rather than drop over-long payloads (the least
            // trustworthy input deserves observability most), and scrub control
            // characters so a hostile or buggy host cannot forge log lines —
            // same precedent as the background relay's sanitizeErrorText.
            let clean = '';
            const bounded = raw.slice(0, 64);
            for (let i = 0; i < bounded.length; i++) {
                const code = bounded.charCodeAt(i);
                clean += code <= 0x1f || (code >= 0x7f && code <= 0x9f) ? ' ' : bounded[i];
            }
            log.warn(`native host refused delivered input: ${clean}${raw.length > 64 ? '…' : ''}`);
        } catch {
            // Observability must never become a reliability surface.
        }
    }

    /**
     * Direct one-shot native send. This path performs host probe-and-lock;
     * after it succeeds we can safely open connectNative() to the locked id
     * for native-initiated inbound commands. Rejects on any failure so the
     * caller can fall through to the relay transport.
     */
    private async attemptDirectNative(fullMessage: OutboundMessage): Promise<void> {
        const runtime = getBrowser()?.runtime;
        if (typeof runtime?.sendNativeMessage !== 'function') {
            throw new Error('sendNativeMessage unavailable');
        }
        const sendNative = (appId: string, msg: unknown) => runtime.sendNativeMessage!(appId, msg);
        const response = await this.sendToNative(sendNative, fullMessage);
        this.reconnectAttempts = 0;
        this.reportTypedRejection(response);
        this.establishNativePort();
    }

    /**
     * Relay through background.ts — reaches the extension-level delegate that
     * the documented integration registers. Inbound native pushes require
     * connectNative and are unavailable on this transport. Rejects when the
     * relay reports or itself encounters failure so the caller can fall
     * through to the direct transport.
     */
    private async attemptRelay(fullMessage: OutboundMessage): Promise<void> {
        const runtime = getBrowser()?.runtime;
        if (typeof runtime?.sendMessage !== 'function') {
            throw new Error('sendMessage unavailable');
        }
        const response = runtime.sendMessage(fullMessage);
        if (!response || typeof response.then !== 'function') {
            // Fire-and-forget environments give no delivery signal — treat as
            // sent rather than falsely failing over into a duplicate, but do
            // NOT reset the retry counter: nothing here proves connectivity.
            return;
        }
        const relayResponse = (await response) as
            { success?: unknown; error?: unknown; nativeUser?: unknown } | undefined;
        if (relayResponse?.success === true) {
            this.reconnectAttempts = 0;
            // The background relay forwards the native resolution verbatim in
            // nativeUser — a typed rejection rides it even though delivery
            // succeeded. Surface it; never throw (no replay into failover).
            this.reportTypedRejection(relayResponse.nativeUser);
            return;
        }
        throw new Error(
            typeof relayResponse?.error === 'string'
                ? relayResponse.error
                : 'background relay reported failure'
        );
    }

    /**
     * Open the direct native port after the probe-and-lock sender has selected
     * a host. Returns false when ports are unsupported or connection fails;
     * one-shot outbound messaging remains usable in that case.
     */
    private establishNativePort(): boolean {
        if (this.port) return true;
        const runtime = getBrowser()?.runtime;
        const appId = this.sendToNative.getLockedAppId();
        if (!runtime?.connectNative || !appId) return false;

        try {
            const port = runtime.connectNative(appId);
            if (
                !port ||
                typeof port.postMessage !== 'function' ||
                !port.onMessage?.addListener ||
                !port.onDisconnect?.addListener
            ) {
                throw new Error('connectNative returned an invalid port');
            }

            port.onMessage.addListener((message) => {
                if (!isValidInboundMessage(message)) {
                    log.warn('dropping malformed or unknown inbound message');
                    return;
                }
                this.handleMessage(message);
            });

            port.onDisconnect.addListener(() => {
                this.handleDisconnect();
            });

            this.port = port;
            // Same probationary proof as the pipe: the open alone is synchronous
            // bookkeeping, not peer health. Only a port that survives the dwell
            // flattens the backoff.
            this.armStabilityReset('nativePort');
            debugLog(log, 'connected native port', appId);
            return true;
        } catch (error) {
            debugLog(log, 'connectNative unavailable for locked host', error);
            return false;
        }
    }

    /**
     * Probationary connectivity proof: reset the reconnect backoff only if the
     * port/pipe that just opened is still this adapter's live one when the
     * dwell elapses. A flap (open → rapid drop) cancels the reset by identity,
     * so a crash-looping peer converges to MAX_RECONNECT_ATTEMPTS instead of
     * retrying at minimum delay forever. BOTH connect-returning objects need
     * this — `runtime.connect` AND `runtime.connectNative` return a port
     * synchronously regardless of peer health, so neither open proves anything
     * by itself (adversarial-review rounds 3.5).
     */
    private armStabilityReset(kind: 'pipe' | 'nativePort'): void {
        const isPipe = kind === 'pipe';
        if (isPipe && this.pipeStabilityTimer) {
            clearTimeout(this.pipeStabilityTimer);
            this.pipeStabilityTimer = null;
        }
        if (!isPipe && this.portStabilityTimer) {
            clearTimeout(this.portStabilityTimer);
            this.portStabilityTimer = null;
        }
        const subject = isPipe ? this.inboundPipe : this.port;
        if (!subject) return;
        const timer = setTimeout(() => {
            if (isPipe) {
                this.pipeStabilityTimer = null;
            } else {
                this.portStabilityTimer = null;
            }
            const live = isPipe ? this.inboundPipe : this.port;
            if (live === subject) this.reconnectAttempts = 0;
        }, STABILITY_DWELL_MS);
        if (isPipe) {
            this.pipeStabilityTimer = timer;
        } else {
            this.portStabilityTimer = timer;
        }
    }

    /**
     * Open the inbound relay pipe to the extension background. The background
     * owns the probe-locked `connectNative` control port (the only delegate
     * proven to answer) and rebroadcasts validated native-initiated commands
     * onto these per-frame pipes; this is the channel `navigate`/`engage`/
     * `configUpdate`/`refresh` actually arrive on in the default relay-first
     * configuration. Returns false where `runtime.connect` is unavailable —
     * outbound messaging is unaffected either way.
     */
    private openInboundPipe(): boolean {
        if (this.inboundPipe) return true;
        const runtime = getBrowser()?.runtime;
        if (typeof runtime?.connect !== 'function') return false;

        try {
            const pipe = runtime.connect({ name: INBOUND_PIPE_NAME });
            if (!pipe || typeof pipe.postMessage !== 'function' || !pipe.onMessage?.addListener) {
                throw new Error('runtime.connect returned an invalid port');
            }

            pipe.onMessage.addListener((message) => {
                if (!isValidInboundMessage(message)) {
                    log.warn('dropping malformed or unknown inbound message');
                    return;
                }
                this.handleMessage(message);
            });

            pipe.onDisconnect.addListener(() => {
                // Identity compare: a stale fire from a retired pipe must not
                // null a live replacement.
                const wasPipe = this.inboundPipe === pipe;
                if (wasPipe) this.inboundPipe = null;
                if (wasPipe && !this.manuallyDisconnected) {
                    // The background restarted (non-persistent) or the pipe
                    // broke. Ride the same bounded backoff as the outbound
                    // reconnect path rather than leaving inbound dead until
                    // the next outbound failure happens to trigger it.
                    debugLog(log, 'inbound pipe disconnected');
                    this.scheduleReconnect();
                }
            });

            this.inboundPipe = pipe;
            // Probationary connectivity proof: a STABLE pipe must not accumulate
            // backoff against the next genuine drop (PR #82 review), but the
            // open alone proves nothing (see STABILITY_DWELL_MS) — the
            // reset lands only if this pipe survives the dwell. Arming here,
            // only on a genuinely new open, keeps repeated connect() cycles
            // from extending the probation indefinitely.
            this.armStabilityReset('pipe');
            // A reopen means the background behind the pipe was restarted —
            // its probe-lock is empty and the control plane is dead until
            // outbound traffic re-primes it. The first open needs no prime:
            // page init sends spatialNavInit on its own. Firing for every
            // reopen (not only proven restarts) is safe because init is
            // idempotent host-side by construction.
            if (this.pipeHasConnected) {
                try {
                    this.onInboundPipeReconnected?.();
                } catch {
                    // A subscriber exception must not break the transport open.
                }
            }
            this.pipeHasConnected = true;
            debugLog(log, 'inbound relay pipe open');
            return true;
        } catch (error) {
            debugLog(log, 'inbound relay pipe unavailable', error);
            return false;
        }
    }

    private handleMessage(message: InboundMessage): void {
        debugLog(log, 'message received', message?.type);
        this.dispatchMessage(message);
    }

    private handleDisconnect(): void {
        if (this.manuallyDisconnected) {
            debugLog(log, 'native port disconnected after manual teardown');
            return;
        }
        debugLog(log, 'native port disconnected');
        this.port = null;
        this.setState('disconnected');
        this.scheduleReconnect();
    }

    private scheduleReconnect(): void {
        if (this.reconnectTimer) return;
        if (this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
            warnThrottled(
                log,
                'max-reconnect-attempts',
                30_000,
                `max reconnect attempts (${MAX_RECONNECT_ATTEMPTS}) reached — giving up`
            );
            return;
        }

        this.reconnectAttempts++;

        // Exponential backoff capped at MAX_RECONNECT_DELAY_MS.
        const exponentialDelay = INITIAL_RECONNECT_DELAY_MS * Math.pow(2, this.reconnectAttempts - 1);
        const cappedDelay = Math.min(exponentialDelay, MAX_RECONNECT_DELAY_MS);

        debugLog(
            log,
            `reconnect attempt ${this.reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS} in ${cappedDelay}ms`
        );

        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.connect().catch((error) => {
                warnThrottled(log, 'reconnect-failed', 10_000, 'reconnect failed', error);
            });
        }, cappedDelay);
    }

    private queueMessage(message: OutboundMessage): void {
        this.messageQueue.push(message);
        if (this.messageQueue.length > MAX_QUEUE_SIZE) {
            const dropped = this.messageQueue.shift();
            debugLog(log, 'queue full, dropped oldest message', dropped?.type);
        }
    }

    private flushQueue(): void {
        // Snapshot the initial length. `send()` may synchronously requeue a
        // failed message; without this bound the while-loop can chase its own
        // tail forever and freeze the content-script event loop.
        const initialLength = this.messageQueue.length;
        for (let i = 0; i < initialLength; i++) {
            const message = this.messageQueue.shift();
            if (!message) break;
            this.send(message);
        }
    }
}
