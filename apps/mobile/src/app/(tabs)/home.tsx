import { router } from 'expo-router';
import {
  Button,
  Card,
  Disclosure,
  ErrorText,
  H2,
  Muted,
  Notice,
  Row,
  Screen,
} from '../../components/ui';
import { dateTime, shortDate } from '../../lib/format';
import { useSession } from '../../lib/session';
import type { Portfolio, Summary } from '../../lib/types';
import { useLoad } from '../../lib/use-load';

export default function HomeScreen() {
  const { api } = useSession();
  const { data, error, loading, reload, offlineSince } = useLoad(async () => {
    const [portfolio, summary] = await Promise.all([
      api.get<Portfolio>('/v1/portfolio'),
      api.get<Summary>('/v1/roundups/summary'),
    ]);
    return { portfolio, summary };
  }, 'home');
  const p = data?.portfolio;
  const s = data?.summary;
  return (
    <Screen onRefresh={reload} refreshing={loading}>
      {offlineSince ? (
        <Notice tone="warn">Offline — showing figures from {dateTime(offlineSince)}.</Notice>
      ) : (
        <ErrorText>{data ? null : error}</ErrorText>
      )}
      {p ? (
        <Card testID="portfolio">
          <Muted>Your investment</Muted>
          <H2 testID="portfolio-value">{p.value.display}</H2>
          <Row label="Units" value={p.units} testID="portfolio-units" />
          <Row label="You put in" value={p.invested.display} />
          <Row label="Gain / loss" value={p.gainLoss.display} testID="portfolio-gain" />
          {p.inTransitToFund.cents > 0 ? (
            <Row label="On its way to the fund" value={p.inTransitToFund.display} />
          ) : null}
          {p.price ? (
            <Muted>
              Unit price {p.price.pricePerUnit} on {shortDate(p.price.priceDate)} · {p.fund.name}
            </Muted>
          ) : null}
          <Disclosure>
            {p.gainLoss.label}. {p.riskDisclosure}
          </Disclosure>
        </Card>
      ) : null}
      {s ? (
        <Card testID="this-week">
          <H2>This week</H2>
          <Row label="Round-ups so far" value={s.thisWeekPendingDisplay} testID="week-pending" />
          <Row label="Count" value={String(s.thisWeekRoundUps)} />
          <Row label="Weekly limit left" value={s.capRemainingDisplay} />
          <Row
            label="Next investment"
            value={`${s.nextSweepEstimateDisplay} · ${dateTime(s.nextSweepAt)}`}
          />
          {s.paused ? <Notice tone="warn">Round-ups are paused.</Notice> : null}
        </Card>
      ) : null}
      <Button
        title="Withdraw"
        onPress={() => router.push('/withdraw')}
        variant="secondary"
        testID="go-withdraw"
      />
      <Button title="About the fund" onPress={() => router.push('/fund')} variant="secondary" />
    </Screen>
  );
}
