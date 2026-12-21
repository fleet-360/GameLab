import React from 'react';
import ReactQuill from 'react-quill-new';
import 'react-quill-new/dist/quill.snow.css';
import FieldError from '@/components/lab/FieldError';
const modules = { toolbar: [[{ header: [1, 2, false] }], ['bold', 'italic', 'underline'], [{ list: 'ordered' }, { list: 'bullet' }], [{ direction: 'rtl' }, { align: [] }], ['clean']] };
export default function InstructionsEditor({ game, setGame, errors, readOnly = false }) {
  return <div className="form-stack"><div className="section-heading"><h2>הוראות למשתתפים</h2><p>הסבירו את מהלך המשחק, את הניקוד ואת אופן קבלת ההחלטות.</p></div><ReactQuill theme="snow" readOnly={readOnly} value={game.instructions} modules={modules} formats={['header', 'bold', 'italic', 'underline', 'list', 'direction', 'align']} onChange={instructions => { if (!readOnly) setGame(g => ({ ...g, instructions })); }} placeholder="ברוכים הבאים לניסוי…" /><FieldError errors={errors} field="instructions" /><label className="check-field"><input type="checkbox" checked={game.show_table} onChange={e => setGame(g => ({ ...g, show_table: e.target.checked }))} /><div><b>שילוב טבלת התשלומים בדף ההוראות</b><small>הטבלה תתווסף מתחת לטקסט ותוצג מנקודת המבט של המשתתף.</small></div></label></div>;
}
