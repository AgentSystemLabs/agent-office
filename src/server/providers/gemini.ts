import type { ProviderAdapter } from './types.js';

export const gemini: ProviderAdapter = {
  id: 'gemini',
  launch: ({ args, prompt }) => ({ args: prompt ? [...args, '--prompt-interactive', prompt] : args }),
};
