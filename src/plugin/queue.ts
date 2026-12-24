export type Queue = <T>(task: () => Promise<T>) => Promise<T>;

const ignore = (): void => undefined;

export const createQueue = (): Queue => {
  let tail: Promise<void> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const result = tail.then(task);
    tail = result.then(ignore, ignore);
    return result;
  };
};
