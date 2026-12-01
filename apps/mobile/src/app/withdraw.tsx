import { useEffect, useRef, useState } from 'react';
import { PinField, pinToken } from '../components/pin';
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
} from '../components/ui';
import { ApiError } from '../lib/api-client';
import { parseUsd, randomKey, statusLabel } from '../lib/format';
import { useSession } from '../lib/session';
import type { Portfolio, Withdrawal } from '../lib/types';
import { useLoad } from '../lib/use-load';

export default function WithdrawScreen() {
  const { api, sources } = useSession();
  const { data: p } = useLoad(() => api.get<Portfolio>('/v1/portfolio'));
  const active = sources.filter((s) => s.status === 'ACTIVE');
  const [destination, setDestination] = useState(active[0]?.id ?? '');
  const [all, setAll] = useState(false);
  const [amount, setAmount] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [w, setW] = useState<Withdrawal | null>(null);
  // One key per withdrawal attempt on this screen: a retried tap can never withdraw twice.
  const key = useRef(randomKey());

  useEffect(() => {
    if (!w || w.status === 'PAID' || w.status === 'FAILED') return;
    const t = setTimeout(
      async () => setW(await api.get<Withdrawal>(`/v1/withdrawals/${w.id}`)),
      2500,
    );
    return () => clearTimeout(t);
  }, [w, api]);

  const submit = async () => {
    const cents = all ? null : parseUsd(amount);
    if (!all && cents === null) return setError('Enter an amount like 5 or 5.00');
    setBusy(true);
    setError(null);
    try {
      const token = await pinToken(api, pin);
      const res = await api.post<Withdrawal>(
        '/v1/withdrawals',
        { destinationSourceId: destination, ...(all ? { all: true } : { amountCents: cents }) },
        { 'X-PIN-Token': token, 'Idempotency-Key': key.current },
      );
      setW(res);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  if (w) {
    return (
      <Screen>
        <Card testID="withdrawal">
          <H2>Withdrawal {statusLabel(w.status).toLowerCase()}</H2>
          <Row label="Requested" value={w.all ? 'Everything' : w.requestedDisplay} />
          {w.payoutDisplay ? (
            <Row label="Paid to your wallet" value={w.payoutDisplay} testID="withdrawal-payout" />
          ) : null}
          <Row label="Status" value={statusLabel(w.status)} testID="withdrawal-status" />
          {w.status === 'FAILED' ? (
            <ErrorText>
              We couldn't complete this. Our team has been alerted; you can also contact us under
              Help.
            </ErrorText>
          ) : (
            <Muted>The fund pays directly to your wallet, {w.expected}.</Muted>
          )}
        </Card>
      </Screen>
    );
  }

  return (
    <Screen>
      {p ? <Notice>You can withdraw up to {p.redeemableValue.display}.</Notice> : null}
      <Card>
        <Toggle label="Withdraw everything" value={all} onChange={setAll} testID="withdraw-all" />
        {!all ? (
          <Field
            label="Amount (US$)"
            value={amount}
            onChangeText={setAmount}
            keyboardType="decimal-pad"
            testID="withdraw-amount"
          />
        ) : null}
        <Muted>Pay to</Muted>
        <Choice
          options={active.map((s) => ({ value: s.id, label: `${s.provider} ${s.maskedAccount}` }))}
          value={destination}
          onChange={setDestination}
          testID="withdraw-destination"
        />
        <PinField value={pin} onChange={setPin} />
        <ErrorText>{error}</ErrorText>
        <Button
          title="Withdraw"
          onPress={submit}
          busy={busy}
          disabled={pin.length < 4 || !destination || (!all && !amount)}
          testID="withdraw-submit"
        />
        <Muted>
          The value can change before the fund processes your request. Returns are not guaranteed.
        </Muted>
      </Card>
    </Screen>
  );
}
