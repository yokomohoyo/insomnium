/**
 * Runs the tasks of one key one after another, in the order they were asked
 * for, and those of different keys at once. A task that fails doesn't stop the
 * next. Nothing is kept once a key's tasks are done.
 */
export function createQueue() {
  const last = new Map<string, Promise<unknown>>();
  return <T>(key: string, task: () => Promise<T>): Promise<T> => {
    const before = last.get(key);
    const running = before ? before.then(task, task) : task();
    last.set(key, running);
    const done = () => {
      if (last.get(key) === running) {
        last.delete(key);
      }
    };
    running.then(done, done);
    return running;
  };
}
