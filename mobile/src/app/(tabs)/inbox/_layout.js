import { Stack } from 'expo-router';
import { useTheme } from '../../../ui/theme';

// Each tab draws its own large title (ScreenHeader), so the native header stays out of the way.
export default function Layout() {
  const t = useTheme();
  return <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.bg } }} />;
}
