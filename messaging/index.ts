/**
 * Messaging Module Index
 *
 * Exports all messaging-related types, adapters, and the factory function.
 */

// Types
export { OUTBOUND_MESSAGE_TYPES, INBOUND_MESSAGE_TYPES } from './types';
export type {
    OutboundMessage,
    InboundMessage,
    OutboundMessageType,
    InboundMessageType,
    InitMessage,
    FocusExitMessage,
    InputModalityChangeMessage,
    SimulateClickMessage,
    ConfigUpdateMessage,
    NavigateMessage,
    RefreshMessage,
    MessageCallback,
    ConnectionState,
    MessagingEvents,
} from './types';

// Adapter interface and base class
export type { MessagingAdapter } from './adapter';
export { BaseMessagingAdapter } from './adapter';

// Concrete adapters
export { GeckoViewMessagingAdapter } from './geckoview';
export { NoopMessagingAdapter } from './noop';

// Factory
export { createMessagingAdapter, detectPlatform, type PlatformType } from './factory';
