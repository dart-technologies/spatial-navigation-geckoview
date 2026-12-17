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

/** Returns true when `handlerId` is still the active DOM-stamped installation. */
export function isCurrentInstall(handlerId: number): boolean {
    // Zero means the state never participated in stamped content-script
    // installation (unit tests and non-extension library consumers). Such users
    // have no stale isolated-world duplicate to guard against, so observers stay
    // active rather than self-disconnecting before `attachHandlers()` runs.
    if (!handlerId) return true;
    try {
        const stamped = document.documentElement.getAttribute(HANDLER_ID_ATTR);
        // Library consumers and most unit fixtures never stamp an installation.
        // Treat an absent stamp as no competing content-script world rather than
        // disabling all observers; once a stamp exists, exact matching is required.
        if (stamped === null) return true;
        return String(handlerId) === stamped;
    } catch {
        return false;
    }
}
