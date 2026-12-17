/**
 * Shared installation identity helpers.
 *
 * Content scripts can be re-injected into isolated JavaScript worlds. Those
 * worlds cannot coordinate through window/module state, but they share the DOM,
 * so the active installation id is stamped on `documentElement`. Event and
 * observer callbacks use this module to keep stale worlds inert without creating
 * import cycles back into the navigation layer.
 */
export const HANDLER_ID_ATTR = 'data-spatnav-handler-id';

/**
 * Per-world memory of whether this JavaScript world has ever observed an
 * installation stamp. Isolated content-script worlds cannot coordinate through
 * window/module state, but each world gets its own copy of this module — so
 * this flag is correctly per-world in production. It distinguishes "never
 * stamped" (library consumers, unit fixtures — no competing world exists)
 * from "a stamp existed and is now gone". The latter is page tampering or a
 * document swap: a hostile page could otherwise delete the DOM stamp to
 * revive every stale isolated-world handler at once, defeating the exact-
 * match guard. Failing closed is safe because the page can only degrade its
 * own navigation, and the current installation's pageshow repair path
 * re-stamps the document on the next genuine lifecycle event.
 */
let stampEverObserved = false;

/** Reset installation memory. Test-only: production worlds never re-stamp history. */
export function resetInstallationMemoryForTests(): void {
    stampEverObserved = false;
}

/** Returns true when `handlerId` is still the active DOM-stamped installation. */
export function isCurrentInstall(handlerId: number): boolean {
    // Zero means the state never participated in stamped content-script
    // installation (unit tests and non-extension library consumers). Such users
    // have no stale isolated-world duplicate to guard against, so observers stay
    // active rather than self-disconnecting before `attachHandlers()` runs.
    if (!handlerId) return true;
    try {
        const stamped = document.documentElement.getAttribute(HANDLER_ID_ATTR);
        if (stamped !== null) {
            stampEverObserved = true;
            return String(handlerId) === stamped;
        }
        // Absent stamp. Library consumers and most unit fixtures never stamp
        // an installation, so an absent stamp with no observed history means
        // no competing content-script world rather than disabled observers.
        // Once this world has observed any stamp, its disappearance means the
        // page removed it — exact matching can never re-validate, so fail
        // closed and keep every stamped world inert.
        return !stampEverObserved;
    } catch {
        return false;
    }
}
