import type { CartridgePluginAdapter, CartridgePluginManifest } from '../types';
import { createDefaultCartridgeManifest } from './manifest';

export const BALL_KICK_CARTRIDGE_ID = 'ball-kick' as const;

/**
 * Validated, frozen DramaCast cartridge manifest for Ball-Kick.
 */
export const ballKickCartridgeManifest: CartridgePluginManifest =
  createDefaultCartridgeManifest({
    cartridgeId: BALL_KICK_CARTRIDGE_ID,
    title: 'Ball-Kick',
    genre: 'arcade',
    version: '0.1.0',
    minReelsEngineVersion: '0.1.0',
    viewport: {
      width: 1080,
      height: 1920,
      aspectRatio: '9:16',
      cameraMode: 'follow_entity',
    },
    eventTags: [
      'kick',
      'bounce',
      'prop_break',
      'hazard_bonk',
      'explosion',
      'air_combo',
      'authority_knee',
    ],
    dramaWeights: {
      comebackSwingWeight: 0.9,
      nearMissWeight: 1.2,
      miracleTierWeight: 1.6,
      misfireRecoveryWeight: 0.8,
      streakMomentumWeight: 1.4,
    },
    telemetryFields: [
      { key: 'kickId', type: 'uint16', min: 0, max: 65535 },
      { key: 'bounceIndex', type: 'uint16', min: 0, max: 255 },
      { key: 'propBreakCostCents', type: 'uint16', min: 0, max: 65535 },
      { key: 'hazardBonkCount', type: 'uint16', min: 0, max: 255 },
      { key: 'explosionRadiusCm', type: 'uint16', min: 0, max: 5000 },
      { key: 'comboActive', type: 'bool' },
      { key: 'ballModifier', type: 'enum', enumValues: ['standard', 'ballistic', 'armored', 'explosive'] },
    ],
    supportsPresencePiP: true,
    metadata: {
      productionUrl: 'https://ballkick.sunshade.icu',
      stagingUrl: 'https://ballkick-stag.sunshade.icu',
      recapBaseUrl: 'https://hub.sunshade.icu/recap',
    },
  });

export type BallKickModifierType = 'standard' | 'ballistic' | 'armored' | 'explosive';

const VALID_MODIFIERS: ReadonlySet<string> = new Set([
  'standard',
  'ballistic',
  'armored',
  'explosive',
]);

export interface BallKickVectorBase {
  kind: 'game_vector';
  cartridgeId: typeof BALL_KICK_CARTRIDGE_ID;
  seq: number;
  tMs: number;
  kickId: number;
  bounceIndex: number;
  propBreakCostUsdCents: number;
  hazardBonkCount: number;
  explosionRadiusCm: number;
  modifier: BallKickModifierType;
}

export interface BallKickShotPacket extends BallKickVectorBase {
  eventType: 'kick';
  powerPct: number;
  launchSpeedCmPerSec: number;
}

export interface BallKickBouncePacket extends BallKickVectorBase {
  eventType: 'bounce';
  surfaceTag: string;
  speedAfterCmPerSec: number;
}

export interface BallKickPropBreakPacket extends BallKickVectorBase {
  eventType: 'prop_break';
  propId: string;
  roomId: string;
}

export interface BallKickHazardBonkPacket extends BallKickVectorBase {
  eventType: 'hazard_bonk';
  hazardType: string;
  knockout: boolean;
}

export interface BallKickExplosionPacket extends BallKickVectorBase {
  eventType: 'explosion';
  chainDepth: number;
  affectedPropCount: number;
}

export type BallKickVectorPacket =
  | BallKickShotPacket
  | BallKickBouncePacket
  | BallKickPropBreakPacket
  | BallKickHazardBonkPacket
  | BallKickExplosionPacket;

function isNonNegInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Validates an untrusted Ball-Kick `game_vector` packet and returns all violations.
 */
export function validateBallKickVectorPacket(raw: unknown): string[] {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return ['packet must be a plain object'];
  }
  const p = raw as Record<string, unknown>;

  if (p.kind !== 'game_vector') errors.push('kind must be "game_vector"');
  if (p.cartridgeId !== BALL_KICK_CARTRIDGE_ID) {
    errors.push(`cartridgeId must be "${BALL_KICK_CARTRIDGE_ID}"`);
  }
  if (!isNonNegInt(p.seq)) errors.push('seq must be a non-negative integer');
  if (!isNonNegInt(p.tMs)) errors.push('tMs must be a non-negative integer');
  if (!isNonNegInt(p.kickId)) errors.push('kickId must be a non-negative integer');
  if (!isNonNegInt(p.bounceIndex)) errors.push('bounceIndex must be a non-negative integer');
  if (!isNonNegInt(p.propBreakCostUsdCents)) {
    errors.push('propBreakCostUsdCents must be a non-negative integer');
  }
  if (!isNonNegInt(p.hazardBonkCount)) {
    errors.push('hazardBonkCount must be a non-negative integer');
  }
  if (!isNonNegInt(p.explosionRadiusCm)) {
    errors.push('explosionRadiusCm must be a non-negative integer');
  }
  if (typeof p.modifier !== 'string' || !VALID_MODIFIERS.has(p.modifier)) {
    errors.push('modifier must be one of standard|ballistic|armored|explosive');
  }

  switch (p.eventType) {
    case 'kick':
      if (!isNonNegInt(p.powerPct) || p.powerPct > 150) {
        errors.push('powerPct must be an integer between 0 and 150');
      }
      if (!isNonNegInt(p.launchSpeedCmPerSec)) {
        errors.push('launchSpeedCmPerSec must be a non-negative integer');
      }
      break;
    case 'bounce':
      if (!isNonEmptyString(p.surfaceTag)) errors.push('surfaceTag is required');
      if (!isNonNegInt(p.speedAfterCmPerSec)) {
        errors.push('speedAfterCmPerSec must be a non-negative integer');
      }
      break;
    case 'prop_break':
      if (!isNonEmptyString(p.propId)) errors.push('propId is required');
      if (!isNonEmptyString(p.roomId)) errors.push('roomId is required');
      break;
    case 'hazard_bonk':
      if (!isNonEmptyString(p.hazardType)) errors.push('hazardType is required');
      if (typeof p.knockout !== 'boolean') errors.push('knockout must be boolean');
      break;
    case 'explosion':
      if (!isNonNegInt(p.chainDepth)) errors.push('chainDepth must be a non-negative integer');
      if (!isNonNegInt(p.affectedPropCount)) {
        errors.push('affectedPropCount must be a non-negative integer');
      }
      break;
    default:
      errors.push('eventType must be kick|bounce|prop_break|hazard_bonk|explosion');
  }

  return errors;
}

/**
 * Parses and strictly validates an untrusted Ball-Kick `game_vector` packet.
 */
export function parseBallKickVectorPacket(raw: unknown): BallKickVectorPacket {
  const errors = validateBallKickVectorPacket(raw);
  if (errors.length > 0) {
    throw new Error(`Invalid Ball-Kick game_vector packet: ${errors.join('; ')}`);
  }
  return raw as BallKickVectorPacket;
}

export function serializeBallKickVectorPacket(packet: BallKickVectorPacket): string {
  return JSON.stringify(parseBallKickVectorPacket(packet));
}

export function deserializeBallKickVectorPacket(json: string): BallKickVectorPacket {
  return parseBallKickVectorPacket(JSON.parse(json));
}

export interface BallKickSnapshotState {
  kickId: number;
  bounceIndex: number;
  propBreakCostUsdCents: number;
  hazardBonkCount: number;
  explosionRadiusCm: number;
  comboActive: boolean;
  modifier: BallKickModifierType;
}

export function createBallKickCartridgeAdapter(): CartridgePluginAdapter<BallKickSnapshotState> {
  return {
    manifest: ballKickCartridgeManifest,
    serializeStateSnapshot: (s) => ({
      kickId: s.kickId,
      bounceIndex: s.bounceIndex,
      propBreakCostUsdCents: s.propBreakCostUsdCents,
      hazardBonkCount: s.hazardBonkCount,
      explosionRadiusCm: s.explosionRadiusCm,
      comboActive: s.comboActive,
      modifier: s.modifier,
    }),
    deserializeStateSnapshot: (snap) => ({
      kickId: Number(snap.kickId ?? 0),
      bounceIndex: Number(snap.bounceIndex ?? 0),
      propBreakCostUsdCents: Number(snap.propBreakCostUsdCents ?? 0),
      hazardBonkCount: Number(snap.hazardBonkCount ?? 0),
      explosionRadiusCm: Number(snap.explosionRadiusCm ?? 0),
      comboActive: Boolean(snap.comboActive ?? false),
      modifier: (VALID_MODIFIERS.has(String(snap.modifier))
        ? String(snap.modifier)
        : 'standard') as BallKickModifierType,
    }),
  };
}
