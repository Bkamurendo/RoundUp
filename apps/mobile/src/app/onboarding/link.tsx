import { Stack } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useState } from 'react';
import { Button, Card, Choice, ErrorText, Field, H1, Muted, P, Screen } from '../../components/ui';
import { FeesCard } from '../../components/fees';
import { ApiError } from '../../lib/api-client';
import { useSession } from '../../lib/session';

// Providers enabled on the API (WALLET_ADAPTER). Only the mock partner exists until real APIs do.
const PROVIDERS = [{ value: 'mock', label: 'Test wallet (mock partner)' }];

export default function LinkScreen() {
  const { api, goNext, sources } = useSession();
  const [provider, setProvider] = useState('mock');
  const [account, setAccount] = useState('');
  const [pending, setPending] = useState<{ id: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.post<{ id: string; redirectUrl: string | null }>('/v1/sources', {
        provider,
        type: 'WALLET',
        account,
      });
      setPending({ id: res.id });
      // Real partners show their own consent page; the mock's URL is not a real site.
      if (res.redirectUrl && !/\.invalid\//.test(res.redirectUrl))
        await WebBrowser.openBrowserAsync(res.redirectUrl);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    if (!pending) return;
    setBusy(true);
    setError(null);
    try {
      await api.post(`/v1/sources/${pending.id}/confirm`);
      await goNext();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
      setBusy(false);
    }
  };

  return (
    <Screen>
      <Stack.Screen
        options={{ title: sources.length ? 'Link an account' : 'Step 4 of 4 · Link your wallet' }}
      />
      <H1>Link your wallet</H1>
      <P>
        Your wallet provider will ask you to approve two things: letting us see your payments, and a
        weekly debit of your round-ups into the fund.
      </P>
      <Card>
        <Choice options={PROVIDERS} value={provider} onChange={setProvider} testID="provider" />
        <Field
          label="Wallet number"
          value={account}
          onChangeText={setAccount}
          keyboardType="phone-pad"
          placeholder="077 123 4567"
          testID="link-account"
        />
      </Card>
      <FeesCard />
      <ErrorText>{error}</ErrorText>
      {!pending ? (
        <Button
          title="Link wallet"
          onPress={start}
          busy={busy}
          disabled={account.trim().length < 9}
          testID="link-start"
        />
      ) : (
        <>
          <Muted>Approve the request in your wallet app, then come back and tap continue.</Muted>
          <Button
            title="I've approved — continue"
            onPress={confirm}
            busy={busy}
            testID="link-confirm"
          />
        </>
      )}
    </Screen>
  );
}
