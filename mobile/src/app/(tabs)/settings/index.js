// Settings: your Google account, which AI the phone uses, and how it sorts.
import { ScrollView, View, Text, Switch, Alert, Image } from 'react-native';
import { router } from 'expo-router';
import Constants from 'expo-constants';
import { onlineReady } from '../../../../../src/lib/settings.js';
import { useEngine, useMorrow } from '../../../engine/context';
import { useTheme, type, ago } from '../../../ui/theme';
import { Card, Hair, ListRow, SectionTitle, Avatar, Icon, ScreenHeader } from '../../../ui/parts';

export default function Settings() {
  const engine = useEngine();
  const m = useMorrow();
  const t = useTheme();
  const { settings: s, phone } = m;

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: 120 }}>
      <ScreenHeader title="Settings" />
      <View style={{ paddingHorizontal: 16, paddingTop: 8 }}>
        <Card style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
          {s.profile?.photo ? <Image source={{ uri: s.profile.photo }} style={{ width: 52, height: 52, borderRadius: 26 }} /> : <Avatar name={s.profile?.name || phone.account} email={phone.account} size={52} />}
          <View style={{ flex: 1 }}>
            <Text style={[type.headline, { color: t.text }]}>{s.profile?.name || 'Gmail'}</Text>
            <Text style={[type.sub, { color: t.text2 }]}>{phone.account || 'Not signed in'}</Text>
          </View>
        </Card>
      </View>

      <SectionTitle>AI</SectionTitle>
      <View style={{ paddingHorizontal: 16 }}>
        <Card padded={false}>
          <ListRow icon="desktopcomputer" iconBg="#5e5ce6" title="Morrow on my computer"
            detail={phone.pairing ? `${phone.pcName || 'Linked'} · free, while it is on${phone.pcSeen ? ` · seen ${ago(phone.pcSeen)}` : ''}` : 'Free. Uses the AI in Morrow for Windows, over Tailscale or Wi-Fi.'}
            right={phone.ai === 'pc' ? <Icon name="checkmark" size={16} color={t.accent} weight="bold" /> : undefined}
            onPress={() => (phone.pairing ? engine.setAi('pc') : router.push('/pair'))} />
          <Hair inset={57} />
          <ListRow icon="cloud" iconBg="#0a84ff" title="Online AI"
            detail={onlineReady(s) ? `${phone.ai === 'online' ? m.aiName : 'Ready'} · works anywhere` : 'Modal, DeepInfra or OpenRouter, with your own key. Works when your computer is off.'}
            right={phone.ai === 'online' ? <Icon name="checkmark" size={16} color={t.accent} weight="bold" /> : undefined}
            onPress={() => (onlineReady(s) ? engine.setAi('online') : router.push('/online'))} />
        </Card>
        <Text style={[type.foot, { color: t.text2, padding: 8, paddingTop: 8 }]}>
          With your computer linked, it does the sorting and the phone shows its list, summaries and drafts. Meta models are never used.
        </Text>
        <Card padded={false}>
          {phone.pairing ? <ListRow title="Link again or another computer" icon="qrcode.viewfinder" iconBg="#8e8e93" onPress={() => router.push('/pair')} /> : null}
          {phone.pairing ? <Hair inset={57} /> : null}
          <ListRow title={onlineReady(s) ? 'Change the online AI' : 'Set up an online AI'} icon="key" iconBg="#8e8e93" onPress={() => router.push('/online')} />
          {phone.pairing ? <><Hair inset={57} /><ListRow title="Unlink computer" danger onPress={() => Alert.alert('Unlink your computer?', 'The phone stops using it until you scan the code again.', [{ text: 'Cancel', style: 'cancel' }, { text: 'Unlink', style: 'destructive', onPress: () => engine.forgetPc() }])} /></> : null}
        </Card>
      </View>

      <SectionTitle>Sorting</SectionTitle>
      <View style={{ paddingHorizontal: 16 }}>
        <Card padded={false}>
          <ListRow title="Sort new mail on this phone" detail="When your computer is off, the phone's AI sorts new mail and writes drafts." right={<Switch value={!!phone.sortOnPhone} onValueChange={(v) => { engine.phone.sortOnPhone = v; engine.savePhone(); }} />} />
          <Hair />
          <ListRow title="Google Calendar" detail="Read only. Lets Ask check your day and offer free times." right={<Switch value={!!phone.calendar} onValueChange={(v) => engine.setCalendar(v)} />} />
        </Card>
      </View>

      <SectionTitle>Morrow</SectionTitle>
      <View style={{ paddingHorizontal: 16 }}>
        <Card padded={false}>
          <ListRow icon="lock.shield" iconBg="#34c759" title="Morrow never sends mail" detail="It reads, labels and saves drafts. You send from Gmail." right={null} />
          <Hair inset={57} />
          <ListRow icon="arrow.triangle.2.circlepath" iconBg="#ff9500" title="Check for new mail" detail={`Last checked ${ago(m.lastSync)}`} onPress={() => engine.refresh()} />
          <Hair inset={57} />
          <ListRow title="Sign out" danger onPress={() => Alert.alert('Sign out of Gmail?', 'Morrow forgets this phone’s list. Your mail and drafts in Gmail stay as they are.', [{ text: 'Cancel', style: 'cancel' }, { text: 'Sign out', style: 'destructive', onPress: () => engine.signOut() }])} />
        </Card>
        <Text style={[type.foot, { color: t.text3, textAlign: 'center', padding: 16 }]}>Morrow {Constants.expoConfig?.version || ''}</Text>
      </View>
    </ScrollView>
  );
}
