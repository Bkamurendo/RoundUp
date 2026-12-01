import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import type { ApiClient } from './api-client';
import { pushPlan } from './push-plan';
import { tokenStore } from './storage';

const ASKED = 'rup.push.asked';

/** Show notifications that arrive while the app is open (as a banner, without sound). */
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
});

function projectId(): string | undefined {
  const extra = Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined;
  return extra?.eas?.projectId ?? Constants.easConfig?.projectId ?? undefined;
}

/**
 * Ask for notification permission once (after onboarding), then register this install's Expo
 * push token with the API. Never throws: without push the user simply gets SMS.
 */
export async function setUpPush(api: ApiClient): Promise<void> {
  try {
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('default', {
        name: 'Account updates',
        importance: Notifications.AndroidImportance.DEFAULT,
      });
    }
    let perm = await Notifications.getPermissionsAsync();
    const plan = pushPlan({
      isDevice: Device.isDevice,
      permission: perm.status,
      canAskAgain: perm.canAskAgain,
      askedBefore: (await tokenStore.get(ASKED)) !== null,
      projectId: projectId(),
    });
    if (plan.action === 'skip') return;
    if (plan.action === 'ask-permission') {
      await tokenStore.set(ASKED, '1');
      perm = await Notifications.requestPermissionsAsync();
      if (perm.status !== 'granted') return;
    }
    const id = projectId();
    if (!id) return;
    const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId: id });
    await api.put('/v1/me/push-token', { token });
  } catch {
    // Push is optional: SMS still works.
  }
}

/** Stop pushes to this phone (sign-out). Best effort. */
export async function tearDownPush(api: ApiClient): Promise<void> {
  try {
    await api.del('/v1/me/push-token');
  } catch {
    // Signed out anyway; the token is dropped when the push service reports it unused.
  }
}
