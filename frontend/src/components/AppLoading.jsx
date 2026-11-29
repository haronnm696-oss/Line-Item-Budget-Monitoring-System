import { useEffect, useState } from 'react';
import OrbitBackground from './OrbitBackground';
import { scheduleLoadingStages } from '../lib/appLoadingStage';
import '../styles/app-loading.css';

const TEXT = {
  brand: { title: 'LIB Monitoring System', line: null },
  waking: {
    title: 'Starting the server…',
    line: 'The system was idle, so the first load can take up to a minute. Please keep this page open.',
  },
  slow: {
    title: 'Taking longer than usual',
    line: "The server isn't answering yet. Check your connection, then try again.",
  },
};

/**
 * Full-screen branded loading view. Shown while the app checks the session
 * on first load (AuthContext `checking`). Pass serverStages={false} for a
 * plain logo-only fallback (e.g. a lazy route chunk).
 */
export default function AppLoading({ serverStages = true }) {
  const [stage, setStage] = useState('brand');

  useEffect(() => scheduleLoadingStages(setStage, { serverStages }), [serverStages]);

  const { title, line } = TEXT[stage];
  const slow = stage === 'slow';

  return (
    <div className={`app-loading${slow ? ' app-loading--slow' : ''}`}>
      <OrbitBackground />
      <div className="app-loading__content">
        <div className="app-loading__mark" aria-hidden="true">
          <span className="app-loading__ring" />
          {!slow && <span className="app-loading__arc" />}
          <img className="app-loading__icon" src="/brand/lib-icon-white.png" alt="" />
        </div>

        <div role="status" aria-live="polite" className="app-loading__text">
          <p className="app-loading__title">
            {slow && (
              <svg className="app-loading__warn" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
                <path d="M12 3 2 20h20Z" />
                <path d="M12 10v4M12 17h.01" />
              </svg>
            )}
            {title}
          </p>
          {line && <p className="app-loading__line">{line}</p>}
        </div>

        {stage === 'waking' && <div className="app-loading__bar" aria-hidden="true"><span /></div>}

        {slow && (
          <button type="button" className="app-loading__retry" onClick={() => window.location.reload()}>
            Try again
          </button>
        )}
      </div>
    </div>
  );
}
