// Plain settings and Morrow's list live in AsyncStorage. Keys and the Google sign-in live in the
// iPhone's keychain (SecureStore), never in plain storage.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';

export async function readJson(key, fallback) {
  try {
    const v = await AsyncStorage.getItem(key);
    return v ? JSON.parse(v) : fallback;
  } catch {
    return fallback;
  }
}
export const writeJson = (key, value) => AsyncStorage.setItem(key, JSON.stringify(value));
export const removeKeys = (keys) => AsyncStorage.multiRemove(keys);

const OPTS = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
export async function readSecret(key) {
  try { return (await SecureStore.getItemAsync(key, OPTS)) || ''; } catch { return ''; }
}
export async function writeSecret(key, value) {
  if (value) await SecureStore.setItemAsync(key, value, OPTS);
  else await SecureStore.deleteItemAsync(key, OPTS).catch(() => {});
}
