import { Stack } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator } from 'react-native';
import { Button, H1, Muted, Screen, colors } from '../../components/ui';
import { useSession } from '../../lib/session';

/** Waits for the verification result: a few light checks, then the user can check again later. */
export default function KycPendingScreen() {
  const { kyc, goNext } = useSession();
  const [checking, setChecking] = useState(true);
  const tries = useRef(0);
  // goNext changes identity on every render; keep the latest in a ref so the timer isn't reset.
  const next = useRef(goNext);
  next.current = goNext;
  const review = kyc?.latestCase?.status === 'NEEDS_REVIEW';

  useEffect(() => {
    if (review) {
      setChecking(false);
      return;
    }
    const t = setInterval(() => {
      tries.current += 1;
      void next.current();
      if (tries.current >= 20) {
        clearInterval(t);
        setChecking(false);
      }
    }, 3000);
    return () => clearInterval(t);
  }, [review]);

  return (
    <Screen>
      <Stack.Screen options={{ title: 'Step 3 of 4 · Identity' }} />
      <H1>{review ? 'We are reviewing your details' : 'Checking your details…'}</H1>
      {checking ? <ActivityIndicator color={colors.accent} /> : null}
      <Muted>
        {review
          ? 'A person on our team will check your documents, usually within 1 working day. We will send you an SMS.'
          : 'This usually takes a few seconds.'}
      </Muted>
      <Button
        title="Check again"
        variant="secondary"
        onPress={() => void goNext()}
        testID="kyc-check"
      />
    </Screen>
  );
}
