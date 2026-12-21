import React, { useState } from 'react';
import { Eye } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import PreviewFlow from '@/components/lab/PreviewFlow';
export default function GamePreview({ game, onClose }) {
  const [role, setRole] = useState(1);
  return <Dialog open={!!game} onOpenChange={open => !open && onClose()}><DialogContent dir="rtl" className="game-preview-dialog"><div className="preview-header"><span className="preview-icon"><Eye size={21} /></span><div><DialogTitle>תצוגת משתתף</DialogTitle><DialogDescription>{game?.title || 'משחק חדש'} · תצוגה מקדימה</DialogDescription></div></div><div className="preview-role-bar"><span>נקודת מבט</span><div className="filter-tabs">{[1, 2].map(r => <button key={r} className={r === role ? 'selected' : ''} onClick={() => setRole(r)}>שחקן {r}</button>)}</div><span className="preview-only-label">לא נשמרים נתונים</span></div>{game && <PreviewFlow key={`${game.id || 'new'}-${role}`} game={game} role={role} />}</DialogContent></Dialog>;
}