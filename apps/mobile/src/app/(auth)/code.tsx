import { Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Button, ErrorText, Field, H1, Muted, Screen } from '../../components/ui';
import { ApiError } from '../../lib/api-client';
import { useSession } from '../../lib/session';

export default function CodeScreen() {
  const { phone = '' } = useLocalSearchParams<{ phone: string }>();
  const { api, signedInWith, goNext } = useSession();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const verify = async () => {
    setBusy(true);
    setError(null);
    try {
      const tokens = await api.post<{ accessToken: string; refreshToken: string }>(
        '/v1/auth/otp/verify',
        {
          phone,
          code,
          deviceId: await api.deviceId(),
        },
      );
      await signedInWith(tokens);
      await goNext();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
      setBusy(false);
    }
  };

  const resend = async () => {
    setError(null);
    try {
      await api.post('/v1/auth/otp/request', { phone });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
    }
  };

  return (
    <Screen>
      <Stack.Screen options={{ title: 'Enter code' }} />
      <H1>Check your SMS</H1>
      <Muted>We sent a 6-digit code to {phone}. It expires in 5 minutes.</Muted>
      <Field
        label="Code"
        value={code}
        onChangeText={(v) => setCode(v.replace(/\D/g, '').slice(0, 6))}
        keyboardType="number-pad"
        autoComplete="sms-otp"
        textContentType="oneTimeCode"
        testID="otp"
      />
      <ErrorText>{error}</ErrorText>
      <Button
        title="Continue"
        onPress={verify}
        busy={busy}
        disabled={code.length !== 6}
        testID="verify-code"
      />
      <Button title="Send a new code" onPress={resend} variant="secondary" />
    </Screen>
  );
}
