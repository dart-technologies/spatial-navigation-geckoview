/**
 * Runtime schema validation for native-messaging payloads.
 *
 * The compile-time protocol types in `types.ts` are erased before messages
 * cross the WebExtension structured-clone boundary. This module is the
 * runtime counterpart for the security-sensitive outbound path: it accepts
 * only known protocol types, requires security-relevant fields, drops unknown
 * keys, and bounds attacker-influenced strings/objects before anything is
 * forwarded to a native application.
 */

import {
    INBOUND_MESSAGE_TYPES,
    OUTBOUND_MESSAGE_TYPES,
    type InboundMessage,
    type OutboundMessage,
} from './types';

const MAX_URL_LENGTH = 2048;
const MAX_VERSION_LENGTH = 128;
const MAX_DEBUG_DEPTH = 3;
const MAX_DEBUG_KEYS = 32;
const MAX_DEBUG_ARRAY_ITEMS = 32;
const MAX_DEBUG_STRING_LENGTH = 256;
const MAX_COORDINATE = 100_000;
const MAX_TIMESTAMP = 4_102_444_800_000; // 2100-01-01, catches swapped/overflowed units.

const DIRECTIONS = new Set(['up', 'down', 'left', 'right']);
const MODALITIES = new Set(['touch', 'hardware-nav']);
function hasControlCharacters(value: string): boolean {
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
    }
    return false;
}

export type MessageValidationResult = { ok: true; message: OutboundMessage } | { ok: false; reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCleanString(value: unknown, maxLength: number): value is string {
    return typeof value === 'string' && value.length <= maxLength && !hasControlCharacters(value);
}

function isValidTimestamp(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_TIMESTAMP;
}

function copyTimestamp(input: Record<string, unknown>, output: Record<string, unknown>): boolean {
    if (!('timestamp' in input) || input.timestamp === undefined) return true;
    if (!isValidTimestamp(input.timestamp)) return false;
    output.timestamp = input.timestamp;
    return true;
}

/**
 * Copy a bounded JSON-like value. Functions, symbols, bigint, class instances,
 * cycles, and deep/oversized structures are rejected rather than reflected
 * into a native IPC payload. The return sentinel distinguishes an absent or
 * unsupported value from a valid explicit `undefined` is unnecessary because
 * undefined itself is unsupported at the structured schema boundary.
 */
const UNSUPPORTED = Symbol('unsupported-debug-value');

function boundedDebugValue(value: unknown, depth: number, seen: Set<unknown>): unknown {
    if (value === null || typeof value === 'boolean') return value;
    if (typeof value === 'number') return Number.isFinite(value) ? value : UNSUPPORTED;
    if (typeof value === 'string') {
        return isCleanString(value, MAX_DEBUG_STRING_LENGTH) ? value : UNSUPPORTED;
    }
    if (depth >= MAX_DEBUG_DEPTH || seen.has(value)) return UNSUPPORTED;

    if (Array.isArray(value)) {
        if (value.length > MAX_DEBUG_ARRAY_ITEMS) return UNSUPPORTED;
        seen.add(value);
        const out: unknown[] = [];
        for (const item of value) {
            const copied = boundedDebugValue(item, depth + 1, seen);
            if (copied === UNSUPPORTED) {
                seen.delete(value);
                return UNSUPPORTED;
            }
            out.push(copied);
        }
        seen.delete(value);
        return out;
    }

    if (!isRecord(value)) return UNSUPPORTED;
    const keys = Object.keys(value);
    if (keys.length > MAX_DEBUG_KEYS) return UNSUPPORTED;
    seen.add(value);
    const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const key of keys) {
        if (!isCleanString(key, MAX_DEBUG_STRING_LENGTH)) {
            seen.delete(value);
            return UNSUPPORTED;
        }
        const copied = boundedDebugValue(value[key], depth + 1, seen);
        if (copied === UNSUPPORTED) {
            seen.delete(value);
            return UNSUPPORTED;
        }
        out[key] = copied;
    }
    seen.delete(value);
    return out;
}

function copyDebug(input: Record<string, unknown>, output: Record<string, unknown>): boolean {
    if (!('debug' in input) || input.debug === undefined) return true;
    if (!isRecord(input.debug)) return false;
    const copied = boundedDebugValue(input.debug, 0, new Set());
    if (copied === UNSUPPORTED || !isRecord(copied)) return false;
    output.debug = copied;
    return true;
}

function validCoordinate(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_COORDINATE;
}

function baseMessage(
    input: Record<string, unknown>,
    type: OutboundMessage['type']
): Record<string, unknown> | null {
    if (!(OUTBOUND_MESSAGE_TYPES as readonly string[]).includes(type)) return null;
    const output: Record<string, unknown> = { type };
    if (!copyTimestamp(input, output)) return null;
    if ('tabId' in input && input.tabId !== undefined) {
        if (
            typeof input.tabId !== 'number' ||
            !Number.isInteger(input.tabId) ||
            input.tabId < 0 ||
            input.tabId > Number.MAX_SAFE_INTEGER
        ) {
            return null;
        }
        output.tabId = input.tabId;
    }
    return output;
}

/**
 * Validate and normalize an outbound native message.
 *
 * Unknown keys are deliberately omitted from the returned object. Callers must
 * forward the returned message rather than the original attacker-influenced
 * object.
 */
export function sanitizeOutboundMessage(value: unknown): MessageValidationResult {
    if (!isRecord(value) || typeof value.type !== 'string') {
        return { ok: false, reason: 'message must be an object with a string type' };
    }
    const type = value.type as OutboundMessage['type'];
    const output = baseMessage(value, type);
    if (!output) return { ok: false, reason: 'unknown message type' };

    switch (type) {
        case 'spatialNavInit': {
            if (!isCleanString(value.version, MAX_VERSION_LENGTH)) {
                return { ok: false, reason: 'spatialNavInit.version must be a bounded string' };
            }
            if (!isCleanString(value.url, MAX_URL_LENGTH)) {
                return { ok: false, reason: 'spatialNavInit.url must be a bounded control-free string' };
            }
            if (!isValidTimestamp(value.timestamp)) {
                return { ok: false, reason: 'spatialNavInit.timestamp must be a finite epoch millis value' };
            }
            output.version = value.version;
            output.url = value.url;
            output.timestamp = value.timestamp;
            break;
        }
        case 'focusExit': {
            if (typeof value.direction !== 'string' || !DIRECTIONS.has(value.direction)) {
                return { ok: false, reason: 'focusExit.direction must be up/down/left/right' };
            }
            output.direction = value.direction;
            if ('inTrap' in value && value.inTrap !== undefined) {
                if (typeof value.inTrap !== 'boolean') {
                    return { ok: false, reason: 'focusExit.inTrap must be boolean' };
                }
                output.inTrap = value.inTrap;
            }
            break;
        }
        case 'inputModalityChange': {
            if (typeof value.modality !== 'string' || !MODALITIES.has(value.modality)) {
                return { ok: false, reason: 'inputModalityChange.modality is invalid' };
            }
            output.modality = value.modality;
            break;
        }
        case 'simulateClick': {
            if (!validCoordinate(value.x) || !validCoordinate(value.y)) {
                return { ok: false, reason: 'simulateClick coordinates must be finite viewport pixels' };
            }
            output.x = value.x;
            output.y = value.y;
            if (!copyDebug(value, output)) {
                return { ok: false, reason: 'simulateClick.debug is not a bounded plain object' };
            }
            break;
        }
        default:
            return { ok: false, reason: 'unknown message type' };
    }

    return { ok: true, message: output as unknown as OutboundMessage };
}

/**
 * Stricter inbound type/field validation for native-originated messages.
 * Native hosts are trusted, but validating the boundary prevents a confused or
 * compromised host from smuggling extension outbound commands back into the
 * content-script command dispatcher.
 */
export function isValidInboundMessage(value: unknown): value is InboundMessage {
    if (!isRecord(value) || typeof value.type !== 'string') return false;
    if (!(INBOUND_MESSAGE_TYPES as readonly string[]).includes(value.type)) return false;

    switch (value.type) {
        case 'configUpdate':
            return isRecord(value.config);
        case 'navigate':
            return typeof value.direction === 'string' && DIRECTIONS.has(value.direction);
        case 'engage':
        case 'refresh':
            return true;
        default:
            return false;
    }
}
