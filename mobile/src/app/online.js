// Online AI: an open-source model run by Modal, DeepInfra or OpenRouter, with your own key. It works
// when your computer is off. Your mail goes to that service to be read.
import { useState } from 'react';
import { ScrollView, View, Text, TextInput, Pressable, Linking } from 'react-native';
import { router } from 'expo-router';
import { ONLINE_SERVICES } from '../../../src/lib/providers/online.js';
import { modalKey } from '../../../src/lib/providers/modal.js';
import { useEngine, useMorrow } from '../engine/context';
import { useTheme, type } from '../ui/theme';
import { Button, Card, Hair, Icon } from '../ui/parts';

export default function Online() {
  const engine = useEngine();
  const m = useMorrow();
  const t = useTheme();
  const [service, setService] = useState(m.settings.onlineService || 'deepinfra');
  const svc = ONLINE_SERVICES[service];
  const modal = service === 'modal';
  const [model, setModel] = useState(m.settings.onlineModel || svc.defaultModel);
  const [key, setKey] = useState('');
  const [secret, setSecret] = useState('');
  const [address, setAddress] = useState(m.settings.onlineAddress || '');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);
  // A key from one service doesn't work at another.
  const saved = service === m.settings.onlineService ? m.settings.onlineKey : '';

  const pick = (s) => { setService(s); setModel(ONLINE_SERVICES[s].defaultModel); setKey(''); setSecret(''); setNote(null); };
  async function save() {
    const typed = modal ? modalKey(`${key} ${secret}`) : key.trim();
    if (modal && !typed && (key || secret)) return setNote({ ok: false, text: 'Paste both parts of the token: the ID (wk-…) and the secret (ws-…).' });
    setBusy(true);
    setNote({ ok: true, text: `Checking with ${svc.name}…` });
    const out = await engine.useOnline({ service, key: typed || saved, model, address: modal ? address : '' }, () => setNote({ ok: true, text: 'Waking up your model on Modal. This usually takes about a minute, so keep this screen open.' }));
    setBusy(false);
    setNote(out);
    if (out.ok) setTimeout(() => router.back(), 900);
  }
  const box = (value, set, placeholder, secure = true) => (
    <TextInput value={value} onChangeText={set} placeholder={placeholder} placeholderTextColor={t.text3} secureTextEntry={secure} autoCapitalize="none" autoCorrect={false} style={[type.body, { color: t.text, paddingVertical: 6 }]} />
  );

  return (
    <ScrollView style={{ backgroundColor: t.bg }} contentContainerStyle={{ padding: 20, gap: 16 }} keyboardShouldPersistTaps="handled">
      <Text style={[type.callout, { color: t.text2 }]}>A hosting service runs an open-source model for you, paid with your own key. Your mail goes to the service you pick to be read.</Text>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {Object.entries(ONLINE_SERVICES).map(([k, v]) => (
          <Pressable key={k} onPress={() => pick(k)} style={{ flex: 1, padding: 12, borderRadius: 12, backgroundColor: service === k ? t.accentSoft : t.card, borderWidth: 1.5, borderColor: service === k ? t.accent : 'transparent' }}>
            <Text style={[type.sub, { color: service === k ? t.accent : t.text, textAlign: 'center', fontWeight: '600' }]} numberOfLines={1} adjustsFontSizeToFit>{v.name}</Text>
          </Pressable>
        ))}
      </View>
      {modal ? null : (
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
      )}
      <Card style={{ gap: 8 }}>
        <Text style={[type.foot, { color: t.text2 }]}>Your {svc.name} {modal ? 'proxy token' : 'key'}{saved ? ' (leave empty to keep the saved one)' : ''}</Text>
        {box(key, setKey, modal ? 'Token ID, starts with wk-' : 'Paste your key')}
        {modal ? <><Hair />{box(secret, setSecret, 'Token secret, starts with ws-')}</> : null}
        <Pressable onPress={() => Linking.openURL(svc.keyPage)}><Text style={[type.foot, { color: t.accent }]}>{modal ? 'Make a token on modal.com' : `Get a key from ${svc.name}`}</Text></Pressable>
      </Card>
      {modal ? (
        <Card style={{ gap: 8 }}>
          <Text style={[type.foot, { color: t.text2 }]}>Address of the model you host on Modal</Text>
          {box(address, setAddress, 'https://….modal.direct', false)}
          <Text style={[type.foot, { color: t.text2 }]}>Modal charges for the time it runs. Leave this empty to use the models you turned on under Model APIs instead, paid per use.</Text>
        </Card>
      ) : null}
      {note ? <Text style={[type.sub, { color: busy ? t.text2 : note.ok ? t.green : t.red, textAlign: 'center' }]}>{note.text}</Text> : null}
      <Button title="Check and save" busy={busy} disabled={!key && !saved} onPress={save} />
      <Text style={[type.caption, { color: t.text3, textAlign: 'center' }]}>The key stays in this iPhone’s keychain.</Text>
    </ScrollView>
  );
}
