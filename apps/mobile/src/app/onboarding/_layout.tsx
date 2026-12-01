import { Stack } from 'expo-router';
import { colors } from '../../components/ui';

export default function OnboardingLayout() {
  return (
    <Stack
      screenOptions={{
        headerTintColor: colors.accent,
        headerBackVisible: false,
        contentStyle: { backgroundColor: colors.bg },
      }}
    />
  );
}
