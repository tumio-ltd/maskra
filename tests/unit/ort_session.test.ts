import * as ort from 'onnxruntime-node';
import { describe, expect, it, vi } from 'vitest';
import {
  createDummyTensor,
  OrtSessionManager,
  warmupSession,
} from '../../src/core/ocr/ort_session.js';

describe('WP-102.3 Dummy Tensor Warmup & Cold Start Reduction (<250ms)', () => {
  describe('createDummyTensor', () => {
    it('should create a valid zero-filled float32 tensor with specified shape', () => {
      const tensor = createDummyTensor([1, 3, 64, 64]);
      expect(tensor.type).toBe('float32');
      expect(tensor.dims).toEqual([1, 3, 64, 64]);
      expect(tensor.size).toBe(1 * 3 * 64 * 64);

      const data = tensor.data as Float32Array;
      expect(data[0]).toBe(0);
      expect(data[tensor.size - 1]).toBe(0);
    });

    it('should create int64 tensor when requested', () => {
      const tensor = createDummyTensor([1, 10], 'int64');
      expect(tensor.type).toBe('int64');
      expect(tensor.dims).toEqual([1, 10]);
      expect(tensor.size).toBe(10);
    });
  });

  describe('warmupSession', () => {
    it('should feed dummy tensors to all session input names and return warmed=true', async () => {
      const mockRun = vi.fn().mockImplementation(async (feeds: Record<string, ort.Tensor>) => {
        expect(feeds['input_ids']).toBeDefined();
        expect(feeds['input_ids'].dims).toEqual([1, 3, 64, 64]);
        return { output: createDummyTensor([1, 10]) };
      });

      const mockSession = {
        inputNames: ['input_ids'],
        outputNames: ['output'],
        run: mockRun,
      } as unknown as ort.InferenceSession;

      const result = await warmupSession(mockSession, 'test_det', [1, 3, 64, 64]);

      expect(mockRun).toHaveBeenCalledTimes(1);
      expect(result.warmed).toBe(true);
      expect(result.sessionName).toBe('test_det');
      expect(result.inputNames).toEqual(['input_ids']);
      expect(result.outputNames).toEqual(['output']);
      expect(result.durationMs).toBeGreaterThanOrEqual(0);
    });

    it('should handle shape mismatch gracefully without throwing uncaught errors', async () => {
      const mockRun = vi.fn().mockRejectedValue(new Error('Invalid dimensions'));

      const mockSession = {
        inputNames: ['image'],
        outputNames: ['preds'],
        run: mockRun,
      } as unknown as ort.InferenceSession;

      const result = await warmupSession(mockSession, 'failing_session');

      expect(result.warmed).toBe(false);
      expect(result.sessionName).toBe('failing_session');
    });
  });

  describe('OrtSessionManager Warmup Lifecycle', () => {
    it('should track warmed status and warmup duration in SessionInfo', async () => {
      const manager = new OrtSessionManager();

      // Mock ort.InferenceSession.create
      const mockSession = {
        inputNames: ['x'],
        outputNames: ['y'],
        run: vi.fn().mockResolvedValue({ y: createDummyTensor([1, 10]) }),
      } as unknown as ort.InferenceSession;

      const createSpy = vi.spyOn(ort.InferenceSession, 'create').mockResolvedValue(mockSession);

      const info = await manager.loadSession('mock_det', 'dummy_model.onnx', {
        warmup: true,
      });

      expect(info.warmed).toBe(true);
      expect(info.warmupDurationMs).toBeGreaterThanOrEqual(0);
      expect(manager.activeSessionsCount).toBe(1);

      createSpy.mockRestore();
    });
  });

  describe('WP-102.4 Session Lifecycle & dispose() Memory Deconstruction', () => {
    it('should manage individual session release correctly', async () => {
      const manager = new OrtSessionManager();
      const mockSession = {
        inputNames: ['x'],
        outputNames: ['y'],
        run: vi.fn().mockResolvedValue({}),
      } as unknown as ort.InferenceSession;

      const createSpy = vi.spyOn(ort.InferenceSession, 'create').mockResolvedValue(mockSession);

      await manager.loadSession('session_1', 'model1.onnx', { warmup: false });
      await manager.loadSession('session_2', 'model2.onnx', { warmup: false });
      expect(manager.activeSessionsCount).toBe(2);

      const released1 = await manager.releaseSession('session_1');
      expect(released1).toBe(true);
      expect(manager.activeSessionsCount).toBe(1);
      expect(manager.getSession('session_1')).toBeUndefined();

      const releasedNonExistent = await manager.releaseSession('non_existent');
      expect(releasedNonExistent).toBe(false);

      createSpy.mockRestore();
    });

    it('should dispose all sessions, set disposed=true, and clear heap references', async () => {
      const manager = new OrtSessionManager();
      const mockSession = {
        inputNames: ['x'],
        outputNames: ['y'],
        run: vi.fn().mockResolvedValue({}),
      } as unknown as ort.InferenceSession;

      const createSpy = vi.spyOn(ort.InferenceSession, 'create').mockResolvedValue(mockSession);

      await manager.loadSession('session_a', 'model_a.onnx', { warmup: false });
      await manager.loadSession('session_b', 'model_b.onnx', { warmup: false });
      expect(manager.activeSessionsCount).toBe(2);
      expect(manager.disposed).toBe(false);

      await manager.dispose();

      expect(manager.disposed).toBe(true);
      expect(manager.activeSessionsCount).toBe(0);
      expect(manager.getSession('session_a')).toBeUndefined();

      // Idempotency: calling dispose again should not throw
      await expect(manager.dispose()).resolves.toBeUndefined();

      // Attempting to load session after dispose must reject
      await expect(manager.loadSession('session_c', 'model_c.onnx')).rejects.toThrow(
        /OrtSessionManager has been disposed/
      );

      createSpy.mockRestore();
    });
  });
});
