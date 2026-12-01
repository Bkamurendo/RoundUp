import { Stack } from 'expo-router';
import { colors } from '../../components/ui';

export default function AuthLayout() {
  return (
    <Stack
      screenOptions={{
        headerTintColor: colors.accent,
        contentStyle: { backgroundColor: colors.bg },
      }}
    />
  );
}
