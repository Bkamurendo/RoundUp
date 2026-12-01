import { Stack } from 'expo-router';
import { useState } from 'react';
import { Button, ErrorText, Field, H1, Muted, Screen } from '../../components/ui';
import { ApiError } from '../../lib/api-client';
import { useSession } from '../../lib/session';

export default function PinScreen() {
  const { api, goNext } = useSession();
  const [pin, setPin] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const digits = (v: string) => v.replace(/\D/g, '').slice(0, 6);

  const save = async () => {
    if (pin !== confirm) return setError('The PINs do not match.');
    setBusy(true);
    setError(null);
    try {
      await api.post('/v1/auth/pin', { pin });
      await goNext();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
      setBusy(false);
    }
  };

  return (
    <Screen>
      <Stack.Screen options={{ title: 'Step 1 of 4 · PIN' }} />
      <H1>Choose a PIN</H1>
      <Muted>
        4 to 6 digits. You'll use it to withdraw money and change payment accounts. Avoid 1234 or
        repeated digits.
      </Muted>
      <Field
        label="PIN"
        value={pin}
        onChangeText={(v) => setPin(digits(v))}
        secureTextEntry
        keyboardType="number-pad"
        testID="pin"
      />
      <Field
        label="Repeat PIN"
        value={confirm}
        onChangeText={(v) => setConfirm(digits(v))}
        secureTextEntry
        keyboardType="number-pad"
        testID="pin-confirm"
      />
      <ErrorText>{error}</ErrorText>
      <Button
        title="Save PIN"
        onPress={save}
        busy={busy}
        disabled={pin.length < 4 || confirm.length < 4}
        testID="save-pin"
      />
    </Screen>
  );
}
