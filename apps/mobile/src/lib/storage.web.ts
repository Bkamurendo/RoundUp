import type { TokenStore } from './api-client';

/**
 * Web build (used for automated tests and demos only): expo-secure-store has no web support, so
 * tokens are kept in sessionStorage — cleared when the tab closes.
 */
export const tokenStore: TokenStore = {
  get: async (k) => globalThis.sessionStorage?.getItem(k) ?? null,
  set: async (k, v) => globalThis.sessionStorage?.setItem(k, v),
  remove: async (k) => globalThis.sessionStorage?.removeItem(k),
};
