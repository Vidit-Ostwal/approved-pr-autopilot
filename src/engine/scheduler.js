/**
 * Runs two independent, non-overlapping `while (!stopped)` loops:
 *   1. Discovery loop (default every 5 min): finds newly approved PRs and puts them into working memory.
 *   2. Working-memory loop (default every 1 min): reconciles active PRs until they merge or stop.
 * Neither loop ever exits on transient errors — they only stop when `stop()` is explicitly called.
 * Because the reconciler has a single-flight mutex and discovery skips already-active PRs, a PR is never
 * processed by two loops at once.
 */
export function startScheduler({
  reconciler,
  discoverIntervalMs,
  reconcileIntervalMs = 60_000,
  intervalMs, // backwards-compatible alias for discoverIntervalMs
  log = console,
}) {
  const discoverMs = discoverIntervalMs ?? intervalMs ?? 60 * 60_000;
  const ac = new AbortController();
  let stopped = false;
  let nextDiscoverAt = null;
  let nextReconcileAt = null;

  const sleep = (ms) =>
    new Promise((resolve) => {
      if (stopped) return resolve();
      const onAbort = () => {
        clearTimeout(t);
        resolve();
      };
      const t = setTimeout(() => {
        ac.signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      ac.signal.addEventListener('abort', onAbort, { once: true });
    });

  const discoverLoop = async () => {
    while (!stopped) {
      nextDiscoverAt = Date.now() + discoverMs;
      await sleep(discoverMs);
      if (stopped) break;
      try {
        await reconciler.discoverOnce('discover');
      } catch (err) {
        log.error?.(`discovery pass crashed: ${err.message}`);
      }
    }
  };

  const reconcileLoop = async () => {
    while (!stopped) {
      nextReconcileAt = Date.now() + reconcileIntervalMs;
      await sleep(reconcileIntervalMs);
      if (stopped) break;
      try {
        await reconciler.reconcileTracked('reconcile');
      } catch (err) {
        log.error?.(`reconcile pass crashed: ${err.message}`);
      }
    }
  };

  // Initial full pass on startup, then kick off both while loops.
  (async () => {
    try {
      await reconciler.reconcileOnce('startup');
    } catch (err) {
      log.error?.(`startup pass crashed: ${err.message}`);
    }
    if (!stopped) {
      discoverLoop();
      reconcileLoop();
    }
  })();

  return {
    get nextAt() {
      return nextReconcileAt ?? nextDiscoverAt;
    },
    get nextDiscoverAt() {
      return nextDiscoverAt;
    },
    get nextReconcileAt() {
      return nextReconcileAt;
    },
    stop() {
      stopped = true;
      ac.abort();
    },
  };
}
