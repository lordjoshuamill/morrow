// First run: what Morrow does, then one button to sign in with Google.
import { View, Text, Image, StyleSheet } from 'react-native';
import { Redirect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useEngine, useMorrow } from '../engine/context';
import { iosClientId } from '../engine/auth';
import { useTheme, type } from '../ui/theme';
import { Button, Icon } from '../ui/parts';

const POINTS = [
  ['tray.full', 'Sorted by what needs you', 'Needs Reply first, then To Do, FYI and promotions.'],
  ['square.and.pencil', 'Replies in your voice', 'Drafts wait in Gmail for you. Morrow never sends.'],
  ['desktopcomputer', 'Free with your computer', 'Link Morrow for Windows, or use online Qwen for about $1 a month.'],
];

export default function Welcome() {
  const engine = useEngine();
  const m = useMorrow();
  const t = useTheme();
  const inset = useSafeAreaInsets();
  if (m.signedIn) return <Redirect href="/inbox" />;
  const ready = !!iosClientId() || !!engine.demo;
  return (
    <View style={[s.wrap, { backgroundColor: t.bg, paddingTop: inset.top + 48, paddingBottom: inset.bottom + 20 }]}>
      <View style={{ alignItems: 'center', gap: 14 }}>
        <Image source={require('../../assets/icon.png')} style={s.icon} />
        <Text style={[type.largeTitle, { color: t.text, textAlign: 'center' }]}>Your Gmail,{'\n'}sorted by morning.</Text>
      </View>
      <View style={{ gap: 22, paddingHorizontal: 8 }}>
        {POINTS.map(([icon, title, text]) => (
          <View key={title} style={{ flexDirection: 'row', gap: 16, alignItems: 'center' }}>
            <Icon name={icon} size={26} color={t.accent} />
            <View style={{ flex: 1 }}>
              <Text style={[type.headline, { color: t.text }]}>{title}</Text>
              <Text style={[type.sub, { color: t.text2 }]}>{text}</Text>
            </View>
          </View>
        ))}
      </View>
      <View style={{ gap: 10 }}>
        {m.error ? <Text style={[type.foot, { color: t.red, textAlign: 'center' }]}>{m.error}</Text> : null}
        {!ready ? <Text style={[type.foot, { color: t.text2, textAlign: 'center' }]}>This build has no Google sign-in client yet. See mobile/README.md.</Text> : null}
        <Button title="Continue with Google" icon="envelope.fill" busy={m.busy === 'signin'} disabled={!ready} onPress={() => engine.signIn()} />
        <Text style={[type.caption, { color: t.text3, textAlign: 'center' }]}>Morrow asks Google to read, label and draft. It can’t send.</Text>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { flex: 1, paddingHorizontal: 28, justifyContent: 'space-between' },
  icon: { width: 88, height: 88, borderRadius: 20 },
});
