import { createContext, useContext } from 'react';
import type { ClientToServerEvents } from '../shared/contracts';

export interface CommandContextValue {
  run: (event: keyof ClientToServerEvents, payload?: unknown) => Promise<boolean>;
  busy: boolean;
}

export const CommandContext = createContext<CommandContextValue>({
  run: async () => false,
  busy: false,
});

export function useCommands(): CommandContextValue {
  return useContext(CommandContext);
}
