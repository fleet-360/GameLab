import React from 'react';
import { Shapes, FilePenLine, Clock3, BadgeCheck } from 'lucide-react';
export default function StatsCards({ games = [], loading }) {
  const cards = [{ label: 'סך המשחקים', value: games.length, icon: Shapes, note: 'כל הרעיונות, במקום אחד', color: 'teal' }, { label: 'משחקים מאושרים', value: games.filter(g => g.status === 'approved').length, icon: BadgeCheck, note: 'מוכנים להגדרת ניסוי', color: 'green' }, { label: 'ממתינים לאישור', value: games.filter(g => g.status === 'submitted').length, icon: Clock3, note: 'השלב הבא בדרך למחקר', color: 'amber' }, { label: 'משחקים בטיוטה', value: games.filter(g => g.status === 'draft' || g.status === 'returned').length, icon: FilePenLine, note: 'כולל משחקים שהוחזרו לתיקון', color: 'slate' }];
  return <div className="stats-grid">{cards.map(({ label, value, icon: Icon, note, color }) => <article className="stat-card" key={label}><div className="stat-top"><span>{label}</span><span className={`stat-icon ${color}`}><Icon size={20} strokeWidth={1.7} /></span></div><strong>{loading ? '—' : value.toString().padStart(2, '0')}</strong><small>{note}</small></article>)}</div>;
}
