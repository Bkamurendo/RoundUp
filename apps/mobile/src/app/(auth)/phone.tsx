import { router, Stack } from 'expo-router';
import { useState } from 'react';
import { Button, ErrorText, Field, H1, Muted, P, Screen } from '../../components/ui';
import { ApiError } from '../../lib/api-client';
import { useSession } from '../../lib/session';

export default function PhoneScreen() {
  const { api } = useSession();
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.post('/v1/auth/otp/request', { phone });
      router.push({ pathname: '/(auth)/code', params: { phone } });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <Stack.Screen options={{ title: 'Welcome' }} />
      <H1>Invest your spare change</H1>
      <P>
        Every wallet payment is rounded up to the next dollar. Each Friday the change is invested in
        a licensed US-dollar money market fund.
      </P>
      <Field
        label="Mobile number"
        value={phone}
        onChangeText={setPhone}
        keyboardType="phone-pad"
        autoComplete="tel"
        placeholder="077 123 4567"
        testID="phone"
      />
      <ErrorText>{error}</ErrorText>
      <Button
        title="Send me a code"
        onPress={submit}
        busy={busy}
        disabled={phone.trim().length < 9}
        testID="send-code"
      />
      <Muted>We'll send a 6-digit code by SMS. You must be 18 or older.</Muted>
    </Screen>
  );
}
