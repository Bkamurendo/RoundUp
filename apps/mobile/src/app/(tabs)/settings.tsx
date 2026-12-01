import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { AccountActions } from '../../components/account-actions';
import { FeesCard } from '../../components/fees';
import { PinField, pinToken } from '../../components/pin';
import {
  Button,
  Card,
  Choice,
  ErrorText,
  Field,
  H2,
  Muted,
  Notice,
  Row,
  Screen,
  Toggle,
} from '../../components/ui';
import { ApiError } from '../../lib/api-client';
import { parseUsd, usd } from '../../lib/format';
import { useSession } from '../../lib/session';
import type { Settings } from '../../lib/types';
import { useLoad } from '../../lib/use-load';

export default function SettingsScreen() {
  const { api, me, sources, refresh, signOut } = useSession();
  const { data, reload } = useLoad(() => api.get<Settings>('/v1/settings/roundup'));
  const [multiplier, setMultiplier] = useState(1);
  const [cap, setCap] = useState('');
  const [topup, setTopup] = useState('');
  const [paused, setPaused] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unlinking, setUnlinking] = useState<string | null>(null);
  const [pin, setPin] = useState('');

  useEffect(() => {
    if (!data) return;
    setMultiplier(data.multiplier);
    setCap((data.weeklyCapCents / 100).toFixed(2));
    setTopup(data.topupCents ? (data.topupCents / 100).toFixed(2) : '');
    setPaused(data.paused);
  }, [data]);

  const save = async () => {
    const weeklyCapCents = parseUsd(cap);
    const topupCents = topup.trim() ? parseUsd(topup) : 0;
    if (weeklyCapCents === null || topupCents === null)
      return setError('Enter amounts like 20 or 20.00');
    setError(null);
    setSaved(false);
    try {
      await api.put('/v1/settings/roundup', { multiplier, weeklyCapCents, topupCents, paused });
      setSaved(true);
      await reload();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
    }
  };

  const unlink = async (id: string) => {
    setError(null);
    try {
      const token = await pinToken(api, pin);
      await api.del(`/v1/sources/${id}`, { 'X-PIN-Token': token });
      setUnlinking(null);
      setPin('');
      await refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
    }
  };

  const max = data?.limits.maxMultiplier ?? 5;
  return (
    <Screen>
      <Card>
        <H2>Round-ups</H2>
        <Muted>Multiply every round-up</Muted>
        <Choice
          options={Array.from({ length: max }, (_, i) => ({ value: i + 1, label: `×${i + 1}` }))}
          value={multiplier}
          onChange={setMultiplier}
          testID="multiplier"
        />
        <Field
          label="Weekly limit (US$)"
          value={cap}
          onChangeText={setCap}
          keyboardType="decimal-pad"
          hint={
            data
              ? `Up to ${data.limits.maxWeeklyCap.display} for your verification level`
              : undefined
          }
          testID="weekly-cap"
        />
        <Field
          label="Weekly top-up (US$, optional)"
          value={topup}
          onChangeText={setTopup}
          keyboardType="decimal-pad"
          hint={
            data
              ? `${data.limits.topupRange.min.display}–${data.limits.topupRange.max.display}, added to each Friday's investment`
              : undefined
          }
          testID="topup"
        />
        <Toggle label="Pause round-ups" value={paused} onChange={setPaused} testID="paused" />
        <ErrorText>{error}</ErrorText>
        {saved ? <Notice testID="settings-saved">Saved</Notice> : null}
        <Button title="Save" onPress={save} testID="save-settings" />
      </Card>
      <Card>
        <H2>Linked accounts</H2>
        {sources
          .filter((s) => s.status === 'ACTIVE')
          .map((s) => (
            <Card key={s.id}>
              <Row label={s.provider} value={s.maskedAccount} />
              {unlinking === s.id ? (
                <>
                  <Muted>
                    Unlinking stops round-ups from this account. Pending round-ups from it are
                    cancelled.
                  </Muted>
                  <PinField value={pin} onChange={setPin} />
                  <Button
                    title="Confirm unlink"
                    variant="danger"
                    onPress={() => unlink(s.id)}
                    disabled={pin.length < 4}
                  />
                </>
              ) : (
                <Button title="Unlink" variant="secondary" onPress={() => setUnlinking(s.id)} />
              )}
            </Card>
          ))}
        <Button
          title="Link another account"
          variant="secondary"
          onPress={() => router.push('/onboarding/link')}
        />
      </Card>
      <FeesCard />
      <Card>
        <H2>Account</H2>
        <Row label="Phone" value={me?.phoneMasked ?? ''} />
        <Row label="Verification level" value={`Tier ${me?.kycTier ?? 0}`} />
        <Row label="Monthly limit" value={me ? usd(me.limits.monthlyInvestmentLimitCents) : ''} />
        <Button title="Sign out" variant="secondary" onPress={signOut} testID="sign-out" />
      </Card>
      <AccountActions />
    </Screen>
  );
}
