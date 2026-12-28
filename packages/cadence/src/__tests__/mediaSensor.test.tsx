import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChapterEndCard } from '../components/ChapterEndCard';
import {
  DEFAULT_MEDIA_REACTION_CHIPS,
  buildCadenceTelemetryPayload,
  useCadenceMediaSensor,
} from '../hooks/useCadenceMediaSensor';

const VALID_HASH = 'a'.repeat(64);
const VALID_H3 = '872a930f0ffffff';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('useCadenceMediaSensor', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('builds a sanitized affinity vector payload and rejects invalid hashes or H3 cells', () => {
    const payload = buildCadenceTelemetryPayload({
      sessionTokenHash: VALID_HASH,
      h3CoarseRes7: VALID_H3,
      metadata: {
        pacing: 0.9,
        visualTone: -0.6,
        soundscape: 0.8,
        thematicTag: 'DOPAMINE_BURNOUT',
      },
      completed: true,
      loopRepeats: 2,
      selectedReaction: DEFAULT_MEDIA_REACTION_CHIPS[0],
    });

    expect(payload).toEqual({
      session_token_hash: VALID_HASH,
      h3_coarse_res7: VALID_H3,
      attribute_affinity_vector: [0.9, -0.6, 0.8, 0.4, 1],
      stance_w: -1.5,
      conviction_z: 2,
      primary_thematic_tag: 'DOPAMINE_BURNOUT',
    });

    expect(
      buildCadenceTelemetryPayload({
        sessionTokenHash: 'bad-token',
        h3CoarseRes7: VALID_H3,
        metadata: { pacing: 0.5, visualTone: 0, soundscape: 0.5 },
        completed: true,
        loopRepeats: 0,
        selectedReaction: null,
      })
    ).toBeNull();
  });

  it('dispatches via navigator.sendBeacon once on unmount without re-rendering', async () => {
    const sendBeaconMock = vi.fn().mockReturnValue(true);
    Object.defineProperty(globalThis, 'navigator', {
      value: { sendBeacon: sendBeaconMock },
      configurable: true,
    });

    const holder: { current: ReturnType<typeof useCadenceMediaSensor> | null } = { current: null };
    function Harness() {
      const sensor = useCadenceMediaSensor({
        sessionTokenHash: VALID_HASH,
        h3CoarseRes7: VALID_H3,
        metadata: { pacing: 0.8, visualTone: -0.4, soundscape: 0.7, thematicTag: 'CYBER_DECAY' },
        now: () => 12345,
      });
      holder.current = sensor;
      return <div />;
    }

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<Harness />);
    });

    const activeSensor = holder.current!;
    activeSensor.recordLoopRepeat();
    activeSensor.recordCompletion();
    activeSensor.recordReaction(DEFAULT_MEDIA_REACTION_CHIPS[1]);
    activeSensor.recordExit(22222);

    expect(activeSensor.getSnapshot()).toEqual({
      completed: true,
      loopRepeats: 1,
      exitTimestampMs: 22222,
      selectedReaction: DEFAULT_MEDIA_REACTION_CHIPS[1],
    });

    await act(async () => {
      root.unmount();
    });
    container.remove();

    expect(sendBeaconMock).toHaveBeenCalledTimes(1);
    expect(sendBeaconMock.mock.calls[0][0]).toBe('/api/v1/cadence/telemetry');
    const blob = sendBeaconMock.mock.calls[0][1] as Blob;
    const text = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(reader.error ?? new Error('Failed to read beacon blob'));
      reader.readAsText(blob);
    });
    const parsed = JSON.parse(text) as Record<string, unknown>;
    expect(parsed.stance_w).toBe(-0.75);
    expect(parsed.primary_thematic_tag).toBe('CYBER_DECAY');
  });

  it('renders optional 1-tap reaction chips on ChapterEndCard and calls onReactionSelect', async () => {
    const onReactionSelect = vi.fn();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <ChapterEndCard
          reactionChips={DEFAULT_MEDIA_REACTION_CHIPS}
          onReactionSelect={onReactionSelect}
        />
      );
    });

    const chip = container.querySelector('[data-testid="cadence-reaction-chip-grounded"]') as HTMLButtonElement;
    expect(chip).not.toBeNull();
    await act(async () => {
      chip.click();
    });

    expect(onReactionSelect).toHaveBeenCalledWith(DEFAULT_MEDIA_REACTION_CHIPS[3]);
    expect(chip.getAttribute('aria-pressed')).toBe('true');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
});
