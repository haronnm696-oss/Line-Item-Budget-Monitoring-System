import axios from 'axios';
import { invalidateApiCache } from './cache';
import { isMutation } from '../lib/apiCache';
import { activity, showsProgress } from '../lib/loadingActivity';

// Laravel Sanctum SPA auth needs credentials sent on every request and the
// XSRF cookie set before the first POST. baseURL comes from .env (see .env.example).
const client = axios.create({
  baseURL: import.meta.env.VITE_API_URL ?? '',
  withCredentials: true,
  withXSRFToken: true,
  headers: { Accept: 'application/json' },
});

// If you switch to bearer-token auth instead of Sanctum's SPA cookie mode,
// uncomment this and store the token from the login response.
// client.interceptors.request.use((config) => {
//   const token = localStorage.getItem('lib_token');
//   if (token) config.headers.Authorization = `Bearer ${token}`;
//   return config;
// });

// Any write (saved or not: a timeout may still have been saved) and any 401
// clear the GET cache (api/cache.js), so the budget numbers, project list and
// user are loaded again, and never carried over to another sign-in.
// The top progress bar (components/TopProgress.jsx) follows data GETs, not
// background polls (lib/loadingActivity.js). The end function rides on the
// config (axios copies the config, so it cannot be looked up by identity).
client.interceptors.request.use((config) => {
  if (showsProgress(config.method, config.url)) config.libProgressEnd = activity.begin();
  return config;
});
function endProgress(config) {
  if (typeof config?.libProgressEnd === 'function') config.libProgressEnd();
}

client.interceptors.response.use(
  (res) => {
    endProgress(res.config);
    if (isMutation(res.config?.method)) invalidateApiCache();
    return res;
  },
  (err) => {
    endProgress(err.config);
    if (isMutation(err.config?.method) || err.response?.status === 401) invalidateApiCache();
    if (err.response?.status === 401) {
      // Session expired or never authenticated — let the caller redirect to /login.
      window.dispatchEvent(new CustomEvent('lib:unauthorized'));
    }
    return Promise.reject(err);
  }
);

export default client;
