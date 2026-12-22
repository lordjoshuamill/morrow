// Every draft in Gmail, newest first. Morrow's own carry a small mark. Send them from Gmail.
import { useCallback, useEffect, useState } from 'react';
import { FlatList, View, Text, Pressable, RefreshControl, StyleSheet, Alert } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { useEngine, useMorrow } from '../../../engine/context';
import { useTheme, type, when } from '../../../ui/theme';
import { Icon, Pill, ScreenHeader } from '../../../ui/parts';

export default function Drafts() {
  const engine = useEngine();
  const m = useMorrow();
  const t = useTheme();
  const [list, setList] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!m.signedIn) return;
    setBusy(true);
    setError('');
    try { setList(await engine.drafts()); } catch (e) { setError(String(e.message || e)); } finally { setBusy(false); }
  }, [engine, m.signedIn]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const open = (d) => {
    if (d.emailId) router.push(`/email/${d.emailId}`);
    else Alert.alert(d.subject || 'Draft', d.text.slice(0, 900));
  };

  return (
    <FlatList
      data={list || []}
      keyExtractor={(d) => d.id}
      refreshControl={<RefreshControl refreshing={busy} onRefresh={load} />}
      contentContainerStyle={{ paddingBottom: 120 }}
      ListHeaderComponent={<ScreenHeader title="Drafts"><Text style={[type.foot, { color: t.text2 }]}>Drafts wait in Gmail until you send them there. Morrow never sends.</Text></ScreenHeader>}
      ItemSeparatorComponent={() => <View style={{ height: 10 }} />}
      ListEmptyComponent={list ? (
        <View style={{ alignItems: 'center', padding: 40, gap: 8 }}>
          <Icon name="square.and.pencil" size={30} color={t.text3} />
          <Text style={[type.headline, { color: t.text }]}>{error ? 'Couldn’t load drafts' : 'No drafts'}</Text>
          <Text style={[type.sub, { color: t.text2, textAlign: 'center' }]}>{error || 'Replies Morrow writes show up here.'}</Text>
        </View>
      ) : null}
      renderItem={({ item: d }) => (
        <Pressable onPress={() => open(d)} style={({ pressed }) => [s.card, { backgroundColor: pressed ? t.card2 : t.card }]}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Text style={[type.callout, { color: t.text, fontWeight: '600', flex: 1 }]} numberOfLines={1}>To {String(d.to || '').replace(/\s*<.*/, '') || 'nobody yet'}</Text>
            <Text style={[type.foot, { color: t.text3 }]}>{when(d.date)}</Text>
          </View>
          <Text style={[type.sub, { color: t.text }]} numberOfLines={1}>{d.subject}</Text>
          <Text style={[type.sub, { color: t.text2 }]} numberOfLines={3}>{d.text}</Text>
          {d.byMorrow ? <Pill label="Written by Morrow" icon="sun.horizon" color={t.accent} soft={t.accentSoft} /> : null}
        </Pressable>
      )}
    />
  );
}

const s = StyleSheet.create({
  card: { borderRadius: 16, padding: 14, gap: 4, marginHorizontal: 16 },
});
