/**
 * Lightweight device metadata sent by the CLI on login and API requests so
 * "Where you are signed in" can show which machine and OS a token belongs to.
 */

import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname as osHostname, platform as osPlatform, release as osRelease } from 'node:os';
import { dirname, join } from 'node:path';
import { configDir } from './credentials.js';

export interface DeviceMetadata {
  deviceId: string;
  os: string;
  hostname: string;
  clientName: string;
}

export function deviceIdPath(): string {
  return join(configDir(), 'device-id');
}

/**
 * Returns a stable per-machine device ID persisted under `~/.open-artifact/device-id`
 * (or `$OPEN_ARTIFACT_HOME/device-id` in tests).
 */
export function getOrCreateDeviceId(): string {
  const path = deviceIdPath();
  if (existsSync(path)) {
    try {
      const existing = readFileSync(path, 'utf8').trim();
      if (existing.length > 0) return existing;
    } catch {
      // Fall through and generate a fresh ID if the file is unreadable.
    }
  }

  const generated = `dev_${randomBytes(12).toString('hex')}`;
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, `${generated}\n`, { mode: 0o600 });
    chmodSync(path, 0o600);
  } catch {
    // Non-fatal: still return the generated ID even if the config dir is read-only.
  }
  return generated;
}

export function formatOs(): string {
  const plat = osPlatform();
  const rel = osRelease();
  const label =
    plat === 'darwin' ? 'macOS'
    : plat === 'win32' ? 'Windows'
    : plat === 'linux' ? 'Linux'
    : plat;
  return rel ? `${label} ${rel}` : label;
}

export function collectDeviceMetadata(clientName?: string): DeviceMetadata {
  const resolvedClient =
    clientName?.trim() ||
    process.env.OPEN_ARTIFACT_CLIENT_NAME?.trim() ||
    'open-artifact-cli';

  return {
    deviceId: getOrCreateDeviceId(),
    os: formatOs(),
    hostname: osHostname(),
    clientName: resolvedClient,
  };
}

export function deviceHeaders(meta: DeviceMetadata = collectDeviceMetadata()): Record<string, string> {
  return {
    'X-OA-Device-Id': meta.deviceId,
    'X-OA-OS': meta.os,
    'X-OA-Hostname': meta.hostname,
    'X-OA-Client-Name': meta.clientName,
  };
}
