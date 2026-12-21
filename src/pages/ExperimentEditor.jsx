import React from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, BadgeCheck, Loader2 } from 'lucide-react';
import { api } from '@/lib/api';
import ExperimentForm from '@/components/lab/ExperimentForm';
const statusLabels = { planned: { label: 'בתכנון', cls: 'status-draft' }, active: { label: 'פעיל', cls: 'status-approved' }, closed: { label: 'סגור', cls: 'status-pending' } };
export default function ExperimentEditor() {
  const { id } = useParams();
  const gamesQuery = useQuery({ queryKey: ['games'], queryFn: api.admin.listGames });
  const experimentQuery = useQuery({ queryKey: ['experiment', id], queryFn: () => api.admin.getExperiment(id), enabled: !!id });
  if (gamesQuery.isPending || (id && experimentQuery.isPending)) return <div className="page-loading"><Loader2 className="animate-spin" />טוען הגדרות…</div>;
  if (gamesQuery.error || experimentQuery.error || (id && !experimentQuery.data)) return <div className="form-error">לא ניתן לטעון את ההגדרות. {(gamesQuery.error || experimentQuery.error)?.message}<Link to="/experiments">חזרה לניסויים</Link></div>;
  // Only approved games open an experiment, and an approved game never changes (Q6).
  const games = (gamesQuery.data || []).filter(g => g.status === 'approved');
  const initial = experimentQuery.data;
  const status = statusLabels[initial?.status ?? 'planned'];
  return <><Link className="back-link" to="/experiments"><ArrowRight size={16} /> חזרה לניסויים</Link><div className="page-heading"><div><span className="eyebrow page-eyebrow">מתכננים את המחקר</span><h1>{id ? 'עריכת הגדרות הניסוי' : 'הגדרת ניסוי חדש'}</h1><p>מגדירים את האינטראקציות ואת זמני ההצטרפות.</p></div><span className={`status-badge ${status.cls}`}>{status.label}</span></div>{games.length ? <ExperimentForm key={id || 'new'} games={games} initial={initial} /> : <div className="panel large-empty"><BadgeCheck size={38} /><h2>הניסוי מתחיל במשחק מאושר</h2><p>צרו משחק, בדקו את התצוגה למשתתפים ואשרו אותו לפני הגדרת הניסוי.</p><Link className="btn btn-primary" to="/games">למשחקים שלי</Link></div>}</>;
}
