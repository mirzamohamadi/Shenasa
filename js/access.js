(function (w) {
  'use strict';
  const sections = {
    users:'Users', groups:'Groups', apps:'OAuth applications', services:'Service accounts',
    policies:'Policies', reports:'Reports', recycle:'Recycle bin', system:'System',
    sessions:'Sessions', profile:'Profile', settings:'Settings'
  };
  const features = {
    users:{email:'View email addresses',expiry:'View account expiry',editUser:'Edit display name',reset:'Issue recovery links'},
    groups:{members:'View visible members',policies:'View account policies',editGroup:'Edit description'},
    apps:{editApp:'Edit display name'}, services:{editService:'Edit display name'}
  };
  const extras = {
    reports:'Counts of visible records', recycle:'Visible deleted entries', system:'Domain name',
    sessions:'Current session expiry', profile:'Own name', settings:'Shenasa origin'
  };
  const labels = Object.assign({}, sections, ...Object.values(features));
  const sources = {users:'listPeople',groups:'listGroups',apps:'listOauth2Clients',services:'listServiceAccounts'};
  const resources = Object.keys(features);
  const isWrite = action=>action.startsWith('edit') || action==='reset';
  const modes = {all:'All records',only:'Only selected',except:'All except selected'};
  const esc = value => w.Ui.esc(String(value ?? ''));
  function request(path,data) { return w.Api._request(data?'POST':'GET','/shenasa/'+path,data); }
  function menu(access) {
    return ['dashboard', ...Object.keys(sections).filter(k=>access.allow.includes(k))].map(k=>({
      hash:'#/'+k,label:sections[k] || 'My access',show:true
    }));
  }
  function options(values,selected) {
    return Object.entries(values).map(([v,text])=>'<option value="'+esc(v)+'"'+(selected===v?' selected':'')+'>'+esc(text)+'</option>').join('');
  }
  function pickRecords(key,entries,ids,done) {
    const chosen = new Set(ids);
    const records = new Map();
    for(const entry of entries) {
      const id=w.Api.attr(entry,'uuid');
      if(!id) continue;
      const name=w.Api.attr(entry,'name') || w.Api.attr(entry,'spn') || id;
      const display=w.Api.attr(entry,'displayname');
      records.set(id, display && display!==name ? display+' · '+name : name);
    }
    for(const id of ids) if(!records.has(id)) records.set(id,'Unavailable · '+id);
    const sorted=Array.from(records).sort((a,b)=>a[1].localeCompare(b[1]));
    w.Ui.openModal({
      title:'Choose '+sections[key].toLowerCase(),
      body:'<input class="input" type="search" placeholder="Search name or UUID" aria-label="Filter records">'+
        '<p><label><input type="checkbox" data-picked> Selected only</label></p><div class="access-picker"></div><p class="help" data-total></p>',
      footer:'<button class="btn" data-cancel>Cancel</button> <button class="btn btn-primary" data-apply>Use selection</button>',
      onMount(el,close) {
        const list=el.querySelector('.access-picker'), search=el.querySelector('input[type=search]'), picked=el.querySelector('[data-picked]');
        let limit=80;
        function draw() {
          const q=search.value.toLowerCase().trim();
          const matches=sorted.filter(([id,label])=>(!picked.checked || chosen.has(id)) && (label+' '+id).toLowerCase().includes(q));
          list.innerHTML=matches.slice(0,limit).map(([id,label])=>
            '<label><input type="checkbox" value="'+esc(id)+'" '+(chosen.has(id)?'checked':'')+'> '+esc(label)+'</label>').join('') || '<p>No matching records.</p>';
          if(matches.length>limit) list.insertAdjacentHTML('beforeend','<button class="btn btn-sm" data-more>Show more</button>');
          el.querySelector('[data-total]').textContent=chosen.size+' selected · '+matches.length+' matches';
        }
        list.onchange=e=>{if(e.target.checked) chosen.add(e.target.value); else chosen.delete(e.target.value);draw();};
        list.onclick=e=>{if(e.target.hasAttribute('data-more')) {limit+=80;draw();}};
        search.oninput=picked.onchange=()=>{limit=80;draw();};
        el.querySelector('[data-cancel]').onclick=close;
        el.querySelector('[data-apply]').onclick=()=>{done([...chosen]);close();};
        draw();
      }
    });
  }
  function permissionRow(key,rule) {
    const allowed=rule.allow.includes(key);
    const custom=Object.keys(features[key]).some(k=>rule.allow.includes(k));
    const level=allowed?(custom?'custom':'read'):'none';
    function selector(kind,title) {
      const mode=rule[kind]?.[key]?.mode || 'all';
      return '<div class="access-line" data-filter="'+kind+'"><span>'+title+'</span><select class="input" data-mode aria-label="'+sections[key]+' '+title+'">'+options(modes,mode)+'</select>'+
        '<button class="btn btn-sm" type="button" data-choose></button></div>';
    }
    return '<section class="access-row" data-resource="'+key+'">'+
      '<div class="access-line"><strong>'+sections[key]+'</strong>'+
      '<select class="input" data-level aria-label="'+sections[key]+' access">'+options({none:'No access',read:'Read only',custom:'Custom'},level)+'</select></div>'+
      selector('scope','Visibility')+
      '<div class="access-checks" data-actions>'+Object.entries(features[key]).map(([k,label])=>
        '<label><input type="checkbox" value="'+k+'" '+(rule.allow.includes(k)?'checked':'')+'> '+label+'</label>').join('')+'</div>'+
      selector('writeScope','Changes within visible records')+'</section>';
  }
  async function manage(root) {
    try {
      const [state,entries]=await Promise.all([request('rules'),w.Api.listGroups()]);
      const rules=state.rules;
      const groups=entries.map(g=>w.Api.attr(g,'spn')).filter(g=>g && !state.admins.includes(g)).sort();
      function render(edit) {
        const draft=edit || {allow:[]};
        const choices=edit?[edit.group]:groups.filter(g=>!rules.some(r=>r.group===g));
        root.innerHTML='<h1 class="page-title">Shenasa access</h1>'+
          '<p class="help">Group permissions combine. Explicit exclusions override grants. Kanidm checks each operation.</p>'+
          '<div class="access-layout"><aside><section class="card"><h2 class="card-title">Group roles · '+rules.length+'</h2>'+
          '<button class="btn btn-block" type="button" data-new>+ New role</button>'+
          (rules.map((r,i)=>'<button type="button" class="access-role" aria-pressed="'+(edit===r)+'" data-edit="'+i+'"><strong>'+esc(r.role)+'</strong><small>'+esc(r.group)+'</small><small>'+
            r.allow.filter(k=>sections[k]).length+' sections · '+(Object.keys(r.scope || {}).length+Object.keys(r.writeScope || {}).length)+' filters</small></button>').join('') || '<p class="help">No delegated roles yet.</p>')+
          '</section><section class="card"><h2 class="card-title">Administrators</h2><p class="break-all">'+esc(state.admins.join(', '))+'</p>'+
          '<p class="help">Full console, role management and destructive operations stay with administrators. SSO sign-in is configured separately.</p></section></aside>'+
          '<form class="card"><h2 class="card-title">'+(edit?'Edit role':'Add role')+'</h2>'+
          '<div class="access-checks"><label>Role name<input class="input" name="role" required maxlength="64" placeholder="Help Desk" value="'+esc(edit?.role)+'"></label>'+
          '<label>Kanidm group<select class="input" name="group" required '+(edit?'disabled':'')+'><option value="">Select a group…</option>'+
          choices.map(g=>'<option '+(edit?'selected':'')+'>'+esc(g)+'</option>').join('')+'</select></label></div>'+
          '<h3>Directory permissions</h3><p class="help">Read only shows names. Choose Custom for additional fields and individual actions. Record filters also apply to edits, recovery and reports.</p>'+
          resources.map(k=>permissionRow(k,draft)).join('')+
          '<h3>Additional read-only sections</h3><div class="access-checks">'+Object.entries(extras).map(([key,hint])=>
            '<label><input type="checkbox" data-extra value="'+key+'" '+(draft.allow.includes(key)?'checked':'')+'> '+sections[key]+'<small>'+hint+'</small></label>').join('')+
          '</div><p class="help">Reports and recycle bin require directory access. Member lists require Users. Hiding a group does not hide its users.</p>'+
          '<div class="btn-row"><button class="btn btn-primary">Review &amp; save</button>'+
          (edit?'<button type="button" class="btn" data-cancel>Cancel</button><button type="button" class="btn btn-danger" data-remove>Remove</button>':'')+
          (edit && w.Store.canManageOauth2()?'<button type="button" class="btn" data-login>Configure SSO for group</button>':'')+
          '</div></form></div>';
        const form=root.querySelector('form');
        root.querySelector('[data-new]').onclick=()=>render();
        root.querySelectorAll('[data-edit]').forEach(b=>{b.onclick=()=>render(rules[Number(b.dataset.edit)]);});
        const rows=Array.from(form.querySelectorAll('[data-resource]')).map(el=>{
          const key=el.dataset.resource, level=el.querySelector('[data-level]');
          const filters=Array.from(el.querySelectorAll('[data-filter]'),line=>{
            const kind=line.dataset.filter, mode=line.querySelector('[data-mode]'), choose=line.querySelector('[data-choose]');
            const filter={kind,line,mode,choose,ids:draft[kind]?.[key]?.ids || []};
            mode.onchange=update;
            choose.onclick=async()=>{
              choose.disabled=true;
              try {
                const data=key==='groups'?entries:await w.Api[sources[key]]();
                if(form.isConnected) pickRecords(key,data,filter.ids,ids=>{filter.ids=ids;update();});
              } catch(e){w.Ui.toast(e.message,'error');}
              finally{choose.disabled=false;}
            };
            return filter;
          });
          function update(){
            el.querySelector('[data-actions]').hidden=level.value!=='custom';
            const writes=level.value==='custom' && Array.from(el.querySelectorAll('input:checked')).some(x=>isWrite(x.value));
            for(const filter of filters) {
              filter.line.hidden=level.value==='none' || (filter.kind==='writeScope' && !writes);
              filter.choose.hidden=filter.mode.value==='all';
              filter.choose.textContent='Choose records ('+filter.ids.length+')';
            }
          }
          level.onchange=update;
          el.querySelector('[data-actions]').onchange=update;
          update();
          return {key,el,level,filters};
        });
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
          const allow=[],scope={},writeScope={},review=[];
          const role=form.elements.role.value.trim(),group=form.elements.group.value;
          const error=message=>w.Ui.toast(message,'error');
          if(!role || !group) return error('Enter a role name and choose a group.');
          for(const row of rows) {
            const {key,level,filters,el}=row;
            if(level.value==='none') continue;
            allow.push(key);
            const actions=level.value==='custom'?Array.from(el.querySelectorAll('input:checked'),x=>x.value):[];
            allow.push(...actions);
            for(const {kind,mode,ids} of filters) {
              if(kind==='writeScope' && !actions.some(isWrite)) continue;
              if(mode.value!=='all') {
                if(!ids.length) return error('Choose records for '+sections[key]+' ('+(kind==='scope'?'visibility':'changes')+').');
                (kind==='scope'?scope:writeScope)[key]={mode:mode.value,ids};
              }
            }
            const describe=s=>s?modes[s.mode]+' ('+s.ids.length+')':'All records';
            review.push(sections[key]+' — '+describe(scope[key])+' · '+
              (actions.length?actions.map(k=>labels[k]).join(', '):'Read only'));
            if(actions.some(isWrite)) review.push('Changes within visible records — '+describe(writeScope[key]));
          }
          if(allow.includes('members') && !allow.includes('users')) return error('Member lists require access to Users.');
          for(const box of form.querySelectorAll('[data-extra]:checked')) {
            if(['reports','recycle'].includes(box.value) && !resources.some(k=>allow.includes(k))) return error('Choose a directory for reports or recycle bin.');
            allow.push(box.value);
            review.push(sections[box.value]+' — Read only');
          }
          if(!allow.length) return error('Select at least one section or remove this role.');
          save(rules.filter(r=>r!==edit).concat([{role,group,allow,scope,writeScope}]),
            'Apply '+role+' to '+group+'?\n'+review.join('\n'));
        };
      }
      render();
    } catch(e) {root.innerHTML=w.Ui.emptyState('Cannot load roles',e.message);}
  }
  function editRecord(key,row,refresh) {
    const label=row.edit==='description'?'Description':'Display name';
    w.Ui.openModal({
      title:'Edit '+row.name,
      body:'<label>'+label+'<input class="input" required maxlength="256" value="'+esc(row.edit==='description'?row.description:row.display)+'"></label>',
      footer:'<button class="btn btn-primary" data-submit>Save</button>',
      onMount(el,close) {
        const save=el.querySelector('[data-submit]');
        save.onclick=async()=>{
          const input=el.querySelector('input');
          if(!input.reportValidity() || !input.value.trim()) return;
          save.disabled=true;
          try {
            await request('edit',{key,uuid:row.uuid,value:input.value.trim()});
            close();
            w.Ui.toast('Saved.','success');
            refresh();
          } catch(e){w.Ui.toast(e.message,'error');}
          finally {save.disabled=false;}
        };
      }
    });
  }
  function detail(row) {
    const lines=[];
    if(row.email) lines.push('Email · '+(row.email.join(', ') || '—'));
    if(row.expiry!==undefined) lines.push('Expiry · '+(row.expiry || '—'));
    if(row.description) lines.push(row.description);
    if(row.members) lines.push('Visible members · '+(row.members.join(', ') || '—'));
    if(row.policy) for(const [key,value] of Object.entries(row.policy)) lines.push(key.replaceAll('_',' ')+' · '+value);
    return lines.map(line=>'<small>'+esc(line)+'</small>').join('');
  }
  async function limited(root,access,key) {
    if(!access.allow.includes(key) || !Object.hasOwn(sections,key)) {
      root.innerHTML='<h1 class="page-title">My access</h1><section class="card"><h2 class="card-title">'+
        esc(access.roles.join(' · ') || 'No role assigned')+'</h2>'+
        (access.allow.length ? menu(access).slice(1).map(item=>'<p><a class="link" href="'+esc(item.hash)+'">'+esc(item.label)+' →</a></p>').join('') :
          '<p>Contact a Shenasa administrator for access.</p>')+'</section>';
      return;
    }
    try {
      const rows=await request(key);
      root.innerHTML='<h1 class="page-title">'+esc(sections[key])+'</h1><section class="card"><input type="search" class="input" aria-label="Search" placeholder="Search by name"><div data-results></div></section>';
      const search=root.querySelector('input'), list=root.querySelector('[data-results]');
      search.oninput=()=>{
        const q=search.value.toLowerCase().trim();
        list.innerHTML=rows.map((r,i)=>{
          if(![r.name,r.display].join(' ').toLowerCase().includes(q)) return '';
          return '<div class="kv"><div class="access-detail"><strong>'+esc(r.name || r.uuid)+'</strong><small>'+esc(r.display)+'</small>'+detail(r)+'</div><div class="btn-row">'+
            (r.edit?'<button class="btn btn-sm" data-edit="'+i+'">Edit</button>':'')+
            (r.recovery?'<button class="btn btn-sm" data-recover="'+i+'">Recovery link</button>':'')+'</div></div>';
        }).join('') || '<p>No matches.</p>';
      };
      search.oninput();
      list.onclick=function(e){
        const editor=e.target.closest('[data-edit]');
        if(editor) return editRecord(key,rows[Number(editor.dataset.edit)],()=>{if(list.isConnected) limited(root,access,key);});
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
  // These rules choose navigation only. Kanidm evaluates every directory request.
  function fromGroups(groups, config) {
    const normalize = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
    const memberships = new Set((Array.isArray(groups) ? groups : []).map(normalize).filter(Boolean));
    const matches = group => memberships.has(normalize(group));
    const admins = config.adminGroups || [];
    const admin = Array.isArray(admins) && admins.some(matches);
    const roles = new Set();
    const allow = new Set();
    for (const [group, rule] of Object.entries(config.groupRoles || {})) {
      if (!matches(group) || !rule || !Array.isArray(rule.sections)) continue;
      if (typeof rule.role === 'string') roles.add(rule.role);
      for (const id of rule.sections) {
        if (typeof id === 'string' && Object.hasOwn(sections, id)) {
          allow.add(id === 'services' ? 'svcaccounts' : id);
        }
        if (id === 'svcaccounts') allow.add(id);
      }
    }
    return {native:true, admin, roles:[...roles], allow:[...allow]};
  }

  async function timedGet(path) {
    const controller = new AbortController();
    const timer = w.setTimeout(() => controller.abort(), 4500);
    try {
      return await w.Api._request('GET', path, undefined, undefined, controller.signal);
    } finally {
      w.clearTimeout(timer);
    }
  }

  async function nativeAccess() {
    const config = w.SHENASA_CONFIG || {};
    const claims = w.Store.user && w.Store.user.groupSpns;
    try {
      const self = await timedGet('/self');
      const entry = self && (self.youare || self);
      if (!entry || !entry.attrs) throw Error('Missing identity');
      const groups = entry.attrs.memberof;
      return fromGroups(groups === undefined ? claims : groups, config);
    } catch (error) {
      if (error.status !== 401 && error.status !== 403 && Array.isArray(claims)) {
        return fromGroups(claims, config);
      }
      return {...fromGroups([], config), identityUnavailable:true};
    }
  }

  async function load() {
    if ((w.SHENASA_CONFIG || {}).rbacMode === 'kanidm-native') return nativeAccess();
    const result = await timedGet('/shenasa/me');
    if (!result || typeof result.admin !== 'boolean' || !Array.isArray(result.allow) ||
        !Array.isArray(result.roles) || !result.roles.every(role => typeof role === 'string') ||
        !result.allow.every(id => typeof id === 'string')) throw Error('Invalid role response');
    return {admin:result.admin, roles:result.roles, allow:result.allow};
  }

  function overview(root, access) {
    const title = access.identityUnavailable ? 'Identity unavailable' :
      access.allow.length ? access.roles.join(' · ') || 'My access' : 'No role assigned';
    const links = nativeMenu(access).slice(1).map(item =>
      '<a class="btn" href="'+esc(item.hash)+'">'+esc(item.label)+'</a>').join(' ');
    root.innerHTML = '<section class="card"><h1 class="page-title">'+esc(title)+'</h1>'+
      (links || '<p>Check your Kanidm group membership with your administrator.</p>')+
      '<button class="btn btn-ghost" type="button" data-retry>Refresh access</button></section>';
    root.querySelector('[data-retry]').onclick = () => w.App.route();
  }

  function nativeMenu(access) {
    return ['dashboard', ...access.allow].map(id => ({
      hash:'#/'+id, label:id === 'dashboard' ? 'My access' :
        sections[id === 'svcaccounts' ? 'services' : id], show:true
    }));
  }

  w.ShenasaAccess={load, nativeAccess, fromGroups, nativeMenu, overview, menu, manage, limited};
})(typeof window !== 'undefined' ? window : globalThis);
