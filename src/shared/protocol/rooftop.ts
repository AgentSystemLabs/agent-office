// The balcony: golf, the gong.

/** Why the gong rang. */
export type GongWhy = 'hit' | 'merged' | 'queue';

export type RooftopClientMsg =
  /**
   * You hit a golf ball off the tee: its heading (0 is south, toward +x from there), loft (radians)
   * and power (0–1). Everyone in the room works out where it goes the same way (features/golf/world.ts fly).
   */
  | { t: 'golf'; yaw: number; loft: number; power: number }
  /** Hit the office gong (E at the gong); everyone in the room hears it. */
  | { t: 'gong' };

export type RooftopServerMsg =
  /** Someone in the room hit a golf ball off the tee (see the client's 'golf'). */
  | { t: 'golf'; id: string; yaw: number; loft: number; power: number }
  /**
   * The gong rings, for everyone in the room: someone hit it, pull request `pr` merged (confetti
   * over the desk it came from), or the last task on the queue just finished (a bigger party).
   */
  | { t: 'gong'; why: GongWhy; by?: string; pr?: number };
