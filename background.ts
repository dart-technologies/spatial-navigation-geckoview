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
import { sanitizeOutboundMessage } from './messaging/schema';
import type { BrowserRuntime } from './globals';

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
