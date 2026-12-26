// The inbox, sorted by what needs you: Needs Reply first, then To Do, FYI and Promotion.
import { useMemo, useState, useCallback } from 'react';
import { SectionList, View, Text, Pressable, RefreshControl, StyleSheet } from 'react-native';
import { Redirect, router } from 'expo-router';
import { useEngine, useMorrow } from '../../../engine/context';
import { matchesQuery } from '../../../../../src/lib/view.js';
import { useTheme, type, when, ago } from '../../../ui/theme';
import { Avatar, Icon, Pill, Card, Button, ScreenHeader, SearchField, RoundButton } from '../../../ui/parts';

export default function Inbox() {
  const engine = useEngine();
  const m = useMorrow();
  const t = useTheme();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState({ promotion: false });

  const sections = useMemo(() => m.groups.map((g) => {
    const items = query ? g.items.filter((i) => matchesQuery(i, query)) : g.items;
    const folded = !query && open[g.key] === false;
    return { ...g, count: items.length, data: folded ? [] : items, folded };
  }).filter((g) => g.count), [m.groups, query, open]);

  const onRefresh = useCallback(() => engine.refresh(), [engine]);

  if (m.ready && !m.signedIn) return <Redirect href="/welcome" />;

  const needYou = (m.groups.find((g) => g.key === 'needs_reply')?.items.length || 0);
  const todo = (m.groups.find((g) => g.key === 'todo')?.items.length || 0);
  const drafts = m.items.filter((i) => i.draftId).length;

  return (
    <SectionList
        sections={sections}
        keyExtractor={(i) => i.id}
        stickySectionHeadersEnabled={false}
        refreshControl={<RefreshControl refreshing={m.busy === 'refresh'} onRefresh={onRefresh} />}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={(
          <>
            <ScreenHeader title="Inbox" right={<RoundButton icon="sun.horizon" label="Ask Morrow" onPress={() => router.navigate('/ask')} />}>
              <SearchField value={query} onChangeText={setQuery} placeholder="Search sorted mail" />
            </ScreenHeader>
            {query ? null : <Brief needYou={needYou} todo={todo} drafts={drafts} ai={m.aiName} aiReady={m.aiReady} lastSync={m.lastSync} progress={m.progress} waking={m.waking} error={m.error} />}
          </>
        )}
        renderSectionHeader={({ section }) => (
          <Pressable onPress={() => setOpen((o) => ({ ...o, [section.key]: o[section.key] === false }))} style={s.section}>
            <View style={[s.dot, { backgroundColor: section.color }]} />
            <Text style={[type.headline, { color: t.text, flex: 1 }]}>{section.name}</Text>
            <Text style={[type.sub, { color: t.text2, fontVariant: ['tabular-nums'] }]}>{section.count}</Text>
            <Icon name={section.folded ? 'chevron.right' : 'chevron.down'} size={12} color={t.text3} weight="semibold" />
          </Pressable>
        )}
        renderItem={({ item, index, section }) => (
          <Row item={item} first={index === 0} last={index === section.data.length - 1} />
        )}
        ListEmptyComponent={<Empty busy={m.busy === 'refresh'} query={query} aiReady={m.aiReady} />}
        contentContainerStyle={{ paddingBottom: 120 }}
      />
  );
}

function Brief({ needYou, todo, drafts, ai, aiReady, lastSync, progress, waking, error }) {
  const t = useTheme();
  const line = needYou ? `${needYou} ${needYou === 1 ? 'person is' : 'people are'} waiting on you` : todo ? `Nobody is waiting. ${todo} to do.` : 'Nothing needs you right now';
  return (
    <View style={{ paddingHorizontal: 16, paddingTop: 10 }}>
      <Card style={{ gap: 10 }}>
        <Text style={[type.title, { color: t.text }]}>{line}</Text>
        <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
          {drafts ? <Pill label={`${drafts} ${drafts === 1 ? 'draft' : 'drafts'} ready`} icon="square.and.pencil" color={t.accent} soft={t.accentSoft} /> : null}
          {todo ? <Pill label={`${todo} to do`} icon="checklist" /> : null}
        </View>
        {waking ? <Text style={[type.foot, { color: t.text2 }]}>Waking up your model on Modal. This usually takes about a minute…</Text> : null}
        {progress ? (
          <View style={{ gap: 6 }}>
            <View style={[s.track, { backgroundColor: t.fill }]}><View style={[s.bar, { backgroundColor: t.accent, width: `${Math.round(100 * progress.done / Math.max(1, progress.total))}%` }]} /></View>
            <Text style={[type.foot, { color: t.text2 }]}>Sorting {progress.done} of {progress.total}…</Text>
          </View>
        ) : (
          <Text style={[type.foot, { color: t.text2 }]}>
            {aiReady ? `Sorted with ${ai}` : 'Showing what Morrow sorted on your computer'} · updated {ago(lastSync)}
          </Text>
        )}
        {error ? <Text style={[type.foot, { color: t.red }]}>{error}</Text> : null}
        {!aiReady ? <Button small kind="tinted" title="Choose an AI to sort on this phone" icon="sun.horizon" onPress={() => router.navigate('/settings')} style={{ alignSelf: 'flex-start' }} /> : null}
      </Card>
    </View>
  );
}

function Row({ item, first, last }) {
  const t = useTheme();
  const unread = !item.seen;
  return (
    <View style={{ paddingHorizontal: 16 }}>
      <Pressable
        onPress={() => router.push(`/email/${item.id}`)}
        style={({ pressed }) => [s.row, { backgroundColor: pressed ? t.card2 : t.card }, first && s.top, last && s.bottom]}
      >
        <Avatar name={item.from} email={item.fromEmail} size={38} />
        <View style={{ flex: 1, gap: 2 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            {item.priority === 'urgent' ? <View style={[s.urgent, { backgroundColor: t.red }]} /> : null}
            <Text style={[type.callout, { color: t.text, fontWeight: unread ? '600' : '500', flex: 1 }]} numberOfLines={1}>{item.from || item.fromEmail}</Text>
            <Text style={[type.foot, { color: t.text3 }]}>{when(item.date)}</Text>
          </View>
          <Text style={[type.sub, { color: t.text, fontWeight: unread ? '500' : '400' }]} numberOfLines={1}>{item.subject}</Text>
          <Text style={[type.sub, { color: t.text2 }]} numberOfLines={2}>{item.summary}</Text>
          {item.draftId ? <View style={{ marginTop: 4 }}><Pill label="Draft ready" icon="square.and.pencil" color={t.accent} soft={t.accentSoft} /></View> : null}
        </View>
        {!last ? <View style={[s.hair, { backgroundColor: t.hair }]} /> : null}
      </Pressable>
    </View>
  );
}

function Empty({ busy, query, aiReady }) {
  const t = useTheme();
  return (
    <View style={{ alignItems: 'center', padding: 48, gap: 8 }}>
      <Icon name={query ? 'magnifyingglass' : 'sun.horizon'} size={34} color={t.text3} />
      <Text style={[type.headline, { color: t.text }]}>{query ? 'No matches' : busy ? 'Looking at your mail…' : 'All clear'}</Text>
      <Text style={[type.sub, { color: t.text2, textAlign: 'center' }]}>
        {query ? 'Try another name or word.' : aiReady ? 'Pull down to check for new mail.' : 'Pick an AI in Settings and Morrow sorts new mail here too.'}
      </Text>
    </View>
  );
}

const s = StyleSheet.create({
  section: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 22, paddingTop: 24, paddingBottom: 8 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  row: { flexDirection: 'row', gap: 12, paddingVertical: 12, paddingHorizontal: 14 },
  top: { borderTopLeftRadius: 16, borderTopRightRadius: 16 },
  bottom: { borderBottomLeftRadius: 16, borderBottomRightRadius: 16 },
  hair: { position: 'absolute', left: 64, right: 0, bottom: 0, height: StyleSheet.hairlineWidth },
  urgent: { width: 7, height: 7, borderRadius: 4 },
  track: { height: 4, borderRadius: 2, overflow: 'hidden' },
  bar: { height: 4, borderRadius: 2 },
});
