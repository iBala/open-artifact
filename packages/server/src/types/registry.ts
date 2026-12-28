/**
 * The one place artifact types are registered. The server asks the registry
 * instead of testing `type === 'doc'`.
 *
 * Built-in drivers register here. A later type (dashboard) registers itself
 * with registerDriver at startup, before the app is created.
 */

import { ApiError } from '../errors.js';
import type { ArtifactTypeDriver } from './driver.js';
import { docDriver } from './doc-driver.js';
import { htmlDriver, markdownDriver } from './text-drivers.js';
import { dashboardDriver } from './dashboard-driver.js';
import { deckDriver } from './deck-driver.js';
import { sheetDriver } from './sheet-driver.js';
import { pdfDriver } from './pdf-driver.js';

const drivers = new Map<string, ArtifactTypeDriver<never>>();

export function registerDriver<Op>(driver: ArtifactTypeDriver<Op>): void {
  drivers.set(driver.type, driver as unknown as ArtifactTypeDriver<never>);
}

for (const driver of [htmlDriver, markdownDriver, docDriver, dashboardDriver, deckDriver, sheetDriver, pdfDriver] as ArtifactTypeDriver<never>[]) registerDriver(driver);

/** The driver for a type, or null for a type this instance does not know. */
export function findDriver(type: string): ArtifactTypeDriver<unknown> | null {
  return (drivers.get(type) as ArtifactTypeDriver<unknown> | undefined) ?? null;
}

/** The driver for a stored type. Unknown types are a bug or a newer database. */
export function driverFor(type: string): ArtifactTypeDriver<unknown> {
  const driver = findDriver(type);
  if (!driver) throw new ApiError('unsupported_type', `This instance does not know the artifact type "${type}".`);
  return driver;
}

/** Every registered type, in registration order. */
export function registeredTypes(): string[] {
  return [...drivers.keys()];
}

/** True when artifacts of this type are edited live (they have a Y.Doc). */
export function isLive(type: string): boolean {
  return findDriver(type)?.live ?? false;
}

/** An artifact's content as this reader may have it. */
export function contentFor(artifact: { type: string; content: string }, mayComment: boolean): string {
  const driver = findDriver(artifact.type);
  return mayComment || !driver?.viewerContent ? artifact.content : driver.viewerContent(artifact.content);
}

/** The words of an artifact's content, as this reader may have them. */
export function readableText(artifact: { type: string; content: string }, mayComment: boolean): string {
  return findDriver(artifact.type)?.readableText?.(artifact.content, { mayComment }) ?? artifact.content;
}
