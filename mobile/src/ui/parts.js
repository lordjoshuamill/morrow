// Small building blocks shared by every screen.
import { Pressable, Text, View, StyleSheet, ActivityIndicator, TextInput } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SymbolView } from 'expo-symbols';
import * as Haptics from 'expo-haptics';
import { useTheme, type, STATUS_COLORS, STATUS_LABELS } from './theme';

const AVATAR = ['#ff6b5e', '#ff9f0a', '#30b0c7', '#5e5ce6', '#bf5af2', '#34c759', '#0a84ff', '#ff375f', '#64d2ff', '#ac8e68'];
const hash = (s = '') => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

export function Avatar({ name = '', email = '', size = 40 }) {
  const initials = (name || email || '?').replace(/[^\p{L}\p{N} ]/gu, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
  const bg = AVATAR[hash(email || name) % AVATAR.length];
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: '#fff', fontSize: size * 0.38, fontWeight: '600', letterSpacing: -0.2 }}>{initials}</Text>
    </View>
  );
}

export function Icon({ name, size = 18, color, weight = 'medium', style }) {
  const t = useTheme();
  return <SymbolView name={name} size={size} tintColor={color || t.text2} weight={weight} style={[{ width: size, height: size }, style]} resizeMode="scaleAspectFit" />;
}

export function Pill({ label, color, soft, icon, onPress }) {
  const t = useTheme();
  const body = (
    <View style={[s.pill, { backgroundColor: soft || t.fill }]}>
      {icon ? <Icon name={icon} size={11} color={color || t.text2} weight="semibold" /> : null}
      <Text style={[type.caption, { color: color || t.text2, fontWeight: '600' }]}>{label}</Text>
    </View>
  );
  return onPress ? <Pressable onPress={onPress} hitSlop={8}>{body}</Pressable> : body;
}

export function StatusPill({ status, onPress }) {
  const c = STATUS_COLORS[status] || STATUS_COLORS.fyi;
  return <Pill label={STATUS_LABELS[status] || 'FYI'} color={c} soft={`${c}1f`} onPress={onPress} icon={onPress ? 'chevron.up.chevron.down' : undefined} />;
}

export function Card({ children, style, padded = true }) {
  const t = useTheme();
  return <View style={[{ backgroundColor: t.card, borderRadius: 16, overflow: 'hidden' }, padded && { padding: 16 }, style]}>{children}</View>;
}

export function Button({ title, onPress, kind = 'primary', icon, busy, disabled, small, style }) {
  const t = useTheme();
  const bg = kind === 'primary' ? t.accent : kind === 'danger' ? t.redSoft : kind === 'tinted' ? t.accentSoft : kind === 'plain' ? 'transparent' : t.fill;
  const fg = kind === 'primary' ? t.onAccent : kind === 'danger' ? t.red : kind === 'tinted' || kind === 'plain' ? t.accent : t.text;
  return (
    <Pressable
      onPress={() => { Haptics.selectionAsync().catch(() => {}); onPress?.(); }}
      disabled={disabled || busy}
      style={({ pressed }) => [s.button, small && s.buttonSmall, { backgroundColor: bg, opacity: disabled ? 0.45 : pressed ? 0.72 : 1, transform: [{ scale: pressed ? 0.98 : 1 }] }, style]}
    >
      {busy ? <ActivityIndicator color={fg} size="small" /> : icon ? <Icon name={icon} size={small ? 13 : 15} color={fg} weight="semibold" /> : null}
      <Text style={[small ? type.foot : type.callout, { color: fg, fontWeight: '600' }]}>{title}</Text>
    </Pressable>
  );
}

export function SectionTitle({ children, right }) {
  const t = useTheme();
  return (
    <View style={s.sectionTitle}>
      <Text style={[type.foot, { color: t.text2, textTransform: 'uppercase', letterSpacing: 0.4 }]}>{children}</Text>
      {right}
    </View>
  );
}

export function Hair({ inset = 16 }) {
  const t = useTheme();
  return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: t.hair, marginLeft: inset }} />;
}

export function ListRow({ title, detail, icon, iconBg, onPress, right, danger }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} disabled={!onPress} style={({ pressed }) => [s.listRow, { backgroundColor: pressed ? t.fill : 'transparent' }]}>
      {icon ? <View style={[s.listIcon, { backgroundColor: iconBg || t.accent }]}><Icon name={icon} size={15} color="#fff" weight="semibold" /></View> : null}
      <View style={{ flex: 1 }}>
        <Text style={[type.body, { color: danger ? t.red : t.text }]} numberOfLines={1}>{title}</Text>
        {detail ? <Text style={[type.foot, { color: t.text2 }]} numberOfLines={2}>{detail}</Text> : null}
      </View>
      {right !== undefined ? right : onPress ? <Icon name="chevron.right" size={13} color={t.text3} weight="semibold" /> : null}
    </Pressable>
  );
}

const s = StyleSheet.create({
  pill: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, alignSelf: 'flex-start' },
  button: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, paddingHorizontal: 18, height: 50, borderRadius: 14 },
  buttonSmall: { height: 34, paddingHorizontal: 12, borderRadius: 999 },
  sectionTitle: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', paddingHorizontal: 20, paddingTop: 22, paddingBottom: 7 },
  listRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, minHeight: 50, paddingVertical: 10 },
  listIcon: { width: 29, height: 29, borderRadius: 7, alignItems: 'center', justifyContent: 'center' },
});

// A tab's title: large and bold like iOS, drawn by Morrow so it looks the same on every iPhone.
export function ScreenHeader({ title, right, children }) {
  const t = useTheme();
  const { top } = useSafeAreaInsets();
  return (
    <View style={{ paddingTop: top + 14, paddingHorizontal: 20, paddingBottom: 6, gap: 12 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Text style={[type.largeTitle, { color: t.text }]} accessibilityRole="header">{title}</Text>
        {right}
      </View>
      {children}
    </View>
  );
}

export function SearchField({ value, onChangeText, placeholder = 'Search' }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: t.fill, borderRadius: 12, paddingHorizontal: 10, height: 38 }}>
      <Icon name="magnifyingglass" size={15} color={t.text2} />
      <TextInput value={value} onChangeText={onChangeText} placeholder={placeholder} placeholderTextColor={t.text2} style={[type.body, { flex: 1, color: t.text, paddingVertical: 0 }]} clearButtonMode="while-editing" returnKeyType="search" autoCorrect={false} />
    </View>
  );
}

export function RoundButton({ icon, onPress, label }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} hitSlop={8} accessibilityLabel={label} style={({ pressed }) => ({ width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? t.fill2 : t.fill })}>
      <Icon name={icon} size={17} color={t.accent} weight="semibold" />
    </Pressable>
  );
}
