// Ask Morrow: questions about your mail, or jobs with several steps. Morrow searches Gmail, reads
// emails and conversations, checks your calendar and saves reply drafts. It never sends.
import { useEffect, useRef, useState } from 'react';
import { View, Text, TextInput, Pressable, ScrollView, KeyboardAvoidingView, Platform, ActivityIndicator, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useEngine, useMorrow } from '../../../engine/context';
import { useTheme, type } from '../../../ui/theme';
import { Icon, Avatar, Card, Pill, ScreenHeader } from '../../../ui/parts';

const SUGGESTIONS = ['What needs me today?', 'Anything I promised this week?', 'Draft replies to people waiting on me', 'What’s on my calendar tomorrow?'];

export default function Ask() {
  const engine = useEngine();
  const m = useMorrow();
  const t = useTheme();
  const [turns, setTurns] = useState(() => engine.demo?.askHistory || []);
  const [q, setQ] = useState('');
  const [steps, setSteps] = useState([]);
  const [busy, setBusy] = useState(false);
  const scroll = useRef(null);

  useEffect(() => { setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), 80); }, [turns.length, steps.length]);

  async function send(text) {
    const question = String(text ?? q).trim();
    if (!question || busy) return;
    if (!m.aiReady) { router.navigate('/settings'); return; }
    Haptics.selectionAsync().catch(() => {});
    setQ('');
    setBusy(true);
    setSteps([]);
    setTurns((all) => [...all, { q: question, pending: true }]);
    try {
      const out = await engine.ask(question, turns.filter((x) => x.a).map((x) => ({ q: x.q, a: x.a })), (s) => setSteps((list) => [...list, s.label]));
      setTurns((all) => [...all.slice(0, -1), { q: question, a: out.answer, itemIds: out.itemIds, refs: out.refs, drafts: out.drafts, steps: out.steps }]);
    } catch (e) {
      setTurns((all) => [...all.slice(0, -1), { q: question, a: String(e.message || e), error: true }]);
    } finally {
      setBusy(false);
      setSteps([]);
    }
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={0}>
      <ScrollView ref={scroll} contentContainerStyle={{ paddingBottom: 24 }} keyboardDismissMode="interactive">
        <ScreenHeader title="Ask" />
        <View style={{ padding: 16, paddingTop: 6, gap: 16 }}>
        {!turns.length ? (
          <View style={{ gap: 14, paddingTop: 8 }}>
            <Text style={[type.callout, { color: t.text2 }]}>Ask about your mail, or hand Morrow a job: “find the invoice from Lena and draft a reply saying I pay Friday”. Drafts wait in Gmail for you. Nothing is sent.</Text>
            <View style={{ gap: 8 }}>
              {SUGGESTIONS.map((s) => (
                <Pressable key={s} onPress={() => send(s)} style={({ pressed }) => [st.suggestion, { backgroundColor: pressed ? t.fill : t.card }]}>
                  <Icon name="sun.horizon" size={14} color={t.accent} />
                  <Text style={[type.callout, { color: t.text }]}>{s}</Text>
                </Pressable>
              ))}
            </View>
          </View>
        ) : null}
        {turns.map((turn, i) => (
          <View key={i} style={{ gap: 10 }}>
            <View style={[st.mine, { backgroundColor: t.accent }]}>
              <Text style={[type.callout, { color: '#fff' }]}>{turn.q}</Text>
            </View>
            {turn.pending ? (
              <View style={{ gap: 6, paddingLeft: 4 }}>
                {steps.map((s, k) => <Step key={k} text={s} done={k < steps.length - 1} />)}
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <ActivityIndicator size="small" />
                  <Text style={[type.foot, { color: t.text2 }]}>{m.waking ? 'Waking up your model on Modal. This usually takes about a minute…' : steps.length ? 'Working…' : 'Thinking…'}</Text>
                </View>
              </View>
            ) : (
              <Answer turn={turn} items={m.items} />
            )}
          </View>
        ))}
        </View>
      </ScrollView>
      <View style={[st.bar, { backgroundColor: t.bg, borderTopColor: t.hair }]}>
        <View style={[st.field, { backgroundColor: t.card }]}>
          <TextInput
            value={q}
            onChangeText={setQ}
            placeholder={m.aiReady ? 'Ask Morrow' : 'Pick an AI in Settings to ask'}
            placeholderTextColor={t.text3}
            style={[type.body, { color: t.text, flex: 1, maxHeight: 120, paddingVertical: 8 }]}
            multiline
            onSubmitEditing={() => send()}
            returnKeyType="send"
            submitBehavior="submit"
          />
          <Pressable onPress={() => send()} disabled={!q.trim() || busy} style={[st.send, { backgroundColor: q.trim() && !busy ? t.accent : t.fill2 }]} accessibilityLabel="Ask">
            <Icon name="arrow.up" size={15} color="#fff" weight="bold" />
          </Pressable>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

function Step({ text, done = true }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
      <Icon name={done ? 'checkmark.circle.fill' : 'circle.dotted'} size={13} color={done ? t.green : t.text3} />
      <Text style={[type.foot, { color: t.text2 }]} numberOfLines={1}>{text}</Text>
    </View>
  );
}

function Answer({ turn, items }) {
  const t = useTheme();
  const byId = new Map(items.map((x) => [x.id, x]));
  const cards = [...(turn.itemIds || []).map((id) => byId.get(id)).filter(Boolean), ...(turn.refs || [])].slice(0, 4);
  return (
    <View style={{ gap: 10 }}>
      {turn.steps?.length ? <View style={{ gap: 5, paddingLeft: 4 }}>{turn.steps.map((s, k) => <Step key={k} text={s} />)}</View> : null}
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <View style={[st.mark, { backgroundColor: t.dawn }]}><Icon name="sun.horizon.fill" size={14} color="#fff" /></View>
        <Text style={[type.callout, { color: turn.error ? t.red : t.text, flex: 1 }]} selectable>{turn.a}</Text>
      </View>
      {(turn.drafts || []).map((d, k) => (
        <View key={k} style={{ paddingLeft: 38 }}>
          <Pill label={`Draft saved for ${String(d.to).replace(/\s*<.*/, '')}`} icon="tray.and.arrow.down" color={t.green} soft={t.greenSoft} />
        </View>
      ))}
      {cards.length ? (
        <View style={{ paddingLeft: 38 }}>
          <Card padded={false}>
            {cards.map((c, k) => (
              <Pressable key={c.id} onPress={() => router.push(`/email/${c.id}`)} style={({ pressed }) => [st.ref, { backgroundColor: pressed ? t.fill : 'transparent', borderTopWidth: k ? StyleSheet.hairlineWidth : 0, borderTopColor: t.hair }]}>
                <Avatar name={c.from} email={c.fromEmail} size={28} />
                <View style={{ flex: 1 }}>
                  <Text style={[type.foot, { color: t.text, fontWeight: '600' }]} numberOfLines={1}>{c.from}</Text>
                  <Text style={[type.foot, { color: t.text2 }]} numberOfLines={1}>{c.subject}</Text>
                </View>
                <Icon name="chevron.right" size={11} color={t.text3} weight="semibold" />
              </Pressable>
            ))}
          </Card>
        </View>
      ) : null}
    </View>
  );
}

const st = StyleSheet.create({
  suggestion: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 13, borderRadius: 14 },
  mine: { alignSelf: 'flex-end', maxWidth: '82%', paddingHorizontal: 14, paddingVertical: 9, borderRadius: 20, borderBottomRightRadius: 6 },
  mark: { width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  ref: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 10 },
  bar: { paddingHorizontal: 12, paddingTop: 8, paddingBottom: 96, borderTopWidth: StyleSheet.hairlineWidth },
  field: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, borderRadius: 22, paddingLeft: 14, paddingRight: 5, paddingVertical: 4 },
  send: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', marginBottom: 2 },
});
