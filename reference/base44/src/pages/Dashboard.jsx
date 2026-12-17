import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ArrowLeft, Shapes, BadgeCheck, FlaskConical, Lightbulb, ChevronLeft } from 'lucide-react';
import { adminCall } from '@/lib/labAdmin';
import DashboardHero from '@/components/lab/DashboardHero';
import StatsCards from '@/components/lab/StatsCards';
import GamesTable from '@/components/lab/GamesTable';
import GamePreview from '@/components/lab/GamePreview';
export default function Dashboard() {
  const [preview, setPreview] = useState(null);
  const { data: games = [], isPending, error } = useQuery({ queryKey: ['games'], queryFn: async () => (await adminCall('adminGames', { action: 'list' })).games || [] });
  return <><div className="page-heading"><div><span className="eyebrow page-eyebrow">סביבת העבודה שלכם</span><h1>מבט על המחקר</h1><p>כל המשחקים, הרעיונות והניסויים — במקום אחד.</p></div><span className="quiet-label"><span /> מתכננים את הצעד הבא</span></div><DashboardHero /><div className="section-title"><h2>תמונת מצב</h2><span>מעודכן לפי המשחקים השמורים שלכם</span></div><StatsCards games={games} loading={isPending} />{error && <div className="form-error">לא ניתן לטעון את המשחקים: {error.message}</div>}<div className="dashboard-bottom-grid"><GamesTable games={games} loading={isPending} compact onPreview={setPreview} /><aside className="research-aside"><section className="panel process-panel"><span className="eyebrow">צעד אחר צעד</span><h2>ממשחק לניסוי</h2><p>תהליך פשוט. מחקר מדויק.</p><div className="process-list">{[{ icon: Shapes, title: 'יוצרים משחק', text: 'פעולות, נקודות והוראות למשתתפים', to: '/games/new' }, { icon: BadgeCheck, title: 'בודקים ומאשרים', text: 'תצוגה מקדימה ובדיקת כל ההגדרות', to: '/games' }, { icon: FlaskConical, title: 'מגדירים ניסוי', text: 'אינטראקציות, זמנים וחלונות הצטרפות', to: '/experiments/new' }].map(({ icon: Icon, title, text, to }, i) => <Link className="process-step" to={to} key={title}><span className="process-step-icon"><Icon size={19} /></span><div><small>0{i + 1}</small><h3>{title}</h3><p>{text}</p></div><ChevronLeft size={15} /></Link>)}</div></section><div className="tip-card"><Lightbulb size={20} /><div><h3>התחילו מנקודת המבט של המשתתף</h3><p>התצוגה המקדימה מאפשרת לבדוק את ההוראות והתשלומים דרך העיניים של כל שחקן.</p></div></div></aside></div><GamePreview game={preview} onClose={() => setPreview(null)} /></>;
}