// The questions, from the app’s features/loops/content/prompts.ts (spec §10.4, 2026-12-04).

export const CHECK_IN_QUESTION = 'Did you do it?';

const QUESTION_BY_KEY: Record<string, string> = {
  'aim.want': 'I want…',
  'core.setGoal': 'Today, I’ll…',
  'core.setGoal.smallestStep': 'My smallest step today is…',
  'core.checkIn.celebrate': 'What are you proud of?',
  'core.checkIn.celebrate.how': 'How did you do it?',
  'core.checkIn.celebrate.glad': 'What are you glad you did?',
  'core.checkIn.celebrate.learned': 'What did you learn?',
  'core.checkIn.celebrate.open': 'How did it go?',
  'core.checkIn.learn': 'What got in the way?',
  'journey.why': 'Why does it matter to you?',
  'journey.setAside': 'Why are you setting it aside?',
  'week.stoodOut': 'What stood out this week?',
  'week.hardest': 'What feels hardest to start?',
};

function weekKey(recordingType: string): string | null {
  if (recordingType === 'reflection') return 'week.stoodOut';
  if (recordingType === 'hardest_part') return 'week.hardest';
  return null;
}

function fallbackKey(flow: string, recordingType: string): string | null {
  if (recordingType === 'why') return 'journey.why';
  if (recordingType === 'set_aside') return 'journey.setAside';
  if (flow === 'week') return weekKey(recordingType);
  if (flow === 'aim') return recordingType === 'goal' ? 'aim.want' : null;
  if (flow !== 'core') return null;
  if (recordingType === 'goal') return 'core.setGoal';
  if (recordingType === 'celebration') return 'core.checkIn.celebrate';
  if (recordingType === 'fail_reason') return 'core.checkIn.learn';
  return null;
}

// What an answer after “I did it” is called above its words, from the app’s CELEBRATE_ANSWER_LABELS.
const CELEBRATE_ANSWER_LABELS: Record<string, string> = {
  'core.checkIn.celebrate': 'What you’re proud of',
  'core.checkIn.celebrate.how': 'How you did it',
  'core.checkIn.celebrate.glad': 'What you’re glad you did',
  'core.checkIn.celebrate.learned': 'What you learned',
  'core.checkIn.celebrate.open': 'How it went',
};

/** The caption above an answer: the app’s label for the question it answered. */
export function answerLabel(entry: {
  recordingType: string;
  promptKey: string | null;
  question: string | null;
}): string {
  if (entry.recordingType === 'celebration') {
    return (entry.promptKey && CELEBRATE_ANSWER_LABELS[entry.promptKey]) || 'What you’re proud of';
  }
  if (entry.recordingType === 'fail_reason') return 'What got in the way';
  return (entry.question ?? 'Answer').replace(/\?$/, '');
}

export function questionFor(
  promptKey: string | null,
  flow: string,
  recordingType: string,
): string | null {
  if (promptKey && QUESTION_BY_KEY[promptKey]) return QUESTION_BY_KEY[promptKey];
  const key = fallbackKey(flow, recordingType);
  return key ? (QUESTION_BY_KEY[key] ?? null) : null;
}
