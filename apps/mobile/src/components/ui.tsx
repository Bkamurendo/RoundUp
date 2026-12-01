import type { PropsWithChildren, ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  type TextInputProps,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

/**
 * Minimal UI kit: system fonts, no images or icon fonts (low data, fast on low-end Android),
 * 48dp touch targets, high-contrast text.
 */
export const colors = {
  bg: '#f6f6f3',
  card: '#ffffff',
  text: '#1b1b19',
  muted: '#62625c',
  line: '#e0dfd9',
  accent: '#17603f',
  accentText: '#ffffff',
  danger: '#b3261e',
  warn: '#8a5300',
  ok: '#1d6b3f',
};

export function Screen({
  children,
  onRefresh,
  refreshing = false,
  scroll = true,
}: PropsWithChildren<{ onRefresh?: () => void; refreshing?: boolean; scroll?: boolean }>) {
  const body = <View style={s.inner}>{children}</View>;
  return (
    <SafeAreaView style={s.safe} edges={['bottom', 'left', 'right']}>
      {scroll ? (
        <ScrollView
          contentContainerStyle={s.scroll}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} /> : undefined
          }
        >
          {body}
        </ScrollView>
      ) : (
        body
      )}
    </SafeAreaView>
  );
}

export const H1 = ({ children }: PropsWithChildren) => (
  <Text style={s.h1} accessibilityRole="header">
    {children}
  </Text>
);
export const H2 = ({ children, testID }: PropsWithChildren<{ testID?: string }>) => (
  <Text style={s.h2} accessibilityRole="header" testID={testID}>
    {children}
  </Text>
);
export const P = ({ children, testID }: PropsWithChildren<{ testID?: string }>) => (
  <Text style={s.p} testID={testID}>
    {children}
  </Text>
);
export const Muted = ({ children, testID }: PropsWithChildren<{ testID?: string }>) => (
  <Text style={s.muted} testID={testID}>
    {children}
  </Text>
);

export function Card({ children, testID }: PropsWithChildren<{ testID?: string }>) {
  return (
    <View style={s.card} testID={testID}>
      {children}
    </View>
  );
}

export function Row({
  label,
  value,
  testID,
}: {
  label: string;
  value: ReactNode;
  testID?: string;
}) {
  return (
    <View style={s.row}>
      <Text style={s.rowLabel}>{label}</Text>
      <Text style={s.rowValue} testID={testID}>
        {value}
      </Text>
    </View>
  );
}

export function Button({
  title,
  onPress,
  disabled,
  busy,
  variant = 'primary',
  testID,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  variant?: 'primary' | 'secondary' | 'danger';
  testID?: string;
}) {
  const off = disabled || busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!off, busy: !!busy }}
      onPress={off ? undefined : onPress}
      testID={testID}
      style={({ pressed }) => [
        s.button,
        variant === 'secondary' && s.buttonSecondary,
        variant === 'danger' && s.buttonDanger,
        (pressed || off) && s.buttonDim,
      ]}
    >
      {busy ? (
        <ActivityIndicator color={variant === 'secondary' ? colors.accent : colors.accentText} />
      ) : (
        <Text style={[s.buttonText, variant === 'secondary' && s.buttonTextSecondary]}>
          {title}
        </Text>
      )}
    </Pressable>
  );
}

export function Field({
  label,
  hint,
  ...props
}: TextInputProps & { label: string; hint?: string }) {
  return (
    <View style={s.field}>
      <Text style={s.label}>{label}</Text>
      <TextInput
        placeholderTextColor={colors.muted}
        style={s.input}
        accessibilityLabel={label}
        {...props}
      />
      {hint ? <Text style={s.hint}>{hint}</Text> : null}
    </View>
  );
}

/** Option chips (multiplier, category, provider): no native picker needed. */
export function Choice<T extends string | number>({
  options,
  value,
  onChange,
  testID,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  testID?: string;
}) {
  return (
    <View style={s.choices} testID={testID}>
      {options.map((o) => (
        <Pressable
          key={String(o.value)}
          accessibilityRole="radio"
          accessibilityState={{ selected: o.value === value }}
          onPress={() => onChange(o.value)}
          testID={testID ? `${testID}-${o.value}` : undefined}
          style={[s.chip, o.value === value && s.chipOn]}
        >
          <Text style={[s.chipText, o.value === value && s.chipTextOn]}>{o.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export function Toggle({
  label,
  value,
  onChange,
  testID,
}: {
  label: string;
  value: boolean;
  onChange: (v: boolean) => void;
  testID?: string;
}) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked: value }}
      onPress={() => onChange(!value)}
      style={s.toggle}
      testID={testID}
    >
      <View style={[s.box, value && s.boxOn]}>{value ? <Text style={s.tick}>✓</Text> : null}</View>
      <Text style={s.toggleText}>{label}</Text>
    </Pressable>
  );
}

export function ErrorText({ children, testID = 'error' }: PropsWithChildren<{ testID?: string }>) {
  if (!children) return null;
  return (
    <Text style={s.error} accessibilityRole="alert" testID={testID}>
      {children}
    </Text>
  );
}

export function Notice({
  children,
  tone = 'ok',
  testID,
}: PropsWithChildren<{ tone?: 'ok' | 'warn'; testID?: string }>) {
  return (
    <Text style={[s.notice, tone === 'warn' && s.noticeWarn]} testID={testID}>
      {children}
    </Text>
  );
}

export function Disclosure({ children }: PropsWithChildren) {
  return <Text style={s.disclosure}>{children}</Text>;
}

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  scroll: { flexGrow: 1 },
  inner: { padding: 16, gap: 12, maxWidth: 560, width: '100%', alignSelf: 'center' },
  h1: { fontSize: 24, fontWeight: '700', color: colors.text },
  h2: { fontSize: 18, fontWeight: '600', color: colors.text, marginTop: 8 },
  p: { fontSize: 16, lineHeight: 22, color: colors.text },
  muted: { fontSize: 14, lineHeight: 20, color: colors.muted },
  card: {
    backgroundColor: colors.card,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.line,
    padding: 14,
    gap: 8,
  },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  rowLabel: { fontSize: 15, color: colors.muted, flexShrink: 1 },
  rowValue: { fontSize: 15, fontWeight: '600', color: colors.text, textAlign: 'right' },
  button: {
    minHeight: 48,
    borderRadius: 8,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  buttonSecondary: { backgroundColor: 'transparent', borderWidth: 1, borderColor: colors.accent },
  buttonDanger: { backgroundColor: colors.danger },
  buttonDim: { opacity: 0.6 },
  buttonText: { color: colors.accentText, fontSize: 16, fontWeight: '600' },
  buttonTextSecondary: { color: colors.accent },
  field: { gap: 4 },
  label: { fontSize: 14, fontWeight: '600', color: colors.text },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 8,
    paddingHorizontal: 12,
    fontSize: 16,
    backgroundColor: colors.card,
    color: colors.text,
  },
  hint: { fontSize: 13, color: colors.muted },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: colors.line,
    justifyContent: 'center',
    backgroundColor: colors.card,
  },
  chipOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  chipText: { fontSize: 15, color: colors.text },
  chipTextOn: { color: colors.accentText, fontWeight: '600' },
  toggle: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    minHeight: 44,
    paddingVertical: 4,
  },
  box: {
    width: 24,
    height: 24,
    borderRadius: 4,
    borderWidth: 2,
    borderColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  boxOn: { backgroundColor: colors.accent },
  tick: { color: colors.accentText, fontWeight: '700' },
  toggleText: { flex: 1, fontSize: 15, lineHeight: 21, color: colors.text },
  error: { color: colors.danger, fontSize: 15 },
  notice: { color: colors.ok, fontSize: 15 },
  noticeWarn: { color: colors.warn },
  disclosure: { fontSize: 13, lineHeight: 19, color: colors.warn, fontStyle: 'italic' },
});
