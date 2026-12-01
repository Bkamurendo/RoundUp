import { Redirect } from 'expo-router';
import { useSession } from '../lib/session';

/** Entry: send the user to sign-in, their next onboarding step, or home. */
export default function Index() {
  const { signedIn, step } = useSession();
  if (!signedIn) return <Redirect href="/(auth)/phone" />;
  return <Redirect href={step ?? '/(tabs)/home'} />;
}
