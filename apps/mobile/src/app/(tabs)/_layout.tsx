import { Redirect, Tabs } from 'expo-router';
import { colors } from '../../components/ui';
import { useSession } from '../../lib/session';

/** Text-only tab bar: no icon fonts or images to download. */
export default function TabsLayout() {
  const { step } = useSession();
  if (step && step !== '/(tabs)/home') return <Redirect href={step} />;
  return (
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: colors.accent,
        tabBarInactiveTintColor: colors.muted,
        tabBarIconStyle: { display: 'none' },
        tabBarLabelStyle: { fontSize: 14, fontWeight: '600' },
        headerTintColor: colors.text,
        sceneStyle: { backgroundColor: colors.bg },
      }}
    >
      <Tabs.Screen name="home" options={{ title: 'Home', tabBarButtonTestID: 'tab-home' }} />
      <Tabs.Screen
        name="activity"
        options={{ title: 'Activity', tabBarButtonTestID: 'tab-activity' }}
      />
      <Tabs.Screen name="goals" options={{ title: 'Goals', tabBarButtonTestID: 'tab-goals' }} />
      <Tabs.Screen
        name="settings"
        options={{ title: 'Settings', tabBarButtonTestID: 'tab-settings' }}
      />
      <Tabs.Screen name="help" options={{ title: 'Help', tabBarButtonTestID: 'tab-help' }} />
    </Tabs>
  );
}
