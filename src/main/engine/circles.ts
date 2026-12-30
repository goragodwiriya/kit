/**
 * Notices a model that goes in circles: it does the same again and gets the
 * same again, while nothing else has happened. Weak models do, and every round
 * costs money and, where commands are asked about, a click of the person.
 */
import {createHash} from 'node:crypto';

/** So often may the same step give the same result */
const MAX_SAME = 2;
/** So often is it told, before the turn ends */
const MAX_TOLD = 5;
export const SAME_AGAIN = `You have already done exactly this and the result did not change. It is above in this conversation: use it. Do not do this again. Go on with the next step of the task, or tell the user what keeps you from it.`;

const digest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value) ?? '').digest('base64');

export class Circles {
  private readonly steps = new Map<string, {times: number; result: string; since: number}>();
  /** id of a call → its step */
  private readonly running = new Map<string, string>();
  /** Goes up with every step that was not done before and every edit */
  private news = 0;
  private told = 0;

  /**
   * Before a tool runs. True: it has to be refused, it brings nothing new.
   * readOnly: no step can change anything, so another one in between makes no difference
   */
  before(id: string, tool: string, input: Record<string, any>, readOnly = false): boolean {
    const step = digest([tool, {...input, description: undefined}]);
    if (!this.steps.has(step) && !readOnly) this.news++;
    if (this.steps.get(step)?.since !== this.news) this.steps.set(step, {times: 0, result: '', since: this.news});
    const now = [...this.running.values()].filter(other => other === step).length; // asked for twice at once
    if (this.steps.get(step)!.times + now >= MAX_SAME && !/\bsleep\b/.test(input?.command)) { // waiting for something is no circle
      this.told++;
      return true;
    }
    this.running.set(id, step);
    return false;
  }

  /** After it has run; changed: whether it was an edit that was made */
  after(id: string, result: unknown, changed = false): void {
    const step = this.steps.get(this.running.get(id) ?? '');
    this.running.delete(id);
    if (step) {
      const now = digest(result);
      step.times = step.result === now ? step.times + 1 : 1;
      step.result = now;
    }
    if (changed) this.news++;
  }

  /** It was told often enough */
  get hopeless(): boolean {
    return this.told >= MAX_TOLD;
  }
}
