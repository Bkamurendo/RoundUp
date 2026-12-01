import * as SecureStore from 'expo-secure-store';
import type { TokenStore } from './api-client';

/** Android/iOS: tokens and the device id live in the OS keystore (expo-secure-store). */
export const tokenStore: TokenStore = {
  get: (k) => SecureStore.getItemAsync(k),
  set: (k, v) => SecureStore.setItemAsync(k, v),
  remove: (k) => SecureStore.deleteItemAsync(k),
};
