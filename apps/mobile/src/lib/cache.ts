import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Last-good copies of small read-only screens (home, activity) so the app still shows something
 * useful offline or on a flaky connection. Never used for tokens or anything sensitive.
 */
const PREFIX = 'rup.cache.';

export async function readCache<T>(key: string): Promise<{ value: T; savedAt: string } | null> {
  try {
    const raw = await AsyncStorage.getItem(PREFIX + key);
    return raw ? (JSON.parse(raw) as { value: T; savedAt: string }) : null;
  } catch {
    return null;
  }
}

export async function writeCache<T>(key: string, value: T): Promise<void> {
  try {
    await AsyncStorage.setItem(
      PREFIX + key,
      JSON.stringify({ value, savedAt: new Date().toISOString() }),
    );
  } catch {
    /* cache is best-effort */
  }
}

export async function clearCache(): Promise<void> {
  const keys = (await AsyncStorage.getAllKeys()).filter((k) => k.startsWith(PREFIX));
  await AsyncStorage.multiRemove(keys);
}
