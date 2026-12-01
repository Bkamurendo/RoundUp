import { useState } from 'react';
import { Share } from 'react-native';
import { ApiError } from '../lib/api-client';
import { useSession } from '../lib/session';
import { PinField, pinToken } from './pin';
import { Button, Card, ErrorText, H2, Muted } from './ui';

/**
 * "Your data" (COMPLIANCE_SECURITY.md, data protection): export everything we hold, and close the
 * account. Closing needs the PIN and a zero balance; the API explains what is still in the way.
 */
export function AccountActions() {
  const { api, signOut } = useSession();
  const [closing, setClosing] = useState(false);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const exportData = async () => {
    setError(null);
    try {
      const data = await api.get<unknown>('/v1/me/export');
      await Share.share({ title: 'My data', message: JSON.stringify(data, null, 2) });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
    }
  };

  const close = async () => {
    setBusy(true);
    setError(null);
    try {
      const token = await pinToken(api, pin);
      await api.post('/v1/me/close', {}, { 'X-PIN-Token': token });
      await signOut();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
      setBusy(false);
    }
  };

  return (
    <Card testID="your-data">
      <H2>Your data</H2>
      <Button title="Download my data" variant="secondary" onPress={exportData} />
      {closing ? (
        <>
          <Muted>
            Closing stops all round-ups and unlinks your accounts. Withdraw your balance first.
            Records of your transactions are kept for as long as the law requires.
          </Muted>
          <PinField value={pin} onChange={setPin} />
          <Button
            title="Close my account"
            variant="danger"
            onPress={close}
            busy={busy}
            disabled={pin.length < 4}
            testID="close-confirm"
          />
        </>
      ) : (
        <Button
          title="Close account"
          variant="secondary"
          onPress={() => setClosing(true)}
          testID="close-account"
        />
      )}
      <ErrorText>{error}</ErrorText>
    </Card>
  );
}
