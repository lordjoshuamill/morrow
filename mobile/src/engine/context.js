import { createContext, useContext, useSyncExternalStore } from 'react';

export const EngineContext = createContext(null);
export const useEngine = () => useContext(EngineContext);
// The engine's latest snapshot. Screens re-render when the list, settings or status change.
export function useMorrow() {
  const e = useEngine();
  return useSyncExternalStore(e.subscribe, e.getSnapshot, e.getSnapshot);
}
