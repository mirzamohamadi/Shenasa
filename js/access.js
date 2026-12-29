(function (w) {
  'use strict';
  var labels = { users:'Users', groups:'Groups', apps:'OAuth applications', services:'Service accounts', reset:'Issue recovery links' };
  function esc(value) { return w.Ui.esc(String(value || '')); }
  function request(path, data) {
    return w.Api._request(data ? 'POST' : 'GET', '/shenasa/' + path, data);
  }
  function menu(access) {
    return ['dashboard'].concat(access.allow.filter(function(k){return k !== 'reset';})).map(function(k){
      return {hash:'#/' + k, label:labels[k] || 'My access', show:true};
    });
  }
  async function manage(root) {
    try {
      var results = await Promise.all([request('rules'), w.Api.listGroups()]);
      var state = results[0], rules = state.rules;
      var groups = results[1].map(function(g){return w.Api.attr(g,'spn');}).filter(function(g){
        return g && !state.admins.includes(g);
      }).sort();
      function render(edit) {
        root.innerHTML = '<h1 class="page-title">Shenasa access</h1>' +
          '<p>Permissions from matching groups combine. Kanidm still checks each operation. Administrators: ' + esc(state.admins.join(', ')) + '</p>' +
          '<div class="grid-2"><section class="card"><h2 class="card-title">Group roles</h2>' +
          (rules.map(function(r,i){
            return '<div class="kv"><div><strong>' + esc(r.role) + '</strong><br>' + esc(r.group) +
              '<p class="help">' + esc(r.allow.map(function(k){return labels[k];}).join(' · ')) +
              '</p></div><button class="btn btn-sm" data-edit="' + i + '">Edit</button></div>';
          }).join('') || '<p>No delegated access yet.</p>') +
          '<p class="help">A group also needs permission to sign in through the Shenasa OAuth client. Removing a role removes its Shenasa permissions only.</p></section>' +
          '<form class="card"><h2 class="card-title">' + (edit ? 'Edit role' : 'Add role') + '</h2>' +
          '<label>Role name<input class="input" name="role" required maxlength="64" placeholder="Help Desk" value="' + esc(edit && edit.role) + '"></label>' +
          '<label>Kanidm group<select class="input" name="group" required ' + (edit?'disabled':'') + '><option value="">Select a group…</option>' +
          (edit?[edit.group]:groups.filter(function(g){return !rules.some(function(r){return r.group===g;});})).map(function(g){
            return '<option ' + (edit?'selected':'') + '>' + esc(g) + '</option>';
          }).join('') + '</select></label><p>Allowed features</p>' +
          Object.keys(labels).map(function(k){
            return '<p><label><input type="checkbox" name="allow" value="' + k + '" ' +
              (edit && edit.allow.includes(k)?'checked':'') + '> ' + (k==='reset'?'':'View ') + esc(labels[k]) + '</label></p>';
          }).join('') +
          '<p class="help">Recovery links require Users and Kanidm recovery rights. Directory views show names only.</p>' +
          '<div class="btn-row"><button class="btn btn-primary">Save role</button>' +
          (edit?'<button type="button" class="btn" data-cancel>Cancel</button><button type="button" class="btn btn-danger" data-remove>Remove</button>':'') +
          (edit && w.Store.canManageOauth2()?'<button type="button" class="btn" data-login>Configure SSO for group</button>':'') +
          '</div></form></div>';
        var form = root.querySelector('form');
        root.querySelectorAll('[data-edit]').forEach(function(b){b.onclick=function(){render(rules[Number(b.dataset.edit)]);};});
        function save(next, message) {
          w.Ui.confirmDialog(message, async function(){
            try {
              await request('rules', {version:state.version,rules:next});
              w.Ui.toast('Access updated.', 'success');
              if (form.isConnected) manage(root);
            } catch(e) { w.Ui.toast(e.message,'error'); }
          });
        }
        if(edit) {
          var login=form.querySelector('[data-login]');
          if(login) login.onclick=function(){
            var client=w.ShenaConfig.clientId();
            var scopes=w.ShenaConfig.scope().split(/\s+/).filter(Boolean);
            w.Ui.confirmDialog('Replace the OAuth scope map for ' + edit.group + ' on ' + client + ' with ' + scopes.join(', ') + '? This permits sign-in.',async function(){
              try {
                await w.Api.setOauth2ScopeMap(client,edit.group,scopes);
                w.Ui.toast('SSO scope map saved.','success');
              } catch(e) { w.Ui.handleError(e,'apps'); }
            });
          };
          form.querySelector('[data-cancel]').onclick=function(){render();};
          form.querySelector('[data-remove]').onclick=function(){
            save(rules.filter(function(r){return r!==edit;}),'Remove the role for ' + edit.group + '?');
          };
        }
        form.onsubmit=function(e){
          e.preventDefault();
          var allow = new w.FormData(form).getAll('allow');
          var role = form.elements.role.value.trim(), group = form.elements.group.value;
          if (!role || !allow.length || (allow.includes('reset') && !allow.includes('users'))) {
            return w.Ui.toast('Enter a role and select permissions. Recovery requires Users.', 'error');
          }
          save(rules.filter(function(r){return r!==edit;}).concat([{role:role,group:group,allow:allow}]),
            'Apply ' + role + ' to ' + group + '? ' + allow.map(function(k){return labels[k];}).join(', '));
        };
      }
      render();
    } catch(e) { root.innerHTML=w.Ui.emptyState('Cannot load roles',e.message); }
  }
  async function limited(root, access, key) {
    if(!access.allow.includes(key) || key==='reset') {
      root.innerHTML='<h1 class="page-title">My access</h1><section class="card"><h2 class="card-title">' +
        esc(access.roles.join(' · ') || 'No role assigned') + '</h2>' +
        (access.allow.length ? menu(access).slice(1).map(function(item){
          return '<p><a class="link" href="' + esc(item.hash) + '">' + esc(item.label) + ' →</a></p>';
        }).join('') : '<p>Contact a Shenasa administrator for access.</p>') + '</section>';
      return;
    }
    try {
      var rows=await request(key);
      root.innerHTML='<h1 class="page-title">' + esc(labels[key]) + '</h1><section class="card"><input type="search" class="input" aria-label="Search" placeholder="Search by name"><div data-results></div></section>';
      var search=root.querySelector('input'), list=root.querySelector('[data-results]');
      search.oninput=function(){
        var q=search.value.toLowerCase();
        list.innerHTML=rows.map(function(r,i){
          if(![r.name,r.display].join(' ').toLowerCase().includes(q)) return '';
          return '<div class="kv"><span>' + esc(r.display || r.name) + ' <small>' + esc(r.name) + '</small></span>' +
            (key==='users' && access.allow.includes('reset') && r.uuid ? '<button class="btn btn-sm" data-recover="'+i+'">Recovery link</button>':'') + '</div>';
        }).join('') || '<p>No matches.</p>';
      };
      search.oninput();
      list.onclick=function(e){
        var b=e.target.closest('[data-recover]');
        if(!b) return;
        var r=rows[Number(b.dataset.recover)];
        w.Ui.confirmDialog('Issue a 15-minute recovery link for ' + r.name + '?',async function(){
          try {
            var result=await request('reset',{uuid:r.uuid});
            if(!result.token) throw Error('Recovery link unavailable.');
            w.Ui.openModal({title:'Recovery link',body:'<code class="break-all">' + esc(w.location.origin+'/ui/reset?token='+encodeURIComponent(result.token)) + '</code>'});
          } catch(err) {w.Ui.handleError(err,'people');}
        });
      };
    } catch(e) {root.innerHTML=w.Ui.emptyState('Access unavailable',e.message);}
  }
  w.ShenasaAccess={load:function(){return request('me');},menu:menu,manage:manage,limited:limited};
})(typeof window !== 'undefined' ? window : globalThis);
