/* eslint-disable import/first */
/** REVIEW PROBE (not part of the repo): the error paths where the two functions could part ways. */
jest.mock('react-native/Libraries/Utilities/Platform', () => ({
  __esModule: true,
  default: { OS: 'android', select: (o: Record<string, unknown>) => o.android ?? o.default },
}));
jest.mock('expo-sensors', () => ({
  Pedometer: {
    isAvailableAsync: jest.fn(async () => true),
    getPermissionsAsync: jest.fn(async () => ({ status: 'undetermined', canAskAgain: true })),
    requestPermissionsAsync: jest.fn(async () => ({ status: 'granted', canAskAgain: true })),
    watchStepCount: jest.fn(() => ({ remove: jest.fn() })),
  },
}));
jest.mock('react-native-health-connect', () => ({
  SdkAvailabilityStatus: { SDK_UNAVAILABLE: 1, SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED: 2, SDK_AVAILABLE: 3 },
  getSdkStatus: jest.fn(async () => 1),
  initialize: jest.fn(async () => true),
  getGrantedPermissions: jest.fn(async () => []),
  requestPermission: jest.fn(async () => []),
  aggregateRecord: jest.fn(async () => ({ COUNT_TOTAL: 0, dataOrigins: [] })),
  openHealthConnectSettings: jest.fn(),
}));
jest.mock('expo-application', () => ({ __esModule: true, nativeApplicationVersion: '1.1.1' }));

import { Pedometer } from 'expo-sensors';
import * as HealthConnect from 'react-native-health-connect';

import { requestStepPermission, stepPermissionToAsk } from '@/services/steps.native';

const pedometer = Pedometer as unknown as Record<string, jest.Mock>;
const hc = HealthConnect as unknown as Record<string, jest.Mock>;

it('T1 the permission request itself throws', async () => {
  pedometer.requestPermissionsAsync.mockRejectedValueOnce(new Error('no activity'));
  const granted = await requestStepPermission();
  console.log('PROBE T1 ' + JSON.stringify({ toast: granted ? 'İzin alındı' : 'İzin verilmedi', after: await stepPermissionToAsk() }));
});

it('T2 the permission read throws on both sides', async () => {
  pedometer.getPermissionsAsync.mockRejectedValue(new Error('E_NO_PERMISSIONS'));
  const granted = await requestStepPermission();
  console.log('PROBE T2 ' + JSON.stringify({ toast: granted ? 'İzin alındı' : 'İzin verilmedi', after: await stepPermissionToAsk() }));
  pedometer.getPermissionsAsync.mockResolvedValue({ status: 'undetermined', canAskAgain: true });
});

it('T3 Health Connect is connected and holds steps, but its request throws; activity refused for good', async () => {
  pedometer.getPermissionsAsync.mockResolvedValue({ status: 'denied', canAskAgain: false });
  hc.getSdkStatus.mockResolvedValue(3);
  hc.getGrantedPermissions.mockResolvedValue([{ recordType: 'Steps', accessType: 'read' }]);
  hc.aggregateRecord.mockResolvedValue({ COUNT_TOTAL: 5000, dataOrigins: [] });
  hc.requestPermission.mockRejectedValueOnce(new Error('launcher not registered'));
  const before = await stepPermissionToAsk();
  const granted = await requestStepPermission();
  console.log('PROBE T3 ' + JSON.stringify({ before, toast: granted ? 'İzin alındı' : 'İzin verilmedi', after: await stepPermissionToAsk() }));
});
