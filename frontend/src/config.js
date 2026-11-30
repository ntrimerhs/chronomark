// Base URL for the backend API.
//
// Production builds get VITE_API_URL from docker-compose build args. A build
// that forgets it used to fall back to http://localhost:8000, which is worse
// than failing: the bundle ships, the page loads, and every Authorization header
// goes to whatever process owns port 8000 on the reader's machine. Same-origin
// (empty string) is the safe default in a production build, and localhost is
// only for `vite dev`.
const configured = (import.meta.env.VITE_API_URL || '').trim();

export const API_BASE_URL =
  configured || (import.meta.env.DEV ? 'http://localhost:8000' : '');
