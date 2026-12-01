import * as WebBrowser from 'expo-web-browser';
import { Button, Card, Disclosure, ErrorText, H2, Muted, Row, Screen } from '../components/ui';
import { shortDate } from '../lib/format';
import { useSession } from '../lib/session';
import type { FundInfo } from '../lib/types';
import { useLoad } from '../lib/use-load';

export default function FundScreen() {
  const { api } = useSession();
  const { data: f, error } = useLoad(() => api.get<FundInfo>('/v1/fund'), 'fund');
  if (!f)
    return (
      <Screen>
        <ErrorText>{error}</ErrorText>
      </Screen>
    );
  return (
    <Screen>
      <Card testID="fund-info">
        <H2>{f.name}</H2>
        <Row label="Fund manager" value={f.manager} />
        <Row label="Licence number" value={f.licenceNumber} />
        <Row label="Custodian (holds the money)" value={f.custodian} />
        {f.latestPrice ? (
          <Row
            label={`Unit price (${shortDate(f.latestPrice.priceDate)})`}
            value={f.latestPrice.pricePerUnit}
          />
        ) : null}
      </Card>
      <Card>
        <H2>{f.historicalReturns.label}</H2>
        {f.historicalReturns.periods.map((p) => (
          <Row
            key={p.days}
            label={`Last ${p.days} days`}
            value={p.returnPct === null ? '—' : `${p.returnPct}%`}
          />
        ))}
        <Disclosure>{f.riskDisclosure}</Disclosure>
      </Card>
      <Card testID="fund-fees">
        <H2>Fees</H2>
        <Muted>{f.fees}</Muted>
      </Card>
      <Muted>Withdrawals are paid {f.withdrawalServiceLevel}.</Muted>
      <Button
        title="Fund documents"
        variant="secondary"
        onPress={() => WebBrowser.openBrowserAsync(f.documentsUrl)}
      />
    </Screen>
  );
}
