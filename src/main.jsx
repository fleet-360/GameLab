import React from 'react';
import ReactDOM from 'react-dom/client';
import App from '@/App.jsx';
// Heebo (text) and Rubik (the participant screens' headings) are served with the app (Q36), in the
// weights the screens use: nothing is loaded from Google Fonts.
import '@fontsource/heebo/300.css';
import '@fontsource/heebo/400.css';
import '@fontsource/heebo/500.css';
import '@fontsource/heebo/600.css';
import '@fontsource/heebo/700.css';
import '@fontsource/heebo/800.css';
import '@fontsource/rubik/500.css';
import '@fontsource/rubik/700.css';
import '@fontsource/rubik/800.css';
import '@/index.css';

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
