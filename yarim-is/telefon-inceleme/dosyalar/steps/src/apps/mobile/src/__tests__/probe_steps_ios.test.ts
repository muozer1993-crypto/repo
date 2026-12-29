/* eslint-disable import/first */
/**
 * REVIEW PROBE (not part of the repo): the iPhone branch of stepPermissionToAsk()
 * beside requestStepPermission() and getStepAvailability(), over a fake
 * CMPedometer authorisation (expo-sensors ios/EXMotionPermissionRequester.m:
 * authorized -> granted, denied/restricted -> denied, notDetermined -> undetermined).
 */

jest.mock('react-native/Libraries/Utilities/Platform', () => ({
  __esModule: true,
  default: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios ?? o.default },
}));

const mockIphone = { sensor: true, motion: 'undetermined' as 'undetermined' | 'granted' | 'denied', say: 'yes' as 'yes' | 'no', prompts: 0 };

jest.mock('expo-sensors', () => ({
  Pedometer: {
    isAvailableAsync: jest.fn(async () => mockIphone.sensor),
    getPermissionsAsync: jest.fn(async () => ({ status: mockIphone.motion, canAskAgain: mockIphone.motion !== 'denied' })),
    requestPermissionsAsync: jest.fn(async () => {
      if (mockIphone.motion === 'undetermined') {
        mockIphone.prompts += 1;
        mockIphone.motion = mockIphone.say === 'yes' ? 'granted' : 'denied';
      }
      return { status: mockIphone.motion, canAskAgain: mockIphone.motion !== 'denied' };
    }),
    watchStepCount: jest.fn(() => ({ remove: jest.fn() })),
    getStepCountAsync: jest.fn(async () => ({ steps: 0 })),
  },
}));

jest.mock('react-native-health-connect', () => {
  throw new Error('not on an iPhone');
});
jest.mock('expo-application', () => ({ __esModule: true, nativeApplicationVersion: '1.1.1' }));

import { getStepAvailability, requestStepPermission, stepPermissionToAsk } from '@/services/steps.native';

it('walks the iPhone states', async () => {
  const out: unknown[] = [];
  for (const sensor of [true, false])
    for (const motion of ['undetermined', 'granted', 'denied'] as const)
      for (const say of ['yes', 'no'] as const) {
        Object.assign(mockIphone, { sensor, motion, say, prompts: 0 });
        const before = await stepPermissionToAsk();
        const availabilityBefore = await getStepAvailability();
        let granted: boolean | null = null;
        if (before === 'steps') granted = await requestStepPermission();
        const after = await stepPermissionToAsk();
        out.push({
          sensor,
          motion,
          say,
          before,
          card: availabilityBefore.available ? 'on' : 'off:' + availabilityBefore.reason,
          toast: granted === null ? null : granted ? 'İzin alındı' : 'İzin verilmedi',
          prompts: mockIphone.prompts,
          after,
          flag: granted === true && after === 'steps' ? 'YES-BUT-BUTTON-STAYS' : granted === false && after !== 'steps' ? 'NO-BUT-BUTTON-GONE' : '',
        });
      }
  console.log('PROBE IOS ' + JSON.stringify(out, null, 0));
});

it('a pedometer that throws keeps the button', async () => {
  const { Pedometer } = require('expo-sensors') as { Pedometer: { isAvailableAsync: jest.Mock } };
  Pedometer.isAvailableAsync.mockRejectedValueOnce(new Error('boom'));
  console.log('PROBE IOS throw -> ' + JSON.stringify(await stepPermissionToAsk()));
});
