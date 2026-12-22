/**
 * Vehicle Identifying PII (License Plate, VIN, Engine Number) Test Suite
 * Validates detection of Chinese license plates, 17-digit VINs, and engine numbers.
 * @module tests/unit/vehicle_pii.test
 */

import { describe, it, expect } from 'vitest';
import {
  detectPlateNumber,
  detectVIN,
  detectEngineNumber,
} from '../../src/core/pii/regex/vehicle.js';
import { RegexPiiEngine } from '../../src/core/pii/regex/engine.js';
import { PiiEntityType } from '../../src/core/types/pii.js';

describe('Vehicle Identifying Information (Quasi-PII) Detection Battery', () => {
  describe('License Plate Detection (detectPlateNumber)', () => {
    it('should accurately detect standard fuel vehicle license plate with hyphen', () => {
      const text = '机动车保单号牌号码：渝A-CX873，品牌型号：雅阁HG7200。';
      const entities = detectPlateNumber(text);

      expect(entities.length).toBeGreaterThanOrEqual(1);
      const plate = entities.find((e) => e.type === PiiEntityType.CUSTOM);
      expect(plate).toBeDefined();
      expect(plate!.text).toBe('渝A-CX873');
      expect(plate!.confidence).toBeGreaterThanOrEqual(0.97);
      expect(text.substring(plate!.startIdx, plate!.endIdx)).toBe('渝A-CX873');
    });

    it('should detect standard license plate without hyphen', () => {
      const text = '车辆号牌：京A88888，使用性质：非营运家庭自用。';
      const entities = detectPlateNumber(text);

      expect(entities.length).toBeGreaterThanOrEqual(1);
      const plate = entities.find((e) => e.text === '京A88888');
      expect(plate).toBeDefined();
      expect(plate!.type).toBe(PiiEntityType.CUSTOM);
    });

    it('should detect new energy green license plates (6-digit suffix)', () => {
      const text = '新能源纯电车型，车牌号码：粤BD12345，已投保机动车损失险。';
      const entities = detectPlateNumber(text);

      expect(entities.length).toBeGreaterThanOrEqual(1);
      const plate = entities.find((e) => e.text === '粤BD12345');
      expect(plate).toBeDefined();
      expect(plate!.type).toBe(PiiEntityType.CUSTOM);
    });

    it('should not false alarm on ordinary non-plate alphanumeric words', () => {
      const text = '产品方案编码：A-CX873，核保批单号：P20210901，车型A001。';
      const entities = detectPlateNumber(text);
      expect(entities.length).toBe(0);
    });
  });

  describe('17-Digit VIN Detection (detectVIN)', () => {
    it('should accurately detect standard 17-digit VIN with anchor', () => {
      const text = '车架号/车辆识别代号: LHGCP264498013448 发动机号: 8913450';
      const entities = detectVIN(text);

      expect(entities.length).toBeGreaterThanOrEqual(1);
      const vin = entities.find((e) => e.type === PiiEntityType.CUSTOM);
      expect(vin).toBeDefined();
      expect(vin!.text).toBe('LHGCP264498013448');
      expect(vin!.confidence).toBeGreaterThanOrEqual(0.95);
      expect(text.substring(vin!.startIdx, vin!.endIdx)).toBe('LHGCP264498013448');
    });

    it('should detect unanchored 17-digit VIN containing letters and digits', () => {
      const text = '查定检验单记录：LHGCP264498013448 该车初次登记日期2018-05-12。';
      const entities = detectVIN(text);

      expect(entities.length).toBeGreaterThanOrEqual(1);
      const vin = entities.find((e) => e.text === 'LHGCP264498013448');
      expect(vin).toBeDefined();
      expect(vin!.type).toBe(PiiEntityType.CUSTOM);
    });

    it('should not match 17-digit purely numeric numbers to avoid collision with bank/policy numbers', () => {
      const text = '业务批改流水号：12345678901234567 请留存备查。';
      const entities = detectVIN(text);
      expect(entities.length).toBe(0);
    });
  });

  describe('Engine Number Detection (detectEngineNumber)', () => {
    it('should accurately detect engine number anchored in vehicle policy', () => {
      const text = '厂牌型号：广汽本田，发动机号：8913450，核定载客：5人。';
      const entities = detectEngineNumber(text);

      expect(entities.length).toBeGreaterThanOrEqual(1);
      const engine = entities.find((e) => e.type === PiiEntityType.CUSTOM);
      expect(engine).toBeDefined();
      expect(engine!.text).toBe('8913450');
      expect(text.substring(engine!.startIdx, engine!.endIdx)).toBe('8913450');
    });
  });

  describe('Unified Regex Engine Vehicle Integration', () => {
    it('should detect both license plate, VIN, and engine number within unified engine', () => {
      const engine = new RegexPiiEngine();
      const text =
        '号牌号码: 渝A-CX873 车架号/车辆识别代号: LHGCP264498013448 发动机号: 8913450 投保人身份证: 510202197703060313';
      const results = engine.detectText(text);

      const plate = results.find((r) => r.type === PiiEntityType.CUSTOM && r.text.includes('渝A'));
      const vin = results.find((r) => r.type === PiiEntityType.CUSTOM && r.text.length === 17);
      const idCard = results.find((r) => r.type === PiiEntityType.ID_CARD);

      expect(plate).toBeDefined();
      expect(plate!.text).toBe('渝A-CX873');
      expect(vin).toBeDefined();
      expect(vin!.text).toBe('LHGCP264498013448');
      expect(idCard).toBeDefined();
      expect(idCard!.text).toBe('510202197703060313');
    });
  });
});
