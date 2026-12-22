import { useEffect, useMemo } from 'react';
import { Stack, router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import Constants from 'expo-constants';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { Engine } from '../engine/engine';
import { makeDemo } from '../engine/demo';
import { EngineContext } from '../engine/context';
import { useTheme } from '../ui/theme';

export default function Root() {
  const engine = useMemo(() => new Engine({ demo: Constants.expoConfig?.extra?.demo ? makeDemo() : null }), []);
  const t = useTheme();
  useEffect(() => { engine.load(); }, [engine]);
  // Screenshot builds only: each launch opens the next screen, since the Simulator can't tap.
  useEffect(() => {
    if (!Constants.expoConfig?.extra?.tour) return undefined;
    const screens = [null, () => router.push('/email/d1'), () => router.navigate('/ask'), () => router.navigate('/settings'), () => router.navigate('/drafts')];
    let timer;
    AsyncStorage.getItem('morrow.tour').then((v) => {
      const n = Number(v || 0);
      AsyncStorage.setItem('morrow.tour', String(n + 1));
      const go = screens[n % screens.length];
      if (go) timer = setTimeout(() => { try { go(); } catch { /* not ready */ } }, 2500);
    });
    return () => clearTimeout(timer);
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
