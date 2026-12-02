// Fixed-window counters are local to the application instance.
function createRequestBudget(limit, windowMs, maxKeys = 4096) {
  let window = -1;
  let counters = new Map();

  return (key) => {
    const now = Date.now();
    const currentWindow = Math.floor(now / windowMs);
    if (currentWindow !== window) {
      window = currentWindow;
      counters = new Map();
    }

    const currentCounters = counters;
    const count = currentCounters.get(key) || 0;
    if (count >= limit || (count === 0 && currentCounters.size >= maxKeys)) return null;

    currentCounters.set(key, count + 1);
    return () => {
      const remaining = currentCounters.get(key) - 1;
      if (remaining === 0) currentCounters.delete(key);
      else currentCounters.set(key, remaining);
    };
  };
}

module.exports = { createRequestBudget };
