import { router } from 'expo-router';
import { useState } from 'react';
import {
  Button,
  Card,
  Choice,
  ErrorText,
  Field,
  H2,
  Muted,
  Notice,
  Screen,
} from '../../components/ui';
import { ApiError } from '../../lib/api-client';
import { dateTime } from '../../lib/format';
import { useSession } from '../../lib/session';
import type { Ticket } from '../../lib/types';
import { useLoad } from '../../lib/use-load';

const CATEGORIES = [
  { value: 'WITHDRAWAL', label: 'Withdrawal' },
  { value: 'SWEEP', label: 'Weekly investment' },
  { value: 'ROUNDUPS', label: 'Round-ups' },
  { value: 'KYC', label: 'Verification' },
  { value: 'ACCOUNT', label: 'Account' },
  { value: 'OTHER', label: 'Other' },
];

export default function HelpScreen() {
  const { api } = useSession();
  const { data, reload, loading } = useLoad(() =>
    api.get<{ tickets: Ticket[] }>('/v1/support/tickets'),
  );
  const [category, setCategory] = useState('WITHDRAWAL');
  const [message, setMessage] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async () => {
    setError(null);
    try {
      await api.post('/v1/support/tickets', { category, message });
      setMessage('');
      setSent(true);
      await reload();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
    }
  };

  return (
    <Screen onRefresh={reload} refreshing={loading}>
      <Card>
        <H2>Get help</H2>
        <Muted>We reply within 1 working day.</Muted>
        <Choice
          options={CATEGORIES}
          value={category}
          onChange={setCategory}
          testID="ticket-category"
        />
        <Field
          label="What happened?"
          value={message}
          onChangeText={setMessage}
          multiline
          testID="ticket-message"
        />
        <ErrorText>{error}</ErrorText>
        {sent ? <Notice>Thanks — we've received your message.</Notice> : null}
        <Button
          title="Send"
          onPress={send}
          disabled={message.trim().length < 5}
          testID="ticket-send"
        />
      </Card>
      {data?.tickets.map((t) => (
        <Card key={t.id}>
          <H2>
            {t.category} · {t.status}
          </H2>
          {t.messages.map((m, i) => (
            <Muted key={i}>
              {m.from === 'ADMIN' ? 'Support' : 'You'} ({dateTime(m.at)}): {m.body}
            </Muted>
          ))}
        </Card>
      ))}
      <Button
        title="About the fund and risks"
        variant="secondary"
        onPress={() => router.push('/fund')}
      />
    </Screen>
  );
}
