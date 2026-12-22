import { AGENT_PROVIDERS, type AgentProvider } from '../../shared/providers.js';
import { nativeEnabled } from '../native/rpc.js';
import { PROVIDERS, type ProviderFloor } from '../providers/index.js';
import { binScript, writeOfficeCommands } from './process.js';

/** Native Codex doesn't consume a PTY helper or the office command bridge.
 * Prepare other providers' files only when those providers are actually requested. */
export class WorkerLaunchers {
  private floor: ProviderFloor;
  private setups = new Map<AgentProvider, unknown>();
  bin?: string;
  constructor(dataDir: string, dshProfile: string) {
    this.floor = {dataDir, mcpScript: binScript('office-workers.js'), dshProfile};
    if (!nativeEnabled()) {
      for (const provider of AGENT_PROVIDERS) this.prepare(provider);
    }
  }
  prepare(provider?: AgentProvider) {
    this.bin ??= writeOfficeCommands(this.floor.dataDir);
    if (!provider) return;
    if (!this.setups.has(provider)) this.setups.set(provider, PROVIDERS[provider].prepare?.(this.floor));
    return this.setups.get(provider);
  }
}
