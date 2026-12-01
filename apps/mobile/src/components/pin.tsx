import type { ApiClient } from '../lib/api-client';
import { Field } from './ui';

/** PIN entry for sensitive actions; exchange it for a short-lived X-PIN-Token just before use. */
export function PinField({
  value,
  onChange,
  testID = 'action-pin',
}: {
  value: string;
  onChange: (v: string) => void;
  testID?: string;
}) {
  return (
    <Field
      label="Your PIN"
      value={value}
      onChangeText={(v) => onChange(v.replace(/\D/g, '').slice(0, 6))}
      secureTextEntry
      keyboardType="number-pad"
      testID={testID}
    />
  );
}

export async function pinToken(api: ApiClient, pin: string): Promise<string> {
  const r = await api.post<{ pinToken: string }>('/v1/auth/pin/verify', { pin });
  return r.pinToken;
}
