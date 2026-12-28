import * as Device from 'expo-device';

/** Redmi and POCO phones usually report Xiaomi as the manufacturer; the brand covers the rest. */
export function isXiaomi(): boolean {
  return /xiaomi|redmi|poco/i.test(`${Device.manufacturer ?? ''} ${Device.brand ?? ''}`);
}
