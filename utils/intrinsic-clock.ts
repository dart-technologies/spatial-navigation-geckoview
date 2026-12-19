/**
 * Intrinsic monotonic clock (split from intrinsic.ts).
 *
 * This module is deliberately standalone and tiny: warnThrottled lives in
 * logger.ts, which peripheral bundles (extension background, messaging)
 * include — importing the full capture module would drag the DOM capture
 * machinery into bundles that never walk the DOM, because the eager
 * module-load captures defeat tree-shaking. The clock capture stands alone
 * so those bundles pay only for what they use.
 *
 * Capture is keyed on the window instance existing: in browsers
 * window.performance.constructor IS the realm's Performance (same object as
 * the global), while in Node-based test harnesses a global Performance
 * constructor exists at module-eval time that belongs to NODE's realm, not
 * the harness window's — capturing it would latch the wrong clock
 * implementation permanently. The lazy resolver reads the performance
 * instance's own constructor, correct in both environments.
 */

type PerformanceNowFn = (this: Performance) => number;

const captureMethodAtLoad = <T>(ctor: unknown, key: string): T | undefined => {
    if (typeof ctor !== 'function') return undefined;
    try {
        const v = (ctor as { prototype: Record<string, unknown> }).prototype[key];
        return typeof v === 'function' ? (v as T) : undefined;
    } catch {
        return undefined;
    }
};

const moduleLoadPerformanceNow: PerformanceNowFn | undefined =
    typeof window !== 'undefined' && typeof Performance !== 'undefined'
        ? captureMethodAtLoad<PerformanceNowFn>(Performance, 'now')
        : undefined;

let lazyPerformanceNow: PerformanceNowFn | null | undefined = null;

/**
 * Intrinsic Performance.now (R27-02) — TTL bookkeeping for security-relevant
 * caches must not consult a page-redefinable clock. Returns a finite
 * monotonic timestamp, or null when the intrinsic method is missing or its
 * reading is non-finite — callers treat null as expired-but-bounded.
 */
export function intrinsicNow(): number | null {
    const fn = moduleLoadPerformanceNow ?? lazyPerformanceNowResolve();
    if (typeof fn !== 'function') {
        // R28-05: no capture — return null rather than reading the direct
        // clock. A page-installed own performance.now would otherwise
        // recreate exactly the clock-control problem this function exists to
        // close; security TTL callers keep cached verdicts in place on null,
        // which is strictly safer than trusting a replaceable clock. Non-DOM
        // embeddings that genuinely lack performance capture must shim the
        // Performance constructor, not rely on a fallible fallback.
        return null;
    }
    try {
        const v = fn.call(performance);
        if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v;
    } catch {
        // fall through to null
    }
    return null;
}

function lazyPerformanceNowResolve(): PerformanceNowFn | undefined {
    if (lazyPerformanceNow == null) {
        let captured: PerformanceNowFn | undefined;
        try {
            if (typeof performance !== 'undefined') {
                const ctor = (performance as { constructor?: unknown }).constructor;
                if (typeof ctor === 'function') {
                    captured = captureMethodAtLoad<PerformanceNowFn>(ctor as { prototype: object }, 'now');
                }
            }
        } catch {
            captured = undefined;
        }
        if (!captured && typeof window !== 'undefined' && typeof Performance !== 'undefined') {
            captured = captureMethodAtLoad<PerformanceNowFn>(Performance, 'now');
        }
        lazyPerformanceNow = captured ?? null;
    }
    return lazyPerformanceNow ?? undefined;
}
