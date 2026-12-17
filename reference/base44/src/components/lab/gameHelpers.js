export const statuses = { draft: { label: 'טיוטה', className: 'status-draft' }, pending: { label: 'ממתין לאישור', className: 'status-pending' }, approved: { label: 'מאושר', className: 'status-approved' } };
export const blankGame = () => ({ title: '', description: '', status: 'draft', actions1: ['פעולה א׳', 'פעולה ב׳'], actions2: ['פעולה א׳', 'פעולה ב׳'], payoffs: [], conversion: 0.1, instructions: '', show_table: true, questions: [], review_note: '' });
export const rowsFor = (game) => game.actions1.flatMap((_, a1) => game.actions2.map((__, a2) => ({ a1, a2, p1: 0, p2: 0, ...game.payoffs?.find(p => p.a1 === a1 && p.a2 === a2) })));
export const money = (n) => new Intl.NumberFormat('he-IL', { style: 'currency', currency: 'ILS', maximumFractionDigits: 2 }).format(n || 0);
export const dateLabel = (date) => new Date(date).toLocaleDateString('he-IL', { day: 'numeric', month: 'short', year: 'numeric' });
export const gameError = (g, full = false) => {
  if (!g.title.trim()) return 'יש להזין שם למשחק.';
  if ([g.actions1, g.actions2].some(a => a.some(s => !s.trim()) || new Set(a.map(s => s.trim())).size !== a.length)) return 'יש להזין פעולות שונות ולא ריקות לכל שחקן.';
  if (!Number.isFinite(Number(g.conversion)) || Number(g.conversion) <= 0) return 'יחס ההמרה חייב להיות גדול מאפס.';
  if (rowsFor(g).some(p => !Number.isFinite(Number(p.p1)) || !Number.isFinite(Number(p.p2)) || p.p1 === '' || p.p2 === '')) return 'יש להזין מספר בכל תא תשלום.';
  if (g.questions.some(q => !q.text.trim() || q.options.some(o => !o.trim()) || q.correct < 0 || q.correct >= q.options.length)) return 'יש להשלים את השאלות, האפשרויות והתשובות הנכונות.';
  if (full && !g.instructions.replace(/<[^>]*>/g, '').trim()) return 'לפני הגשה לאישור יש להוסיף הוראות למשתתפים.';
  return '';
};
export const cleanGame = (g) => ({ title: g.title.trim(), description: g.description, status: g.status, actions1: g.actions1.map(s => s.trim()), actions2: g.actions2.map(s => s.trim()), payoffs: rowsFor(g).map(p => ({ ...p, p1: Number(p.p1), p2: Number(p.p2) })), conversion: Number(g.conversion), instructions: g.instructions, show_table: g.show_table, questions: g.questions, review_note: g.review_note || '', is_example: !!g.is_example });