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

/**
 * Permanent supersession latch, keyed per installation id. The stamp is
 * page-readable, so a hostile page can record an active id and REWRITE it
 * later — selectively reviving the stale world it belongs to (exact match
 * passes) while the current world goes inert. Once an id has been observed
 * as superseded — a stamp belonging to a DIFFERENT installation was present
 * — that id must never become current again no matter what the page writes
 * into the DOM afterwards. Legitimate re-stamping always uses the world's
 * OWN id (see the pageshow repair path in main.ts), so the latch never
 * engages for the active installation. The latch is keyed rather than
 * module-global because same-world re-injection shares this module between
 * the stale and current installations: the stale one's supersession must
 * not brick the current one.
 */
const supersededIds = new Set<number>();

/** Reset installation memory. Test-only: production worlds never re-stamp history. */
export function resetInstallationMemoryForTests(): void {
    stampEverObserved = false;
    supersededIds.clear();
}

/** Returns true when `handlerId` is still the active DOM-stamped installation. */
export function isCurrentInstall(handlerId: number): boolean {
    // Exactly-zero means the state never participated in stamped content-script
    // installation (unit tests and non-extension library consumers). Such users
    // have no stale isolated-world duplicate to guard against, so observers stay
    // active rather than self-disconnecting before `attachHandlers()` runs. The
    // comparison is deliberately not a falsy check: a malformed id (NaN) must
    // fail closed through the stamp comparison below, never bypass it.
    if (handlerId === 0) return true;
    // Non-finite ids are never legitimately generated (the counter parse is
    // validated in attachHandlers), so one can only arrive through corruption.
    // Fail closed unconditionally: a NaN id must never match even a "NaN"
    // stamp, or the falsy-bypass class of bug returns through the back door.
    if (!Number.isFinite(handlerId)) return false;
    if (supersededIds.has(handlerId)) return false;
    try {
        const stamped = document.documentElement.getAttribute(HANDLER_ID_ATTR);
        if (stamped !== null) {
            stampEverObserved = true;
            if (stamped !== String(handlerId)) {
                // Another installation owns the document. Latch it: the page
                // can rewrite the stamp at will, so a transient mismatch must
                // never be reversible by stamp replay.
                supersededIds.add(handlerId);
                return false;
            }
            return true;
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
