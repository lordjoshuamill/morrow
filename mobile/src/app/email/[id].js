// One email: Morrow's summary, the email, and the reply draft to edit and save to Gmail.
// Nothing here sends: you send the draft from Gmail when you're happy with it.
import { useEffect, useState, useCallback } from 'react';
import { ScrollView, View, Text, TextInput, Pressable, ActionSheetIOS, Alert, KeyboardAvoidingView, Platform, ActivityIndicator, StyleSheet, Linking } from 'react-native';
import { Stack, useLocalSearchParams, router } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useEngine, useMorrow } from '../../engine/context';
import { useTheme, type, when, STATUS_LABELS } from '../../ui/theme';
import { Avatar, Icon, Card, Button, StatusPill, Pill } from '../../ui/parts';

const STATUS_ORDER = ['needs_reply', 'todo', 'fyi', 'promotion'];
const QUICK = [['Shorter', 'Make it shorter.'], ['Warmer', 'Make it warmer and friendlier.'], ['Say no politely', 'Say no politely.']];

export default function Email() {
  const { id } = useLocalSearchParams();
  const engine = useEngine();
  const m = useMorrow();
  const t = useTheme();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState(null); // { id, text }
  const [text, setText] = useState('');
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [summary, setSummary] = useState('');
  const [translation, setTranslation] = useState('');
  const [showEarlier, setShowEarlier] = useState(false);
  const [editing, setEditing] = useState(false);

  // A model of your own on Modal takes a while to wake up; say so under the button you pressed.
  const words = note || (busy && m.waking ? 'Waking up your model on Modal. This usually takes about a minute.' : '');
  const item = m.items.find((i) => i.id === id) || data?.item || null;

  useEffect(() => {
    let live = true;
    engine.open(String(id)).then((d) => {
      if (!live) return;
      setData(d);
      setDraft(d.draft);
      setText(d.draft?.text || '');
      setSummary(d.item?.summarized || d.item?.fromPc || d.item?.status ? d.item?.summary || '' : '');
    }).catch((e) => live && setError(String(e.message || e)));
    return () => { live = false; };
  }, [engine, id]);

  const run = useCallback(async (what, fn, done) => {
    setBusy(what);
    setNote('');
    try {
      const out = await fn();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      done?.(out);
    } catch (e) {
      setNote(String(e.message || e));
    } finally {
      setBusy('');
    }
  }, []);

  const changed = draft ? text !== draft.text : !!text.trim();

  const moveTo = () => {
    const options = [...STATUS_ORDER.map((s) => STATUS_LABELS[s]), 'Cancel'];
    ActionSheetIOS.showActionSheetWithOptions({ options, cancelButtonIndex: options.length - 1, title: 'Move to' }, (i) => {
      if (i < STATUS_ORDER.length) run('status', () => engine.setStatus(String(id), STATUS_ORDER[i]));
    });
  };
  const leave = (what, fn, word) => run(what, fn, () => {
    router.back();
    setTimeout(() => Alert.alert(word, 'It’s out of your inbox.', [{ text: 'Undo', onPress: () => engine.undo(String(id)) }, { text: 'OK' }]), 350);
  });

  if (error) return <Center><Text style={[type.body, { color: t.text2, textAlign: 'center' }]}>{error}</Text></Center>;
  if (!data) return <Center><ActivityIndicator /></Center>;
  const e = data.email;
  const status = item?.unsorted ? 'unsorted' : item?.done ? 'done' : item?.status || 'fyi';

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={90}>
      <Stack.Screen options={{
        headerRight: () => (!item || item.done ? null :
          <View style={{ flexDirection: 'row', gap: 22 }}>
            <Pressable hitSlop={10} onPress={() => leave('archive', () => engine.archive(String(id)), 'Archived')} accessibilityLabel="Archive"><Icon name="archivebox" size={21} color={t.accent} /></Pressable>
            <Pressable hitSlop={10} onPress={() => leave('done', () => engine.markDone(String(id)), 'Marked done')} accessibilityLabel="Mark done"><Icon name="checkmark.circle" size={21} color={t.accent} /></Pressable>
          </View>
        ),
      }} />
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 60, gap: 14 }} keyboardDismissMode="interactive">
        <Text style={[type.title, { color: t.text }]} selectable>{e.subject}</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Avatar name={e.fromName} email={e.fromEmail} size={42} />
          <View style={{ flex: 1 }}>
            <Text style={[type.headline, { color: t.text }]} numberOfLines={1}>{e.fromName}</Text>
            <Text style={[type.foot, { color: t.text2 }]} numberOfLines={1}>{e.fromEmail} · {when(e.internalDate)}</Text>
          </View>
          {item ? <StatusPill status={status} onPress={moveTo} /> : null}
        </View>

        <Card style={{ gap: 8, backgroundColor: t.accentSoft }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Icon name="sun.horizon" size={14} color={t.accent} />
            <Text style={[type.foot, { color: t.accent, fontWeight: '600', flex: 1 }]}>Summary</Text>
            {busy === 'summary' ? <ActivityIndicator size="small" /> : (
              <Pressable hitSlop={8} onPress={() => run('summary', () => engine.summarize(String(id)), setSummary)}>
                <Text style={[type.foot, { color: t.accent }]}>{summary ? 'Redo' : 'Summarize'}</Text>
              </Pressable>
            )}
          </View>
          <Text style={[type.callout, { color: t.text }]} selectable>{summary || 'Tap Summarize for two or three sentences on this email.'}</Text>
        </Card>

        <Card style={{ gap: 10 }}>
          <Text style={[type.body, { color: t.text }]} selectable>{translation || e.body || '(This email has no text.)'}</Text>
          {e.earlier ? (
            <Pressable onPress={() => setShowEarlier((v) => !v)}>
              <Text style={[type.foot, { color: t.accent }]}>{showEarlier ? 'Hide earlier messages' : 'Show earlier messages'}</Text>
            </Pressable>
          ) : null}
          {showEarlier ? <Text style={[type.sub, { color: t.text2 }]} selectable>{e.earlier}</Text> : null}
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
            <Button small kind="tinted" icon="character.bubble" title={translation ? 'Show original' : 'Translate'} busy={busy === 'translate'}
              onPress={() => (translation ? setTranslation('') : run('translate', () => engine.translate(String(id)), setTranslation))} />
            <Button small kind="tinted" icon="envelope" title="Open in Gmail" onPress={() => Linking.openURL('googlegmail://').catch(() => Linking.openURL(`https://mail.google.com/mail/u/0/#all/${e.threadId}`))} />
          </View>
        </Card>

        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6 }}>
          <Text style={[type.headline, { color: t.text, flex: 1 }]}>Your reply</Text>
          <Pill label="Never sent by Morrow" icon="lock" />
        </View>
        <Card style={{ gap: 12 }}>
          {draft || text || editing ? (
            <TextInput
              value={text}
              onChangeText={setText}
              multiline
              scrollEnabled={false}
              style={[type.body, { color: t.text, minHeight: 120, textAlignVertical: 'top' }]}
              placeholder="Write your reply"
              placeholderTextColor={t.text3}
            />
          ) : (
            <Text style={[type.sub, { color: t.text2 }]}>No draft yet. Morrow can write one in your voice, or you can start typing.</Text>
          )}
          {draft || text || editing ? (
            <>
              <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
                {QUICK.map(([label, instruction]) => (
                  <Button key={label} small kind="tinted" title={label} busy={busy === label} disabled={!!busy}
                    onPress={() => run(label, () => engine.redraft(String(id), instruction, text), (d) => { setDraft(d); setText(d.text); })} />
                ))}
              </View>
              <Button title={changed ? 'Save to Gmail Drafts' : 'Saved in Gmail Drafts'} icon="tray.and.arrow.down" disabled={!changed || !!busy} busy={busy === 'save'}
                onPress={() => run('save', () => engine.saveDraft(String(id), text, draft?.id || ''), (out) => { setDraft(out.draft); setNote('Saved in Gmail Drafts. Send it from Gmail when you’re ready.'); })} />
            </>
          ) : (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Button style={{ flex: 1 }} title="Write a draft" icon="sun.horizon" busy={busy === 'draft'}
                onPress={() => run('draft', () => engine.draft(String(id)), (d) => { setDraft(d); setText(d.text); })} />
              <Button kind="tinted" title="Type it" onPress={() => setEditing(true)} />
            </View>
          )}
          {words ? <Text style={[type.foot, { color: !note ? t.text2 : /saved/i.test(note) ? t.green : t.red }]}>{words}</Text> : null}
        </Card>
        {item && !item.done ? (
          <View style={{ flexDirection: 'row', gap: 10, marginTop: 4 }}>
            <Button style={{ flex: 1 }} kind="tinted" icon="checkmark.circle" title="Done" busy={busy === 'done'} onPress={() => leave('done', () => engine.markDone(String(id)), 'Marked done')} />
            <Button style={{ flex: 1 }} kind="tinted" icon="archivebox" title="Archive" busy={busy === 'archive'} onPress={() => leave('archive', () => engine.archive(String(id)), 'Archived')} />
          </View>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function Center({ children }) {
  return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 }}>{children}</View>;
}
