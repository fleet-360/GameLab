import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { adminCall } from '@/lib/labAdmin';
import GamesTable from '@/components/lab/GamesTable';
import GamePreview from '@/components/lab/GamePreview';
export default function Games() {
  const [preview, setPreview] = useState(null);
  const { data = [], isPending, error } = useQuery({ queryKey: ['games'], queryFn: async () => (await adminCall('adminGames', { action: 'list' })).games || [] });
  return <><div className="page-heading"><div><span className="eyebrow page-eyebrow">מרעיון למשחק</span><h1>המשחקים שלי</h1><p>יוצרים, מדייקים ובודקים את המשחק הבא.</p></div><Link className="btn btn-primary" to="/games/new"><Plus size={17} /> יצירת משחק חדש</Link></div>{error && <div className="form-error">{error.message}</div>}<GamesTable games={data} loading={isPending} onPreview={setPreview} /><GamePreview game={preview} onClose={() => setPreview(null)} /></>;
}