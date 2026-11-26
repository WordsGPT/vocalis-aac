import React, { useEffect, useRef, useState } from 'react';
import App from './App.jsx';
import { LANGUAGE_STORAGE_KEY, t as translate } from './i18n';

function currentAppLang() {
  try {
    return localStorage.getItem(LANGUAGE_STORAGE_KEY) || 'es';
  } catch {
    return 'es';
  }
}

export default function AuthGate() {
  const [authenticated, setAuthenticated] = useState(true);
  const [authRequired, setAuthRequired] = useState(false);
  // Read through a ref so the session check runs once instead of re-fetching
  // /api/session every time authRequired flips.
  const authRequiredRef = useRef(authRequired);
  useEffect(() => {
    authRequiredRef.current = authRequired;
  }, [authRequired]);

  useEffect(() => {
    let cancelled = false;
    fetch('./api/session')
      .then(response => {
        if (!response.ok) return { authenticated: true, auth_required: false };
        return response.json();
      })
      .then(data => {
        if (!data || cancelled) return;
        if (data.auth_required === false) {
          setAuthenticated(true);
          setAuthRequired(false);
        } else {
          setAuthenticated(!!data.authenticated);
          setAuthRequired(true);
        }
      })
      .catch(() => {
        if (cancelled) return;
        setAuthenticated(true);
        setAuthRequired(false);
      });
    const expired = () => {
      if (authRequiredRef.current) setAuthenticated(false);
    };
    window.addEventListener('vocalis:unauthorized', expired);
    return () => {
      cancelled = true;
      window.removeEventListener('vocalis:unauthorized', expired);
    };
  }, []);

  const login = async (username, password) => {
    const response = await fetch('./api/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      // Server detail is untranslated; keep it in the console, show a translated message.
      console.warn('Login failed:', response.status, data?.detail || '');
      throw new Error(translate(currentAppLang(), 'auth.loginError'));
    }
    setAuthenticated(true);
  };

  const logout = async () => {
    await fetch('./api/logout', { method: 'POST' });
    setAuthenticated(false);
  };

  return <App voiceAuthenticated={authenticated} authRequired={authRequired} onVoiceLogin={login} onLogout={logout} />;
}
