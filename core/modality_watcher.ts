/**
 * Input modality watcher — pointer/touch detection.
 *
 * Owned by the extension as of v3.1. Listens for real
 * `pointerdown` / `touchstart` events on `document` (capture phase, passive)
 * and reports `inputModalityChange: touch` to the native host whenever the
 * extension's locally-tracked `state.lastReportedModality` is currently
 * `hardware-nav` — i.e. when the user has been using the D-pad or arrow keys
 * and now switches back to touch.
 *
 * Filter: `event.isTrusted === false` returns early so synthetic events
 * dispatched by `dispatchFullPointerSequence` in `navigation/handlers.ts`
 * (the Enter/Space → simulated-click sequence) don't flip modality back to
 * touch every time the user activates an element with the D-pad. The browser
 * engine sets `isTrusted` itself; page JS cannot spoof it from a content
 * script's vantage.
 *
 * Back-compat: in addition to the proper `inputModalityChange` outbound
 * message, the watcher writes the legacy `flutter-modality-control:touch`
 * title-channel postback so wrappers older than the plugin-side handler can
 * still consume the signal. The title is restored on the next tick. Slated
 * for removal one extension release after all consuming apps have a Dart
 * handler for `inputModalityChange`.
 */

import type { SpatialNavState } from './state';
import { hideOverlay } from './overlay';
import { hidePreviewElements } from './preview';
import { createLogger, debugLog } from '../utils/logger';
import { isCurrentInstall } from '../utils/installation';

const log = createLogger('Main');

/**
 * Title-prefix used to postback modality changes via `document.title`.
 *
 * Keep in lockstep with the `_controlTitlePrefix` the host app's focus-style
 * manager reads off this title channel.
 */
export const MODALITY_TITLE_PREFIX = 'flutter-modality-control:';

/**
 * Function that delivers an outbound message to the native host. The watcher
 * is platform-agnostic so it does not import `messagingAdapter` directly —
 * `main.ts` passes a closure over the active adapter.
 */
export type ModalityPostback = (modality: 'touch' | 'hardware-nav') => void;

/**
 * Default postback implementation: emits via `postToNative` AND writes the
 * back-compat title channel. `main.ts` builds this around its module-scoped
 * messaging adapter.
 */
export function buildDefaultModalityPostback(
    postToNative: (msg: { type: 'inputModalityChange'; modality: 'touch' | 'hardware-nav' }) => void,
    documentRef: Document | undefined = typeof document !== 'undefined' ? document : undefined
): ModalityPostback {
    let titleWriteGeneration = 0;
    return (modality) => {
        postToNative({ type: 'inputModalityChange', modality });
        if (!documentRef) return;
        try {
            const prev = documentRef.title;
            const controlTitle = `${MODALITY_TITLE_PREFIX}${modality}`;
            const generation = ++titleWriteGeneration;
            documentRef.title = controlTitle;
            setTimeout(() => {
                try {
                    // Do not clobber a title written by the page or by a newer
                    // modality postback after this control pulse was queued.
                    if (generation === titleWriteGeneration && documentRef.title === controlTitle) {
                        documentRef.title = prev;
                    }
                } catch {
                    // ignore title-write failures on detached docs
                }
            }, 0);
        } catch {
            // Title write blocked (e.g., sandboxed iframe).
        }
    };
}

const watchedDocuments = new WeakSet<Document>();

/**
 * Install the `pointerdown` / `touchstart` watcher on `document`.
 *
 * Idempotent: subsequent calls against the same document are no-ops. The
 * guard is a module-local WeakSet rather than a page-writable window marker,
 * so library-mode pages cannot pre-set the marker and silently disable trusted
 * modality reporting. A genuine document swap naturally uses a new Document
 * key; isolated-world duplicates remain present but inert through handler-id
 * checks inside the listener.
 *
 * @returns `true` if the watcher was newly attached, `false` if a prior
 *   install was detected (no-op).
 */
export function setupInputModalityWatcher(
    state: SpatialNavState,
    postback: ModalityPostback,
    options: {
        windowRef?: Window & typeof globalThis;
        documentRef?: Document;
    } = {}
): boolean {
    const win = (options.windowRef ?? (typeof window !== 'undefined' ? window : undefined)) as
        (Window & typeof globalThis) | undefined;
    const doc = options.documentRef ?? (typeof document !== 'undefined' ? document : undefined);
    if (!doc || !win) return false;

    if (watchedDocuments.has(doc)) return false;
    watchedDocuments.add(doc);

    const handlePointer = (e: Event): void => {
        // Synthetic events from `dispatchEvent` are stamped `isTrusted:
        // false` by the engine — including the click-activation sequence in
        // `handlers.ts:dispatchFullPointerSequence`. Page JS cannot spoof
        // this from a content-script's vantage. We deliberately do NOT
        // rewrite the synthetic events' `pointerType` because page-side
        // tap handlers inspect it to recognise a touch activation.
        if (e.isTrusted === false) return;
        if (!isCurrentInstall(state.handlerId)) return;
        if (state.lastReportedModality === 'touch') return;
        state.lastReportedModality = 'touch';
        // Belt-and-braces: hide ring + preview chevrons directly via the
        // extension's own DOM manipulation. The wrapper-side shadow-DOM
        // `:host { opacity: 0 }` gate normally handles this — but the
        // wrapper's runJavaScript is async (queued on the platform
        // channel) and there's a window where:
        //   - YouTube / similar SPA fires a `pageshow` or re-init event
        //   - Extension calls `ensureOverlay` → removes old host, creates
        //     fresh host (no wrapper marker style, no `data-modality`)
        //   - User touches before the wrapper's next `_writeHostAttributes`
        //     lands
        // During that race, the extension's `showOverlay(null)` path
        // removes the ring's `.visible` class (ring hides via extension
        // CSS) but the chevrons keep their `.show` class — visible. The
        // synchronous hide here closes that gap regardless of wrapper
        // timing. Idempotent: both helpers no-op when their targets are
        // already hidden.
        hideOverlay(state);
        hidePreviewElements(state);
        postback('touch');
    };

    doc.addEventListener('pointerdown', handlePointer, { passive: true, capture: true });
    doc.addEventListener('touchstart', handlePointer, { passive: true, capture: true });

    debugLog(log, 'input modality watcher installed');
    return true;
}
