import { useState } from 'react';
import { Button, Card, ErrorText, Field, H2, Muted, Row, Screen } from '../../components/ui';
import { ApiError } from '../../lib/api-client';
import { parseUsd } from '../../lib/format';
import { useSession } from '../../lib/session';
import type { Goal } from '../../lib/types';
import { useLoad } from '../../lib/use-load';

export default function GoalsScreen() {
  const { api } = useSession();
  const { data, reload, loading } = useLoad(() => api.get<{ goals: Goal[] }>('/v1/goals'));
  const [name, setName] = useState('');
  const [target, setTarget] = useState('');
  const [error, setError] = useState<string | null>(null);

  const add = async () => {
    const cents = parseUsd(target);
    if (cents === null) return setError('Enter a target like 50 or 50.00');
    setError(null);
    try {
      await api.post('/v1/goals', { name, targetCents: cents });
      setName('');
      setTarget('');
      await reload();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
    }
  };

  return (
    <Screen onRefresh={reload} refreshing={loading}>
      <Muted>Goals help you track progress. All your money stays in one investment.</Muted>
      {data?.goals.map((g) => (
        <Card key={g.id}>
          <H2>{g.name}</H2>
          <Row
            label={`${g.progress.percent}% of ${g.target.display}`}
            value={g.progress.reached ? 'Reached 🎉' : g.progress.value.display}
          />
          <Button
            title="Remove"
            variant="secondary"
            onPress={async () => {
              await api.del(`/v1/goals/${g.id}`);
              await reload();
            }}
          />
        </Card>
      ))}
      <Card>
        <H2>New goal</H2>
        <Field
          label="Name"
          value={name}
          onChangeText={setName}
          placeholder="School fees"
          testID="goal-name"
        />
        <Field
          label="Target (US$)"
          value={target}
          onChangeText={setTarget}
          keyboardType="decimal-pad"
          placeholder="100"
          testID="goal-target"
        />
        <ErrorText>{error}</ErrorText>
        <Button
          title="Add goal"
          onPress={add}
          disabled={!name.trim() || !target}
          testID="goal-add"
        />
      </Card>
    </Screen>
  );
}
