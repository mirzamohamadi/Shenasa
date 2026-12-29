/*
 * config.js — public runtime configuration for Shenasa.
 *
 * Everything here is PUBLIC (no secrets — the OAuth2 client is a public
 * client using PKCE). Defaults ship in this file; they can be overridden:
 *   1. at runtime via URL query parameters
 *      (?apiUrl=&oidcClientId=&oidcScope=&oidcRedirectUri=&theme=), or
 *   2. persistently from the Settings page (stored in localStorage).
 *
 * URL query parameters take precedence over localStorage, which takes
 * precedence over the shipped defaults.
 *
 * Attaches:
 *   window.SHENASA_CONFIG  — the effective merged configuration object
 *   window.ShenaConfig     — helpers (get/save/reset/oauthBase/resolve)
 */
(function (global) {
  'use strict';

  var deployment = global.SHENASA_RBAC_CONFIG || {};
  var DEFAULTS = {
    // Deployment-only. URL and local storage cannot change the role map.
    rbacMode: deployment.rbacMode || 'access-service',
    adminGroups: deployment.adminGroups || [],
    groupRoles: deployment.groupRoles || {},
    // Base URL of the Kanidm REST API. MUST end in /v1.
    apiUrl: 'https://idm.example.com/v1',
    // Public OIDC client (Authorization Code + PKCE, no secret).
    oidcClientId: 'shenasa_admin_ui',
    /* Request Kanidm's built-in "groups" scope too: group SPNs in the
       token are what Shenasa maps to UI roles (RBAC). */
    oidcScope: 'openid profile email groups',
    // Must be registered as an allowed redirect/landing URL on the client.
    // For single-origin deployments use the Shenasa origin, e.g.
    // https://idm.example.com/admin/ (or the value Kanidm expects, such as
    // https://idm.example.com/oauth2/redirect when proxied behind Kanidm).
    oidcRedirectUri: 'https://idm.example.com/oauth2/redirect',
    // 'light' | 'dark' | 'auto'
    theme: 'light',
    // Minutes of inactivity before an automatic sign-out. 0 = disabled
    // (the browser may keep the session until logout/server expiry).
    idleTimeoutMin: 0,
    // Optional community language pack code (BCP-47-ish, e.g. 'de', 'fa').
    // '' or 'en' = English core, no pack fetch. See js/i18n.js / locales/.
    locale: '',
    // Optional WebSocket URL for the hardened OS Terminal Bridge sidecar
    // (e.g. wss://idm.example.com/admin/terminal/ws). Empty = disabled.
    terminalWsUrl: ''
  };

  var ALLOWED_KEYS = [
    'apiUrl', 'oidcClientId', 'oidcScope', 'oidcRedirectUri', 'theme', 'idleTimeoutMin', 'locale', 'terminalWsUrl'
  ];
  var STORAGE_KEY = 'shenasa.config';

  // Absolute http(s) URL that is safe to assign to location / <a href>.
  // https is always allowed; plain http is only allowed to loopback so a
  // crafted ?apiUrl=javascript:… or data:… cannot become an XSS sink, and
  // a remote http:// IdP cannot be injected over a TLS-served UI.
  function isSafeHttpUrl(v) {
    if (typeof v !== 'string') return false;
    var s = v.trim();
    if (!s || /\s/.test(s)) return false;
    if (/^https:\/\/[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?(\/[^\s]*)?$/i.test(s)) {
      return true;
    }
    return /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:[0-9]{1,5})?(\/[^\s]*)?$/i.test(s);
  }

  // Absolute ws(s) URL for the optional OS Terminal Bridge. wss:// is allowed
  // anywhere; plain ws:// is only allowed to loopback for local development.
  function isSafeWsUrl(v) {
    if (typeof v !== 'string') return false;
    var s = v.trim();
    if (!s || /\s/.test(s)) return false;
    if (/^wss:\/\/[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?(\/[^\s]*)?$/i.test(s)) {
      return true;
    }
    return /^ws:\/\/(localhost|127\.0\.0\.1|\[::1\])(:[0-9]{1,5})?(\/[^\s]*)?$/i.test(s);
  }

  // Hostname of an absolute http(s) URL (scheme://host[:port]/...).
  // Userinfo (@) and backslashes make the host unparseable -> ''.
  function hostOf(url) {
    var m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#\s]+)/i.exec(String(url || ''));
    var host = m ? m[1] : '';
    if (host.lastIndexOf('@') >= 0) return ''; // reject userinfo tricks outright
    return host.toLowerCase();
  }

  // Strip the port from a host (keeps IPv6 literals like [::1] intact).
  function bareHost(hostWithPort) {
    var h = String(hostWithPort || '');
    if (h.charAt(0) === '[') {
      var end = h.indexOf(']');
      return end >= 0 ? h.slice(0, end + 1) : h;
    }
    return h.replace(/:[0-9]+$/, '');
  }

  function loopbackHost(host) {
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
  }

  // Coarse registrable-domain approximation: the last two labels. Good
  // enough to tell attacker.tld from example.com; multi-part public
  // suffixes (co.uk, com.au) can false-ALLOW, which is why the login page
  // ALSO renders a prominent banner whenever the API origin differs from
  // the SPA origin (see app.js renderLogin).
  function sameRegistrableDomain(hostA, hostB) {
    var a = String(hostA || '').split('.');
    var b = String(hostB || '').split('.');
    if (a.length < 2 || b.length < 2) return false;
    return a.slice(-2).join('.') === b.slice(-2).join('.');
  }

  // The ?apiUrl= query override is UNAUTHENTICATED: a crafted link could
  // point the whole client (and the SSO sign-in) at an attacker's server —
  // a credential-phishing page rendered under the trusted origin's URL
  // bar, silently overriding localStorage AND the shipped defaults. A
  // QUERY override may therefore only re-point the API inside the
  // deployment's own registrable domain (or the SPA origin itself).
  // Deliberate exceptions:
  //   - loopback SPA origins (dev: npm start on localhost) may override to
  //     any https URL — localhost is not a phishing surface and the
  //     documented quick start needs it;
  //   - the Settings-page override is an explicit operator action and
  //     stays unrestricted (it is also where cross-domain topologies are
  //     configured on purpose).
  function restrictQueryApiUrl(q) {
    if (!q || !q.apiUrl) return q;
    var loc = global.location;
    var originUrl = loc && loc.origin ? String(loc.origin)
      : (loc && loc.href ? /^([a-z][a-z0-9+.-]*:\/\/[^/?#\s]*)/i.exec(loc.href)[0] : '');
    var originHost = bareHost(hostOf(originUrl));
    if (!originHost) return q; // no location context (tests/embedders)
    if (loopbackHost(originHost)) return q; // dev quick start
    var apiHost = bareHost(hostOf(q.apiUrl));
    if (!apiHost) { delete q.apiUrl; return q; }
    if (apiHost === originHost || sameRegistrableDomain(apiHost, originHost)) return q;
    delete q.apiUrl; // cross-domain link: dropped, defaults/storage win
    return q;
  }

  function parseQuery(search) {
    var out = {};
    if (!search) return out;
    var q = search.charAt(0) === '?' ? search.slice(1) : search;
    if (!q) return out;
    var pairs = q.split('&');
    for (var i = 0; i < pairs.length; i++) {
      if (!pairs[i]) continue;
      var kv = pairs[i].split('=');
      var key, val;
      try {
        key = decodeURIComponent(kv[0] || '');
        val = decodeURIComponent((kv[1] || '').replace(/\+/g, ' '));
      } catch (e) {
        continue; // malformed % sequences must not crash boot()
      }
      out[key] = val;
    }
    return out;
  }

  function pickAllowed(source) {
    var out = {};
    if (!source) return out;
    for (var i = 0; i < ALLOWED_KEYS.length; i++) {
      var k = ALLOWED_KEYS[i];
      if (typeof source[k] === 'string' && source[k] !== '') out[k] = source[k];
    }
    if (out.theme && out.theme !== 'light' && out.theme !== 'dark' && out.theme !== 'auto') {
      delete out.theme;
    }
    // Locale codes are constrained to a strict shape so a config value can
    // never become a path-traversal or URL for the pack fetch.
    if (out.locale && !/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(out.locale)) {
      delete out.locale;
    }
    // Drop javascript:/data:/file: (and any non-http(s)) before they can
    // reach location.assign or an href. Unknown / malformed values fall
    // back to the shipped defaults.
    if (out.apiUrl && !isSafeHttpUrl(out.apiUrl)) delete out.apiUrl;
    if (out.oidcRedirectUri && !isSafeHttpUrl(out.oidcRedirectUri)) delete out.oidcRedirectUri;
    if (out.terminalWsUrl && !isSafeWsUrl(out.terminalWsUrl)) delete out.terminalWsUrl;
    return out;
  }

  function readStorage(storage) {
    try {
      var raw = (storage || global.localStorage).getItem(STORAGE_KEY);
      if (!raw) return {};
      return pickAllowed(JSON.parse(raw));
    } catch (e) {
      return {};
    }
  }

  // Pure merge: defaults < localStorage overrides < URL query overrides.
  function resolve(storageOverrides, searchString) {
    var merged = {};
    var k;
    for (k in DEFAULTS) merged[k] = DEFAULTS[k];
    var fromStorage = pickAllowed(storageOverrides);
    for (k in fromStorage) merged[k] = fromStorage[k];
    var fromQuery = pickAllowed(parseQuery(searchString));
    restrictQueryApiUrl(fromQuery);
    for (k in fromQuery) merged[k] = fromQuery[k];
    return merged;
  }

  // Strip any trailing slashes from a URL.
  function stripTrailingSlashes(url) {
    return String(url || '').replace(/\/+$/, '');
  }

  // The OAuth/OIDC and WebAuthn session endpoints live at the ORIGIN ROOT,
  // NOT under /v1. Compute that base by stripping a trailing "/v1" from the
  // configured API URL.
  function oauthBaseOf(apiUrl) {
    var base = stripTrailingSlashes(apiUrl);
    if (/\/v1$/i.test(base)) base = base.slice(0, -3);
    return stripTrailingSlashes(base);
  }

  var Config = {
    DEFAULTS: DEFAULTS,
    keys: ALLOWED_KEYS.slice(),
    storageKey: STORAGE_KEY,
    parseQuery: parseQuery,
    resolve: resolve,
    oauthBaseOf: oauthBaseOf,
    isSafeHttpUrl: isSafeHttpUrl,
    isSafeWsUrl: isSafeWsUrl,

    // Load the effective config for this page load.
    load: function (searchString) {
      return resolve(readStorage(), searchString != null
        ? searchString
        : (global.location ? global.location.search : ''));
    },

    // Persist overrides to localStorage (Settings page). Only allowed keys
    // are written; values remain public — never store secrets. Storage may
    // be unavailable (Safari private mode, quota): the caller is told so a
    // failed save no longer throws unhandled and silently loses the config.
    save: function (map) {
      try {
        global.localStorage.setItem(STORAGE_KEY, JSON.stringify(pickAllowed(map)));
        return true;
      } catch (e) {
        return false;
      }
    },
    reset: function () {
      try {
        global.localStorage.removeItem(STORAGE_KEY);
        return true;
      } catch (e) {
        return false;
      }
    },
    storedOverrides: function () {
      return readStorage();
    },

    // Effective-value helpers (read from window.SHENASA_CONFIG).
    get: function (key) { return global.SHENASA_CONFIG[key]; },
    apiUrl: function () { return stripTrailingSlashes(global.SHENASA_CONFIG.apiUrl || ''); },
    oauthBase: function () { return oauthBaseOf(global.SHENASA_CONFIG.apiUrl || ''); },
    clientId: function () { return global.SHENASA_CONFIG.oidcClientId; },
    scope: function () { return global.SHENASA_CONFIG.oidcScope; },
    redirectUri: function () { return global.SHENASA_CONFIG.oidcRedirectUri; },
    theme: function () { return global.SHENASA_CONFIG.theme || 'light'; },
    locale: function () { return global.SHENASA_CONFIG.locale || ''; },
    terminalWsUrl: function () { return global.SHENASA_CONFIG.terminalWsUrl || ''; },
    // Idle sign-out in whole minutes (0 = disabled). Clamped to sane bounds.
    idleTimeoutMin: function () {
      var v = parseFloat(global.SHENASA_CONFIG.idleTimeoutMin, 10);
      if (!isFinite(v) || v <= 0) return 0;
      return Math.min(1440, v);
    }
  };

  global.ShenaConfig = Config;
  global.SHENASA_CONFIG = Config.load();
})(typeof window !== 'undefined' ? window : globalThis);
