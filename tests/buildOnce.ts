import { buildAll } from '../build.mjs';

export const setup = async (): Promise<void> => {
  await buildAll();
};
