import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { buildStaticHealthPayload, emitStaticHealthJson } from '../static';
import { main, parseCliArgs } from '../cli';

describe('@digitalcanopy/health static emitter & CLI', () => {
  it('parses CLI flags and validates --env values', () => {
    const parsed = parseCliArgs([
      '--app-id',
      'dart-up',
      '--display-name',
      'Dart Up!',
      '--out',
      'build/web/api/health,build/web/version.json',
      '--env',
      'staging',
      '--sha',
      'deadbeef1234',
      '--branch',
      'staging',
      '--no-git',
      '--no-deps',
      '--compact',
    ]);

    expect(parsed).toMatchObject({
      appId: 'dart-up',
      displayName: 'Dart Up!',
      outPaths: ['build/web/api/health', 'build/web/version.json'],
      environment: 'staging',
      commitSha: 'deadbeef1234',
      branch: 'staging',
      gitFallback: false,
      includeDependencies: false,
      pretty: false,
    });

    expect(() => parseCliArgs(['--env', 'invalid-env'])).toThrow(/Invalid --env/);
  });

  it('builds static HealthCheckResponse from pubspec.yaml and writes multiple outputs', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canopy-health-cli-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'pubspec.yaml'),
        'name: dart_up_client\nversion: 2.1.0+8\n'
      );

      const healthOut = path.join(tmpDir, 'build', 'web', 'api', 'health');
      const versionOut = path.join(tmpDir, 'build', 'web', 'version.json');

      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        const exitCode = await main(
          [
            '--app-id',
            'dart-up',
            '--display-name',
            'Dart Up!',
            '--root',
            tmpDir,
            '--out',
            healthOut,
            '--out',
            versionOut,
            '--no-git',
          ],
          {
            VERCEL: '1',
            VERCEL_ENV: 'preview',
            VERCEL_GIT_COMMIT_SHA: 'f00dbabe12345678',
            VERCEL_GIT_COMMIT_REF: 'staging',
          }
        );
        expect(exitCode).toBe(0);
      } finally {
        logSpy.mockRestore();
      }

      const healthJson = JSON.parse(fs.readFileSync(healthOut, 'utf-8'));
      const versionJson = JSON.parse(fs.readFileSync(versionOut, 'utf-8'));

      expect(healthJson).toEqual(versionJson);
      expect(healthJson).toMatchObject({
        status: 'healthy',
        appId: 'dart-up',
        displayName: 'Dart Up!',
        version: '2.1.0+8',
        uptime: 0,
        build: {
          commitSha: 'f00dbabe12345678',
          shortSha: 'f00dbab',
          branch: 'staging',
          environment: 'staging',
          provider: 'vercel',
        },
        dependencies: {
          digitalCanopy: {},
        },
      });
      expect(typeof healthJson.build.buildTime).toBe('string');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('supports programmatic buildStaticHealthPayload & emitStaticHealthJson', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canopy-health-static-'));
    try {
      const payload = buildStaticHealthPayload({
        appId: 'lexshade',
        displayName: 'LexShade',
        version: '0.9.0',
        rootDir: tmpDir,
        env: {},
        commitSha: '1122334455667788',
        branch: 'main',
        environment: 'production',
        buildTime: '2026-12-06T03:00:00Z',
        gitFallback: false,
        includeDependencies: false,
      });

      expect(payload).toMatchObject({
        status: 'healthy',
        appId: 'lexshade',
        displayName: 'LexShade',
        version: '0.9.0',
        deploymentTimestamp: '2026-12-06T03:00:00.000Z',
        build: {
          commitSha: '1122334455667788',
          shortSha: '1122334',
          branch: 'main',
          environment: 'production',
          buildTime: '2026-12-06T03:00:00.000Z',
        },
      });
      expect(payload.dependencies).toBeUndefined();

      const outFile = path.join(tmpDir, 'out', 'health.json');
      const result = emitStaticHealthJson({
        appId: 'lexshade',
        version: '0.9.0',
        rootDir: tmpDir,
        env: {},
        gitFallback: false,
        outPaths: [outFile],
        pretty: false,
      });
      expect(result.writtenPaths).toEqual([outFile]);
      expect(fs.readFileSync(outFile, 'utf-8')).not.toContain('\n');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
