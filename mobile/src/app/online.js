// Online Qwen: open-source Qwen run by DeepInfra or OpenRouter, with your own key. About a dollar
// a month for most inboxes, and it works when your computer is off. Your mail goes to that service.
import { useState } from 'react';
import { ScrollView, View, Text, TextInput, Pressable, Linking } from 'react-native';
import { router } from 'expo-router';
import { ONLINE_SERVICES } from '../../../src/lib/providers/online.js';
import { useEngine, useMorrow } from '../engine/context';
import { useTheme, type } from '../ui/theme';
import { Button, Card, Hair, Icon } from '../ui/parts';

export default function Online() {
  const engine = useEngine();
  const m = useMorrow();
  const t = useTheme();
  const [service, setService] = useState(m.settings.onlineService || 'deepinfra');
  const svc = ONLINE_SERVICES[service];
  const [model, setModel] = useState(m.settings.onlineModel || svc.defaultModel);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);

  const pick = (s) => { setService(s); setModel(ONLINE_SERVICES[s].defaultModel); };
  async function save() {
    setBusy(true);
    const out = await engine.useOnline({ service, key: key || m.settings.onlineKey, model });
    setBusy(false);
    setNote(out);
    if (out.ok) setTimeout(() => router.back(), 900);
  }

  return (
    <ScrollView style={{ backgroundColor: t.bg }} contentContainerStyle={{ padding: 20, gap: 16 }} keyboardShouldPersistTaps="handled">
      <Text style={[type.callout, { color: t.text2 }]}>Qwen is an open-source model. A hosting service runs it for you, paid per use with your own key: about $1 a month at 100 emails a day. Your mail goes to the service you pick to be read.</Text>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {Object.entries(ONLINE_SERVICES).map(([k, v]) => (
          <Pressable key={k} onPress={() => pick(k)} style={{ flex: 1, padding: 12, borderRadius: 12, backgroundColor: service === k ? t.accentSoft : t.card, borderWidth: 1.5, borderColor: service === k ? t.accent : 'transparent' }}>
            <Text style={[type.headline, { color: service === k ? t.accent : t.text, textAlign: 'center' }]}>{v.name}</Text>
          </Pressable>
        ))}
      </View>
      <Card padded={false}>
        {Object.entries(svc.models).map(([id, info], i) => (
          <View key={id}>
            {i ? <Hair /> : null}
            <Pressable onPress={() => setModel(id)} style={{ flexDirection: 'row', alignItems: 'center', padding: 14, gap: 10 }}>
              <View style={{ flex: 1 }}>
                <Text style={[type.body, { color: t.text }]}>{info.name}</Text>
                <Text style={[type.foot, { color: t.text2 }]}>{info.note}</Text>
              </View>
              {model === id ? <Icon name="checkmark" size={16} color={t.accent} weight="bold" /> : null}
            </Pressable>
          </View>
        ))}
      </Card>
      <Card style={{ gap: 8 }}>
        <Text style={[type.foot, { color: t.text2 }]}>Your {svc.name} key{m.settings.onlineKey ? ' (leave empty to keep the saved one)' : ''}</Text>
        <TextInput value={key} onChangeText={setKey} placeholder="Paste your key" placeholderTextColor={t.text3} secureTextEntry autoCapitalize="none" autoCorrect={false} style={[type.body, { color: t.text, paddingVertical: 6 }]} />
        <Pressable onPress={() => Linking.openURL(svc.keyPage)}><Text style={[type.foot, { color: t.accent }]}>Get a key from {svc.name}</Text></Pressable>
      </Card>
      {note ? <Text style={[type.sub, { color: note.ok ? t.green : t.red, textAlign: 'center' }]}>{note.text}</Text> : null}
      <Button title="Check and save" busy={busy} disabled={!key && !m.settings.onlineKey} onPress={save} />
      <Text style={[type.caption, { color: t.text3, textAlign: 'center' }]}>The key stays in this iPhone’s keychain.</Text>
    </ScrollView>
  );
}
