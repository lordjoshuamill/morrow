// Link Morrow for Windows: scan the code in its Settings, under iPhone, or paste it.
import { useState } from 'react';
import { View, Text, TextInput, StyleSheet, ScrollView } from 'react-native';
import { router } from 'expo-router';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Clipboard from 'expo-clipboard';
import { useEngine } from '../engine/context';
import { useTheme, type } from '../ui/theme';
import { Button, Card } from '../ui/parts';

export default function Pair() {
  const engine = useEngine();
  const t = useTheme();
  const [perm, ask] = useCameraPermissions();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [code, setCode] = useState('');

  async function link(text) {
    if (busy) return;
    setBusy(true);
    setNote('Looking for your computer…');
    const out = await engine.usePc(String(text || '').trim());
    setBusy(false);
    setNote(out.text);
    if (out.ok) setTimeout(() => router.back(), 900);
  }

  return (
    <ScrollView contentContainerStyle={{ padding: 20, gap: 16 }} style={{ backgroundColor: t.bg }}>
      <Text style={[type.callout, { color: t.text2 }]}>
        On your computer, open Morrow, then Settings, then iPhone, and turn on “Let Morrow for iPhone use this computer”. Scan the code it shows. Away from home, put Tailscale on both and sign in to the same account.
      </Text>
      <View style={[s.camera, { backgroundColor: t.card }]}>
        {perm?.granted ? (
          <CameraView style={StyleSheet.absoluteFill} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={busy ? undefined : ({ data }) => link(data)} />
        ) : (
          <View style={{ alignItems: 'center', gap: 12, padding: 24 }}>
            <Text style={[type.sub, { color: t.text2, textAlign: 'center' }]}>Morrow uses the camera only to read this code.</Text>
            <Button small title="Allow camera" icon="camera" onPress={ask} />
          </View>
        )}
      </View>
      {note ? <Text style={[type.sub, { color: t.text, textAlign: 'center' }]}>{note}</Text> : null}
      <Card style={{ gap: 10 }}>
        <Text style={[type.foot, { color: t.text2 }]}>Or paste the code you copied on your computer</Text>
        <TextInput value={code} onChangeText={setCode} placeholder="morrow://pair?…" placeholderTextColor={t.text3} autoCapitalize="none" autoCorrect={false} style={[type.sub, { color: t.text, paddingVertical: 6 }]} />
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Button small kind="tinted" title="Paste" icon="doc.on.clipboard" onPress={async () => setCode(await Clipboard.getStringAsync())} />
          <Button small title="Link" busy={busy} disabled={!code.trim()} onPress={() => link(code)} />
        </View>
      </Card>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  camera: { height: 300, borderRadius: 20, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
});
