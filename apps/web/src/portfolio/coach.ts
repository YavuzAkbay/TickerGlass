/** Journal coach conversation: the shared brief thread with the `coach` purpose. */
import { askBrief, briefMessages, createBriefThread, MAX_BRIEF_TURNS } from '../ai/briefThread';
import type { BriefState, BriefThread, BriefTurn } from '../ai/briefThread';

export const COACH_QUESTION = 'What patterns do you see in my trading?';
/** Questions in one thread, the first one included. */
export const MAX_COACH_TURNS = MAX_BRIEF_TURNS;

export type CoachTurn = BriefTurn;
export type CoachState = BriefState;
export type CoachThread = BriefThread;

export const coachMessages = briefMessages;

/** Stream the answer to the last turn (see `askBrief`). */
export function askCoach(
  o: { model: string; brief: string; turns: readonly CoachTurn[]; numCtx?: number },
  onText: (text: string) => void,
  signal: AbortSignal,
): Promise<void> {
  return askBrief({ ...o, purpose: 'coach' }, onText, signal);
}

/** An in-memory coach thread (not saved, not in the Ask AI history). */
export const createCoachThread = (): CoachThread => createBriefThread({ purpose: 'coach' });
