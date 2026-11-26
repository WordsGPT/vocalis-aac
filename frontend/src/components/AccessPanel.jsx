import React, { useState } from 'react';
import { useI18n } from '../i18n';

export function AccessPanel({ authenticated, onLogin, onLogout }) {
  const { t } = useI18n();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');

  if (authenticated) {
    return (
      <div className="rounded-xl border border-[#bbdcc5] bg-[#edf8f1] p-4 text-sm text-[#1f6a4a]">
        <p className="m-0 mb-2 font-medium">{t('access.signedInMsg')}</p>
        <button
          type="button"
          onClick={onLogout}
          className="px-3 py-1.5 rounded-lg bg-white border border-[#bbdcc5] text-[#1f6a4a] font-semibold underline cursor-pointer"
        >
          {t('access.signOut')}
        </button>
      </div>
    );
  }

  return (
    <form
      className="rounded-xl border border-[#e1e5ee] bg-[#fafbfe] p-4 text-sm text-[#242b40]"
      onSubmit={async (event) => {
        event.preventDefault();
        setError('');
        try {
          await onLogin(username, password);
          setPassword('');
        } catch (problem) {
          setError(problem.message);
        }
      }}
    >
      <h3 className="font-bold text-[#242b40] m-0">{t('access.title')}</h3>
      <p className="text-xs text-[#606b80] mt-1 mb-3">{t('access.desc')}</p>
      <input
        aria-label={t('access.username')}
        autoComplete="username"
        required
        value={username}
        onChange={(event) => setUsername(event.target.value)}
        placeholder={t('access.username')}
        className="block w-full mb-2.5 p-2.5 rounded-xl bg-white border border-[#cfd6e6] text-[#242b40] focus:outline-none focus:border-[#5146bd]"
      />
      <input
        aria-label={t('access.password')}
        type="password"
        autoComplete="current-password"
        required
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        placeholder={t('access.password')}
        className="block w-full mb-2.5 p-2.5 rounded-xl bg-white border border-[#cfd6e6] text-[#242b40] focus:outline-none focus:border-[#5146bd]"
      />
      <button
        type="submit"
        className="w-full p-2.5 rounded-xl bg-[#5146bd] hover:bg-[#40359e] text-white font-bold cursor-pointer transition-colors"
      >
        {t('access.signIn')}
      </button>
      {error && <p role="alert" className="text-[#9c3944] text-xs font-medium mt-2">{error}</p>}
    </form>
  );
}
