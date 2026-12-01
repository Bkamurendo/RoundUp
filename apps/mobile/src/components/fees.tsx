import { useSession } from '../lib/session';
import type { FundInfo } from '../lib/types';
import { useLoad } from '../lib/use-load';
import { Card, H2, Muted } from './ui';

/** Fees, shown before the first investment (link screen) and in settings (COMPLIANCE_SECURITY.md). */
export function FeesCard() {
  const { api } = useSession();
  const { data } = useLoad(() => api.get<FundInfo>('/v1/fund'), 'fund');
  if (!data) return null;
  return (
    <Card testID="fees">
      <H2>Fees</H2>
      <Muted>{data.fees}</Muted>
    </Card>
  );
}
