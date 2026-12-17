import React from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, BadgeCheck, Loader2 } from 'lucide-react';
import { adminCall } from '@/lib/labAdmin';
import ExperimentForm from '@/components/lab/ExperimentForm';
export default function ExperimentEditor() {
  const { id } = useParams();
  const gamesQuery = useQuery({ queryKey: ['games'], queryFn: async () => (await adminCall('adminGames', { action: 'list' })).games || [] });
  const experimentQuery = useQuery({ queryKey: ['experiment', id], queryFn: () => adminCall('adminExperiments', { action: 'get', id }).then(d => d.experiment), enabled: !!id });
  if (gamesQuery.isPending || (id && experimentQuery.isPending)) return <div className="page-loading"><Loader2 className="animate-spin" />טוען הגדרות…</div>;
  if (gamesQuery.error || experimentQuery.error || (id && !experimentQuery.data)) return <div className="form-error">לא ניתן לטעון את ההגדרות.<Link to="/experiments">חזרה לניסויים</Link></div>;
  let games = (gamesQuery.data || []).filter(g => g.status === 'approved');
  const initial = experimentQuery.data;
  if (initial) games = [...games.filter(g => g.id !== initial.game_id), { ...initial.game_snapshot, id: initial.game_id }];
  return <><Link className="back-link" to="/experiments"><ArrowRight size={16} /> חזרה לניסויים</Link><div className="page-heading"><div><span className="eyebrow page-eyebrow">מתכננים את המחקר</span><h1>{id ? 'עריכת הגדרות הניסוי' : 'הגדרת ניסוי חדש'}</h1><p>מגדירים את האינטראקציות ואת זמני ההצטרפות.</p></div><span className="status-badge status-draft">בתכנון</span></div>{games.length ? <ExperimentForm key={id || 'new'} games={games} initial={initial} /> : <div className="panel large-empty"><BadgeCheck size={38} /><h2>הניסוי מתחיל במשחק מאושר</h2><p>צרו משחק, בדקו את התצוגה למשתתפים ואשרו אותו לפני הגדרת הניסוי.</p><Link className="btn btn-primary" to="/games">למשחקים שלי</Link></div>}</>;
}