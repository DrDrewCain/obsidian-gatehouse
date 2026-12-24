const deliver = <T>(listener: (event: T) => void, event: T): void => {
  try {
    listener(event);
  } catch {
    return;
  }
};

export const fanOut =
  <T>(listeners: readonly ((event: T) => void)[]) =>
  (event: T): void => {
    for (const listener of listeners) deliver(listener, event);
  };
