/**
 * Tree-shakeable Logging System for Spatial Navigation
 *
 * Provides structured logging with:
 * - Build-time DEBUG constant for tree-shaking (replaced by Rollup)
 * - Debug-bundle-only runtime opt-in via window.SPATIAL_NAV_DEBUG /
 *   flutterSpatialNavDebug (gated on DEBUG so a malicious page can't
 *   re-enable verbose logs in a production build)
 * - Namespaced loggers for subsystems
 * - Performance timing utilities
 *
 * Usage:
 *   import { createLogger, DEBUG } from './logger';
 *   const log = createLogger('Movement');
 *   log.debug('Moving focus', { direction: 'down' });
 *
 * Build-time: Rollup replaces `process.env.NODE_ENV` with "production" or "development".
 * Production bundles tree-shake debug calls and the runtime opt-in; only
 * the debug bundle honours window.SPATIAL_NAV_DEBUG.
 */

/**
 * Build-time debug flag.
 *
 * Replaced by Rollup's @rollup/plugin-replace at build time. The substitution
 * targets the LITERAL `process.env.NODE_ENV` token; aliasing the access (e.g.
 * `const env = process.env; env?.NODE_ENV`) defeats the replacement and lets
 * the IIFE run unchanged in browsers — where `typeof process === 'undefined'`
 * is **false** under Webpack-style globals but **true** under content-script
 * isolation, so the original aliased form unintentionally returned `true`
 * (debug enabled) in production extension bundles. The direct comparison
 * below is folded to a literal `false` by Terser in production builds and to
 * `true` in development builds.
 *
 * In production builds this is `false`, allowing Terser to eliminate
 * debug-only code via dead-code elimination.
 */
import { intrinsicNow } from './intrinsic-clock';

export const DEBUG: boolean = process.env.NODE_ENV !== 'production';

/**
 * Runtime debug flag — checked on every log call, but ONLY in debug builds.
 *
 * In debug bundles (`DEBUG === true`) a developer can set
 * `window.SPATIAL_NAV_DEBUG = true` (or the legacy `flutterSpatialNavDebug`)
 * to turn on verbose logging. In production bundles the build-time
 * `DEBUG` constant is `false`, so this function unconditionally returns
 * false and the call is dead-code-eliminated by Terser along with the
 * surrounding `console.log` — pages cannot re-enable verbose logging by
 * poking a page-visible global.
 */
function isRuntimeDebugEnabled(): boolean {
    /* c8 ignore next */ // dead under tsx (DEBUG=true); active in production bundles where Terser folds the `!false` to a literal early return
    if (!DEBUG) return false;
    if (typeof window === 'undefined') return false;
    const w = window as { SPATIAL_NAV_DEBUG?: boolean; flutterSpatialNavDebug?: boolean };
    return w.SPATIAL_NAV_DEBUG === true || w.flutterSpatialNavDebug === true;
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

const LOG_LEVEL_ORDER: Record<LogLevel, number> = {
    debug: 0,
    info: 1,
    warn: 2,
    error: 3,
    silent: 4,
};

// Default to warning-level output even in debug bundles. Verbose debug/info
// output is enabled either explicitly through setLogLevel('debug') or, in
// debug builds only, through the runtime SPATIAL_NAV_DEBUG opt-in.
let currentLevel: LogLevel = 'warn';

export function setLogLevel(level: LogLevel): void {
    currentLevel = level;
}

export function getLogLevel(): LogLevel {
    return currentLevel;
}

function shouldLog(level: LogLevel): boolean {
    const effectiveLevel: LogLevel = DEBUG && isRuntimeDebugEnabled() ? 'debug' : currentLevel;
    return LOG_LEVEL_ORDER[level] >= LOG_LEVEL_ORDER[effectiveLevel];
}

function formatMessage(namespace: string, message: string): string {
    return `[SpatialNav:${namespace}] ${message}`;
}

export interface Logger {
    debug(message: string, data?: unknown): void;
    info(message: string, data?: unknown): void;
    warn(message: string, data?: unknown): void;
    error(message: string, data?: unknown): void;
    time(label: string): void;
    timeEnd(label: string): void;
    group(label: string): void;
    groupEnd(): void;
}

/**
 * Create a namespaced logger.
 *
 * @param namespace - Logger namespace (e.g., 'Movement', 'Scoring', 'DOM')
 */
export function createLogger(namespace: string): Logger {
    const timers = new Map<string, number>();

    return {
        debug(message: string, data?: unknown): void {
            // Tree-shakeable in production: when DEBUG is false at build time,
            // this whole branch can be removed by Terser unless runtime opt-in fires.
            if (!DEBUG && !isRuntimeDebugEnabled()) return;
            if (!shouldLog('debug')) return;
            if (data !== undefined) {
                console.log(formatMessage(namespace, message), data);
            } else {
                console.log(formatMessage(namespace, message));
            }
        },

        info(message: string, data?: unknown): void {
            if (!shouldLog('info')) return;
            if (data !== undefined) {
                console.info(formatMessage(namespace, message), data);
            } else {
                console.info(formatMessage(namespace, message));
            }
        },

        warn(message: string, data?: unknown): void {
            if (!shouldLog('warn')) return;
            if (data !== undefined) {
                console.warn(formatMessage(namespace, message), data);
            } else {
                console.warn(formatMessage(namespace, message));
            }
        },

        error(message: string, data?: unknown): void {
            if (!shouldLog('error')) return;
            if (data !== undefined) {
                console.error(formatMessage(namespace, message), data);
            } else {
                console.error(formatMessage(namespace, message));
            }
        },

        time(label: string): void {
            if (!DEBUG && !isRuntimeDebugEnabled()) return;
            timers.set(label, performance.now());
        },

        timeEnd(label: string): void {
            if (!DEBUG && !isRuntimeDebugEnabled()) return;
            const start = timers.get(label);
            if (start !== undefined) {
                const duration = performance.now() - start;
                timers.delete(label);
                this.debug(`${label}: ${duration.toFixed(2)}ms`);
            }
        },

        group(label: string): void {
            if (!DEBUG && !isRuntimeDebugEnabled()) return;
            if (!shouldLog('debug')) return;
            console.group(formatMessage(namespace, label));
        },

        groupEnd(): void {
            if (!DEBUG && !isRuntimeDebugEnabled()) return;
            if (!shouldLog('debug')) return;
            console.groupEnd();
        },
    };
}

/**
 * Indirection used for compile-time removal of verbose logging in production.
 *
 * Terser cannot prove that `log.debug(...)` method calls are side-effect-free,
 * so their arguments (including template strings and element descriptors) were
 * still evaluated in release bundles even though console output was suppressed.
 * Build config marks these two free functions as pure; a statement such as
 * `debugLog(log, expensive())` is therefore removed before `expensive()` can
 * run. Debug/development bundles do not run that production Terser pass and
 * retain normal logging behavior.
 */
export function debugLog(log: Logger, message: string, data?: unknown): void {
    log.debug(message, data);
}

/** Compile-time-removable counterpart for verbose informational logging. */
export function infoLog(log: Logger, message: string, data?: unknown): void {
    log.info(message, data);
}

const throttledWarningAt = new Map<string, number>();

/**
 * Rate-limit a production-retained warning by a fixed callsite key.
 *
 * Several warnings sit inside attacker-influenced scan/observer paths. Without
 * throttling, a hostile page can combine a pathological DOM with mutation
 * traffic to turn those diagnostics into continuous console I/O. Keys must be
 * fixed literals chosen by the caller, never page-controlled values.
 */
export function warnThrottled(
    log: Logger,
    key: string,
    minIntervalMs: number,
    message: string,
    data?: unknown
): void {
    // R29-04: warning throttles are security-relevant interval arithmetic —
    // they exist specifically to stop a hostile page turning diagnostics into
    // console-I/O flooding, so they cannot run on the page-redefinable wall
    // clock. Null clock: stay throttled (suppress), consistent with the
    // round-28/29 null policy.
    const now = intrinsicNow();
    if (now === null) return;
    // Monotonic clocks start near zero at time origin, so a missing entry
    // must mean never-warned — reading it as warns-at-zero would suppress
    // every first warning issued in the first seconds of process time.
    const last = throttledWarningAt.get(key);
    if (last !== undefined && now - last < minIntervalMs) return;
    throttledWarningAt.set(key, now);
    log.warn(message, data);
}

/**
 * Pre-created loggers for common subsystems.
 */
export const logCore = /* @__PURE__ */ createLogger('Core');
export const logMovement = /* @__PURE__ */ createLogger('Movement');
export const logScoring = /* @__PURE__ */ createLogger('Scoring');
export const logDOM = /* @__PURE__ */ createLogger('DOM');
export const logMessaging = /* @__PURE__ */ createLogger('Messaging');
export const logOverlay = /* @__PURE__ */ createLogger('Overlay');

/**
 * Performance measurement decorator (development only).
 * Wraps a function to measure and log execution time.
 */
export function measurePerformance<T extends (...args: unknown[]) => unknown>(
    namespace: string,
    label: string,
    fn: T
): T {
    /* c8 ignore next */ // dead under tsx; in production Terser inlines the early return + drops the wrapper
    if (!DEBUG) return fn;

    const log = createLogger(namespace);

    return ((...args: Parameters<T>) => {
        log.time(label);
        try {
            return fn(...args);
        } finally {
            log.timeEnd(label);
        }
    }) as T;
}

/**
 * Conditional logging based on a predicate.
 * Useful for expensive-to-compute log data — the predicate is only evaluated
 * when debug logging is active, avoiding the cost in production.
 */
export function logIf(condition: boolean, logFn: () => void): void {
    if (shouldLog('debug') && condition) {
        logFn();
    }
}
