// A restarted service can reuse a port for another project with the same name.
// Only a connection to the original directory may request the previous keyboard.
export function reconnect(previous: string | undefined, folder: string, desk: number) {
  if (previous === undefined) return { type: 'enter' } as const;
  if (previous !== folder) return { type: 'reload' } as const;
  if (desk === 0 || desk === 1) return { type: 'acquire', i: desk } as const;
  return { type: 'enter' } as const;
}
