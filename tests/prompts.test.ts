import { describe, expect, it } from 'vitest';
import { answerLabel, questionFor } from '../src/core/prompts';

describe('questions (spec §10.4)', () => {
  it('names the question a person tapped to after “I did it”', () => {
    expect(questionFor('core.checkIn.celebrate.how', 'core', 'celebration')).toBe('How did you do it?');
    expect(questionFor('core.checkIn.celebrate.glad', 'core', 'celebration')).toBe('What are you glad you did?');
    expect(questionFor('core.checkIn.celebrate.learned', 'core', 'celebration')).toBe('What did you learn?');
    expect(questionFor('core.checkIn.celebrate.open', 'core', 'celebration')).toBe('How did it go?');
  });

  it('names a journey’s why, its set-aside reason, and the weekly look', () => {
    expect(questionFor('journey.why', 'aim', 'why')).toBe('Why does it matter to you?');
    expect(questionFor('journey.setAside', 'aim', 'set_aside')).toBe('Why are you setting it aside?');
    expect(questionFor('week.stoodOut', 'week', 'reflection')).toBe('What stood out this week?');
    expect(questionFor('week.hardest', 'week', 'hardest_part')).toBe('What feels hardest to start?');
  });

  it('falls back from the flow and type when the key is missing', () => {
    expect(questionFor(null, 'core', 'celebration')).toBe('What are you proud of?');
    expect(questionFor(null, 'aim', 'goal')).toBe('I want…');
    expect(questionFor(null, 'aim', 'why')).toBe('Why does it matter to you?');
    expect(questionFor(null, 'aim', 'set_aside')).toBe('Why are you setting it aside?');
    expect(questionFor(null, 'week', 'reflection')).toBe('What stood out this week?');
    expect(questionFor(null, 'week', 'hardest_part')).toBe('What feels hardest to start?');
  });
});

describe('the caption above an answer', () => {
  const answer = (recordingType: string, promptKey: string | null, question: string | null = null) =>
    answerLabel({ recordingType, promptKey, question });

  it('captions an answer by the question it answered', () => {
    expect(answer('celebration', 'core.checkIn.celebrate')).toBe('What you’re proud of');
    expect(answer('celebration', 'core.checkIn.celebrate.how')).toBe('How you did it');
    expect(answer('celebration', 'core.checkIn.celebrate.glad')).toBe('What you’re glad you did');
    expect(answer('celebration', 'core.checkIn.celebrate.learned')).toBe('What you learned');
    expect(answer('celebration', 'core.checkIn.celebrate.open')).toBe('How it went');
  });

  it('calls an answer with no key what you’re proud of, and names what got in the way', () => {
    expect(answer('celebration', null)).toBe('What you’re proud of');
    expect(answer('fail_reason', 'core.checkIn.learn')).toBe('What got in the way');
    expect(answer('goal', null, 'Today, I’ll…')).toBe('Today, I’ll…');
    expect(answer('goal', null)).toBe('Answer');
  });
});
