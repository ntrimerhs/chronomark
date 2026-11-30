/* Every backend call carries the signed-in user's access token.

   The endpoints that cost money are guarded on the server, so the browser has
   to prove who it is on each request. Rather than edit thirty fetch calls and
   forget the thirty-first, the token is attached once here, to any request
   that leaves for API_BASE_URL -- including the ones written next month.

   Nothing else changes: only the Authorization header is added, only for our
   own backend, and only when there is a session to prove. */

import { API_BASE_URL } from '../config'
import axios from 'axios'
import { supabase, AUTH_ENABLED } from './supabaseClient'

/* The API refuses processing until the user has given the China-transfer
   consent. Tell the UI so it can open the consent dialog. */
export const CONSENT_EVENT = 'cm:consent-required'
function announceIfConsentRequired(status, body) {
  if (status === 403 && body && body.code === 'consent_required') {
    window.dispatchEvent(new CustomEvent(CONSENT_EVENT))
  }
}
axios.interceptors.response.use(
  (response) => response,
  (error) => {
    announceIfConsentRequired(error?.response?.status, error?.response?.data)
    return Promise.reject(error)
  },
)

const nativeFetch = window.fetch.bind(window)
const BASE = String(API_BASE_URL || '').replace(/\/+$/, '')

async function accessToken() {
  if (!AUTH_ENABLED) return null
  try {
    const { data } = await supabase.auth.getSession()
    return data?.session?.access_token ?? null
  } catch {
    return null
  }
}

function urlOf(input) {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  return input?.url ?? ''
}

function isOurApi(url) {
  if (!url) return false
  if (url.startsWith('//')) {
    // Protocol-relative: the browser resolves it to another origin entirely
    // ("//evil.example/x"), so it is not ours no matter how it starts.
    return false
  }
  if (url.startsWith('/')) {
    // A relative call is same-origin, which in development is the Vite proxy
    // and in production is Caddy in front of this same backend.
    return true
  }
  // An empty base means "the API is this origin", which is the production
  // default; only an absolute URL can be judged by prefix then.
  return Boolean(BASE) && url.startsWith(BASE)
}

export function installAuthFetch() {
  if (window.__cmAuthFetch) return
  window.__cmAuthFetch = true

  window.fetch = async (input, init) => {
    const url = urlOf(input)
    if (!isOurApi(url) || url.includes('/auth/v1/')) {
      return nativeFetch(input, init)
    }
    const send = async (...args) => {
      const response = await nativeFetch(...args)
      if (response.status === 403) {
        response.clone().json().then((b) => announceIfConsentRequired(403, b)).catch(() => {})
      }
      return response
    }

    // A Request object carries its own headers; a plain call carries an init.
    const request = typeof input === 'object' && input !== null && 'headers' in input && !init
      ? input
      : null
    const existing = init?.headers ?? request?.headers
    const headers = new Headers(existing || undefined)
    if (headers.has('Authorization')) {
      return send(input, init)
    }

    const token = await accessToken()
    if (token) headers.set('Authorization', `Bearer ${token}`)

    if (request) {
      return send(new Request(request, { headers }))
    }
    return send(input, { ...(init || {}), headers })
  }
}

installAuthFetch()
