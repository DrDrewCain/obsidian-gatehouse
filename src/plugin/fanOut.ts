export type Listener<T> = (event: T) => void;
export type FanOut<T> = { readonly send: Listener<T>; readonly add: (listener: Listener<T>) => () => void };

type Entry<T> = { readonly listener: Listener<T> };

const deliver = <T>(listener: Listener<T>, event: T): void => {
  try {
    listener(event);
  } catch {
    return;
  }
};

export const fanOut = <T>(listeners: readonly Listener<T>[]): FanOut<T> => {
  const entries = new Set<Entry<T>>(listeners.map((listener) => ({ listener })));
  return {
    send: (event) => {
      for (const { listener } of entries) deliver(listener, event);
    },
    add: (listener) => {
      const entry = { listener };
      entries.add(entry);
      return () => {
        entries.delete(entry);
      };
    },
  };
};
