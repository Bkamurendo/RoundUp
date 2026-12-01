import { type ErrorBoundaryProps, Stack, usePathname } from 'expo-router';
import { useEffect } from 'react';
import { StatusBar } from 'expo-status-bar';
import { ActivityIndicator, Text, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Button, colors } from '../components/ui';
import { reportError, setCrashRoute } from '../lib/crash';
import { SessionProvider, useSession } from '../lib/session';

/**
 * Shown when a screen throws while rendering. The error is reported (no personal data) and the
 * user can try again; their money is unaffected.
 */
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  useEffect(() => {
    void reportError(error, false);
  }, [error]);
  return (
    <View
      style={{
        flex: 1,
        justifyContent: 'center',
        padding: 24,
        gap: 16,
        backgroundColor: colors.bg,
      }}
    >
      <Text style={{ fontSize: 20, fontWeight: '700', color: colors.text }}>
        Something went wrong
      </Text>
      <Text style={{ fontSize: 16, color: colors.muted }}>
        This screen couldn't load. Your money and settings are safe. We've been told about the
        problem.
      </Text>
      <Button title="Try again" onPress={() => void retry()} testID="error-retry" />
    </View>
  );
}

function RootNavigator() {
  const { loading, signedIn } = useSession();
  const pathname = usePathname();
  useEffect(() => setCrashRoute(pathname), [pathname]);
  if (loading) {
    return (
      <View
        style={{
          flex: 1,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: colors.bg,
        }}
      >
        <ActivityIndicator color={colors.accent} />
      </View>
    );
  }
  return (
    <Stack
      screenOptions={{
        headerTintColor: colors.accent,
        contentStyle: { backgroundColor: colors.bg },
      }}
    >
      <Stack.Screen name="index" options={{ headerShown: false }} />
      <Stack.Protected guard={!signedIn}>
        <Stack.Screen name="(auth)" options={{ headerShown: false }} />
      </Stack.Protected>
      <Stack.Protected guard={signedIn}>
        <Stack.Screen name="onboarding" options={{ headerShown: false }} />
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="withdraw" options={{ title: 'Withdraw' }} />
        <Stack.Screen name="fund" options={{ title: 'About the fund' }} />
      </Stack.Protected>
    </Stack>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <SessionProvider>
        <StatusBar style="dark" />
        <RootNavigator />
      </SessionProvider>
    </SafeAreaProvider>
  );
}
