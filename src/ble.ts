import { LennoxSystem } from 'lennoxapi';

/**
 * BLE (Bluetooth) device support for S40 remote room sensors.
 *
 * The lennoxapi library requests the /ble data path but does not parse it, so the
 * plugin intercepts the system's messages and parses the `ble` payload itself.
 * Parsing follows PeteRager/lennoxs30api (lennox_ble.py).
 */

/** commStatus value meaning the device is communicating */
export const BLE_COMMSTATUS_AVAILABLE = 'active';
/** Value of an input's companion status input meaning the reading is valid */
export const BLE_STATUS_INPUT_AVAILABLE = '0';

/** Input IDs reported by room sensors (model 22V25) */
export const BLE_INPUT_TEMPERATURE = 4050;
export const BLE_INPUT_TEMPERATURE_STATUS = 4051;
export const BLE_INPUT_HUMIDITY = 4052;
export const BLE_INPUT_HUMIDITY_STATUS = 4053;
export const BLE_INPUT_BATTERY = 4054;
export const BLE_INPUT_BATTERY_STATUS = 4055;

// Feature IDs in device.config.features
const FID_MODEL_NUMBER = 3000;
const FID_SERIAL_NUMBER = 3001;
const FID_SOFTWARE_VERSION = 3003;

export interface BleInput {
  id: number;
  name: string | null;
  unit: string | null;
  value: string | null;
}

export class BleDevice {
  deviceType: string | null = null;
  deviceName: string | null = null;
  modelNumber: string | null = null;
  serialNumber: string | null = null;
  softwareVersion: string | null = null;
  commStatus: string | null = null;
  readonly inputs = new Map<number, BleInput>();
  private readonly listeners: Array<() => void> = [];

  constructor(public readonly id: number) {}

  onUpdate(listener: () => void): void {
    this.listeners.push(listener);
  }

  notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  getInput(id: number): BleInput | undefined {
    return this.inputs.get(id);
  }

  /** True when the input exists and its companion status input (if any) reports valid */
  isInputValid(id: number, statusId?: number): boolean {
    const input = this.inputs.get(id);
    if (!input || input.value === null || input.value === '') {
      return false;
    }
    if (statusId !== undefined) {
      const status = this.inputs.get(statusId);
      if (status && status.value !== BLE_STATUS_INPUT_AVAILABLE) {
        return false;
      }
    }
    return true;
  }

  get isCommunicating(): boolean {
    return this.commStatus === BLE_COMMSTATUS_AVAILABLE;
  }

  /** A remote room sensor with enough config to create an accessory */
  get isReadyRoomSensor(): boolean {
    return this.deviceType !== 'tstat' &&
      this.deviceName !== null &&
      this.modelNumber !== null &&
      this.inputs.has(BLE_INPUT_TEMPERATURE);
  }

  /** Apply a `device` object from the ble payload; returns true if anything changed */
  update(device: Record<string, unknown>): boolean {
    let changed = false;
    const set = <K extends 'deviceType' | 'deviceName' | 'modelNumber' | 'serialNumber' | 'softwareVersion' | 'commStatus'>(
      key: K, value: unknown,
    ) => {
      if (typeof value === 'string' && this[key] !== value) {
        this[key] = value;
        changed = true;
      }
    };

    set('deviceType', device.deviceType);
    set('deviceName', device.deviceName);

    const devStatus = device.devStatus as Record<string, unknown> | undefined;
    if (devStatus) {
      set('commStatus', devStatus.commStatus);
      const inputsStatus = Array.isArray(devStatus.inputsStatus) ? devStatus.inputsStatus : [];
      for (const entry of inputsStatus as Array<Record<string, unknown>>) {
        const status = entry?.status as Record<string, unknown> | undefined;
        if (!status || typeof status.vid !== 'number' || status.vid === 0) {
          continue;
        }
        let input = this.inputs.get(status.vid);
        if (!input) {
          input = { id: status.vid, name: null, unit: null, value: null };
          this.inputs.set(status.vid, input);
          changed = true;
        }
        if (typeof status.name === 'string' && input.name !== status.name) {
          input.name = status.name;
          changed = true;
        }
        if (typeof status.unit === 'string' && input.unit !== status.unit) {
          input.unit = status.unit;
          changed = true;
        }
        const values = status.values as Array<Record<string, unknown>> | undefined;
        const value = values?.[0]?.value;
        if (typeof value === 'string' && input.value !== value) {
          input.value = value;
          changed = true;
        }
      }
    }

    const config = device.config as Record<string, unknown> | undefined;
    const features = Array.isArray(config?.features) ? config!.features : [];
    for (const entry of features as Array<Record<string, unknown>>) {
      const feature = entry?.feature as Record<string, unknown> | undefined;
      const values = feature?.values as Array<Record<string, unknown>> | undefined;
      const value = values?.[0]?.value;
      switch (feature?.fid) {
        case FID_MODEL_NUMBER: set('modelNumber', value); break;
        case FID_SERIAL_NUMBER: set('serialNumber', value); break;
        case FID_SOFTWARE_VERSION: set('softwareVersion', value); break;
      }
    }

    return changed;
  }
}

/**
 * Tracks BLE devices for one Lennox system.
 */
export class BleTracker {
  readonly devices = new Map<number, BleDevice>();
  private readonly deviceListeners: Array<(device: BleDevice) => void> = [];

  /**
   * Wrap the system's processMessage so `ble` payloads are parsed.
   * Must be installed before subscribe() so the initial data dump is captured.
   */
  attach(system: LennoxSystem): void {
    const original = system.processMessage.bind(system);
    system.processMessage = (data: Record<string, unknown>) => {
      original(data);
      if (data && typeof data.ble === 'object' && data.ble !== null) {
        this.process(data.ble as Record<string, unknown>);
      }
    };
  }

  /** Called for each device after it changes, including the first time it is seen */
  onDeviceUpdated(listener: (device: BleDevice) => void): void {
    this.deviceListeners.push(listener);
  }

  process(ble: Record<string, unknown>): void {
    const devices = Array.isArray(ble.devices) ? ble.devices : [];
    for (const entry of devices as Array<Record<string, unknown>>) {
      const device = entry?.device as Record<string, unknown> | undefined;
      if (!device || typeof device.wdn !== 'number' || device.wdn === 0) {
        continue;
      }
      let bleDevice = this.devices.get(device.wdn);
      if (!bleDevice) {
        bleDevice = new BleDevice(device.wdn);
        this.devices.set(device.wdn, bleDevice);
      }
      if (bleDevice.update(device)) {
        bleDevice.notify();
        for (const listener of this.deviceListeners) {
          listener(bleDevice);
        }
      }
    }
  }
}

/** Convert a BLE temperature reading to Celsius, rounded to 0.1 */
export function bleTemperatureToCelsius(value: string, unit: string | null): number | null {
  const n = parseFloat(value);
  if (!Number.isFinite(n)) {
    return null;
  }
  // Thermostat reports unit as "Fahreheit" (sic)
  const c = unit && unit.toLowerCase().startsWith('f') ? (n - 32) * 5 / 9 : n;
  return Math.round(c * 10) / 10;
}
