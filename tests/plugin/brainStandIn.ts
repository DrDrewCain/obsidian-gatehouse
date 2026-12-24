import type { Rename } from '../../src/brain/change';
import type { BrainGraph } from '../../src/brain/graph';
import type { BrainView, BrainViewOptions } from '../../src/brain/view';
import type { LiveEvent } from '../../src/core/events';

export type RecordedBrain = {
  readonly options: BrainViewOptions;
  readonly pushed: LiveEvent[];
  readonly clients: (readonly string[])[];
  readonly graphs: { readonly graph: BrainGraph; readonly renamed: readonly Rename[] }[];
  disposed: number;
};

export type BrainStandIn = {
  readonly create: (options: BrainViewOptions) => BrainView;
  readonly brains: RecordedBrain[];
  readonly failWith: (create: Error | null, setGraph?: Error | null) => void;
};

export const createBrainStandIn = (): BrainStandIn => {
  const brains: RecordedBrain[] = [];
  const failures: { create: Error | null; setGraph: Error | null } = { create: null, setGraph: null };
  return {
    brains,
    failWith: (create, setGraph = null) => {
      failures.create = create;
      failures.setGraph = setGraph;
    },
    create: (options) => {
      if (failures.create !== null) throw failures.create;
      const brain: RecordedBrain = { options, pushed: [], clients: [], graphs: [], disposed: 0 };
      brains.push(brain);
      return {
        push: (event) => {
          brain.pushed.push(event);
        },
        setClients: (names) => {
          brain.clients.push(names);
        },
        setGraph: (graph, renamed = []) => {
          if (failures.setGraph !== null) throw failures.setGraph;
          brain.graphs.push({ graph, renamed });
        },
        readout: () => '',
        dispose: () => {
          brain.disposed += 1;
        },
      };
    },
  };
};

export const sharedBrains = createBrainStandIn();
