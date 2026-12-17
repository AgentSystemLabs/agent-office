import { OpenFoxClient } from './client.js';
import { OpenFoxFloorProvider } from './floors.js';
import { OpenFoxIssuesAdapter } from './issues.js';
import { OpenFoxQueueAdapter } from './queue.js';
import { OpenFoxServicesProvider } from './services.js';

export * from './client.js';
export * from './floors.js';
export * from './issues.js';
export * from './queue.js';
export * from './services.js';

/** The OpenFox pieces the office uses, all on one client pointed at the OpenFox server. */
export interface OpenFox {
  client: OpenFoxClient;
  floors: OpenFoxFloorProvider;
  issues: OpenFoxIssuesAdapter;
  queue: OpenFoxQueueAdapter;
  services: OpenFoxServicesProvider;
}

export function createOpenFox(client: OpenFoxClient = new OpenFoxClient()): OpenFox {
  return {
    client,
    floors: new OpenFoxFloorProvider(client),
    issues: new OpenFoxIssuesAdapter(client),
    queue: new OpenFoxQueueAdapter(client),
    services: new OpenFoxServicesProvider(client),
  };
}
