import { useEffect, useMemo } from 'react';
import { Stack, router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import Constants from 'expo-constants';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { Engine } from '../engine/engine';
import { makeDemo } from '../engine/demo';
import { EngineContext } from '../engine/context';
import { useTheme } from '../ui/theme';

export default function Root() {
  const engine = useMemo(() => new Engine({ demo: Constants.expoConfig?.extra?.demo ? makeDemo() : null }), []);
  const t = useTheme();
  useEffect(() => { engine.load(); }, [engine]);
  // Screenshot builds only: walk through the screens on a timer, since the Simulator can't tap.
  useEffect(() => {
    if (!Constants.expoConfig?.extra?.tour) return undefined;
    const steps = [[12000, () => router.push('/email/d1')], [22000, () => router.back()], [23000, () => router.navigate('/ask')], [33000, () => router.navigate('/settings')], [43000, () => router.navigate('/drafts')]];
    const timers = steps.map(([ms, go]) => setTimeout(() => { try { go(); } catch { /* a screen not ready yet */ } }, ms));
    return () => timers.forEach(clearTimeout);
  }, []);
  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: t.bg }}>
      <EngineContext.Provider value={engine}>
        <StatusBar style="auto" />
        <Stack screenOptions={{ contentStyle: { backgroundColor: t.bg }, headerTintColor: t.accent }}>
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen name="email/[id]" options={{ title: '', headerBackTitle: 'Inbox', headerShadowVisible: false, headerStyle: { backgroundColor: t.bg } }} />
          <Stack.Screen name="welcome" options={{ headerShown: false, gestureEnabled: false, animation: 'fade' }} />
          <Stack.Screen name="pair" options={{ presentation: 'modal', title: 'Link your computer' }} />
          <Stack.Screen name="online" options={{ presentation: 'modal', title: 'Online Qwen' }} />
        </Stack>
      </EngineContext.Provider>
    </GestureHandlerRootView>
  );
}
