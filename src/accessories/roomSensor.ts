import { Service, PlatformAccessory, CharacteristicValue } from 'homebridge';

import { LennoxS30Platform } from '../platform';
import {
  BleDevice,
  bleTemperatureToCelsius,
  BLE_INPUT_TEMPERATURE,
  BLE_INPUT_TEMPERATURE_STATUS,
  BLE_INPUT_HUMIDITY,
  BLE_INPUT_HUMIDITY_STATUS,
  BLE_INPUT_BATTERY,
  BLE_INPUT_BATTERY_STATUS,
} from '../ble';

const LOW_BATTERY_PERCENT = 20;

/**
 * RoomSensorAccessory - Exposes an S40 remote room sensor (BLE) as HomeKit
 * Temperature, Humidity and Battery services.
 */
export class RoomSensorAccessory {
  private readonly temperatureService: Service;
  private readonly humidityService: Service | null = null;
  private readonly batteryService: Service | null = null;

  constructor(
    private readonly platform: LennoxS30Platform,
    private readonly accessory: PlatformAccessory,
    private readonly device: BleDevice,
  ) {
    const { Service: S, Characteristic: C } = this.platform;
    const name = this.device.deviceName ?? `Sensor ${this.device.id}`;

    this.accessory.getService(S.AccessoryInformation)!
      .setCharacteristic(C.Manufacturer, 'Lennox')
      .setCharacteristic(C.Model, this.device.modelNumber ?? 'Room Sensor')
      .setCharacteristic(C.SerialNumber, this.device.serialNumber ?? String(this.device.id))
      .setCharacteristic(C.FirmwareRevision, this.device.softwareVersion ?? '0');

    this.temperatureService = this.accessory.getService(S.TemperatureSensor) ||
      this.accessory.addService(S.TemperatureSensor);
    this.temperatureService.setCharacteristic(C.Name, `${name} Temperature`);
    this.temperatureService.getCharacteristic(C.CurrentTemperature)
      .setProps({ minValue: -40, maxValue: 100 })
      .onGet(() => this.require(this.getTemperature()));

    if (this.device.inputs.has(BLE_INPUT_HUMIDITY)) {
      this.humidityService = this.accessory.getService(S.HumiditySensor) ||
        this.accessory.addService(S.HumiditySensor);
      this.humidityService.setCharacteristic(C.Name, `${name} Humidity`);
      this.humidityService.getCharacteristic(C.CurrentRelativeHumidity)
        .onGet(() => this.require(this.getHumidity()));
    }

    if (this.device.inputs.has(BLE_INPUT_BATTERY)) {
      this.batteryService = this.accessory.getService(S.Battery) ||
        this.accessory.addService(S.Battery);
      this.batteryService.setCharacteristic(C.ChargingState, C.ChargingState.NOT_CHARGEABLE);
      this.batteryService.getCharacteristic(C.BatteryLevel)
        .onGet(() => this.require(this.getBattery()));
      this.batteryService.getCharacteristic(C.StatusLowBattery)
        .onGet(() => this.getLowBattery());
    }

    this.updateCharacteristics();
    this.device.onUpdate(() => this.updateCharacteristics());
  }

  /** Throw "No Response" to HomeKit when a reading is unavailable */
  private require(value: number | null): CharacteristicValue {
    if (value === null) {
      throw new this.platform.api.hap.HapStatusError(this.platform.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    }
    return value;
  }

  private updateCharacteristics(): void {
    const C = this.platform.Characteristic;

    const temperature = this.getTemperature();
    this.setStatus(this.temperatureService, temperature !== null);
    if (temperature !== null) {
      this.temperatureService.updateCharacteristic(C.CurrentTemperature, temperature);
    }

    if (this.humidityService) {
      const humidity = this.getHumidity();
      this.setStatus(this.humidityService, humidity !== null);
      if (humidity !== null) {
        this.humidityService.updateCharacteristic(C.CurrentRelativeHumidity, humidity);
      }
    }

    if (this.batteryService) {
      const battery = this.getBattery();
      if (battery !== null) {
        this.batteryService.updateCharacteristic(C.BatteryLevel, battery);
      }
      this.batteryService.updateCharacteristic(C.StatusLowBattery, this.getLowBattery());
    }
  }

  private setStatus(service: Service, valid: boolean): void {
    const C = this.platform.Characteristic;
    service.updateCharacteristic(C.StatusActive, valid);
    service.updateCharacteristic(C.StatusFault, valid ? C.StatusFault.NO_FAULT : C.StatusFault.GENERAL_FAULT);
  }

  private readNumber(inputId: number, statusId: number): number | null {
    if (!this.device.isCommunicating || !this.device.isInputValid(inputId, statusId)) {
      return null;
    }
    const n = parseFloat(this.device.getInput(inputId)!.value!);
    return Number.isFinite(n) ? n : null;
  }

  getTemperature(): number | null {
    if (!this.device.isCommunicating || !this.device.isInputValid(BLE_INPUT_TEMPERATURE, BLE_INPUT_TEMPERATURE_STATUS)) {
      return null;
    }
    const input = this.device.getInput(BLE_INPUT_TEMPERATURE)!;
    return bleTemperatureToCelsius(input.value!, input.unit);
  }

  getHumidity(): number | null {
    const n = this.readNumber(BLE_INPUT_HUMIDITY, BLE_INPUT_HUMIDITY_STATUS);
    return n === null ? null : Math.min(100, Math.max(0, Math.round(n)));
  }

  getBattery(): number | null {
    const n = this.readNumber(BLE_INPUT_BATTERY, BLE_INPUT_BATTERY_STATUS);
    return n === null ? null : Math.min(100, Math.max(0, Math.round(n)));
  }

  getLowBattery(): CharacteristicValue {
    const C = this.platform.Characteristic;
    const battery = this.getBattery();
    return battery !== null && battery < LOW_BATTERY_PERCENT
      ? C.StatusLowBattery.BATTERY_LEVEL_LOW
      : C.StatusLowBattery.BATTERY_LEVEL_NORMAL;
  }
}
