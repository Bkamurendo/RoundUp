import { useState } from 'react';
import { Button, Card, ErrorText, Muted, Notice, Row, Screen } from '../../components/ui';
import { dateTime, statusLabel } from '../../lib/format';
import { useSession } from '../../lib/session';
import type { ActivityItem } from '../../lib/types';
import { useLoad } from '../../lib/use-load';

type Page = { items: ActivityItem[]; nextCursor: string | null };

export default function ActivityScreen() {
  const { api } = useSession();
  const { data, error, loading, reload, offlineSince } = useLoad(
    () => api.get<Page>('/v1/activity?limit=20'),
    'activity',
  );
  const [more, setMore] = useState<ActivityItem[]>([]);
  const [cursor, setCursor] = useState<string | null | undefined>(undefined);
  const next = cursor === undefined ? data?.nextCursor : cursor;

  const loadMore = async () => {
    if (!next) return;
    const page = await api.get<Page>(`/v1/activity?limit=20&cursor=${encodeURIComponent(next)}`);
    setMore((m) => [...m, ...page.items]);
    setCursor(page.nextCursor);
  };
  const items = [...(data?.items ?? []), ...more];

  return (
    <Screen
      onRefresh={() => {
        setMore([]);
        setCursor(undefined);
        void reload();
      }}
      refreshing={loading}
    >
      {offlineSince ? (
        <Notice tone="warn">Offline — showing your last activity.</Notice>
      ) : (
        <ErrorText>{data ? null : error}</ErrorText>
      )}
      {data && items.length === 0 ? (
        <Muted>Nothing yet. Your round-ups appear here after your next wallet payment.</Muted>
      ) : null}
      {items.map((i) => (
        <Card key={`${i.type}-${i.id}`} testID={`activity-${i.type}`}>
          <Row label={i.description} value={i.amountDisplay} />
          <Muted>
            {statusLabel(i.status)} · {dateTime(i.at)}
            {i.units ? ` · ${i.units} units` : ''}
          </Muted>
        </Card>
      ))}
      {next ? <Button title="Show more" variant="secondary" onPress={loadMore} /> : null}
    </Screen>
  );
}
