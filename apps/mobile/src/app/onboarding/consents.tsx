import { Stack } from 'expo-router';
import { useState } from 'react';
import {
  Button,
  Card,
  Disclosure,
  ErrorText,
  H1,
  H2,
  P,
  Screen,
  Toggle,
} from '../../components/ui';
import { ApiError } from '../../lib/api-client';
import { useSession } from '../../lib/session';

const TEXT: Record<'TERMS' | 'RISK' | 'DATA', { title: string; body: string; accept: string }> = {
  TERMS: {
    title: 'Terms of use',
    body: 'We are a technology service. Licensed partners hold and move your money: your wallet or bank collects it, and the fund manager and custodian hold your investment. We never hold your money.',
    accept: 'I accept the terms of use',
  },
  RISK: {
    title: 'Risk disclosure',
    body: 'Your money is invested in a money market fund. Returns are not guaranteed. The value of your investment can go down as well as up. Past returns do not predict future returns.',
    accept: 'I understand returns are not guaranteed and my investment can lose value',
  },
  DATA: {
    title: 'Your data',
    body: 'We collect only what we need: your phone number, identity details for verification, and the payments from accounts you link. Personal data is encrypted and shared only with our licensed partners to run the service.',
    accept: 'I agree to how my data is used',
  },
};

export default function ConsentsScreen() {
  const { api, me, goNext } = useSession();
  const [accepted, setAccepted] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const items = me?.consents ?? [];
  const all = items.length > 0 && items.every((c) => accepted[c.type]);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.post('/v1/me/consents', {
        consents: items.map((c) => ({ type: c.type, version: c.currentVersion })),
      });
      await goNext();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
      setBusy(false);
    }
  };

  return (
    <Screen>
      <Stack.Screen options={{ title: 'Step 2 of 4 · Agreements' }} />
      <H1>Before you start</H1>
      {items.map((c) => (
        <Card key={c.type}>
          <H2>{TEXT[c.type].title}</H2>
          {c.type === 'RISK' ? (
            <Disclosure>{TEXT[c.type].body}</Disclosure>
          ) : (
            <P>{TEXT[c.type].body}</P>
          )}
          <Toggle
            label={TEXT[c.type].accept}
            value={!!accepted[c.type]}
            onChange={(v) => setAccepted({ ...accepted, [c.type]: v })}
            testID={`consent-${c.type}`}
          />
        </Card>
      ))}
      <ErrorText>{error}</ErrorText>
      <Button
        title="Agree and continue"
        onPress={save}
        busy={busy}
        disabled={!all}
        testID="accept-consents"
      />
    </Screen>
  );
}
