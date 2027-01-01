import { describe, it, expect } from 'vitest';
import {
  BALL_KICK_CARTRIDGE_ID,
  ballKickCartridgeManifest,
  CartridgeRegistry,
  createBallKickCartridgeAdapter,
  deserializeBallKickVectorPacket,
  serializeBallKickVectorPacket,
  validateBallKickVectorPacket,
  type BallKickVectorPacket,
} from './index';

describe('Ball-Kick DramaCast Cartridge Manifest & Vector Packets', () => {
  it('registers ballKickCartridgeManifest cleanly in CartridgeRegistry', () => {
    const registry = new CartridgeRegistry('0.1.0');
    const adapter = createBallKickCartridgeAdapter();

    registry.registerAdapter(adapter);
    expect(registry.has(BALL_KICK_CARTRIDGE_ID)).toBe(true);
    expect(ballKickCartridgeManifest.viewport.aspectRatio).toBe('9:16');
    expect(ballKickCartridgeManifest.supportsPresencePiP).toBe(true);
    expect(Object.isFrozen(ballKickCartridgeManifest)).toBe(true);

    const serialized = adapter.serializeStateSnapshot({
      kickId: 7,
      bounceIndex: 5,
      propBreakCostUsdCents: 12450,
      hazardBonkCount: 2,
      explosionRadiusCm: 320,
      comboActive: true,
      modifier: 'explosive',
    });
    for (const field of ballKickCartridgeManifest.telemetryFields) {
      expect(serialized).toHaveProperty(field.key);
    }

    const roundTripped = adapter.deserializeStateSnapshot(serialized);
    expect(roundTripped.kickId).toBe(7);
    expect(roundTripped.modifier).toBe('explosive');
    expect(roundTripped.comboActive).toBe(true);
  });

  it('round-trips all 5 Ball-Kick game_vector packet variants', () => {
    const base = {
      kind: 'game_vector' as const,
      cartridgeId: BALL_KICK_CARTRIDGE_ID,
      seq: 1,
      tMs: 1250,
      kickId: 3,
      bounceIndex: 2,
      propBreakCostUsdCents: 4500,
      hazardBonkCount: 1,
      explosionRadiusCm: 250,
      modifier: 'explosive' as const,
    };

    const packets: BallKickVectorPacket[] = [
      { ...base, eventType: 'kick', powerPct: 95, launchSpeedCmPerSec: 1850 },
      { ...base, eventType: 'bounce', surfaceTag: 'drywall', speedAfterCmPerSec: 1420 },
      { ...base, eventType: 'prop_break', propId: 'tv_oled_65', roomId: 'living_room' },
      { ...base, eventType: 'hazard_bonk', hazardType: 'angry_dog', knockout: true },
      { ...base, eventType: 'explosion', chainDepth: 2, affectedPropCount: 4 },
    ];

    for (const pkt of packets) {
      expect(validateBallKickVectorPacket(pkt)).toEqual([]);
      const decoded = deserializeBallKickVectorPacket(serializeBallKickVectorPacket(pkt));
      expect(decoded).toEqual(pkt);
    }
  });

  it('rejects malformed packets with float values, negative cents, or unknown eventType', () => {
    const errors = validateBallKickVectorPacket({
      kind: 'game_vector',
      cartridgeId: BALL_KICK_CARTRIDGE_ID,
      seq: -1,
      tMs: 10.5,
      kickId: 0,
      bounceIndex: 0,
      propBreakCostUsdCents: -100,
      hazardBonkCount: 0,
      explosionRadiusCm: 0,
      modifier: 'laser',
      eventType: 'unknown',
    });

    expect(errors.length).toBeGreaterThanOrEqual(4);
  });
});
