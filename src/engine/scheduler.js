/**
 * All in-process timers live here. When Power is OFF, stop() clears every timer, so the
 * process sits idle with only the HTTP server running.
 */
export function createScheduler({ logger }) {
  const tasks = new Map();
  let startedAt = null;

  function runTask(task) {
    try {
      task.lastResult = task.run();
      task.lastRun = Date.now();
      task.lastError = null;
    } catch (err) {
      task.lastError = err.message;
      task.lastRun = Date.now();
      logger.error('scheduled task failed', { task: task.name, error: err.message });
    }
  }

  return {
    register(name, everyMs, run, { immediate = false } = {}) {
      if (tasks.has(name)) throw new Error(`scheduler: task "${name}" already registered`);
      tasks.set(name, { name, everyMs, run, timer: null, lastRun: null, lastError: null, lastResult: null });
      if (startedAt && immediate) runTask(tasks.get(name));
      if (startedAt) {
        const task = tasks.get(name);
        task.timer = setInterval(() => runTask(task), everyMs);
        task.timer.unref?.();
      }
      return this;
    },

    start() {
      if (startedAt) return { running: true, startedAt };
      startedAt = Date.now();
      for (const task of tasks.values()) {
        runTask(task);
        task.timer = setInterval(() => runTask(task), task.everyMs);
        task.timer.unref?.();
      }
      logger.info('scheduler started', { tasks: [...tasks.keys()] });
      return { running: true, startedAt };
    },

    stop() {
      if (!startedAt) return { running: false };
      for (const task of tasks.values()) {
        if (task.timer) clearInterval(task.timer);
        task.timer = null;
      }
      startedAt = null;
      logger.info('scheduler stopped');
      return { running: false };
    },

    runNow(name) {
      const task = tasks.get(name);
      if (!task) throw new Error(`scheduler: unknown task "${name}"`);
      runTask(task);
      return { name, lastRun: task.lastRun, lastError: task.lastError, lastResult: task.lastResult };
    },

    isRunning() {
      return Boolean(startedAt);
    },

    snapshot() {
      return {
        running: Boolean(startedAt),
        startedAt,
        tasks: [...tasks.values()].map((t) => ({
          name: t.name,
          everyMs: t.everyMs,
          lastRun: t.lastRun,
          lastError: t.lastError,
        })),
      };
    },
  };
}
