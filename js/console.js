/*
 * console.js — Hybrid Console / Terminal Mode for Shenasa.
 *
 * Two modes in one tab (#/console):
 *   1. Kanidm REST Console (pure SPA, zero backend):
 *      Translates kanidm CLI-style commands, /v1/raw/* queries, and direct
 *      REST calls ("api METHOD PATH [JSON]") over the user's real session.
 *   2. OS Terminal (optional WSS PTY Bridge — deploy/terminal-bridge/):
 *      Connects over WebSocket (wss://) to a hardened server-side bridge that
 *      authenticates against Kanidm (/v1/self + role check) and streams an
 *      interactive OS / kanidm-CLI shell.
 *
 * Strict CSP compliant: no inline scripts, no inline style attributes.
 * Every rendered output is textContent / Ui.esc()-escaped.
 */
(function (global) {
  'use strict';

  function esc(s) { return global.Ui.esc(s); }
  function t(k, v) { return global.t(k, v); }

  // ---- Command tokenizer (supports single/double quotes and backslash) ---
  function tokenize(line) {
    var s = String(line == null ? '' : line).trim();
    var tokens = [];
    var cur = '';
    var quote = '';
    var hasToken = false;
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (quote) {
        if (ch === '\\' && quote === '"' && i + 1 < s.length) {
          cur += s.charAt(++i);
        } else if (ch === quote) {
          quote = '';
        } else {
          cur += ch;
        }
      } else if ((ch === '"' || ch === "'") && !hasToken) {
        quote = ch;
        hasToken = true;
      } else if (/\s/.test(ch)) {
        if (hasToken) {
          tokens.push(cur);
          cur = '';
          hasToken = false;
        }
      } else if (ch === '\\' && i + 1 < s.length) {
        cur += s.charAt(++i);
        hasToken = true;
      } else {
        cur += ch;
        hasToken = true;
      }
    }
    if (quote) throw new Error('Unterminated quote in command.');
    if (hasToken) tokens.push(cur);
    return tokens;
  }

  function formatOutput(val) {
    if (val === undefined || val === null) return '(ok — empty response)';
    if (typeof val === 'string') return val;
    try { return JSON.stringify(val, null, 2); }
    catch (e) { return String(val); }
  }

  function parseJsonArg(str, label) {
    try { return JSON.parse(str); }
    catch (e) { throw new Error('Invalid JSON for ' + (label || 'argument') + ': ' + e.message); }
  }

  var HELP_TEXT = [
    'Shenasa Kanidm REST Console — available commands (leading "kanidm" is optional):',
    '',
    '  Session & info:',
    '    help                                         Show this help',
    '    clear                                        Clear console output',
    '    whoami                                       GET /v1/self',
    '    version                                      Show detected Kanidm server version',
    '    reauth                                       Trigger passkey step-up write unlock',
    '',
    '  People:',
    '    kanidm person list                           List all persons',
    '    kanidm person get <name>                     Show person entry',
    '    kanidm person create <name> <display> [mail] Create a person',
    '    kanidm person delete <name>                  Soft-delete a person',
    '    kanidm person credential status <name>       Show credential status',
    '    kanidm person reset-link <name> [ttl_sec]    Create credential-reset intent',
    '    kanidm person ssh list <name>                List SSH public keys',
    '    kanidm person ssh add <name> <tag> <pubkey>  Add SSH public key',
    '    kanidm person ssh delete <name> <tag>        Delete SSH public key',
    '    kanidm person posix set <name> [gid] [shell] Enable/update POSIX extension',
    '    kanidm person uat list <name>                List active user auth tokens',
    '    kanidm person uat revoke <name> <token_id>   Revoke a user auth token',
    '',
    '  Groups:',
    '    kanidm group list                            List all groups',
    '    kanidm group get <name>                      Show group entry',
    '    kanidm group create <name> [description]     Create a group',
    '    kanidm group delete <name>                   Delete a group',
    '    kanidm group add-members <grp> <m1> [m2...]  Add member(s) to group',
    '    kanidm group remove-members <grp> <m1> [...] Remove member(s) from group',
    '    kanidm group posix set <grp> [gid]           Enable/update POSIX on group',
    '    kanidm group account-policy enable <grp>     Enable account_policy on group',
    '    kanidm group account-policy <setting> <grp> [val]  Set/reset policy attr',
    '',
    '  Service accounts:',
    '    kanidm service-account list | get <id> | create <id> <dn> <mgr> | delete <id>',
    '    kanidm service-account credential status <id> | generate <id>',
    '    kanidm service-account api-token list <id> | generate <id> <label> [--rw] | destroy <id> <tid>',
    '    kanidm service-account ssh list <id> | add <id> <tag> <pubkey> | delete <id> <tag>',
    '    kanidm service-account posix set <id> [gid] [shell]',
    '    kanidm service-account session list <id> | destroy <id> <token_id>',
    '    kanidm service-account validity expire-at <id> <iso|now|clear> | begin-from <id> <iso|clear>',
    '    kanidm service-account into-person <id>',
    '',
    '  OAuth2 / Domain / Recycle / System:',
    '    kanidm system oauth2 list | get <id> | delete <id> | show-basic-secret <id>',
    '    kanidm system oauth2 update-scope-map <id> <group> <scope1> [scope2...]',
    '    kanidm domain show | set-displayname <name>',
    '    kanidm recycle list | revive <uuid>',
    '    kanidm system show | schema | access-profile list | sync list',
    '',
    '  Low-level raw directory & direct REST:',
    '    kanidm raw search <json-filter>              POST /v1/raw/search',
    '    kanidm raw create <json-payload>             POST /v1/raw/create',
    '    kanidm raw modify <json-payload>             POST /v1/raw/modify',
    '    kanidm raw delete <json-filter>              POST /v1/raw/delete',
    '    api <METHOD> </v1/...|/scim/v1/...> [json]   Direct REST API request'
  ].join('\n');

  var AUTOCOMPLETE_WORDS = [
    'help', 'clear', 'whoami', 'version', 'reauth', 'api',
    'kanidm person list', 'kanidm person get ', 'kanidm person create ',
    'kanidm person delete ', 'kanidm person credential status ',
    'kanidm person reset-link ', 'kanidm person ssh list ', 'kanidm person ssh add ',
    'kanidm person posix set ', 'kanidm person uat list ', 'kanidm person uat revoke ',
    'kanidm group list', 'kanidm group get ', 'kanidm group create ',
    'kanidm group delete ', 'kanidm group add-members ', 'kanidm group remove-members ',
    'kanidm group posix set ', 'kanidm group policy set ',
    'kanidm service-account list', 'kanidm service-account get ',
    'kanidm service-account api-token list ', 'kanidm service-account api-token generate ',
    'kanidm system oauth2 list', 'kanidm system oauth2 get ',
    'kanidm system show', 'kanidm system schema', 'kanidm system access-profile list',
    'kanidm system sync list', 'kanidm domain show', 'kanidm recycle list',
    'kanidm recycle revive ', 'kanidm raw search ', 'api GET /v1/'
  ];

  // Pure async command executor. Returns { kind: 'ok'|'info'|'clear', text: string }.
  async function execute(line) {
    var tokens = tokenize(line);
    if (!tokens.length) return { kind: 'info', text: '' };

    var cmd = tokens[0].toLowerCase();
    if (cmd === 'help' || cmd === '?') return { kind: 'info', text: HELP_TEXT };
    if (cmd === 'clear' || cmd === 'cls') return { kind: 'clear', text: '' };
    if (cmd === 'version') {
      return {
        kind: 'info',
        text: 'Kanidm server: ' + (global.Store.serverVersion || 'not detected yet') +
          ' (' + global.Store.serverCompat() + ' — Shenasa supports ' + global.Store.SUPPORTED_KANIDM_LABEL + ')'
      };
    }
    if (cmd === 'whoami') {
      var me = await global.Api.getSelf();
      return { kind: 'ok', text: formatOutput(me) };
    }
    if (cmd === 'reauth') {
      await global.Auth.stepUp();
      return { kind: 'ok', text: 'Write access unlocked until ' + global.Ui.formatDateTime(global.Store.writeExpiry * 1000) };
    }

    // Direct REST: api METHOD PATH [JSON]
    if (cmd === 'api') {
      if (tokens.length < 3) throw new Error('Usage: api <GET|POST|PATCH|PUT|DELETE> </v1/...|/scim/v1/...> [json-body]');
      var method = tokens[1].toUpperCase();
      if (['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].indexOf(method) < 0) {
        throw new Error('Unsupported HTTP method: ' + method);
      }
      var path = tokens[2];
      var body = tokens.length > 3 ? parseJsonArg(tokens.slice(3).join(' '), 'body') : undefined;
      var res = await global.Api.rawRequest(method, path, body);
      return { kind: 'ok', text: formatOutput(res) };
    }

    // Strip optional leading "kanidm"
    var args = cmd === 'kanidm' ? tokens.slice(1) : tokens.slice();
    if (!args.length) return { kind: 'info', text: HELP_TEXT };

    var ns = args[0].toLowerCase();
    var sub = (args[1] || '').toLowerCase();

    // ---- person --------------------------------------------------------
    if (ns === 'person') {
      if (sub === 'list') return { kind: 'ok', text: formatOutput(await global.Api.listPeople()) };
      if (sub === 'get') {
        if (!args[2]) throw new Error('Usage: person get <name>');
        return { kind: 'ok', text: formatOutput(await global.Api.getPerson(args[2])) };
      }
      if (sub === 'create') {
        if (args.length < 4) throw new Error('Usage: person create <name> <displayname> [mail]');
        var cRes = await global.Api.createPerson({ name: args[2], displayname: args[3], mail: args[4] || '' });
        return { kind: 'ok', text: formatOutput(cRes) };
      }
      if (sub === 'delete') {
        if (!args[2]) throw new Error('Usage: person delete <name>');
        return { kind: 'ok', text: formatOutput(await global.Api.deletePerson(args[2])) };
      }
      if (sub === 'credential' && (args[2] || '').toLowerCase() === 'status') {
        if (!args[3]) throw new Error('Usage: person credential status <name>');
        return { kind: 'ok', text: formatOutput(await global.Api.getCredentialStatus(args[3])) };
      }
      if (sub === 'reset-link') {
        if (!args[2]) throw new Error('Usage: person reset-link <name> [ttl_seconds]');
        var intent = await global.Api.resetPassword(args[2], args[3] ? Number(args[3]) : 3600);
        var tok = intent && intent.token ? intent.token : intent;
        var link = global.ShenaConfig.oauthBase() + '/ui/reset?token=' + encodeURIComponent(String(tok || ''));
        return { kind: 'ok', text: 'Reset URL: ' + link + '\n' + formatOutput(intent) };
      }
      if (sub === 'ssh') {
        var sshAct = (args[2] || '').toLowerCase();
        if (sshAct === 'list' && args[3]) return { kind: 'ok', text: formatOutput(await global.Api.listPersonSshKeys(args[3])) };
        if (sshAct === 'add' && args.length >= 6) {
          return { kind: 'ok', text: formatOutput(await global.Api.addPersonSshKey(args[3], args[4], args.slice(5).join(' '))) };
        }
        if (sshAct === 'delete' && args[3] && args[4]) {
          return { kind: 'ok', text: formatOutput(await global.Api.deletePersonSshKey(args[3], args[4])) };
        }
        throw new Error('Usage: person ssh list <id> | add <id> <tag> <pubkey> | delete <id> <tag>');
      }
      if (sub === 'posix' && (args[2] || '').toLowerCase() === 'set') {
        if (!args[3]) throw new Error('Usage: person posix set <name> [gidnumber] [shell]');
        return { kind: 'ok', text: formatOutput(await global.Api.extendPersonUnix(args[3], { gidnumber: args[4], shell: args[5] })) };
      }
      if (sub === 'uat') {
        var uAct = (args[2] || '').toLowerCase();
        if (uAct === 'list' && args[3]) return { kind: 'ok', text: formatOutput(await global.Api.listUserAuthTokens(args[3])) };
        if (uAct === 'revoke' && args[3] && args[4]) {
          return { kind: 'ok', text: formatOutput(await global.Api.revokeUserAuthToken(args[3], args[4])) };
        }
        throw new Error('Usage: person uat list <name> | revoke <name> <token_id>');
      }
      if (sub === 'radius') {
        var rAct = (args[2] || '').toLowerCase();
        if (rAct === 'show' && args[3]) return { kind: 'ok', text: formatOutput(await global.Api.getPersonRadius(args[3])) };
        if (rAct === 'generate' && args[3]) return { kind: 'ok', text: formatOutput(await global.Api.regeneratePersonRadius(args[3])) };
        if (rAct === 'delete' && args[3]) return { kind: 'ok', text: formatOutput(await global.Api.deletePersonRadius(args[3])) };
        throw new Error('Usage: person radius show <name> | generate <name> | delete <name>');
      }
      if (sub === 'certificate') {
        var certAct = (args[2] || '').toLowerCase();
        if (certAct === 'list' && args[3]) return { kind: 'ok', text: formatOutput(await global.Api.listPersonCertificates(args[3])) };
        throw new Error('Usage: person certificate list <name>');
      }
      if (sub === 'identify' && args[2]) {
        return { kind: 'ok', text: formatOutput(await global.Api.identifyUser(args[2], 'Start')) };
      }
      throw new Error('Unknown person subcommand: ' + sub + ' (try "help")');
    }

    // ---- group ---------------------------------------------------------
    if (ns === 'group') {
      if (sub === 'list') return { kind: 'ok', text: formatOutput(await global.Api.listGroups()) };
      if (sub === 'get') {
        if (!args[2]) throw new Error('Usage: group get <name>');
        return { kind: 'ok', text: formatOutput(await global.Api.getGroup(args[2])) };
      }
      if (sub === 'create') {
        if (!args[2]) throw new Error('Usage: group create <name> [description]');
        return { kind: 'ok', text: formatOutput(await global.Api.createGroup({ name: args[2], description: args.slice(3).join(' ') })) };
      }
      if (sub === 'delete') {
        if (!args[2]) throw new Error('Usage: group delete <name>');
        return { kind: 'ok', text: formatOutput(await global.Api.deleteGroup(args[2])) };
      }
      if (sub === 'add-members') {
        if (args.length < 4) throw new Error('Usage: group add-members <group> <member1> [member2...]');
        return { kind: 'ok', text: formatOutput(await global.Api.addGroupMembers(args[2], args.slice(3))) };
      }
      if (sub === 'remove-members') {
        if (args.length < 4) throw new Error('Usage: group remove-members <group> <member1> [member2...]');
        return { kind: 'ok', text: formatOutput(await global.Api.removeGroupMembers(args[2], args.slice(3))) };
      }
      if (sub === 'posix' && (args[2] || '').toLowerCase() === 'set') {
        if (!args[3]) throw new Error('Usage: group posix set <group> [gidnumber]');
        return { kind: 'ok', text: formatOutput(await global.Api.extendGroupUnix(args[3], { gidnumber: args[4] })) };
      }
      if (sub === 'account-policy' || sub === 'policy') {
        var pAct = (args[2] || '').toLowerCase();
        var grp = args[3];
        if (!grp) throw new Error('Usage: group account-policy <enable|credential-type-minimum|auth-expiry|privilege-expiry|password-minimum-length|limit-search-max-results|limit-search-max-filter-test|allow-primary-cred-fallback|reset-*> <group> [value]');
        if (pAct === 'enable') return { kind: 'ok', text: formatOutput(await global.Api.enableGroupAccountPolicy(grp)) };
        var setMap = {
          'credential-type-minimum': 'credential_type_minimum',
          'auth-expiry': 'authsession_expiry',
          'privilege-expiry': 'privilege_expiry',
          'password-minimum-length': 'auth_password_minimum_length',
          'limit-search-max-results': 'limit_search_max_results',
          'limit-search-max-filter-test': 'limit_search_max_filter_test',
          'allow-primary-cred-fallback': 'allow_primary_cred_fallback'
        };
        var resetMap = {
          'reset-auth-expiry': 'authsession_expiry',
          'reset-privilege-expiry': 'privilege_expiry',
          'reset-password-minimum-length': 'auth_password_minimum_length',
          'reset-limit-search-max-results': 'limit_search_max_results',
          'reset-limit-search-max-filter-test': 'limit_search_max_filter_test',
          'reset-webauthn-attestation-ca-list': 'webauthn_attestation_ca_list'
        };
        if (Object.prototype.hasOwnProperty.call(setMap, pAct)) {
          if (!args[4]) throw new Error('Missing value for ' + pAct);
          return { kind: 'ok', text: formatOutput(await global.Api.putGroupAttr(grp, setMap[pAct], [args[4]])) };
        }
        if (Object.prototype.hasOwnProperty.call(resetMap, pAct)) {
          return { kind: 'ok', text: formatOutput(await global.Api.purgeGroupAttr(grp, resetMap[pAct])) };
        }
        if (pAct === 'set' && args.length >= 6) {
          return { kind: 'ok', text: formatOutput(await global.Api.putGroupAttr(args[3], args[4], [args[5]])) };
        }
        throw new Error('Unknown group account-policy action: ' + pAct);
      }
      throw new Error('Unknown group subcommand: ' + sub + ' (try "help")');
    }

    // ---- service-account -----------------------------------------------
    if (ns === 'service-account' || ns === 'svc') {
      if (sub === 'list') return { kind: 'ok', text: formatOutput(await global.Api.listServiceAccounts()) };
      if (sub === 'get') {
        if (!args[2]) throw new Error('Usage: service-account get <id>');
        return { kind: 'ok', text: formatOutput(await global.Api.getServiceAccount(args[2])) };
      }
      if (sub === 'create') {
        if (args.length < 5) throw new Error('Usage: service-account create <name> <displayname> <entry_managed_by>');
        return { kind: 'ok', text: formatOutput(await global.Api.createServiceAccount({ name: args[2], displayname: args[3], entryManagedBy: args[4] })) };
      }
      if (sub === 'delete') {
        if (!args[2]) throw new Error('Usage: service-account delete <id>');
        return { kind: 'ok', text: formatOutput(await global.Api.deleteServiceAccount(args[2])) };
      }
      if (sub === 'credential') {
        var cAct = (args[2] || '').toLowerCase();
        if (cAct === 'status' && args[3]) return { kind: 'ok', text: formatOutput(await global.Api.getServiceAccountCredentialStatus(args[3])) };
        if (cAct === 'generate' && args[3]) return { kind: 'ok', text: formatOutput(await global.Api.generateServiceAccountPassword(args[3])) };
        throw new Error('Usage: service-account credential status <id> | generate <id>');
      }
      if (sub === 'ssh') {
        var sAct = (args[2] || '').toLowerCase();
        if (sAct === 'list' && args[3]) return { kind: 'ok', text: formatOutput(await global.Api.listServiceAccountSshKeys(args[3])) };
        if (sAct === 'add' && args.length >= 6) return { kind: 'ok', text: formatOutput(await global.Api.addServiceAccountSshKey(args[3], args[4], args.slice(5).join(' '))) };
        if (sAct === 'delete' && args[3] && args[4]) return { kind: 'ok', text: formatOutput(await global.Api.deleteServiceAccountSshKey(args[3], args[4])) };
        throw new Error('Usage: service-account ssh list <id> | add <id> <tag> <pubkey> | delete <id> <tag>');
      }
      if (sub === 'posix' && (args[2] || '').toLowerCase() === 'set') {
        if (!args[3]) throw new Error('Usage: service-account posix set <id> [gidnumber] [shell]');
        return { kind: 'ok', text: formatOutput(await global.Api.extendServiceAccountUnix(args[3], { gidnumber: args[4], shell: args[5] })) };
      }
      if (sub === 'session') {
        var seAct = (args[2] || '').toLowerCase();
        if (seAct === 'list' && args[3]) return { kind: 'ok', text: formatOutput(await global.Api.listUserAuthTokens(args[3])) };
        if ((seAct === 'destroy' || seAct === 'revoke') && args[3] && args[4]) return { kind: 'ok', text: formatOutput(await global.Api.revokeUserAuthToken(args[3], args[4])) };
        throw new Error('Usage: service-account session list <id> | destroy <id> <token_id>');
      }
      if (sub === 'validity') {
        var vAct = (args[2] || '').toLowerCase();
        if (vAct === 'expire-at' && args[3] && args[4]) {
          var exVal = args[4] === 'clear' ? [] : (args[4] === 'now' ? new Date().toISOString() : args[4]);
          return { kind: 'ok', text: formatOutput(await global.Api.updateServiceAccount(args[3], { account_expire: exVal })) };
        }
        if (vAct === 'begin-from' && args[3] && args[4]) {
          var bfVal = args[4] === 'clear' ? [] : args[4];
          return { kind: 'ok', text: formatOutput(await global.Api.updateServiceAccount(args[3], { account_valid_from: bfVal })) };
        }
        throw new Error('Usage: service-account validity expire-at <id> <iso|now|clear> | begin-from <id> <iso|clear>');
      }
      if (sub === 'into-person') {
        if (!args[2]) throw new Error('Usage: service-account into-person <id>');
        return { kind: 'ok', text: formatOutput(await global.Api.serviceAccountIntoPerson(args[2])) };
      }
      if (sub === 'api-token') {
        var tAct = (args[2] || '').toLowerCase();
        if (tAct === 'list' && args[3]) return { kind: 'ok', text: formatOutput(await global.Api.listApiTokens(args[3])) };
        if (tAct === 'generate' && args[3] && args[4]) {
          var rw = args.indexOf('--rw') >= 0 || args.indexOf('--read-write') >= 0;
          return { kind: 'ok', text: formatOutput(await global.Api.generateApiToken(args[3], { label: args[4], readWrite: rw })) };
        }
        if (tAct === 'destroy' && args[3] && args[4]) {
          return { kind: 'ok', text: formatOutput(await global.Api.deleteApiToken(args[3], args[4])) };
        }
        throw new Error('Usage: service-account api-token list <id> | generate <id> <label> [--rw] | destroy <id> <token_id>');
      }
      throw new Error('Unknown service-account subcommand: ' + sub);
    }

    // ---- domain --------------------------------------------------------
    if (ns === 'domain') {
      if (sub === 'show' || !sub) return { kind: 'ok', text: formatOutput(await global.Api.getDomain()) };
      if (sub === 'set-displayname') {
        if (!args[2]) throw new Error('Usage: domain set-displayname <name>');
        return { kind: 'ok', text: formatOutput(await global.Api.putDomainAttr('domain_display_name', [args.slice(2).join(' ')])) };
      }
      throw new Error('Unknown domain subcommand: ' + sub);
    }

    // ---- recycle -------------------------------------------------------
    if (ns === 'recycle') {
      if (sub === 'list' || !sub) return { kind: 'ok', text: formatOutput(await global.Api.listRecycled()) };
      if (sub === 'revive') {
        if (!args[2]) throw new Error('Usage: recycle revive <uuid>');
        return { kind: 'ok', text: formatOutput(await global.Api.reviveRecycled(args[2])) };
      }
      throw new Error('Unknown recycle subcommand: ' + sub);
    }

    // ---- system (oauth2, schema, access-profile, sync, show) -----------
    if (ns === 'system') {
      if (sub === 'show' || !sub) return { kind: 'ok', text: formatOutput(await global.Api.getSystem()) };
      if (sub === 'schema') return { kind: 'ok', text: formatOutput(await global.Api.getSchema()) };
      if (sub === 'access-profile' && (args[2] || '').toLowerCase() === 'list') {
        return { kind: 'ok', text: formatOutput(await global.Api.listAccessProfiles()) };
      }
      if (sub === 'sync' && (args[2] || '').toLowerCase() === 'list') {
        return { kind: 'ok', text: formatOutput(await global.Api.listSyncAccounts()) };
      }
      if (sub === 'feature') {
        var fAct = (args[2] || '').toLowerCase();
        if (fAct === 'list' || !fAct) return { kind: 'ok', text: formatOutput(await global.Api.listFeatures()) };
        if (fAct === 'enable' && args[3]) return { kind: 'ok', text: formatOutput(await global.Api.setFeatureEnabled(args[3], true)) };
        if (fAct === 'disable' && args[3]) return { kind: 'ok', text: formatOutput(await global.Api.setFeatureEnabled(args[3], false)) };
        throw new Error('Usage: system feature list | enable <id> | disable <id>');
      }
      if (sub === 'message') {
        var mAct = (args[2] || '').toLowerCase();
        if (mAct === 'list' || !mAct) return { kind: 'ok', text: formatOutput(await global.Api.listMessages()) };
        if (mAct === 'ready') return { kind: 'ok', text: formatOutput(await global.Api.listReadyMessages()) };
        if (mAct === 'resend' && args[3]) return { kind: 'ok', text: formatOutput(await global.Api.resendMessage(args[3])) };
        if (mAct === 'mark-sent' && args[3]) return { kind: 'ok', text: formatOutput(await global.Api.markMessageSent(args[3])) };
        if (mAct === 'send-test' && args[3]) return { kind: 'ok', text: formatOutput(await global.Api.sendTestMessage(args[3])) };
        throw new Error('Usage: system message list | ready | resend <uuid> | mark-sent <uuid> | send-test <person>');
      }
      if (sub === 'application') {
        var aAct = (args[2] || '').toLowerCase();
        if (aAct === 'list' || !aAct) return { kind: 'ok', text: formatOutput(await global.Api.listApplications()) };
        if (aAct === 'delete' && args[3]) return { kind: 'ok', text: formatOutput(await global.Api.deleteApplication(args[3])) };
        throw new Error('Usage: system application list | delete <id>');
      }
      if (sub === 'oauth2') {
        var oAct = (args[2] || '').toLowerCase();
        if (oAct === 'list') return { kind: 'ok', text: formatOutput(await global.Api.listOauth2Clients()) };
        if (oAct === 'get' && args[3]) return { kind: 'ok', text: formatOutput(await global.Api.getOauth2Client(args[3])) };
        if (oAct === 'delete' && args[3]) return { kind: 'ok', text: formatOutput(await global.Api.deleteOauth2Client(args[3])) };
        if (oAct === 'show-basic-secret' && args[3]) return { kind: 'ok', text: formatOutput(await global.Api.getOauth2BasicSecret(args[3])) };
        if (oAct === 'update-scope-map' && args.length >= 6) {
          return { kind: 'ok', text: formatOutput(await global.Api.setOauth2ScopeMap(args[3], args[4], args.slice(5))) };
        }
        throw new Error('Usage: system oauth2 list | get <id> | delete <id> | show-basic-secret <id> | update-scope-map <id> <group> <scopes...>');
      }
      throw new Error('Unknown system subcommand: ' + sub);
    }

    // ---- raw (/v1/raw/*) -----------------------------------------------
    if (ns === 'raw') {
      if (args.length < 3) throw new Error('Usage: raw <search|create|modify|delete> <json>');
      var payload = parseJsonArg(args.slice(2).join(' '), 'raw ' + sub);
      if (sub === 'search') return { kind: 'ok', text: formatOutput(await global.Api.rawSearch(payload)) };
      if (sub === 'create') return { kind: 'ok', text: formatOutput(await global.Api.rawCreate(payload)) };
      if (sub === 'modify') return { kind: 'ok', text: formatOutput(await global.Api.rawModify(payload)) };
      if (sub === 'delete') return { kind: 'ok', text: formatOutput(await global.Api.rawDelete(payload)) };
      throw new Error('Unknown raw subcommand: ' + sub + ' (use search|create|modify|delete)');
    }

    throw new Error('Unknown command: "' + args[0] + '". Type "help" for available commands.');
  }

  // ---- Console page renderer (Hybrid: REST Console + OS WSS Terminal) ----
  var restHistory = [];
  var restLog = [];
  var osSocket = null;

  function defaultWsUrl() {
    var cfgUrl = global.ShenaConfig && global.ShenaConfig.terminalWsUrl ? global.ShenaConfig.terminalWsUrl() : '';
    if (cfgUrl) return cfgUrl;
    try {
      var loc = global.location;
      if (loc && loc.host) {
        var proto = loc.protocol === 'https:' ? 'wss:' : 'ws:';
        return proto + '//' + loc.host + '/admin/terminal/ws';
      }
    } catch (e) {}
    return '';
  }

  function renderConsolePage(root) {
    root.setAttribute('data-page', 'console');
    if (!global.Store.canUseConsole()) {
      root.innerHTML = '<h1 class="page-title">' + esc(t('console.title')) + '</h1>' +
        '<section class="card"><p class="muted">' + esc(t('console.denied')) + '</p></section>';
      return;
    }

    var activeTab = 'rest';
    var histIdx = restHistory.length;

    root.innerHTML =
      '<h1 class="page-title">' + esc(t('console.title')) + '</h1>' +
      '<div class="console-tabs" role="tablist">' +
        '<button type="button" class="btn btn-primary" role="tab" aria-selected="true" data-ctab="rest">' + esc(t('console.tab.rest')) + '</button>' +
        '<button type="button" class="btn" role="tab" aria-selected="false" data-ctab="os">' + esc(t('console.tab.os')) + '</button>' +
      '</div>' +
      '<section class="card console-panel" data-panel="rest">' +
        '<p class="muted">' + esc(t('console.rest.help')) + '</p>' +
        '<div class="console-quick">' +
          '<button type="button" class="btn btn-sm" data-quick="whoami">whoami</button>' +
          '<button type="button" class="btn btn-sm" data-quick="kanidm person list">person list</button>' +
          '<button type="button" class="btn btn-sm" data-quick="kanidm group list">group list</button>' +
          '<button type="button" class="btn btn-sm" data-quick="kanidm domain show">domain show</button>' +
          '<button type="button" class="btn btn-sm" data-quick="kanidm system show">system show</button>' +
          '<button type="button" class="btn btn-sm" data-quick="help">help</button>' +
          '<span class="toolbar-spacer"></span>' +
          '<button type="button" class="btn btn-sm" data-rest-copy>' + esc(t('console.copy')) + '</button>' +
          '<button type="button" class="btn btn-sm" data-rest-clear>' + esc(t('console.clear')) + '</button>' +
        '</div>' +
        '<div class="term-screen" data-rest-out role="log" aria-live="polite"></div>' +
        '<form class="term-input-row" data-rest-form novalidate>' +
          '<span class="term-prompt" aria-hidden="true">kanidm&gt;</span>' +
          '<input class="input term-input" type="text" data-rest-in autocomplete="off" spellcheck="false" placeholder="' + esc(t('console.placeholder')) + '"/>' +
          '<button type="submit" class="btn btn-primary">' + esc(t('console.run')) + '</button>' +
        '</form>' +
      '</section>' +
      '<section class="card console-panel hidden" data-panel="os">' +
        '<p class="muted">' + esc(t('console.os.help')) + '</p>' +
        '<div class="toolbar">' +
          '<input class="input term-ws-url" type="text" data-os-url value="' + esc(defaultWsUrl()) + '" placeholder="wss://idm.example.com/admin/terminal/ws" aria-label="' + esc(t('console.os.url')) + '"/>' +
          '<button type="button" class="btn btn-primary" data-os-connect>' + esc(t('console.os.connect')) + '</button>' +
          '<button type="button" class="btn btn-danger" data-os-disconnect disabled>' + esc(t('console.os.disconnect')) + '</button>' +
          '<span class="badge badge-muted" data-os-status>' + esc(t('console.os.disconnected')) + '</span>' +
        '</div>' +
        '<div class="term-screen" data-os-out role="log" aria-live="polite"></div>' +
        '<form class="term-input-row" data-os-form novalidate>' +
          '<span class="term-prompt" aria-hidden="true">$</span>' +
          '<input class="input term-input" type="text" data-os-in autocomplete="off" spellcheck="false" placeholder="kanidm --version / bash command…" disabled/>' +
          '<button type="submit" class="btn btn-primary" data-os-send disabled>' + esc(t('console.os.send')) + '</button>' +
          '<button type="button" class="btn" data-os-ctrlc disabled>' + esc(t('console.os.ctrlc')) + '</button>' +
          '<button type="button" class="btn" data-os-clear>' + esc(t('console.clear')) + '</button>' +
        '</form>' +
        '<p class="help">' + esc(t('console.os.setup')) + '</p>' +
      '</section>';

    var restOut = root.querySelector('[data-rest-out]');
    var restIn = root.querySelector('[data-rest-in]');
    var osOut = root.querySelector('[data-os-out]');
    var osIn = root.querySelector('[data-os-in]');
    var osUrl = root.querySelector('[data-os-url]');
    var osConnect = root.querySelector('[data-os-connect]');
    var osDisconnect = root.querySelector('[data-os-disconnect]');
    var osSend = root.querySelector('[data-os-send]');
    var osCtrlC = root.querySelector('[data-os-ctrlc]');
    var osStatus = root.querySelector('[data-os-status]');

    function appendLine(container, cls, text) {
      var pre = global.document.createElement('pre');
      pre.className = 'term-line ' + cls;
      pre.textContent = text;
      container.appendChild(pre);
      container.scrollTop = container.scrollHeight;
    }

    if (!restLog.length) {
      appendLine(restOut, 'term-info', 'Shenasa Kanidm REST Console ready. Type "help" to list commands.');
    } else {
      for (var i = 0; i < restLog.length; i++) {
        appendLine(restOut, restLog[i].cls, restLog[i].text);
      }
    }

    function pushRest(cls, text) {
      restLog.push({ cls: cls, text: text });
      if (restLog.length > 200) restLog.shift();
      appendLine(restOut, cls, text);
    }

    async function runRestCommand(raw) {
      var line = String(raw || '').trim();
      if (!line) return;
      restHistory.push(line);
      if (restHistory.length > 100) restHistory.shift();
      histIdx = restHistory.length;
      pushRest('term-cmd', 'kanidm> ' + line);
      try {
        var res = await execute(line);
        if (res.kind === 'clear') {
          restLog = [];
          restOut.innerHTML = '';
          return;
        }
        if (res.text) pushRest(res.kind === 'info' ? 'term-info' : 'term-ok', res.text);
      } catch (err) {
        var msg = err && err.message ? err.message : String(err);
        if (err && err.status === 403 && !global.Store.canWriteNow() && err.method && err.method !== 'GET') {
          msg += ' — Tip: run "reauth" to unlock write access.';
        }
        pushRest('term-err', 'ERROR: ' + msg);
      }
    }

    // Tab switching
    var tabBtns = root.querySelectorAll('[data-ctab]');
    for (var tb = 0; tb < tabBtns.length; tb++) {
      tabBtns[tb].addEventListener('click', function () {
        activeTab = this.getAttribute('data-ctab');
        for (var j = 0; j < tabBtns.length; j++) {
          var on = tabBtns[j].getAttribute('data-ctab') === activeTab;
          tabBtns[j].classList.toggle('btn-primary', on);
          tabBtns[j].setAttribute('aria-selected', on ? 'true' : 'false');
        }
        root.querySelector('[data-panel="rest"]').classList.toggle('hidden', activeTab !== 'rest');
        root.querySelector('[data-panel="os"]').classList.toggle('hidden', activeTab !== 'os');
        if (activeTab === 'rest') restIn.focus();
      });
    }

    // Quick command chips
    var qBtns = root.querySelectorAll('[data-quick]');
    for (var qb = 0; qb < qBtns.length; qb++) {
      qBtns[qb].addEventListener('click', function () {
        var c = this.getAttribute('data-quick');
        restIn.value = '';
        runRestCommand(c);
      });
    }

    root.querySelector('[data-rest-clear]').addEventListener('click', function () {
      restLog = [];
      restOut.innerHTML = '';
    });
    root.querySelector('[data-rest-copy]').addEventListener('click', function () {
      global.Ui.copyText(restOut.textContent || '');
    });

    root.querySelector('[data-rest-form]').addEventListener('submit', function (ev) {
      ev.preventDefault();
      var v = restIn.value;
      restIn.value = '';
      runRestCommand(v);
    });

    restIn.addEventListener('keydown', function (ev) {
      if (ev.key === 'ArrowUp') {
        if (histIdx > 0) {
          ev.preventDefault();
          histIdx--;
          restIn.value = restHistory[histIdx] || '';
        }
      } else if (ev.key === 'ArrowDown') {
        if (histIdx < restHistory.length - 1) {
          ev.preventDefault();
          histIdx++;
          restIn.value = restHistory[histIdx] || '';
        } else {
          histIdx = restHistory.length;
          restIn.value = '';
        }
      } else if (ev.key === 'Tab') {
        ev.preventDefault();
        var cur = restIn.value;
        var matches = AUTOCOMPLETE_WORDS.filter(function (w) { return w.indexOf(cur) === 0; });
        if (matches.length === 1) {
          restIn.value = matches[0];
        } else if (matches.length > 1) {
          pushRest('term-info', 'Suggestions: ' + matches.slice(0, 8).join('  |  '));
        }
      } else if (ev.ctrlKey && (ev.key === 'l' || ev.key === 'L')) {
        ev.preventDefault();
        restLog = [];
        restOut.innerHTML = '';
      }
    });

    // ---- OS Terminal (WebSocket PTY Bridge) ----------------------------
    function setOsConnected(connected) {
      osConnect.disabled = connected;
      osDisconnect.disabled = !connected;
      osIn.disabled = !connected;
      osSend.disabled = !connected;
      osCtrlC.disabled = !connected;
      osStatus.textContent = connected ? t('console.os.connected') : t('console.os.disconnected');
      osStatus.className = 'badge ' + (connected ? 'badge-ok' : 'badge-muted');
    }

    function closeOsSocket() {
      if (osSocket) {
        try { osSocket.close(); } catch (e) {}
        osSocket = null;
      }
      setOsConnected(false);
    }

    osConnect.addEventListener('click', function () {
      var url = osUrl.value.trim();
      if (!global.ShenaConfig.isSafeWsUrl(url)) {
        appendLine(osOut, 'term-err', 'Invalid WebSocket URL. Must be wss:// (ws://localhost is allowed for local dev).');
        return;
      }
      if (typeof global.WebSocket !== 'function') {
        appendLine(osOut, 'term-err', 'WebSocket is not supported in this browser.');
        return;
      }
      closeOsSocket();
      appendLine(osOut, 'term-info', 'Connecting to ' + url + '…');
      try {
        var ws = new global.WebSocket(url);
        osSocket = ws;
        ws.addEventListener('open', function () {
          setOsConnected(true);
          var token = global.Store && global.Store.user ? global.Store.user.token : '';
          ws.send(JSON.stringify({ type: 'auth', token: token || '' }));
          appendLine(osOut, 'term-ok', 'WebSocket open — authenticating with Kanidm…');
          osIn.focus();
        });
        ws.addEventListener('message', function (ev) {
          var raw = String(ev.data || '');
          try {
            var msg = JSON.parse(raw);
            if (msg && msg.type === 'output') {
              appendLine(osOut, 'term-ok', String(msg.data || ''));
            } else if (msg && msg.type === 'error') {
              appendLine(osOut, 'term-err', 'BRIDGE ERROR: ' + String(msg.message || ''));
            } else if (msg && msg.type === 'ready') {
              appendLine(osOut, 'term-info', 'Authenticated as ' + String(msg.user || 'admin') + '. Shell ready.');
            } else {
              appendLine(osOut, 'term-ok', raw);
            }
          } catch (e) {
            appendLine(osOut, 'term-ok', raw);
          }
        });
        ws.addEventListener('error', function () {
          appendLine(osOut, 'term-err', 'Connection error — ensure deploy/terminal-bridge is running and proxied.');
        });
        ws.addEventListener('close', function (ev) {
          appendLine(osOut, 'term-info', 'Disconnected (code ' + ev.code + (ev.reason ? ': ' + ev.reason : '') + ').');
          if (osSocket === ws) osSocket = null;
          setOsConnected(false);
        });
      } catch (e) {
        appendLine(osOut, 'term-err', 'Failed to open WebSocket: ' + (e && e.message ? e.message : e));
        setOsConnected(false);
      }
    });

    osDisconnect.addEventListener('click', function () { closeOsSocket(); });
    root.querySelector('[data-os-clear]').addEventListener('click', function () { osOut.innerHTML = ''; });
    osCtrlC.addEventListener('click', function () {
      if (osSocket && osSocket.readyState === 1) {
        osSocket.send(JSON.stringify({ type: 'input', data: '\x03' }));
      }
    });
    root.querySelector('[data-os-form]').addEventListener('submit', function (ev) {
      ev.preventDefault();
      if (!osSocket || osSocket.readyState !== 1) return;
      var cmdLine = osIn.value;
      osIn.value = '';
      appendLine(osOut, 'term-cmd', '$ ' + cmdLine);
      osSocket.send(JSON.stringify({ type: 'input', data: cmdLine + '\n' }));
    });

    restIn.focus();
  }

  if (global.Pages) global.Pages.console = renderConsolePage;
  global.ShenaConsole = {
    tokenize: tokenize,
    execute: execute,
    render: renderConsolePage,
    HELP_TEXT: HELP_TEXT
  };
})(typeof window !== 'undefined' ? window : globalThis);
