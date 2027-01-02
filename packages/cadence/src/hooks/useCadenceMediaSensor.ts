import { useCallback, useEffect, useRef } from 'react';

export type CadenceThematicTag =
  | 'DOPAMINE_BURNOUT'
  | 'CLOUT_NIHILISM'
  | 'CYBER_DECAY'
  | 'GRIEF_TECH'
  | 'BALANCED_STABILITY';

export interface EpisodeAttributeMetadata {
  /** Normalized pacing intensity in [0, 1] (e.g., fast-cut reels near 1.0). */
  pacing: number;
  /** Visual tone score in [-1, 1] (dark/desaturated negative, calm/bright positive). */
  visualTone: number;
  /** Soundscape intensity in [0, 1] (quiet ambient near 0, intense/compressed near 1). */
  soundscape: number;
  /** Optional thematic classification aligned with valerie.cultural_sentiment_cells. */
  thematicTag?: CadenceThematicTag | null;
}

export interface CadenceMediaReactionOption {
  id: string;
  label: string;
  stanceW: number;
  convictionZ: number;
}

export const DEFAULT_MEDIA_REACTION_CHIPS: readonly CadenceMediaReactionOption[] = [
  { id: 'drained', label: 'Drained', stanceW: -1.5, convictionZ: 2.0 },
  { id: 'uneasy', label: 'Uneasy', stanceW: -0.75, convictionZ: 1.5 },
  { id: 'steady', label: 'Steady', stanceW: 0.25, convictionZ: 1.0 },
  { id: 'grounded', label: 'Grounded', stanceW: 1.25, convictionZ: 1.75 },
];

export interface CadenceTelemetryPayload {
  session_token_hash: string;
  h3_coarse_res7: string;
  attribute_affinity_vector: number[];
  stance_w: number;
  conviction_z: number;
  primary_thematic_tag: CadenceThematicTag | null;
}

export interface UseCadenceMediaSensorOptions {
  /** Pre-hashed (64-char hex SHA-256) anonymous session token. */
  sessionTokenHash: string;
  /** Coarse resolution-7 H3 cell identifier (never raw GPS coordinates). */
  h3CoarseRes7: string;
  /** Episode attribute metadata for correlating viewing engagement. */
  metadata: EpisodeAttributeMetadata;
  /** Telemetry ingress endpoint (default: `/api/v1/cadence/telemetry`). */
  endpoint?: string;
  /** Disable beacon dispatch when false (default: true). */
  enabled?: boolean;
  /** Deterministic clock for unit tests. */
  now?: () => number;
}

export interface MediaSensorSnapshot {
  completed: boolean;
  loopRepeats: number;
  exitTimestampMs: number | null;
  selectedReaction: CadenceMediaReactionOption | null;
}

export interface UseCadenceMediaSensorResult {
  recordCompletion: () => void;
  recordLoopRepeat: () => void;
  recordExit: (timestampMs?: number) => void;
  recordReaction: (reaction: CadenceMediaReactionOption) => void;
  getSnapshot: () => MediaSensorSnapshot;
  flush: () => boolean;
}

const DEFAULT_ENDPOINT = '/api/v1/cadence/telemetry';
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const H3_RES7_RE = /^[0-9a-f]{15}$/i;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/**
 * Pure builder translating episode attributes and engagement metrics into the
 * compact affinity vector and stance/conviction scores consumed by the edge worker.
 */
export function buildCadenceTelemetryPayload(params: {
  sessionTokenHash: string;
  h3CoarseRes7: string;
  metadata: EpisodeAttributeMetadata;
  completed: boolean;
  loopRepeats: number;
  selectedReaction: CadenceMediaReactionOption | null;
}): CadenceTelemetryPayload | null {
  if (!SHA256_HEX_RE.test(params.sessionTokenHash)) return null;
  if (!H3_RES7_RE.test(params.h3CoarseRes7)) return null;

  const pacing = clamp(params.metadata.pacing, 0, 1);
  const visualTone = clamp(params.metadata.visualTone, -1, 1);
  const soundscape = clamp(params.metadata.soundscape, 0, 1);
  const completionWeight = params.completed ? 1 : 0.4;
  const loopWeight = clamp(params.loopRepeats / 5, 0, 1);

  const affinityVector = [
    Number((pacing * completionWeight).toFixed(4)),
    Number((visualTone * completionWeight).toFixed(4)),
    Number((soundscape * completionWeight).toFixed(4)),
    Number(loopWeight.toFixed(4)),
    Number(completionWeight.toFixed(4)),
  ];

  // Derive passive stance/conviction when no explicit 1-tap reaction was chosen.
  const derivedStanceW = params.selectedReaction
    ? clamp(params.selectedReaction.stanceW, -2, 2)
    : clamp(visualTone - pacing * 0.45 + (params.completed ? 0.15 : -0.15), -2, 2);

  const derivedConvictionZ = params.selectedReaction
    ? clamp(params.selectedReaction.convictionZ, 0, 5)
    : clamp(0.6 + completionWeight * 0.8 + loopWeight * 1.1, 0, 5);

  return {
    session_token_hash: params.sessionTokenHash.toLowerCase(),
    h3_coarse_res7: params.h3CoarseRes7.toLowerCase(),
    attribute_affinity_vector: affinityVector,
    stance_w: Number(derivedStanceW.toFixed(4)),
    conviction_z: Number(derivedConvictionZ.toFixed(4)),
    primary_thematic_tag: params.metadata.thematicTag ?? null,
  };
}

/**
 * High-performance sensor hook for short-form Cadence media chapters.
 * All mutable tracking stays inside refs so video playback holds 60 FPS with
 * zero per-frame React re-renders. Flushes once via `navigator.sendBeacon` on unmount.
 */
export function useCadenceMediaSensor(
  options: UseCadenceMediaSensorOptions
): UseCadenceMediaSensorResult {
  const {
    sessionTokenHash,
    h3CoarseRes7,
    metadata,
    endpoint = DEFAULT_ENDPOINT,
    enabled = true,
  } = options;

  const nowRef = useRef(options.now ?? (() => Date.now()));
  nowRef.current = options.now ?? (() => Date.now());

  const metadataRef = useRef(metadata);
  metadataRef.current = metadata;

  const tokenRef = useRef(sessionTokenHash);
  tokenRef.current = sessionTokenHash;

  const h3Ref = useRef(h3CoarseRes7);
  h3Ref.current = h3CoarseRes7;

  const endpointRef = useRef(endpoint);
  endpointRef.current = endpoint;

  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const completedRef = useRef(false);
  const loopRepeatsRef = useRef(0);
  const exitTimestampRef = useRef<number | null>(null);
  const reactionRef = useRef<CadenceMediaReactionOption | null>(null);
  const flushedRef = useRef(false);

  const recordCompletion = useCallback(() => {
    completedRef.current = true;
  }, []);

  const recordLoopRepeat = useCallback(() => {
    loopRepeatsRef.current += 1;
  }, []);

  const recordExit = useCallback((timestampMs?: number) => {
    exitTimestampRef.current = timestampMs ?? nowRef.current();
  }, []);

  const recordReaction = useCallback((reaction: CadenceMediaReactionOption) => {
    reactionRef.current = reaction;
  }, []);

  const getSnapshot = useCallback(
    (): MediaSensorSnapshot => ({
      completed: completedRef.current,
      loopRepeats: loopRepeatsRef.current,
      exitTimestampMs: exitTimestampRef.current,
      selectedReaction: reactionRef.current,
    }),
    []
  );

  const flush = useCallback((): boolean => {
    if (!enabledRef.current || flushedRef.current) return false;
    if (exitTimestampRef.current === null) {
      exitTimestampRef.current = nowRef.current();
    }

    const payload = buildCadenceTelemetryPayload({
      sessionTokenHash: tokenRef.current,
      h3CoarseRes7: h3Ref.current,
      metadata: metadataRef.current,
      completed: completedRef.current,
      loopRepeats: loopRepeatsRef.current,
      selectedReaction: reactionRef.current,
    });
    if (!payload) return false;

    const json = JSON.stringify(payload);
    flushedRef.current = true;

    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([json], { type: 'application/json' });
      return navigator.sendBeacon(endpointRef.current, blob);
    }

    if (typeof fetch === 'function') {
      void fetch(endpointRef.current, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: json,
        keepalive: true,
      }).catch(() => {
        // Silent fire-and-forget telemetry dispatch.
      });
      return true;
    }

    return false;
  }, []);

  useEffect(() => {
    return () => {
      flush();
    };
  }, [flush]);

  return {
    recordCompletion,
    recordLoopRepeat,
    recordExit,
    recordReaction,
    getSnapshot,
    flush,
  };
}
