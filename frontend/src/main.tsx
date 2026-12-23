import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';
import './utilities.css';
import './ims-theme.css';
import './inventory.css';
import './readable-type.css';
import './classic-ticket.css';
import './navigation-ux.css';
import './responsive-review.css';
import './table-status-colors.css';

if (/^\/platform\/?$/.test(window.location.pathname)) window.history.replaceState(null, '', '/');
createRoot(document.getElementById('root')!).render(<App />);
