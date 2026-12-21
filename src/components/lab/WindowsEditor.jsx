import React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import FieldError from '@/components/lab/FieldError';
import { addDays, addMinutes, minutesBetween, toJerusalemInput } from '@/lib/jerusalem-time';

/** 15 minutes to join (the spec's default) and a session that ends 60 minutes after the join closes (Q9). */
export const JOIN_MINUTES = 15;
export const SESSION_MINUTES = 60;

/**
 * A new window: one day after the last one opens, at the same time, or tomorrow at 10:00 Israel
 * time for the first. Times are datetime-local values in Israel time.
 */
export const newWindow = (after) => {
  const opens = after?.join_opens_at ? addDays(after.join_opens_at, 1) : `${addDays(toJerusalemInput(new Date()), 1).slice(0, 10)}T10:00`;
  const closes = addMinutes(opens, JOIN_MINUTES);
  return { join_opens_at: opens, join_closes_at: closes, session_ends_at: addMinutes(closes, SESSION_MINUTES), participant_count: 0 };
};

export default function WindowsEditor({ windows, onChange, errors }) {
  const edit = (i, key, value) => onChange(windows.map((w, j) => {
    if (i !== j) return w;
    const gap = minutesBetween(w.join_closes_at, w.session_ends_at) ?? SESSION_MINUTES;
    if (key === 'join_opens_at' && value) {
      const closes = addMinutes(value, JOIN_MINUTES);
      return { ...w, join_opens_at: value, join_closes_at: closes, session_ends_at: addMinutes(closes, gap) };
    }
    if (key === 'join_closes_at' && value) return { ...w, join_closes_at: value, session_ends_at: addMinutes(value, gap) };
    return { ...w, [key]: value };
  }));
  const invalid = field => (errors?.has(field) ? true : undefined);
  return <section className="form-stack"><div className="section-heading"><h2>חלונות השתתפות</h2><p>עד שלושה חלונות. ברירת המחדל: 15 דקות להצטרפות, והמפגש מסתיים 60 דקות אחרי סגירת ההצטרפות. חלון נפתח רק אחרי סיום המפגש של החלון שלפניו. השעות לפי שעון ישראל.</p></div><FieldError errors={errors} field="windows" />{windows.map((w, i) => <div key={w.id ?? `new-${i}`}><div className="window-row"><span className="window-index">0{(w.window_index ?? i) + 1}</span><label className="field">פתיחת הצטרפות<input required type="datetime-local" dir="ltr" aria-invalid={invalid(`windows.${i}.join_opens_at`)} value={w.join_opens_at} onChange={e => edit(i, 'join_opens_at', e.target.value)} /><FieldError errors={errors} field={`windows.${i}.join_opens_at`} /></label><label className="field">סגירת הצטרפות<input required type="datetime-local" dir="ltr" aria-invalid={invalid(`windows.${i}.join_closes_at`)} value={w.join_closes_at} onChange={e => edit(i, 'join_closes_at', e.target.value)} /><FieldError errors={errors} field={`windows.${i}.join_closes_at`} /></label><label className="field">סיום המפגש<input required type="datetime-local" dir="ltr" aria-invalid={invalid(`windows.${i}.session_ends_at`)} value={w.session_ends_at} onChange={e => edit(i, 'session_ends_at', e.target.value)} /><FieldError errors={errors} field={`windows.${i}.session_ends_at`} /></label><button type="button" disabled={windows.length <= 1 || w.participant_count > 0} className="icon-button" aria-label="מחיקת חלון" title={w.participant_count > 0 ? 'משתתפים כבר הצטרפו לחלון הזה' : 'מחיקת חלון'} onClick={() => onChange(windows.filter((_, j) => j !== i))}><Trash2 size={17} /></button></div>{w.participant_count > 0 && <small className="window-meta">{w.participant_count === 1 ? 'משתתף אחד הצטרף' : `${w.participant_count} משתתפים הצטרפו`} לחלון הזה, ולכן הוא נשאר במקומו; אפשר לשנות את השעות שלו.</small>}<FieldError errors={errors} field={`windows.${i}.id`} /></div>)}<button type="button" className="text-link" disabled={windows.length >= 3} onClick={() => onChange([...windows, newWindow(windows[windows.length - 1])])}><Plus size={16} /> הוספת חלון השתתפות</button></section>;
}
