/**
 * Where the join page keeps the participant's token (Q7, rule 14): under
 * lab_participant_<experimentId>, plus _<slot> when the link has ?slot=, so two windows of one
 * browser with different slots are two participants. localStorage while the participant takes
 * part, so a reopened tab resumes; sessionStorage once a final screen has been shown, so a new tab
 * cannot reopen a finished session. Storage that refuses access (a private window, blocked
 * cookies) is treated as empty.
 */

const TOKEN_PREFIX = 'lab_participant_';
const UI_PREFIX = 'gamelab_ui_';

export function participantKey(experimentId: string, slot: string): string {
  return `${TOKEN_PREFIX}${experimentId}${slot === '' ? '' : `_${slot}`}`;
}

function attempt<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

export const tokenStore = {
  read(key: string): string | null {
    return attempt(() => localStorage.getItem(key) ?? sessionStorage.getItem(key), null);
  },
  save(key: string, token: string): void {
    attempt(() => {
      localStorage.setItem(key, token);
      sessionStorage.removeItem(key);
    }, undefined);
  },
  /** After a final screen: only this tab keeps the token, until it closes (Q7). */
  finish(key: string): void {
    attempt(() => {
      const token = localStorage.getItem(key) ?? sessionStorage.getItem(key);
      localStorage.removeItem(key);
      if (token !== null) sessionStorage.setItem(key, token);
    }, undefined);
  },
  forget(key: string): void {
    attempt(() => {
      localStorage.removeItem(key);
      sessionStorage.removeItem(key);
    }, undefined);
  },
};

/** The page's own step while entering, and answers not sent yet, per tab: a refresh returns to them. */
export interface EnteringUi {
  step: 'instructions' | 'quiz';
  answers: Record<string, number>;
}

export const uiStore = {
  read(key: string): EnteringUi {
    const fallback: EnteringUi = { step: 'instructions', answers: {} };
    return attempt(() => {
      const stored = JSON.parse(sessionStorage.getItem(UI_PREFIX + key) ?? 'null') as Partial<EnteringUi> | null;
      if (!stored || typeof stored !== 'object') return fallback;
      const answers: Record<string, number> = {};
      for (const [index, value] of Object.entries(stored.answers ?? {})) {
        if (Number.isInteger(value)) answers[index] = value;
      }
      return { step: stored.step === 'quiz' ? 'quiz' : 'instructions', answers };
    }, fallback);
  },
  write(key: string, ui: EnteringUi): void {
    attempt(() => sessionStorage.setItem(UI_PREFIX + key, JSON.stringify(ui)), undefined);
  },
  clear(key: string): void {
    attempt(() => sessionStorage.removeItem(UI_PREFIX + key), undefined);
  },
};
