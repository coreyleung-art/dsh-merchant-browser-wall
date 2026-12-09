
(() => {
  const $ = id => document.getElementById(id);
  const api = async (path, options = {}) => {
    const res = await fetch('/merchant-wall/api' + path, { headers: { 'content-type': 'application/json', ...(options.headers || {}) }, ...options });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch {}
    if (!res.ok) throw new Error((json && (json.error || json.message)) || text.slice(0, 300));
    return json;
  };
  const show = (id, text, cls = '') => { const el = $(id); el.className = cls; el.textContent = text; };
  let status = null;
  let currentTenant = 'default';
  let tenantList = [];
  function fillStatus(next) {
    status = next || {};
    if (status.tenantId) currentTenant = status.tenantId;
    if ($('tenantSelect') && Array.from($('tenantSelect').options).some(o => o.value === currentTenant)) $('tenantSelect').value = currentTenant;
    $('endpoint').value = status.endpoint || $('endpoint').value;
    $('mode').value = status.mode === 'read_write' ? 'read_write' : 'read_only';
    $('agentId').value = status.agentId || '';
    show('connState', `tenant=${currentTenant} configured=${Boolean(status.configured)} agent=${Boolean(status.agentConfigured)} tools=${status.toolCount || 0} mode=${status.mode || ''}`);
  }
  function fillTenantDetail(tenant) {
    if (!tenant) return;
    $('tenantDetailName').value = tenant.name || tenant.id || '';
    $('tenantDetailEndpoint').value = tenant.endpoint || '';
    $('tenantDetailMode').value = tenant.mode === 'read_write' ? 'read_write' : 'read_only';
    $('tenantDetailAgent').value = tenant.agentId || '';
    $('tenantDetailEnabled').checked = tenant.enabled === true;
  }
  async function loadTenants() {
    try {
      const r = await api('/erp/tenants');
      tenantList = Array.isArray(r.tenants) ? r.tenants : [];
      const select = $('tenantSelect');
      select.innerHTML = '';
      for (const tenant of tenantList) {
        const option = document.createElement('option');
        option.value = tenant.id;
        option.textContent = tenant.name && tenant.name !== tenant.id ? tenant.name + ' · ' + tenant.id : tenant.id;
        select.appendChild(option);
      }
      if (!Array.from(select.options).some(o => o.value === currentTenant)) currentTenant = r.defaultTenantId || 'default';
      select.value = currentTenant;
      fillTenantDetail(tenantList.find(tenant => tenant.id === currentTenant));
      await loadStatus();
    } catch (e) { show('connState', e.message, 'err'); }
  }
  async function loadConfig() {
    try {
      const r = await api('/config');
      $('dataDirNow').textContent = r.dataDir || '-';
    } catch (e) { $('dataDirNow').textContent = e.message; }
  }
  async function loadCapability() {
    try {
      const r = await api('/capability/status');
      $('capHeadline').textContent = 'L' + (r.headline || 0);
      $('capScopes').textContent = (r.active || []).map(c => c.platform + '/' + c.action + ' L' + c.level).join(' · ') || '暂无认证';
      if (r.minimumLevel !== undefined && r.minimumLevel !== r.headline) $('capScopes').textContent += ' · 最低 L' + r.minimumLevel;
      $('killSwitch').checked = r.killSwitch?.active === true;
      $('killReason').value = r.killSwitch?.reason || '';
      $('capAlerts').innerHTML = (r.alerts || []).filter(a => !$('alertUnackedOnly').checked || !a.acknowledged).slice(0, 10).map(a => {
        const action = a.action ? `<button data-alert-action="${escapeHtml(encodeURIComponent(JSON.stringify(a.action)))}">${escapeHtml(a.action.label || '执行建议')}</button>` : '';
        const ack = a.acknowledged ? '<span class="muted"> · 已确认</span>' : `<button data-alert-ack="${escapeHtml(a.id)}">确认</button>`;
        return `<div class="item"><strong>${escapeHtml(a.code)}</strong> · ${escapeHtml(a.level)} · ${escapeHtml(a.message)}${a.suggestion ? `<div class="muted">建议：${escapeHtml(a.suggestion)}</div>` : ''}${action}${ack}</div>`;
      }).join('');
    } catch (e) { $('capHeadline').textContent = e.message; }
  }
  async function loadTestPolicy() {
    try {
      const p = await api('/capability/test-store-policy');
      const ids = (p.testStoreIds || []).join(' / ');
      $('testPolicy').textContent = ids ? '测试白名单：' + ids + '；这些门店测试免二次确认，其他门店测试操作会被拦截' : '测试白名单未配置；请在数据目录 test-store-policy.json 中设置测试门店';
    } catch (e) { $('testPolicy').textContent = e.message; }
  }
  async function loadPassport() {
    $('passportSummary').textContent = '加载中…';
    try {
      const data = await api('/capability/passport');
      const score = value => value === null || value === undefined ? '<span class="muted">—</span>' : `<span class="${Number(value) >= 4 ? 'ok' : Number(value) <= 1 ? 'bad' : ''}">${value}</span>`;
      $('passportSummary').textContent = `认证 ${data.summary.certified} · 预览 ${data.summary.preview} · 实验 ${data.summary.experimental}`;
      $('passportBody').innerHTML = data.capabilities.map(row => {
        const gates = [];
        if (row.gates.write) gates.push('写');
        if (row.gates.multiStore) gates.push('多店');
        if (row.gates.unattended) gates.push('无人');
        if (row.gates.financial) gates.push('财务');
        if (row.gates.destructive) gates.push('删除');
        const statusClass = row.status === 'certified' ? 'ok' : row.status === 'preview' ? 'warn' : 'bad';
        return `<tr>
          <td><strong>${escapeHtml(row.action)}</strong><div class="muted" style="font-size:11.5px">trust ${row.trustIndex ?? '—'} · execution ${row.executionIndex ?? '—'}</div></td>
          <td><span class="pill">${escapeHtml(row.impact)}</span></td>
          ${['A','S','T','R','V','C','G','O','D','B','P','M'].map(key => `<td class="num">${score(row.vector[key])}</td>`).join('')}
          <td>${gates.length ? gates.map(gate => `<span class="pill ok">${escapeHtml(gate)}</span>`).join('') : '<span class="muted">—</span>'}</td>
          <td><span class="state-badge ${statusClass}">${escapeHtml(row.status)}</span></td>
        </tr>`;
      }).join('');
    } catch (e) { $('passportSummary').textContent = '加载失败：' + e.message; }
  }
  $('loadPassport').onclick = loadPassport;
  $('capAlerts').onclick = async (event) => {    const actionRaw = event.target?.dataset?.alertAction;
    if (actionRaw) {
      try {
        const action = JSON.parse(decodeURIComponent(actionRaw));
        if (action.kind !== 'promotion.budget.adjust') { show('killMsg', '该告警没有可执行的预算动作', 'err'); return; }
        await runBudgetAdjust(action.storeId, action.mode || 'add', Number(action.amount) || 100);
      } catch (e) { show('killMsg', e.message, 'err'); }
      return;
    }
    const id = event.target?.dataset?.alertAck;
    if (!id) return;
    try {
      await api('/capability/alerts/' + encodeURIComponent(id) + '/ack', { method: 'POST', body: '{}' });
      await loadCapability();
    } catch (e) { show('killMsg', e.message, 'err'); }
  };
  $('loadCapability').onclick = loadCapability;
  $('alertUnackedOnly').onchange = loadCapability;
  $('ackAllAlerts').onclick = async () => {
    try {
      const r = await api('/capability/alerts/ack-all', { method: 'POST', body: '{}' });
      show('killMsg', '已确认 ' + r.acknowledged + ' 条', 'msg');
      await loadCapability();
    } catch (e) { show('killMsg', e.message, 'err'); }
  };
  $('applyKillSwitch').onclick = async () => {
    try {
      await api('/capability/kill-switch', { method: 'POST', body: JSON.stringify({ active: $('killSwitch').checked, reason: $('killReason').value.trim() }) });
      show('killMsg', '已应用', 'msg'); await loadCapability();
    } catch (e) { show('killMsg', e.message, 'err'); }
  };

  async function loadSchedule() {
    try {
      const r = await api('/warehouse/schedule');
      const s = r.schedule || {};
      $('schedEnabled').checked = s.enabled === true;
      $('schedDailyAt').value = s.dailyAt || '02:00';
      $('schedStores').value = (s.stores || []).join(',');
      $('schedLogin').checked = s.loginEnabled !== false;
      $('schedSync').checked = s.syncEnabled !== false;
      $('schedReconcile').checked = s.reconcileEnabled !== false;
      $('schedStartStores').checked = s.startStores === true;
      $('schedMode').value = s.mode || 'manual';
      $('schedAutoRetry').checked = s.autoRetry === true;
      $('schedState').style.display = 'block';
      $('schedState').textContent = JSON.stringify(s, null, 2);
    } catch (e) { show('schedMsg', e.message, 'err'); }
  }
  $('saveSchedule').onclick = async () => {
    try {
      await api('/warehouse/schedule', { method: 'POST', body: JSON.stringify({ enabled: $('schedEnabled').checked, dailyAt: $('schedDailyAt').value, stores: $('schedStores').value.split(',').map(x => x.trim()).filter(Boolean), loginEnabled: $('schedLogin').checked, syncEnabled: $('schedSync').checked, reconcileEnabled: $('schedReconcile').checked, startStores: $('schedStartStores').checked, mode: $('schedMode').value, autoRetry: $('schedAutoRetry').checked }) });
      show('schedMsg', '调度已保存', 'msg'); await loadSchedule();
    } catch (e) { show('schedMsg', e.message, 'err'); }
  };
  $('runSchedule').onclick = async () => {
    try {
      const r = await api('/warehouse/schedule/run', { method: 'POST', body: '{}' });
      show('schedMsg', '已触发一次' + ((r.schedule && r.schedule.lastBatchIds) ? '：' + r.schedule.lastBatchIds.join(',') : ''), 'msg');
      await loadSchedule();
    } catch (e) { show('schedMsg', e.message, 'err'); }
  };
  $('migrateDataDir').onclick = async () => {
    try {
      const result = await api('/config/migrate', { method: 'POST', body: JSON.stringify({ targetDir: $('dataDirTarget').value.trim(), includeProfiles: $('migrateProfiles').checked }) });
      show('dataDirMsg', '已迁移 ' + (result.copied || []).length + ' 项；重启 DSH 后生效', 'msg');
    } catch (e) { show('dataDirMsg', e.message, 'err'); }
  };

  async function loadStatus() { try { const r = await api('/erp/status?tenantId=' + encodeURIComponent(currentTenant)); fillStatus(r.status || r); } catch (e) { show('connState', e.message, 'err'); } }
  $('tenantSelect').onchange = () => { currentTenant = $('tenantSelect').value; const tenant = tenantList.find(t => t.id === currentTenant); fillTenantDetail(tenant); if (tenant) $('tenantMsg').textContent = 'admin=' + Boolean(tenant.adminConfigured) + ' key=' + Boolean(tenant.keyConfigured); loadStatus(); };
  $('saveTenantDetail').onclick = async () => {
    try {
      await api('/erp/config', { method: 'POST', body: JSON.stringify({ tenantId: currentTenant, name: $('tenantDetailName').value.trim(), endpoint: $('tenantDetailEndpoint').value.trim(), mode: $('tenantDetailMode').value, agentId: $('tenantDetailAgent').value.trim(), enabled: $('tenantDetailEnabled').checked }) });
      show('tenantMsg', '租户详情已保存', 'msg');
      await loadTenants();
    } catch (e) { show('tenantMsg', e.message, 'err'); }
  };
  $('createTenant').onclick = async () => {
    try {
      const tenant = await api('/erp/tenants', { method: 'POST', body: JSON.stringify({ id: $('newTenantId').value.trim(), name: $('newTenantName').value.trim(), endpoint: $('newTenantEndpoint').value.trim() }) });
      currentTenant = tenant.tenant.id;
      $('newTenantId').value = ''; $('newTenantName').value = ''; $('newTenantEndpoint').value = '';
      show('tenantMsg', '已创建租户', 'msg'); await loadTenants();
    } catch (e) { show('tenantMsg', e.message, 'err'); }
  };
  $('setDefaultTenant').onclick = async () => {
    try {
      await api('/erp/tenants/default', { method: 'POST', body: JSON.stringify({ tenantId: currentTenant }) });
      show('tenantMsg', '已设为默认租户', 'msg'); await loadTenants();
    } catch (e) { show('tenantMsg', e.message, 'err'); }
  };
  $('deleteTenant').onclick = async () => {
    if (!window.confirm('删除当前租户？')) return;
    try {
      await api('/erp/tenants/' + encodeURIComponent(currentTenant), { method: 'DELETE' });
      currentTenant = 'default';
      show('tenantMsg', '已删除租户', 'msg'); await loadTenants();
    } catch (e) { show('tenantMsg', e.message, 'err'); }
  };
  $('saveTenantAdmin').onclick = async () => {
    try {
      await api('/erp/tenants/' + encodeURIComponent(currentTenant) + '/admin', { method: 'POST', body: JSON.stringify({ username: $('tenantAdminUser').value.trim(), password: $('tenantAdminPassword').value }) });
      $('tenantAdminPassword').value = '';
      show('tenantMsg', '租户管理员已保存', 'msg'); await loadTenants();
    } catch (e) { show('tenantMsg', e.message, 'err'); }
  };
  $('clearTenantAdmin').onclick = async () => {
    try {
      await api('/erp/tenants/' + encodeURIComponent(currentTenant) + '/admin', { method: 'DELETE' });
      show('tenantMsg', '租户管理员已清除', 'msg'); await loadTenants();
    } catch (e) { show('tenantMsg', e.message, 'err'); }
  };
  $('testTenantAdmin').onclick = async () => {
    try {
      const result = await api('/erp/tenants/' + encodeURIComponent(currentTenant) + '/admin/test', { method: 'POST', body: '{}' });
      show('tenantMsg', '管理员登录成功：' + result.origin, 'msg');
    } catch (e) { show('tenantMsg', e.message, 'err'); }
  };
  $('saveConfig').onclick = async () => {
    try {
      const body = { endpoint: $('endpoint').value.trim(), mode: $('mode').value, tenantId: currentTenant };
      if ($('key').value.trim()) body.key = $('key').value.trim();
      if ($('agentId').value.trim()) body.agentId = $('agentId').value.trim();
      if ($('agentToken').value.trim()) body.agentToken = $('agentToken').value.trim();
      const r = await api('/erp/config', { method: 'POST', body: JSON.stringify(body) });
      $('key').value = ''; $('agentToken').value = '';
      fillStatus(r.status || r); show('connState', '已保存', 'msg');
    } catch (e) { show('connState', e.message, 'err'); }
  };
  $('test').onclick = async () => { try { show('connState', '测试中…'); const r = await api('/erp/test?tenantId=' + encodeURIComponent(currentTenant), { method: 'POST', body: '{}' }); fillStatus(r.status || r); show('connState', '连接成功', 'msg'); } catch (e) { show('connState', e.message, 'err'); } };
  const credential = async (action) => {
    try {
      const body = { username: $('adminUser').value.trim(), password: $('adminPassword').value, name: $('keyName').value.trim() || 'dsh-bridge', tenantId: currentTenant };
      if ($('agentId').value.trim()) body.agentCode = $('agentId').value.trim();
      await api('/erp/credentials/' + action, { method: 'POST', body: JSON.stringify(body) });
      $('adminPassword').value = ''; show('credMsg', '操作完成，密钥已写入本机凭据', 'msg'); loadStatus();
    } catch (e) { show('credMsg', e.message, 'err'); }
  };
  $('rotate').onclick = () => credential('rotate');
  $('revoke').onclick = () => credential('revoke');
  $('issueKey').onclick = () => credential('issue-key');

  let capabilities = [];
  const renderCaps = () => {
    const q = $('capFilter').value.trim().toLowerCase();
    const rows = capabilities.filter(item => !q || [item.tool, item.endpoint, item.requiredPermission, item.method, item.riskLevel].some(v => String(v || '').toLowerCase().includes(q)));
    $('capMeta').textContent = `能力 ${capabilities.length} 项，显示 ${Math.min(rows.length, 120)} 项`;
    $('capList').innerHTML = rows.slice(0, 120).map((item, i) => `<details class="item"><summary><code>${escapeHtml(item.tool)}</code> · ${escapeHtml(item.riskLevel)}</summary><div class="muted">method=${escapeHtml(item.method)} · endpoint=${escapeHtml(item.endpoint)} · idempotent=${item.idempotent} · destructive=${item.destructive}</div><div class="muted">permission=${escapeHtml(item.requiredPermission)}</div>${item.note ? `<div class="muted">${escapeHtml(item.note)}</div>` : ''}</details>`).join('');
  };
  const loadCaps = async (refresh) => {
    try {
      const r = refresh ? await api('/erp/capabilities/refresh', { method: 'POST', body: '{}' }) : await api('/erp/capabilities');
      if (refresh) { await loadCaps(false); return; }
      capabilities = Array.isArray(r.capabilities) ? r.capabilities : [];
      renderCaps();
    } catch (e) { $('capMeta').textContent = e.message; $('capMeta').className = 'err'; }
  };
  $('loadCaps').onclick = () => loadCaps(false);
  $('refreshCaps').onclick = () => loadCaps(true);
  $('capFilter').oninput = renderCaps;

  let jobs = [];
  const renderJobs = () => {
    $('jobs').innerHTML = jobs.map(job => {
      const failedMonths = Array.isArray(job.failedMonths) ? job.failedMonths.map(item => item.month) : [];
      return `<details class="item"><summary><code>${escapeHtml(job.id)}</code> · ${escapeHtml(job.status)} · ${escapeHtml(job.kind || 'sync')}</summary><div class="muted">${escapeHtml(job.from)} ~ ${escapeHtml(job.to)} · stores=${escapeHtml((job.stores || []).join(','))}${job.error ? ' · ' + escapeHtml(job.error) : ''}</div><div class="row">${job.status === 'running' ? `<button data-cancel="${escapeHtml(job.id)}">取消</button>` : ''}<button data-retry="${escapeHtml(job.id)}">重试同范围</button><button data-download="${escapeHtml(job.id)}">下载结果</button>${job.hasResult ? `<button data-result="${escapeHtml(job.id)}">差异分类</button>` : ''}${failedMonths.map(month => `<button data-month="${escapeHtml(job.id + '|' + month)}">重试 ${escapeHtml(month)}</button>`).join('')}</div><pre>${escapeHtml((job.log || []).map(x => x.line).join('\n'))}</pre></details>`;
    }).join('');
    document.querySelectorAll('[data-cancel]').forEach(btn => btn.onclick = () => cancelJob(btn.dataset.cancel));
    document.querySelectorAll('[data-retry]').forEach(btn => btn.onclick = () => retryJob(btn.dataset.retry));
    document.querySelectorAll('[data-download]').forEach(btn => btn.onclick = () => downloadJob(btn.dataset.download));
    document.querySelectorAll('[data-result]').forEach(btn => btn.onclick = () => showResult(btn.dataset.result));
    document.querySelectorAll('[data-month]').forEach(btn => btn.onclick = () => { const [id, month] = btn.dataset.month.split('|'); retryMonth(id, month); });
  };
  const loadJobs = async () => { try { const r = await api('/warehouse/jobs'); jobs = r.jobs || []; renderJobs(); } catch (e) { $('jobs').innerHTML = `<div class="err">${escapeHtml(e.message)}</div>`; } };
  const cancelJob = async (id) => { try { await api('/warehouse/jobs/' + encodeURIComponent(id) + '/cancel', { method: 'POST', body: '{}' }); await loadJobs(); } catch (e) { alert(e.message); } };
  const retryJob = async (id) => { const job = jobs.find(x => x.id === id); if (!job) return; if (job.kind === 'reconcile') { $('reconFrom').value = job.from; $('reconTo').value = job.to; $('runRecon').click(); } else { $('syncFrom').value = job.from; $('syncTo').value = job.to; $('syncStores').value = (job.stores || []).join(','); $('startSync').click(); } };
  const retryMonth = async (id, month) => {
    try {
      await api('/warehouse/jobs/' + encodeURIComponent(id) + '/retry-month', { method: 'POST', body: JSON.stringify({ month }) });
      await loadJobs();
    } catch (e) { alert(e.message); }
  };
  const downloadJob = async (id) => {
    const payload = await api('/warehouse/jobs/' + encodeURIComponent(id) + '/result').catch(() => ({ result: null, output: '' }));
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = id + '.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const showResult = async (id) => {
    try {
      const payload = await api('/warehouse/jobs/' + encodeURIComponent(id) + '/result');
      const result = payload.result || {};
      const compare = result.compare || {};
      const rows = [
        ['匹配', compare.matched], ['缺失', compare.missing], ['有效缺失', result.missingClass && result.missingClass.valid],
        ['已取消', result.missingClass && result.missingClass.canceled], ['零实付', result.missingClass && result.missingClass.zeroPay],
        ['数量差', compare.qtyMismatch], ['实收差', compare.incomeMismatch], ['补贴差', compare.subsidyMismatch],
        ['退款差', compare.refundMismatch], ['对上订单 SKU 缺失', result.matchedSku && result.matchedSku.missing],
      ];
      $('jobs').insertAdjacentHTML('afterbegin', `<section><h2>差异分类 · ${escapeHtml(id)}</h2><table style="width:100%"><tbody>${rows.map(([k, v]) => `<tr><td class="muted">${k}</td><td>${v == null ? '-' : escapeHtml(v)}</td></tr>`).join('')}</tbody></table></section>`);
    } catch (e) { alert(e.message); }
  };
  $('refreshJobs').onclick = loadJobs;

  let mapping = { bindings: [], skus: {} };
  const renderMapping = () => {
    const bindings = Array.isArray(mapping.bindings) ? mapping.bindings : [];
    const skus = Object.entries(mapping.skus || {});
    $('storeMapBody').innerHTML = bindings.map(value => `<tr><td>${escapeHtml(value.storeId)}</td><td>${escapeHtml(value.tenantId || 'default')}</td><td>${escapeHtml(value.erpStoreId)}</td><td>${escapeHtml(value.effectiveFrom || '')}</td><td>${escapeHtml(value.effectiveTo || '长期')}</td><td><button data-disable-binding="${escapeHtml(value.id)}">停用</button></td></tr>`).join('');
    $('skuMapBody').innerHTML = skus.map(([key, value]) => `<tr><td>${escapeHtml(key)}</td><td>${escapeHtml(value.erpSku)}</td><td>${escapeHtml(value.name || '')}</td><td><button data-del-sku="${escapeHtml(key)}">删除</button></td></tr>`).join('');
    document.querySelectorAll('[data-disable-binding]').forEach(btn => btn.onclick = async () => {
      try {
        await api('/bridge/bindings/' + encodeURIComponent(btn.dataset.disableBinding), { method: 'DELETE' });
        await loadMapping();
      } catch (e) { show('mappingMsg', e.message, 'err'); }
    });
    document.querySelectorAll('[data-del-sku]').forEach(btn => btn.onclick = () => { delete mapping.skus[btn.dataset.delSku]; renderMapping(); });
  };
  const loadMapping = async () => {
    try {
      const [registry, bindings] = await Promise.all([api('/bridge/registry'), api('/bridge/bindings')]);
      mapping = { bindings: Array.isArray(bindings.bindings) ? bindings.bindings : [], skus: registry.registry?.skus || {} };
      renderMapping();
      show('mappingMsg', '已读取', 'msg');
    } catch (e) { show('mappingMsg', e.message, 'err'); }
  };
  $('addStoreMap').onclick = async () => {
    const storeId = $('mapPlatformStore').value.trim();
    const tenantId = $('mapTenantId').value.trim() || 'default';
    const erpStoreId = $('mapErpStore').value.trim();
    const effectiveFrom = $('mapEffectiveFrom').value.trim();
    if (!storeId || !erpStoreId || !effectiveFrom) { show('mappingMsg', '门店、ERP 门店、生效日期都必填', 'err'); return; }
    try {
      await api('/bridge/bindings', { method: 'POST', body: JSON.stringify({ storeId, tenantId, erpStoreId, effectiveFrom, effectiveTo: $('mapEffectiveTo').value.trim(), note: $('mapBindingNote').value.trim() }) });
      $('mapPlatformStore').value = ''; $('mapErpStore').value = ''; $('mapEffectiveTo').value = ''; $('mapBindingNote').value = '';
      await loadMapping();
    } catch (e) { show('mappingMsg', e.message, 'err'); }
  };
  $('switchStoreMap').onclick = async () => {
    const storeId = $('mapPlatformStore').value.trim();
    const tenantId = $('mapTenantId').value.trim() || 'default';
    const erpStoreId = $('mapErpStore').value.trim();
    const effectiveFrom = $('mapEffectiveFrom').value.trim();
    if (!storeId || !erpStoreId || !effectiveFrom) { show('mappingMsg', '门店、ERP 门店、生效日期都必填', 'err'); return; }
    try {
      const result = await api('/bridge/bindings/switch', { method: 'POST', body: JSON.stringify({ storeId, tenantId, erpStoreId, effectiveFrom, effectiveTo: $('mapEffectiveTo').value.trim(), note: $('mapBindingNote').value.trim() }) });
      show('mappingMsg', result.unchanged ? '绑定未变化' : '已结束旧绑定并创建新绑定', 'msg');
      await loadMapping();
    } catch (e) { show('mappingMsg', e.message, 'err'); }
  };
  $('addSkuMap').onclick = () => {
    const platform = $('mapPlatformSku').value.trim();
    const erpSku = $('mapErpSku').value.trim();
    if (!platform || !erpSku) { show('mappingMsg', '平台 SKU 和 ERP SKU 都必填', 'err'); return; }
    mapping.skus[platform] = { erpSku, name: $('mapSkuName').value.trim() };
    $('mapPlatformSku').value = ''; $('mapErpSku').value = ''; $('mapSkuName').value = '';
    renderMapping();
  };
  $('loadMapping').onclick = loadMapping;
  $('saveMapping').onclick = async () => {
    try {
      const r = await api('/bridge/registry', { method: 'POST', body: JSON.stringify({ skus: mapping.skus }) });
      mapping.skus = r.registry?.skus || {};
      renderMapping();
      show('mappingMsg', 'SKU 映射已保存', 'msg');
    } catch (e) { show('mappingMsg', e.message, 'err'); }
  };
  $('loadSchema').onclick = async () => {
    try {
      const name = $('schemaName').value.trim();
      if (!name) return;
      const r = await api('/erp/capability-schema?name=' + encodeURIComponent(name));
      $('schemaOut').style.display = 'block';
      $('schemaOut').textContent = JSON.stringify(r, null, 2);
      $('schemaMsg').textContent = r.found ? '来自 MCP tools 缓存' : '该工具未在 MCP tools 缓存中，schema 未暴露';
    } catch (e) { $('schemaMsg').textContent = e.message; $('schemaMsg').className = 'err'; }
  };
  const importOrders = async (dryRun) => {
    try {
      const orders = JSON.parse($('importOrders').value || '[]');
      const body = { storeId: $('importStore').value.trim(), platform: $('importPlatform').value.trim() || 'meituan', bizDate: $('importBizDate').value, orders, dryRun };
      const r = await api('/bridge/import', { method: 'POST', body: JSON.stringify(body) });
      show('importMsg', JSON.stringify(r, null, 2), r.ok ? 'msg' : 'err');
    } catch (e) { show('importMsg', e.message, 'err'); }
  };
  $('preflightImport').onclick = () => importOrders(true);
  $('runImport').onclick = () => importOrders(false);

  $('productSnapshot').onclick = async () => {
    try {
      show('productMsg', '抓取快照中…');
      const r = await api('/product/batches/snapshot', { method: 'POST', body: JSON.stringify({ storeIds: $('productStores').value.split(',').map(x => x.trim()).filter(Boolean) }) });
      show('productMsg', '快照完成：' + r.totals.skus + ' 个 SKU', 'msg');
      $('productResult').innerHTML = (r.stores || []).map(s => `<div class="item"><strong>${escapeHtml(s.name)}</strong> · ${s.count} 个 SKU · ${new Date(s.at).toLocaleString()}</div>`).join('');
    } catch (e) { show('productMsg', e.message, 'err'); }
  };
  $('productPreview').onclick = async () => {
    try {
      const body = { storeIds: $('productStores').value.split(',').map(x => x.trim()).filter(Boolean), action: $('productAction').value, value: Number($('productValue').value), filter: $('productFilter').value.trim() };
      if ($('productMinPrice').value) body.minPrice = Number($('productMinPrice').value);
      if ($('productMaxPrice').value) body.maxPrice = Number($('productMaxPrice').value);
      if ($('productMaxChange').value) body.maxChangePercent = Number($('productMaxChange').value);
      const r = await api('/product/batches/preview', { method: 'POST', body: JSON.stringify(body) });
      show('productMsg', r.ok ? 'dry-run 通过：' + r.totals.changed + ' 项变化' : 'dry-run 被拦截：' + r.totals.blocked + ' 项', r.ok ? 'msg' : 'err');
      $('productResult').innerHTML = (r.rows || []).slice(0, 200).map(row => `<div class="item"><strong>${escapeHtml(row.storeName)}</strong> · ${escapeHtml(row.name)} · ${escapeHtml(row.skuCode || row.skuId)}<br><span class="muted">${escapeHtml(row.before)} → ${escapeHtml(row.after)}</span>${row.blockers.length ? '<div class="err">' + row.blockers.map(b => escapeHtml(b.code + ' ' + b.message)).join('；') + '</div>' : ''}</div>`).join('');
    } catch (e) { show('productMsg', e.message, 'err'); }
  };

  let productApproval = null;
  $('productWriteDryrun').onclick = async () => {
    try {
      const body = { storeId: $('productStores').value.split(',').map(x => x.trim()).filter(Boolean)[0], skuId: Number($('productSkuId').value), action: $('productAction').value, value: Number($('productValue').value) };
      productApproval = await api('/product/writes/dry-run', { method: 'POST', body: JSON.stringify(body) });
      show('productWriteMsg', '审批已生成：' + productApproval.approval.id, 'msg');
      $('productApproval').style.display = 'block';
      $('productApproval').textContent = JSON.stringify(productApproval, null, 2);
    } catch (e) { show('productWriteMsg', e.message, 'err'); }
  };
  $('productApproveWrite').onclick = async () => {
    if (!productApproval || !$('productConfirmWrite').checked) { show('productWriteMsg', '先勾选确认写入', 'err'); return; }
    try {
      const r = await api('/product/writes/' + encodeURIComponent(productApproval.approval.id) + '/approve', { method: 'POST', body: JSON.stringify({ confirm: true }) });
      show('productWriteMsg', r.verified ? '写入并读回成功' : '写入后读回不一致，请恢复', r.verified ? 'msg' : 'err');
      $('productApproval').textContent = JSON.stringify(r, null, 2);
    } catch (e) { show('productWriteMsg', e.message, 'err'); }
  };
  $('productRestoreWrite').onclick = async () => {
    if (!productApproval || !$('productConfirmWrite').checked) { show('productWriteMsg', '先勾选确认写入', 'err'); return; }
    try {
      const r = await api('/product/writes/' + encodeURIComponent(productApproval.approval.id) + '/restore', { method: 'POST', body: JSON.stringify({ confirm: true }) });
      show('productWriteMsg', r.verified ? '已恢复原值并读回' : '恢复后读回不一致', r.verified ? 'msg' : 'err');
      $('productApproval').textContent = JSON.stringify(r, null, 2);
    } catch (e) { show('productWriteMsg', e.message, 'err'); }
  };
  $('productHistory').onclick = async () => {
    try {
      const storeId = $('productStores').value.split(',').map(x => x.trim()).filter(Boolean)[0];
      const skuId = Number($('productSkuId').value);
      const r = await api('/product/snapshots/history?storeId=' + encodeURIComponent(storeId) + '&skuId=' + encodeURIComponent(skuId));
      $('productHistoryList').innerHTML = (r.history || []).map(item => `<div class="item">${new Date(item.at).toLocaleString()} · ${item.sku ? 'price=' + item.sku.price + ' stock=' + item.sku.stock + ' status=' + item.sku.sellStatus : '无该 SKU'}</div>`).join('');
    } catch (e) { show('productMsg', e.message, 'err'); }
  };
  let batchProductApproval = null;
  const renderBatchMatrix = (rows) => {
    $('batchProductMatrix').innerHTML = (rows || []).map(item => `<div class="item"><strong>${escapeHtml(item.storeName || item.storeId)}</strong> · ${escapeHtml(item.name || '')} · ${escapeHtml(item.skuId)}<br><span class="muted">${escapeHtml(JSON.stringify(item.before))} → ${escapeHtml(JSON.stringify(item.after))}</span><div class="${item.status === 'verified' || item.restoreStatus === 'restored' ? 'ok' : 'err'}">${escapeHtml(item.status || '')} ${item.restoreStatus ? '/ ' + item.restoreStatus : ''} ${escapeHtml(item.error || item.restoreError || '')}</div></div>`).join('');
  };
  $('batchProductDryrun').onclick = async () => {
    try {
      const storeIds = $('batchProductStores').value.split(',').map(x => x.trim()).filter(Boolean);
      const skus = $('batchProductSkus').value.split(',').map(x => Number(x.trim())).filter(Boolean);
      const items = [];
      for (const storeId of storeIds) for (const skuId of skus) items.push({ storeId, skuId });
      batchProductApproval = await api('/product/writes/batch/dry-run', { method: 'POST', body: JSON.stringify({ items, action: $('batchProductAction').value, value: Number($('batchProductValue').value), allowMultiStore: $('batchAllowMultiStore').checked }) });
      show('batchProductMsg', '批量审批：' + batchProductApproval.approval.id, 'msg');
      renderBatchMatrix(batchProductApproval.approval.items || []);
    } catch (e) { show('batchProductMsg', e.message, 'err'); }
  };
  $('batchProductApprove').onclick = async () => {
    if (!batchProductApproval || !$('batchConfirmWrite').checked) { show('batchProductMsg', '先勾选确认执行', 'err'); return; }
    try {
      const r = await api('/product/writes/batch/' + encodeURIComponent(batchProductApproval.approval.id) + '/approve', { method: 'POST', body: JSON.stringify({ confirm: true }) });
      show('batchProductMsg', '批量执行完成：verified=' + r.totals.verified + ' failed=' + r.totals.failed, r.totals.failed ? 'err' : 'msg');
      renderBatchMatrix(r.matrix);
    } catch (e) { show('batchProductMsg', e.message, 'err'); }
  };
  $('batchProductRestore').onclick = async () => {
    if (!batchProductApproval || !$('batchConfirmWrite').checked) { show('batchProductMsg', '先勾选确认执行', 'err'); return; }
    try {
      const r = await api('/product/writes/batch/' + encodeURIComponent(batchProductApproval.approval.id) + '/restore', { method: 'POST', body: JSON.stringify({ confirm: true }) });
      show('batchProductMsg', '批量恢复：restored=' + r.totals.restored + ' failed=' + r.totals.failed, r.totals.failed ? 'err' : 'msg');
      renderBatchMatrix(r.matrix);
    } catch (e) { show('batchProductMsg', e.message, 'err'); }
  };
  $('loadProductAudit').onclick = async () => {
    try {
      const r = await api('/product/writes');
      $('productAuditList').innerHTML = (r.approvals || []).slice(0, 50).map(item => `<div class="item"><strong>${escapeHtml(item.id)}</strong> · ${escapeHtml(item.kind)} · ${escapeHtml(item.status)} · ${escapeHtml(item.action)} ${escapeHtml(item.value)}<div class="muted">${new Date(item.createdAt).toLocaleString()} · ${item.kind === 'batch-sku' ? (item.items || []).length + ' SKU' : '1 SKU'} · verified=${item.verified === true}</div></div>`).join('');
    } catch (e) { show('productMsg', e.message, 'err'); }
  };

  async function loadPlans() {
    try {
      const r = await api('/product/plans');
      $('planList').innerHTML = (r.plans || []).map(plan => `<div class="item"><strong>${escapeHtml(plan.name)}</strong> · ${escapeHtml(plan.action)} ${escapeHtml(plan.value)} · ${escapeHtml(plan.dailyAt)}<div class="muted">${plan.enabled ? '启用' : '停用'} · ${escapeHtml(plan.lastStatus || '未执行')} · ${plan.lastApprovalId ? escapeHtml(plan.lastApprovalId) : ''}</div><button data-plan-run="${escapeHtml(plan.id)}">立即执行</button><button data-plan-disable="${escapeHtml(plan.id)}">停用</button></div>`).join('');
    } catch (e) { show('planMsg', e.message, 'err'); }
  }
  $('loadPlans').onclick = loadPlans;
  $('createPlan').onclick = async () => {
    try {
      const stores = $('planStores').value.split(',').map(x => x.trim()).filter(Boolean);
      const skus = $('planSkus').value.split(',').map(x => Number(x.trim())).filter(Boolean);
      const items = [];
      for (const storeId of stores) for (const skuId of skus) items.push({ storeId, skuId });
      const r = await api('/product/plans', { method: 'POST', body: JSON.stringify({ name: $('planName').value.trim(), items, action: $('planAction').value, value: Number($('planValue').value), dailyAt: $('planDailyAt').value, autoRetry: $('planAutoRetry').checked, startStores: $('planStartStores').checked, confirm: true }) });
      show('planMsg', '计划已创建：' + r.plan.id, 'msg');
      await loadPlans();
    } catch (e) { show('planMsg', e.message, 'err'); }
  };
  $('planList').onclick = async (event) => {
    const runId = event.target?.dataset?.planRun;
    const disableId = event.target?.dataset?.planDisable;
    try {
      if (runId) {
        const r = await api('/product/plans/' + encodeURIComponent(runId) + '/run', { method: 'POST', body: JSON.stringify({ force: true }) });
        show('planMsg', r.skipped ? r.reason : '计划执行：' + r.approval.status, r.skipped ? 'err' : 'msg');
        await loadPlans();
      } else if (disableId) {
        await api('/product/plans/' + encodeURIComponent(disableId) + '/disable', { method: 'POST', body: '{}' });
        await loadPlans();
      }
    } catch (e) { show('planMsg', e.message, 'err'); }
  };

  let contentApproval = null;
  const contentBody = () => {
    const action = $('contentAction').value;
    const value = $('contentValue').value;
    const base = { storeId: $('contentStore').value.trim(), spuId: Number($('contentSpu').value) };
    if (action === 'title') return { ...base, title: value };
    if (action === 'detail') return { ...base, text: value };
    return { ...base, imageUrl: value.trim() };
  };
  $('captureContentTemplate').onclick = async () => {
    try {
      const r = await api('/product/save-template/capture', { method: 'POST', body: JSON.stringify({ storeId: $('contentStore').value.trim(), spuId: Number($('contentSpu').value) }) });
      show('contentMsg', '模板已捕获：' + r.productName, 'msg');
    } catch (e) { show('contentMsg', e.message, 'err'); }
  };
  $('contentDryrun').onclick = async () => {
    try {
      const action = $('contentAction').value;
      contentApproval = await api('/product/' + action + '/dry-run', { method: 'POST', body: JSON.stringify(contentBody()) });
      show('contentMsg', '审批已生成：' + contentApproval.approval.id, 'msg');
      $('contentResult').style.display = 'block';
      $('contentResult').textContent = JSON.stringify(contentApproval.approval, null, 2);
    } catch (e) { show('contentMsg', e.message, 'err'); }
  };
  $('contentApprove').onclick = async () => {
    if (!contentApproval) { show('contentMsg', '先生成审批', 'err'); return; }
    try {
      const action = $('contentAction').value;
      const r = await api('/product/' + action + '/' + encodeURIComponent(contentApproval.approval.id) + '/approve', { method: 'POST', body: JSON.stringify({ confirm: true }) });
      show('contentMsg', r.verified ? '写入并读回成功' : '写入后读回不一致', r.verified ? 'msg' : 'err');
      $('contentResult').textContent = JSON.stringify(r, null, 2);
    } catch (e) { show('contentMsg', e.message, 'err'); }
  };

  const activitySettings = () => ({ startAt: $('activityStart').value, endAt: $('activityEnd').value, audience: $('activityAudience').value, days: $('activityDays').value.split(',').map(v => Number(v.trim())).filter(Boolean), timeStart: $('activityTimeStart').value, timeEnd: $('activityTimeEnd').value, autoExtend: $('activityAutoExtend').checked });
  $('activityPreview').onclick = async () => {
    try {
      const items = JSON.parse($('activityItems').value || '[]');
      const r = await api('/product/activity/preview', { method: 'POST', body: JSON.stringify({ items, discountType: $('activityType').value, discountValue: Number($('activityValue').value), maxProducts: Number($('activityMax').value), budgetCap: $('activityBudget').value ? Number($('activityBudget').value) : undefined, ...activitySettings() }) });
      show('activityMsg', r.feasible ? '预检通过' : '存在阻断项', r.feasible ? 'msg' : 'err');
      $('activityResult').style.display = 'block'; $('activityResult').textContent = JSON.stringify(r, null, 2);
    } catch (e) { show('activityMsg', e.message, 'err'); }
  };
  async function loadActivityPlans() {
    try {
      const r = await api('/product/activity/plans');
      $('activityPlanList').innerHTML = (r.plans || []).map(plan => `<div class="item"><strong>${escapeHtml(plan.name)}</strong><div class="muted">${plan.kind} ${plan.value} · ${plan.items.length} 件 · 总优惠 ${plan.totals.totalDiscount} · 未创建平台活动</div><button data-activity-delete="${escapeHtml(plan.id)}">删除计划</button></div>`).join('');
    } catch (e) { show('activityMsg', e.message, 'err'); }
  }
  $('saveActivityPlan').onclick = async () => {
    try {
      const items = JSON.parse($('activityItems').value || '[]');
      const r = await api('/product/activity/plans', { method: 'POST', body: JSON.stringify({ name: $('activityName').value.trim(), items, discountType: $('activityType').value, discountValue: Number($('activityValue').value), maxProducts: Number($('activityMax').value), budgetCap: $('activityBudget').value ? Number($('activityBudget').value) : undefined, ...activitySettings() }) });
      show('activityMsg', '活动计划已保存：' + r.plan.id, 'msg'); await loadActivityPlans();
    } catch (e) { show('activityMsg', e.message, 'err'); }
  };
  $('activityPlanList').onclick = async event => {
    const id = event.target?.dataset?.activityDelete;
    if (!id) return;
    await api('/product/activity/plans/' + encodeURIComponent(id), { method: 'DELETE' });
    await loadActivityPlans();
  };

  const draftBody = () => ({ storeId: $('newProductStore').value.trim(), name: $('newProductName').value.trim(), categoryId: Number($('newProductCategory').value), imageUrl: $('newProductImage').value.trim(), price: Number($('newProductPrice').value), stock: Number($('newProductStock').value) });
  async function loadDrafts() {
    try {
      const r = await api('/product/drafts');
      $('draftList').innerHTML = (r.drafts || []).map(d => `<div class="item"><strong>${escapeHtml(d.name)}</strong><div class="muted">${escapeHtml(d.storeId)} · ¥${d.price} · 库存 ${d.stock} · 未写平台</div><button data-draft-delete="${escapeHtml(d.id)}">删除草稿</button></div>`).join('');
    } catch (e) { show('newProductMsg', e.message, 'err'); }
  }
  async function loadRecycle() {
    try {
      const r = await api('/product/recycle');
      $('recycleList').innerHTML = (r.items || []).map(item => `<div class="item"><strong>${escapeHtml(item.name)}</strong><div class="muted">${escapeHtml(item.storeId)} · 仅本地回收站</div><button data-recycle-restore="${escapeHtml(item.id)}">恢复</button></div>`).join('');
    } catch (e) { show('deleteProductMsg', e.message, 'err'); }
  }
  $('saveProductDraft').onclick = async () => {
    try { const r = await api('/product/drafts', { method: 'POST', body: JSON.stringify(draftBody()) }); show('newProductMsg', '草稿已保存：' + r.draft.id, 'msg'); await loadDrafts(); } catch (e) { show('newProductMsg', e.message, 'err'); }
  };
  $('addToRecycle').onclick = async () => {
    try { await api('/product/recycle', { method: 'POST', body: JSON.stringify({ storeId: $('deleteProductStore').value.trim(), spuId: Number($('deleteProductSpu').value) }) }); show('deleteProductMsg', '已放入本地回收站，平台商品未删除', 'msg'); await loadRecycle(); } catch (e) { show('deleteProductMsg', e.message, 'err'); }
  };
  $('draftList').onclick = async event => { const id = event.target?.dataset?.draftDelete; if (!id) return; await api('/product/drafts/' + encodeURIComponent(id), { method: 'DELETE' }); await loadDrafts(); };
  $('recycleList').onclick = async event => { const id = event.target?.dataset?.recycleRestore; if (!id) return; await api('/product/recycle/' + encodeURIComponent(id) + '/restore', { method: 'POST', body: '{}' }); await loadRecycle(); };

  $('newProductPreview').onclick = async () => {
    try {
      const r = await api('/product/create/preview', { method: 'POST', body: JSON.stringify({ storeId: $('newProductStore').value.trim(), name: $('newProductName').value.trim(), categoryId: Number($('newProductCategory').value), imageUrl: $('newProductImage').value.trim(), price: Number($('newProductPrice').value), stock: Number($('newProductStock').value) }) });
      show('newProductMsg', r.creatable ? '新建预检通过' : '存在阻断项', r.creatable ? 'msg' : 'err');
      $('lifecycleResult').style.display = 'block'; $('lifecycleResult').textContent = JSON.stringify(r, null, 2);
    } catch (e) { show('newProductMsg', e.message, 'err'); }
  };
  $('deleteProductPreview').onclick = async () => {
    try {
      const storeId = $('deleteProductStore').value.trim();
      const spuId = Number($('deleteProductSpu').value);
      const r = await api('/product/delete/preview?storeId=' + encodeURIComponent(storeId) + '&spuId=' + encodeURIComponent(spuId));
      show('deleteProductMsg', r.deletable ? '删除预检通过' : '存在阻断项', r.deletable ? 'msg' : 'err');
      $('lifecycleResult').style.display = 'block'; $('lifecycleResult').textContent = JSON.stringify(r, null, 2);
    } catch (e) { show('deleteProductMsg', e.message, 'err'); }
  };

  let tagApproval = null;
  let attrApproval = null;
  let catApproval = null;
  let catMigrationApproval = null;
  const showL5 = (value) => { $('l5Result').style.display = 'block'; $('l5Result').textContent = JSON.stringify(value, null, 2); };
  $('tagDryrun').onclick = async () => {
    try {
      const storeId = $('tagStore').value.trim();
      tagApproval = await api('/product/tags/dry-run', { method: 'POST', body: JSON.stringify({ storeId, tagName: $('tagName').value.trim(), mode: $('tagMode').value, items: [{ storeId, skuId: Number($('tagSku').value) }] }) });
      show('tagMsg', '标签审批：' + tagApproval.approval.id, 'msg'); showL5(tagApproval);
    } catch (e) { show('tagMsg', e.message, 'err'); }
  };
  $('tagApprove').onclick = async () => {
    if (!tagApproval) { show('tagMsg', '先做标签审批', 'err'); return; }
    try { const r = await api('/product/tags/' + encodeURIComponent(tagApproval.approval.id) + '/approve', { method: 'POST', body: JSON.stringify({ confirm: true }) }); show('tagMsg', r.totals.failed ? '存在失败项' : '标签写入成功', r.totals.failed ? 'err' : 'msg'); showL5(r); } catch (e) { show('tagMsg', e.message, 'err'); }
  };
  $('attrDryrun').onclick = async () => {
    try {
      const values = $('attrValues').value.split(',').map(x => x.trim()).filter(Boolean);
      attrApproval = await api('/product/attributes/dry-run', { method: 'POST', body: JSON.stringify({ storeId: $('attrStore').value.trim(), spuId: Number($('attrSpu').value), attributes: [{ name: $('attrName').value.trim(), valueNames: values }] }) });
      show('attrMsg', '属性审批：' + attrApproval.approval.id, 'msg'); showL5(attrApproval);
    } catch (e) { show('attrMsg', e.message, 'err'); }
  };
  $('attrApprove').onclick = async () => {
    if (!attrApproval) { show('attrMsg', '先做属性审批', 'err'); return; }
    try { const r = await api('/product/attributes/' + encodeURIComponent(attrApproval.approval.id) + '/approve', { method: 'POST', body: JSON.stringify({ confirm: true }) }); show('attrMsg', r.verified ? '属性写入并读回成功' : '属性写入失败', r.verified ? 'msg' : 'err'); showL5(r); } catch (e) { show('attrMsg', e.message, 'err'); }
  };
  $('catDryrun').onclick = async () => {
    try {
      catApproval = await api('/product/category/dry-run', { method: 'POST', body: JSON.stringify({ storeId: $('catStore').value.trim(), spuId: Number($('catSpu').value), categoryId: Number($('catId').value), categoryName: $('catName').value.trim() }) });
      show('catMsg', '类目审批：' + catApproval.approval.id, 'msg'); showL5(catApproval);
    } catch (e) { show('catMsg', e.message, 'err'); }
  };
  $('catApprove').onclick = async () => {
    if (!catApproval) { show('catMsg', '先做类目审批', 'err'); return; }
    try { const r = await api('/product/category/' + encodeURIComponent(catApproval.approval.id) + '/approve', { method: 'POST', body: JSON.stringify({ confirm: true }) }); show('catMsg', r.verified ? '类目写入并读回成功' : '类目写入失败', r.verified ? 'msg' : 'err'); showL5(r); } catch (e) { show('catMsg', e.message, 'err'); }
  };
  const catParams = () => ({ storeId: $('catStore').value.trim(), spuId: Number($('catSpu').value), categoryId: Number($('catId').value), categoryName: $('catName').value.trim() });
  $('catPreflight').onclick = async () => {
    try {
      const p = catParams();
      const r = await api('/product/category/preflight?storeId=' + encodeURIComponent(p.storeId) + '&spuId=' + encodeURIComponent(p.spuId) + '&categoryId=' + encodeURIComponent(p.categoryId));
      show('catMsg', r.feasible ? '预检通过' : '预检未通过：' + r.warning, r.feasible ? 'msg' : 'err'); showL5(r);
    } catch (e) { show('catMsg', e.message, 'err'); }
  };
  $('catPlan').onclick = async () => {
    try {
      const r = await api('/product/category/plan', { method: 'POST', body: JSON.stringify(catParams()) });
      show('catMsg', r.feasible ? '迁移计划可用' : '计划不可行：' + r.warning, r.feasible ? 'msg' : 'err'); showL5(r);
    } catch (e) { show('catMsg', e.message, 'err'); }
  };
  $('catMigrateDryrun').onclick = async () => {
    try {
      catMigrationApproval = await api('/product/category/migrate/dry-run', { method: 'POST', body: JSON.stringify(catParams()) });
      show('catMsg', '迁移审批：' + catMigrationApproval.approval.id, 'msg'); showL5(catMigrationApproval);
    } catch (e) { show('catMsg', e.message, 'err'); }
  };
  $('catMigrateApprove').onclick = async () => {
    if (!catMigrationApproval) { show('catMsg', '先生成迁移审批', 'err'); return; }
    try {
      const r = await api('/product/category/migrate/' + encodeURIComponent(catMigrationApproval.approval.id) + '/approve', { method: 'POST', body: JSON.stringify({ confirm: true }) });
      show('catMsg', r.verified ? '跨类目迁移成功' : '迁移失败', r.verified ? 'msg' : 'err'); showL5(r);
    } catch (e) { show('catMsg', e.message, 'err'); }
  };

  async function loadProductAudit() {
    try {
      const r = await api('/product/audit?limit=50');
      $('productAuditList').innerHTML = (r.rows || []).map(row => `<div class="item"><strong>${escapeHtml(row.action || row.kind)}</strong> · ${escapeHtml(row.status)} · ${escapeHtml(row.id)}<div class="muted">${new Date(row.createdAt).toLocaleString()} · store=${escapeHtml(row.storeId)} · spu=${escapeHtml(row.spuId)} · verified=${row.verified} · items=${row.itemCount}</div>${row.error ? '<div class="err">' + escapeHtml(row.error) + '</div>' : ''}</div>`).join('') || '<div class="muted">暂无审计记录</div>';
      show('auditMsg', '共 ' + (r.rows || []).length + ' 条', 'msg');
    } catch (e) { show('auditMsg', e.message, 'err'); }
  }
  $('loadProductAudit').onclick = loadProductAudit;
  $('exportAuditCsv').onclick = async () => {
    try {
      const res = await fetch('/merchant-wall/api/product/audit.csv?limit=500');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const text = await res.text();
      const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url; a.download = 'product-audit.csv'; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      show('auditMsg', '已导出 CSV', 'msg');
    } catch (e) { show('auditMsg', e.message, 'err'); }
  };
  $('scanProductAlerts').onclick = async () => {
    try {
      const r = await api('/product/alerts/scan', { method: 'POST', body: '{}' });
      show('auditMsg', '扫描 ' + r.scanned + ' 条，新增告警 ' + r.created, 'msg');
      await loadCapability();
    } catch (e) { show('auditMsg', e.message, 'err'); }
  };

  async function loadTemplates() {
    try {
      const r = await api('/product/save-templates');
      $('templateList').innerHTML = (r.templates || []).map(item => `<div class="item"><strong>${escapeHtml(item.key)}</strong><div class="muted">${new Date(item.savedAt).toLocaleString()} · ${item.bytes} bytes</div></div>`).join('') || '<div class="muted">暂无模板</div>';
      show('templateMsg', '模板数：' + (r.templates || []).length, 'msg');
    } catch (e) { show('templateMsg', e.message, 'err'); }
  }
  $('loadTemplates').onclick = loadTemplates;
  $('pruneTemplates').onclick = async () => {
    try {
      const r = await api('/product/save-templates/prune', { method: 'POST', body: JSON.stringify({ maxAgeDays: Number($('templateDays').value) || 30 }) });
      show('templateMsg', '清理 ' + r.removed + ' 个，剩余 ' + r.remaining, 'msg');
      await loadTemplates();
    } catch (e) { show('templateMsg', e.message, 'err'); }
  };

  async function loadProductDb() {
    try {
      const r = await api('/product/db/status');
      $('productDbMsg').textContent = `SPU ${r.spus} · SKU ${r.skus} · 快照 ${r.snapshots} · 动作 ${Array.isArray(r.actions) ? r.actions.length : 0}`;
    } catch (e) { $('productDbMsg').textContent = e.message; }
  }
  $('productDbSync').onclick = async () => {
    try {
      const r = await api('/product/db/sync', { method: 'POST', body: '{}' });
      $('productDbMsg').textContent = `已同步 ${r.inserted} 个 SKU（文件 ${r.files}）`;
    } catch (e) { $('productDbMsg').textContent = e.message; }
  };

  async function loadCost(refresh) {
    try {
      show('costMsg', refresh ? '刷新全量快照中…' : '加载中…');
      const body = { from: $('costFrom').value, to: $('costTo').value, storeId: $('costStoreId').value.trim(), channel: $('costChannel').value.trim(), sku: $('costSku').value.trim(), full: $('costFull').checked, refresh: refresh === true, username: $('adminUser').value.trim(), password: $('adminPassword').value };
      const r = refresh ? (await api('/bridge/cost-snapshot', { method: 'POST', body: JSON.stringify(body) })).aggregate : await api('/bridge/cost-aggregate', { method: 'POST', body: JSON.stringify(body) });
      const summary = r.profit?.summary || {};
      const cards = [
        ['收入', summary.revenue, ''],
        ['成本', summary.cost, ''],
        ['毛利', summary.profit, ''],
        ['毛利率', summary.margin == null ? '-' : (Number(summary.margin) * 100).toFixed(1) + '%', ''],
        ['库存金额', r.inventory?.value, r.inventory?.sampleSize === r.inventory?.total ? '' : `匹配 ${r.inventory?.sampleSize} / 共 ${r.inventory?.total}`],
        ['采购单', r.purchases?.sampleSize, r.purchases?.sampleSize === r.purchases?.total ? '' : `共 ${r.purchases?.total}`],
        ['费用单', r.expenses?.sampleSize, r.expenses?.sampleSize === r.expenses?.total ? '' : `共 ${r.expenses?.total}`],
        ['供应商', r.suppliers?.sampleSize, r.suppliers?.sampleSize === r.suppliers?.total ? '' : `共 ${r.suppliers?.total}`],
      ];
      $('costCards').innerHTML = cards.map(([label, value, hint]) => `<div class="item"><div class="muted">${label}</div><div style="font-size:20px;font-weight:600">${value == null ? '-' : escapeHtml(value)}</div>${hint ? `<div class="muted">${hint}</div>` : ''}</div>`).join('');
      const stores = (r.profit?.stores || []).map(row => `<tr><td>${escapeHtml(row.name)}</td><td>${Number(row.revenue || 0).toFixed(2)}</td><td>${Number(row.cost || 0).toFixed(2)}</td><td>${Number(row.profit || 0).toFixed(2)}</td><td>${row.margin == null ? '-' : (Number(row.margin) * 100).toFixed(1) + '%'}</td><td>${row.orders || 0}</td></tr>`).join('');
      const varieties = (r.profit?.varieties || []).map(row => `<tr><td>${escapeHtml(row.name)}</td><td>${Number(row.qty || 0)}</td><td>${Number(row.cost || 0).toFixed(2)}</td></tr>`).join('');
      const inv = (r.inventory?.categories || []).map(row => `<tr><td>${escapeHtml(row.name)}</td><td>${Number(row.value || 0).toFixed(2)}</td></tr>`).join('');
      const exp = (r.expenses?.categories || []).map(row => `<tr><td>${escapeHtml(row.name)}</td><td>${row.count || 0}</td><td>${Number(row.amount || 0).toFixed(2)}</td></tr>`).join('');
      $('costDetail').innerHTML = `<h3>门店利润</h3><table style="width:100%"><thead><tr><th>门店</th><th>收入</th><th>成本</th><th>毛利</th><th>毛利率</th><th>订单</th></tr></thead><tbody>${stores || '<tr><td colspan="6" class="muted">无数据</td></tr>'}</tbody></table><h3>品类成本</h3><table style="width:100%"><thead><tr><th>品名</th><th>数量</th><th>成本</th></tr></thead><tbody>${varieties || '<tr><td colspan="3" class="muted">无数据</td></tr>'}</tbody></table><h3>库存分类金额</h3><table style="width:100%"><thead><tr><th>分类</th><th>金额</th></tr></thead><tbody>${inv || '<tr><td colspan="2" class="muted">无数据</td></tr>'}</tbody></table><h3>费用分类</h3><table style="width:100%"><thead><tr><th>分类</th><th>单数</th><th>金额</th></tr></thead><tbody>${exp || '<tr><td colspan="3" class="muted">无数据</td></tr>'}</tbody></table>`;
      const unsupported = [];
      if (r.filters?.unsupported?.channel?.length) unsupported.push('渠道筛选不适用于：' + r.filters.unsupported.channel.join('、'));
      if (r.filters?.unsupported?.sku?.length) unsupported.push('SKU 筛选不适用于：' + r.filters.unsupported.sku.join('、'));
      show('costMsg', (r.source === 'snapshot' ? '当日快照已加载' : r.source === 'full' ? '全量已加载' : '抽样已加载') + (r.cache?.hit ? ' · 快照 ' + r.cache.date : '') + (unsupported.length ? ' · ' + unsupported.join('；') : ''));
    } catch (e) { show('costMsg', e.message, 'err'); }
  };
  $('loadCost').onclick = () => loadCost(false);
  $('refreshCost').onclick = () => loadCost(true);

  $('runRecon').onclick = async () => {
    try {
      const body = { from: $('reconFrom').value, to: $('reconTo').value, username: $('adminUser').value.trim(), password: $('adminPassword').value };
      await api('/reconciliation/run', { method: 'POST', body: JSON.stringify(body) });
      show('reconMsg', '对账任务已创建', 'msg'); await loadJobs();
    } catch (e) { show('reconMsg', e.message, 'err'); }
  };
  $('startSync').onclick = async () => {
    try {
      const body = { from: $('syncFrom').value, to: $('syncTo').value, stores: $('syncStores').value.split(',').map(x => x.trim()).filter(Boolean), chunk: $('syncChunk').value, pageSize: Number($('syncPageSize').value), cooldown: Number($('syncCooldown').value), resume: true };
      await api('/warehouse/sync', { method: 'POST', body: JSON.stringify(body) });
      show('syncMsg', '同步任务已创建', 'msg'); await loadJobs();
    } catch (e) { show('syncMsg', e.message, 'err'); }
  };
  const escapeHtml = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  $('mapEffectiveFrom').value = new Date().toISOString().slice(0, 10);
  let discountData = null;
  let discountMode = 'store';
  const discountNumber = value => Number(value || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const discountDate = ms => {
    if (!ms) return '-';
    const d = new Date(ms);
    const p = n => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  };
  const discountTime = row => row.startAt || row.endAt ? discountDate(row.startAt) + ' 至 ' + discountDate(row.endAt) : '-';
  const discountStatus = row => {
    const label = escapeHtml(row.status || '未知');
    const cls = row.status === '进行中' ? 'ok' : row.status === '未开始' ? 'warn' : '';
    return `<span class="state-badge ${cls}">${label}</span>`;
  };
  const discountPrice = row => `<td class="num"><span class="price-expected">¥${discountNumber(row.expectedPrice)}</span><div class="muted" style="font-size:11.5px">省 ¥${discountNumber(row.savings)}</div></td>`;
  const discountOriginal = row => `<td class="num"><span class="price-original">¥${discountNumber(row.originalPrice)}</span></td>`;
  const discountChange = row => {
    if (row.previousExpectedPrice === null || row.previousExpectedPrice === undefined || !row.priceChange) return '<span class="muted">—</span>';
    const amount = Math.abs(Number(row.priceChange)).toFixed(2);
    if (row.priceChange < 0) return `<span class="price-down" title="上次 ¥${discountNumber(row.previousExpectedPrice)}">↓ ¥${amount}</span>`;
    return `<span class="price-up" title="上次 ¥${discountNumber(row.previousExpectedPrice)}">↑ ¥${amount}</span>`;
  };
  const historyButton = row => `<button class="history-button" data-history-store="${escapeHtml(row.storeId)}" data-history-sku="${escapeHtml(String(row.skuId))}" aria-label="查看 ${escapeHtml(row.productName)} 的活动历史">历史</button>`;
  const discountEffectCells = row => {
    if (!row.effectAvailable) return '<td class="num muted" title="待接入订单数据">—</td><td class="num muted" title="待接入订单数据">—</td><td class="num muted" title="待接入订单数据">—</td><td class="num muted" title="待接入订单数据">—</td>';
    return `<td class="num">${row.orders}</td><td class="num">¥${discountNumber(row.gmv)}</td><td class="num">¥${discountNumber(row.discountCost)}</td><td class="num">${Number(row.roi).toFixed(1)}</td>`;
  };
  function discountMatches(row, query) {
    if (query) {
      const hay = [row.storeName, row.productName, row.spec, row.skuId, row.discountLabel, row.status, row.brandName, row.city, row.category].join(' ').toLowerCase();
      if (!hay.includes(query.toLowerCase())) return false;
    }
    if ($('filterBrand').value && row.brandName !== $('filterBrand').value) return false;
    if ($('filterCity').value && row.city !== $('filterCity').value) return false;
    if ($('filterCategory').value && row.category !== $('filterCategory').value) return false;
    if ($('filterSpec').value && row.spec !== $('filterSpec').value) return false;
    return true;
  }
  function populateDiscountFilters() {
    if (!discountData) return;
    const rows = (discountData.byStore || []).flatMap(store => store.rows || []);
    const fill = (id, allLabel, values) => {
      const select = $(id);
      const current = select.value;
      const unique = [...new Set(values.filter(Boolean))].sort((a, b) => String(a).localeCompare(String(b), 'zh-CN'));
      select.innerHTML = `<option value="">${allLabel}</option>` + unique.map(value => `<option value="${escapeHtml(String(value))}">${escapeHtml(String(value))}</option>`).join('');
      if (unique.map(String).includes(current)) select.value = current;
    };
    fill('filterBrand', '全部品牌', rows.map(row => row.brandName));
    fill('filterCity', '全部城市', rows.map(row => row.city));
    fill('filterCategory', '全部类目', rows.map(row => row.category));
    fill('filterSpec', '全部规格', rows.map(row => row.spec));
  }
  function sortDiscountRows(rows) {
    const mode = $('discountSort').value;
    const list = [...rows];
    if (mode === 'bestPrice' || mode === 'priceAsc') return list.sort((a, b) => a.expectedPrice - b.expectedPrice || a.storeName.localeCompare(b.storeName, 'zh-CN'));
    if (mode === 'priceDesc') return list.sort((a, b) => b.expectedPrice - a.expectedPrice || a.storeName.localeCompare(b.storeName, 'zh-CN'));
    if (mode === 'store') return list.sort((a, b) => a.storeName.localeCompare(b.storeName, 'zh-CN') || a.productName.localeCompare(b.productName, 'zh-CN'));
    return list.sort((a, b) => a.storeName.localeCompare(b.storeName, 'zh-CN') || a.productName.localeCompare(b.productName, 'zh-CN'));
  }
  function renderDiscounts() {
    if (!discountData) return;
    const query = $('discountSearch').value.trim();
    const crossOnly = $('crossOnly').checked;
    let products = (discountData.products || []).map(product => ({ ...product, rows: product.rows.filter(row => discountMatches(row, query)) })).filter(product => product.rows.length);
    if (crossOnly) products = products.filter(product => new Set(product.rows.map(row => row.storeId)).size > 1);
    const crossNames = new Set(products.map(product => product.productName));
    let rows = (discountData.byStore || []).flatMap(store => store.rows || []).filter(row => discountMatches(row, query));
    if (crossOnly) rows = rows.filter(row => crossNames.has(row.productName));
    $('discountStats').innerHTML = [
      ['运行门店', discountData.runningCount + ' / ' + discountData.storeCount],
      ['折扣活动', rows.length],
      ['涉及商品', new Set(rows.map(row => row.productName)).size],
      ['跨店商品', products.filter(product => new Set(product.rows.map(row => row.storeId)).size > 1).length],
    ].map(([label, value]) => `<div class="stat"><b>${escapeHtml(String(value))}</b><span>${escapeHtml(label)}</span></div>`).join('');
    $('discountCount').textContent = `显示 ${rows.length} / ${discountData.rowCount} 条`;
    $('discountUpdated').textContent = discountData.fetchedAt ? '更新于 ' + new Date(discountData.fetchedAt).toLocaleTimeString('zh-CN') : '';
    $('discountCoverage').innerHTML = (discountData.byStore || []).map(store => {
      const cls = store.status === 'ok' ? 'ok' : store.status === 'stopped' ? '' : 'bad';
      const detail = store.status === 'ok' ? store.count + ' 条' : (store.error || store.status);
      return `<span class="pill ${cls}" title="${escapeHtml(detail)}">${escapeHtml(store.storeName)} · ${escapeHtml(detail)}</span>`;
    }).join('');
    if (!rows.length) {
      $('storeDiscountBody').innerHTML = `<tr><td colspan="12"><div class="empty-state"><strong>没有折扣数据</strong>${discountData.runningCount ? '当前筛选没有匹配结果，试着清空品牌/城市/类目筛选。' : '先启动门店，再刷新折扣数据。'}</div></td></tr>`;
      $('productDiscountBody').innerHTML = `<tr><td colspan="11"><div class="empty-state"><strong>没有跨店折扣</strong>${crossOnly ? '当前没有同时出现在两个及以上门店的商品。' : (discountData.runningCount ? '当前筛选没有匹配结果。' : '先启动门店，再刷新折扣数据。')}</div></td></tr>`;
      return;
    }
    const storeRows = sortDiscountRows(rows);
    $('storeDiscountBody').innerHTML = storeRows.map(row => `<tr>
      <td><span class="store-chip">${escapeHtml(row.storeName)}</span><div class="muted" style="font-size:11.5px">${escapeHtml(row.brandName || '')}${row.city ? ' · ' + escapeHtml(row.city) : ''}</div></td>
      <td class="product-name">${escapeHtml(row.productName)}<small>SKU ${escapeHtml(String(row.skuId))}${row.spec ? ' · ' + escapeHtml(row.spec) : ''}${row.category ? ' · ' + escapeHtml(row.category) : ''}</small></td>
      <td><span class="time-range">${escapeHtml(discountTime(row))}</span><div class="muted" style="font-size:11.5px">${escapeHtml(row.weeks || '')}${row.period ? ' · ' + escapeHtml(row.period) : ''}</div></td>
      <td><span class="discount-badge">${escapeHtml(row.discountLabel)}</span></td>
      ${discountOriginal(row)}${discountPrice(row)}
      <td>${discountChange(row)}${historyButton(row)}</td>
      <td>${discountStatus(row)}</td>${discountEffectCells(row)}
    </tr>`).join('');
    products.sort((a, b) => {
      const mode = $('discountSort').value;
      if (mode === 'bestPrice' || mode === 'priceAsc') return a.minExpectedPrice - b.minExpectedPrice || a.productName.localeCompare(b.productName, 'zh-CN');
      if (mode === 'priceDesc') return b.maxExpectedPrice - a.maxExpectedPrice || a.productName.localeCompare(b.productName, 'zh-CN');
      return b.storeCount - a.storeCount || a.productName.localeCompare(b.productName, 'zh-CN');
    });
    $('productDiscountBody').innerHTML = products.map(product => {
      const storeCount = new Set(product.rows.map(row => row.storeId)).size;
      const first = product.rows[0];
      const group = `<tr class="group-row"><td colspan="11"><strong>${escapeHtml(product.productName)}</strong><span class="muted">${storeCount} 个门店 · ${product.rows.length} 条折扣 · 最低 ¥${discountNumber(product.minExpectedPrice)} · 最高 ¥${discountNumber(product.maxExpectedPrice)} · 价差 ¥${discountNumber(product.priceSpread)}${product.discountConsistency ? '' : ' · 折扣不一致'}${product.priceChangeCount ? ' · ' + product.priceChangeCount + ' 条价格变动' : ''}</span>${first ? historyButton(first) : ''}</td></tr>`;
      const details = sortDiscountRows(product.rows).map(row => `<tr>
        <td><span class="store-chip">${escapeHtml(row.storeName)}</span><div class="muted" style="font-size:11.5px">${escapeHtml(row.brandName || '')}${row.city ? ' · ' + escapeHtml(row.city) : ''} · SKU ${escapeHtml(String(row.skuId))}</div></td>
        <td><span class="time-range">${escapeHtml(discountTime(row))}</span><div class="muted" style="font-size:11.5px">${escapeHtml(row.weeks || '')}${row.period ? ' · ' + escapeHtml(row.period) : ''}</div></td>
        <td><span class="discount-badge">${escapeHtml(row.discountLabel)}</span></td>
        ${discountOriginal(row)}${discountPrice(row)}
        <td>${discountChange(row)}</td>
        <td>${discountStatus(row)}</td>${discountEffectCells(row)}
      </tr>`).join('');
      return group + details;
    }).join('');
  }
  async function openDiscountHistory(storeId, skuId) {
    const body = $('historyBody');
    body.innerHTML = '<div class="empty-state">加载历史…</div>';
    $('historyDialog').showModal();
    try {
      const data = await api('/product/discounts/history?storeId=' + encodeURIComponent(storeId) + '&skuId=' + encodeURIComponent(skuId));
      const events = data.events || [];
      if (!events.length) { body.innerHTML = '<div class="empty-state"><strong>还没有历史快照</strong>刷新几次折扣数据后会出现价格变化。</div>'; return; }
      const prices = events.map(event => Number(event.expectedPrice) || 0);
      const min = Math.min(...prices); const max = Math.max(...prices);
      const width = 640; const height = 72; const pad = 8;
      const points = prices.map((price, index) => {
        const x = pad + (prices.length === 1 ? 0 : (index / (prices.length - 1)) * (width - pad * 2));
        const y = max === min ? height / 2 : height - pad - ((price - min) / (max - min)) * (height - pad * 2);
        return Math.round(x) + ',' + Math.round(y);
      }).join(' ');
      const chart = `<div class="history-chart" aria-label="价格趋势"><div class="muted" style="font-size:12px;margin-bottom:4px">预计到手价趋势 · 最低 ¥${discountNumber(min)} · 最高 ¥${discountNumber(max)}</div><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="价格从 ${discountNumber(prices[0])} 到 ${discountNumber(prices[prices.length - 1])}"><polyline points="${points}" fill="none" stroke="var(--accent)" stroke-width="2"/></svg></div>`;
      body.innerHTML = chart + `<table class="discount-table" style="min-width:520px"><thead><tr><th scope="col">时间</th><th scope="col" class="num">预计到手价</th><th scope="col">折扣</th><th scope="col">状态</th></tr></thead><tbody>${events.map(event => `<tr><td>${escapeHtml(new Date(event.at).toLocaleString('zh-CN'))}</td><td class="num">¥${discountNumber(event.expectedPrice)}</td><td>${escapeHtml(event.discountLabel || '')}</td><td>${escapeHtml(event.status || '')}</td></tr>`).join('')}</tbody></table>`;
    } catch (e) { body.innerHTML = `<div class="empty-state"><strong>读取失败</strong>${escapeHtml(e.message)}</div>`; }
  }
  $('historyClose').onclick = () => $('historyDialog').close();
  $('discountAggregate').addEventListener('click', event => {
    const button = event.target.closest('[data-history-store]');
    if (button) openDiscountHistory(button.dataset.historyStore, button.dataset.historySku);
  });
  function setDiscountMode(mode) {
    discountMode = mode;
    $('storeDiscountView').hidden = mode !== 'store';
    $('productDiscountView').hidden = mode !== 'product';
    $('discountByStore').setAttribute('aria-pressed', String(mode === 'store'));
    $('discountByProduct').setAttribute('aria-pressed', String(mode === 'product'));
  }
  async function loadDiscounts() {
    $('discountState').textContent = '正在读取各门店折扣…';
    $('refreshDiscounts').disabled = true;
    try {
      discountData = await api('/product/discounts');
      populateDiscountFilters();
      renderDiscounts();
      $('discountState').textContent = discountData.rowCount ? '' : (discountData.runningCount ? '当前没有进行中的折扣活动。' : '没有运行中的门店；启动门店后可读取折扣。');
    } catch (e) {
      $('discountState').textContent = '折扣读取失败：' + e.message;
      $('storeDiscountBody').innerHTML = `<tr><td colspan="12"><div class="empty-state"><strong>读取失败</strong>${escapeHtml(e.message)}</div></td></tr>`;
      $('productDiscountBody').innerHTML = `<tr><td colspan="11"><div class="empty-state"><strong>读取失败</strong>${escapeHtml(e.message)}</div></td></tr>`;
    } finally {
      $('refreshDiscounts').disabled = false;
    }
  }
  $('refreshDiscounts').onclick = loadDiscounts;
  $('discountSearch').oninput = renderDiscounts;
  ['filterBrand', 'filterCity', 'filterCategory', 'filterSpec', 'discountSort', 'crossOnly'].forEach(id => { $(id).onchange = renderDiscounts; });
  $('discountByStore').onclick = () => setDiscountMode('store');
  $('discountByProduct').onclick = () => setDiscountMode('product');

  async function loadPromotionAdjustments() {
    try {
      const data = await api('/promotion/adjustments?limit=20');
      const rows = data.adjustments || [];
      $('promotionAdjustmentState').textContent = rows.length ? '' : '还没有预算调整记录';
      $('promotionAdjustments').innerHTML = rows.map(item => `<div class="item"><strong>${escapeHtml(item.storeName || item.storeId)}</strong> · ${escapeHtml(item.mode === 'set' ? '设为' : '增加')} ${escapeHtml(String(item.amount))} 元<div class="muted">${new Date(item.at).toLocaleString('zh-CN')} · ${item.before} → ${item.target} 元 · ${item.verified ? '读回成功' : '读回异常'}</div></div>`).join('');
    } catch (e) { $('promotionAdjustmentState').textContent = e.message; }
  }
  $('loadPromotionAdjustments').onclick = loadPromotionAdjustments;

  async function loadPromotionJobs() {
    try {
      const data = await api('/promotion/budget/jobs?limit=20');
      const rows = data.jobs || [];
      $('promotionJobState').textContent = rows.length ? '' : '还没有预算任务';
      $('promotionJobs').innerHTML = rows.map(job => `<div class="item"><strong>${escapeHtml(job.storeName || job.storeId)}</strong> · ${escapeHtml(job.mode === 'set' ? '设为' : '增加')} ${escapeHtml(String(job.amount))} 元<div class="muted">${escapeHtml(job.status)} · ${new Date(job.createdAt).toLocaleString('zh-CN')}${job.error ? ' · ' + escapeHtml(job.error) : ''}</div>${job.evidence?.text ? `<details><summary>失败现场</summary><pre>${escapeHtml(job.evidence.text)}</pre></details>` : ''}${['failed','cancelled'].includes(job.status) ? `<button data-job-retry="${escapeHtml(job.id)}">重试</button>` : ''}</div>`).join('');
    } catch (e) { $('promotionJobState').textContent = e.message; }
  }
  async function waitPromotionJob(id) {
    for (let i = 0; i < 60; i += 1) {
      const data = await api('/promotion/budget/jobs/' + encodeURIComponent(id));
      const job = data.job;
      $('budgetAdjustMsg').textContent = '任务 ' + job.status + '…';
      if (['succeeded', 'failed', 'cancelled'].includes(job.status)) {
        $('budgetAdjustMsg').textContent = job.status === 'succeeded' ? '预算任务成功，已读回' : '预算任务失败：' + (job.error || job.status);
        await loadPromotionJobs();
        await loadPromotionAdjustments();
        await loadPromotionBudgets();
        return job;
      }
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
    $('budgetAdjustMsg').textContent = '任务仍在执行，稍后刷新任务列表';
    return null;
  }
  $('loadPromotionJobs').onclick = loadPromotionJobs;
  $('promotionJobs').addEventListener('click', async event => {
    const id = event.target.closest('[data-job-retry]')?.dataset.jobRetry;
    if (!id) return;
    try { const data = await api('/promotion/budget/jobs/' + encodeURIComponent(id) + '/retry', { method: 'POST', body: '{}' }); await waitPromotionJob(data.job.id); } catch (e) { $('budgetAdjustMsg').textContent = e.message; }
  });

  async function runBudgetAdjust(storeId, mode, amount) {
    $('budgetAdjustMsg').textContent = '正在读取当前预算…';
    const preview = await api('/promotion/budget/adjust', { method: 'POST', body: JSON.stringify({ storeId, mode, amount, confirm: false }) });
    if (!preview.requiresConfirmation) { $('budgetAdjustMsg').textContent = preview.message || '无需调整'; return; }
    const current = preview.current?.dailyBudget;
    const ok = window.confirm(`确认调整推广日预算？\n\n门店：${preview.storeName || storeId}\n当前：${current} 元\n调整后：${preview.target} 元\n变化：${preview.delta > 0 ? '+' : ''}${preview.delta} 元\n\n不会开启高峰日动态预算。`);
    if (!ok) { $('budgetAdjustMsg').textContent = '已取消'; return; }
    $('budgetAdjustMsg').textContent = '正在创建异步预算任务…';
    const operationId = storeId + '-' + mode + '-' + amount + '-' + Date.now();
    const created = await api('/promotion/budget/jobs', { method: 'POST', body: JSON.stringify({ storeId, mode, amount, confirm: true, operationId }) });
    const job = await waitPromotionJob(created.job.id);
    if (!job) return;
  }
  async function loadPromotionBudgets() {
    const stores = $('promotionStores').value.split(',').map(value => value.trim()).filter(Boolean);
    $('promotionState').textContent = '正在读取推广预算，需要依次打开 ' + stores.length + ' 个门店，约 20–40 秒…';
    $('refreshPromotion').disabled = true;
    try {
      const data = await api('/promotion/budgets?stores=' + encodeURIComponent(stores.join(',')));
      const rows = data.stores || [];
      $('promotionBody').innerHTML = rows.map(store => {
        if (store.error) return `<tr><td>${escapeHtml(store.storeName || store.storeId)}</td><td colspan="10"><span class="err">${escapeHtml(store.error)}</span></td></tr>`;
        const usage = Number(store.usedPercent) || 0;
        const fillClass = usage >= 100 ? 'bad' : usage >= 80 ? 'warn' : '';
        const statusClass = store.status === '预算耗尽' ? 'bad' : store.status === '进行中' ? 'ok' : 'warn';
        const riskClass = store.depletionRisk === 'high' ? 'price-up' : store.depletionRisk === 'medium' ? '' : 'muted';
        const prediction = store.predictedExhaustAt ? `<span class="${riskClass}">${escapeHtml(store.predictedExhaustLabel)}${store.willExhaustToday ? ' 今天' : ' 跨日'}</span><div class="muted" style="font-size:11.5px">${store.spendRatePerHour || 0} 元/时 · ${store.spendRateSource === 'snapshot-delta' ? '快照差' : '今日均值'}</div>` : '<span class="muted">数据不足</span>';
        const advice = (usage >= 80 || (store.remainingDaily !== null && Number(store.remainingDaily) < 20)) ? `<button data-advice-store="${escapeHtml(store.storeId)}" data-advice-mode="add" data-advice-amount="100">建议 +100</button>` : '<span class="muted">—</span>';
        return `<tr>
          <td><span class="store-chip">${escapeHtml(store.storeName)}</span><div class="muted" style="font-size:11.5px">${escapeHtml(store.account || '')}</div></td>
          <td class="num ${Number(store.availableBalance) < 100 ? 'budget-low' : ''}">¥${discountNumber(store.availableBalance)}</td>
          <td class="num">¥${discountNumber(store.dailyBudget)}</td>
          <td class="num">¥${discountNumber(store.todaySpend)}</td>
          <td><div class="usage-track"><div class="usage-fill ${fillClass}" style="width:${Math.max(0, Math.min(100, usage))}%"></div></div><span class="${usage >= 80 ? 'price-up' : ''}">${usage}%</span></td>
          <td class="num">${store.remainingDaily === null ? '—' : '¥' + discountNumber(store.remainingDaily)}</td>
          <td>${prediction}</td>
          <td><span class="state-badge ${statusClass}">${escapeHtml(store.status || '未知')}</span></td>
          <td>${escapeHtml(store.autoRecharge || '未知')}${store.autoRechargeRule ? `<div class="muted" style="font-size:11.5px">${escapeHtml(store.autoRechargeRule)}</div>` : ''}</td>
          <td class="muted">${store.readAt ? new Date(store.readAt).toLocaleTimeString('zh-CN') : ''}</td>
          <td>${advice}</td>
        </tr>`;
      }).join('') || '<tr><td colspan="11"><div class="empty-state">没有可读取的门店。</div></td></tr>';
      $('promotionState').textContent = '已读取 ' + rows.length + ' 个门店，历史快照 ' + (data.snapshots || 0) + ' 条。';
    } catch (e) {
      $('promotionState').textContent = '读取失败：' + e.message;
      $('promotionBody').innerHTML = `<tr><td colspan="11"><div class="empty-state"><strong>读取失败</strong>${escapeHtml(e.message)}</div></td></tr>`;
    } finally {
      $('refreshPromotion').disabled = false;
    }
  }
  $('refreshPromotion').onclick = loadPromotionBudgets;
  $('promotionBody').addEventListener('click', event => {
    const button = event.target.closest('[data-advice-store]');
    if (!button) return;
    runBudgetAdjust(button.dataset.adviceStore, button.dataset.adviceMode, Number(button.dataset.adviceAmount)).catch(error => { $('budgetAdjustMsg').textContent = error.message; });
  });
  $('adjustBudget').onclick = () => {
    runBudgetAdjust($('budgetStore').value.trim(), $('budgetMode').value, Number($('budgetAmount').value)).catch(error => { $('budgetAdjustMsg').textContent = error.message; });
  };

  async function loadCapabilityGate() {
    try {
      const data = await api('/capability/gate');
      $('gateState').textContent = data.checks?.length ? '最近 ' + data.checks.length + ' 次自检' : '还没有自检记录';
      $('gateChecks').innerHTML = (data.checks || []).slice(0, 8).map(check => `<div class="item"><strong>${escapeHtml(check.name)}</strong> · <span class="${check.verdict === 'pass' ? 'ok' : 'bad'}">${escapeHtml(check.verdict)}</span><div class="muted">${check.failed?.length ? '缺项：' + check.failed.map(escapeHtml).join(' / ') : '全部通过'}</div></div>`).join('') || '<div class="item muted">新增能力前先跑一次自检。</div>';
    } catch (e) { $('gateState').textContent = e.message; }
  }
  $('loadCapabilityGate').onclick = loadCapabilityGate;

  async function loadControls() {
    try {
      const data = await api('/capability/controls');
      $('controlStandards').innerHTML = `<div class="item"><strong>正控：必须有</strong><div class="muted">${(data.positive || []).map(item => escapeHtml(item.name)).join(' · ')}</div></div><div class="item"><strong>负控：绝不能发生</strong><div class="muted">${(data.negative || []).map(item => escapeHtml(item.name)).join(' · ')}</div></div>`;
    } catch (e) { $('controlStandards').textContent = e.message; }
  }
  $('loadControls').onclick = loadControls;

  async function loadModels() {
    try {
      const data = await api('/models');
      const models = data.models || [];
      const options = models.map(model => `<option value="${escapeHtml(model.id)}">${escapeHtml(model.name)} · v${escapeHtml(model.version || '-')}</option>`).join('');
      $('usageModel').innerHTML = options || '<option value="">先登记模型</option>';
      $('reportModel').innerHTML = '<option value="">全部模型</option>' + options;
      $('modelReportState').textContent = models.length ? '' : '还没有模型';
      if (!models.length) $('modelReportBody').innerHTML = '<tr><td colspan="11"><div class="empty-state">先登记模型并记录一条使用数据。</div></td></tr>';
    } catch (e) { $('modelMsg').textContent = e.message; }
  }
  async function recordUsage() {
    try {
      const modelId = $('usageModel').value;
      if (!modelId) throw new Error('先登记模型');
      const start = $('usageStart').value ? new Date($('usageStart').value).getTime() : Date.now() - 3600000;
      const end = $('usageEnd').value ? new Date($('usageEnd').value).getTime() : Date.now();
      await api('/models/' + encodeURIComponent(modelId) + '/usage', { method: 'POST', body: JSON.stringify({ storeId: $('usageStore').value.trim(), startAt: start, endAt: end, requests: Number($('usageRequests').value), traffic: Number($('usageTraffic').value), adSpend: Number($('usageAdSpend').value), cost: Number($('usageCost').value), revenue: Number($('usageRevenue').value) }) });
      $('modelMsg').textContent = '已记录使用数据';
      await refreshModelReport();
    } catch (e) { $('modelMsg').textContent = e.message; }
  }
  async function refreshModelReport() {
    try {
      const modelId = $('reportModel').value;
      if (!modelId) { $('modelReportState').textContent = '请选择一个模型'; return; }
      const storeId = $('reportStore').value.trim();
      const data = await api('/models/' + encodeURIComponent(modelId) + '/roi/context?bucket=' + encodeURIComponent($('reportBucket').value) + '&storeId=' + encodeURIComponent(storeId));
      const series = data.series || [];
      const totals = data.totals || {};
      $('modelReportState').textContent = '目标 ROI ' + (data.targetRoi || 1.5);
      $('modelSummary').innerHTML = [
        ['使用时长', (totals.durationHours || 0) + ' 小时'],
        ['流量', totals.traffic || 0],
        ['投流 + 成本', '¥' + discountNumber((totals.adSpend || 0) + (totals.cost || 0))],
        ['收入', '¥' + discountNumber(totals.revenue || 0)],
        ['ROI', totals.roi === null || totals.roi === undefined ? '—' : String(totals.roi)],
        ['关联推广花费', data.alignment?.available ? '¥' + discountNumber(data.alignment.promotionSpend) : '—'],
        ['关联折扣', data.alignment?.available ? data.alignment.discountRows : '—'],
        ['对齐总投入', data.alignment?.available ? '¥' + discountNumber(data.alignment.totalSpend) : '—'],
      ].map(([label, value]) => `<div class="stat"><b>${escapeHtml(String(value))}</b><span>${escapeHtml(label)}</span></div>`).join('');
      $('modelReportBody').innerHTML = series.length ? series.map(item => `<tr>
        <td>${escapeHtml(item.bucket)}</td>
        <td>${(item.modelIds || []).map(id => `<span class="store-chip">${escapeHtml(id)}</span>`).join(' ')}</td>
        <td class="num">${item.durationHours} 小时</td>
        <td class="num">${item.requests}</td>
        <td class="num">${item.traffic}</td>
        <td class="num">¥${discountNumber(item.adSpend)}</td>
        <td class="num">¥${discountNumber(item.cost)}</td>
        <td class="num">¥${discountNumber(item.revenue)}</td>
        <td class="num ${item.contribution >= 0 ? 'price-down' : 'price-up'}">¥${discountNumber(item.contribution)}</td>
        <td class="num">${item.roi === null ? '—' : item.roi}</td>
        <td><span class="state-badge ${item.profitable ? 'ok' : 'bad'}">${item.profitable ? '划算' : '不划算'}</span></td>
      </tr>`).join('') : '<tr><td colspan="11"><div class="empty-state">还没有使用记录。</div></td></tr>';
    } catch (e) { $('modelReportState').textContent = e.message; }
  }
  $('registerModel').onclick = async () => {
    try {
      const model = await api('/models', { method: 'POST', body: JSON.stringify({ id: $('modelIdInput').value.trim(), name: $('modelNameInput').value.trim(), targetRoi: Number($('modelTargetRoi').value), hourlyCost: Number($('modelHourlyCost').value) }) });
      $('modelMsg').textContent = '已登记：' + model.model.id;
      await loadModels();
    } catch (e) { $('modelMsg').textContent = e.message; }
  };
  $('importModelUsage').onclick = async () => {
    try {
      const result = await api('/models/import', { method: 'POST', body: JSON.stringify({ dir: $('modelImportDir').value.trim() || undefined, storeId: $('modelImportStore').value.trim() || undefined }) });
      $('modelMsg').textContent = `已导入 ${result.imported} 条，重复 ${result.duplicates} 条，文件 ${result.files} 个`;
      await loadModels();
      await refreshModelReport();
    } catch (e) { $('modelMsg').textContent = e.message; }
  };
  $('recordUsage').onclick = recordUsage;
  $('refreshModelReport').onclick = refreshModelReport;
  $('reportBucket').onchange = refreshModelReport;

  loadConfig(); loadCapability(); loadTestPolicy(); loadPassport(); loadCapabilityGate(); loadControls(); loadSchedule(); loadTenants(); loadJobs(); loadMapping(); loadProductDb(); loadTemplates(); loadPlans(); loadProductAudit(); loadDrafts(); loadRecycle(); loadActivityPlans(); loadDiscounts(); loadPromotionAdjustments(); loadPromotionJobs(); loadModels();
})();
  (() => {
  const $ = id => document.getElementById(id);
  const api = async (path, options = {}) => {
    const res = await fetch('/merchant-wall/api' + path, { headers: { 'content-type': 'application/json', ...(options.headers || {}) }, ...options });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch {}
    if (!res.ok) throw new Error((json && (json.error || json.message)) || text.slice(0, 300));
    return json;
  };
  const escapeHtml = value => String(value == null ? '' : value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  let dataSummary = null;
  let dataFields = [];
  let dataEntities = [];
  let dataLinks = [];

  function dataValue(value) {
    if (value === null || value === undefined) return '—';
    if (typeof value === 'object') return JSON.stringify(value).slice(0, 180);
    return String(value).slice(0, 180);
  }

  async function loadDataView() {
    const type = $('dataEntityType') ? $('dataEntityType').value : '';
    if ($('dataState')) $('dataState').textContent = '加载中…';
    const [summary, dictionary, entityList, links] = await Promise.all([
      api('/platform/summary'),
      api('/platform/dictionary' + (type ? '?entityType=' + encodeURIComponent(type) : '')),
      api('/platform/entities?limit=40' + (type ? '&entityType=' + encodeURIComponent(type) : '')),
      api('/discount/links?limit=200'),
    ]);
    dataSummary = summary;
    dataFields = dictionary.fields || [];
    dataEntities = entityList.entities || [];
    dataLinks = links.links || [];
    renderDataView();
    if ($('dataState')) $('dataState').textContent = '数据于 ' + new Date().toLocaleTimeString() + ' 刷新';
  }

  function renderDataView() {
    if (!dataSummary) return;
    const types = dataSummary.entityTypes || [];
    const select = $('dataEntityType');
    if (select) {
      const current = select.value;
      select.innerHTML = '<option value="">全部实体类型</option>' + types.map(t => `<option value="${escapeHtml(t.entityType)}">${escapeHtml(t.entityType)}（${Number(t.n)}）</option>`).join('');
      select.value = current;
    }
    const cards = [
      ['原始实体', dataSummary.entities],
      ['字段路径', dataSummary.fields],
      ['字段值', dataSummary.values],
      ['捕获批次', dataSummary.runs],
    ];
    if ($('dataSummary')) $('dataSummary').innerHTML = cards.map(([label, value]) => `<div class="stat"><span class="muted">${escapeHtml(label)}</span><b>${Number(value || 0)}</b></div>`).join('');
    if ($('dataFieldBody')) $('dataFieldBody').innerHTML = dataFields.map(field => `<tr><td>${escapeHtml(field.entityType)}</td><td><code>${escapeHtml(field.path)}</code></td><td>${escapeHtml(field.valueType)}</td><td>${field.mapped ? '<span class="pill ok">' + escapeHtml(field.target) + '</span>' : '<span class="pill warn">未映射</span>'}</td><td class="muted">${escapeHtml(dataValue(field.sample))}</td><td class="num">${Number(field.occurrences || 0)}</td></tr>`).join('') || '<tr><td colspan="6"><div class="empty-state">没有字段</div></td></tr>';
    if ($('dataEntityList')) $('dataEntityList').innerHTML = dataEntities.map(entity => `<button type="button" class="item" data-entity-id="${escapeHtml(entity.id)}" style="text-align:left"><strong>${escapeHtml(entity.entityType)}</strong><div class="muted"><code>${escapeHtml(entity.platformId)}</code></div></button>`).join('') || '<div class="empty-state">没有实体</div>';
    if ($('dataDiscountBody')) $('dataDiscountBody').innerHTML = dataLinks.map(link => `<tr><td>${escapeHtml(link.storeId)}</td><td>${escapeHtml(link.skuId)}</td><td>${escapeHtml(link.activityName || link.activityId)}</td><td class="num">¥${Number(link.expectedPrice || 0).toFixed(2)}</td><td>${escapeHtml(link.desiredState)}</td><td>${escapeHtml(link.observedState)}</td><td>${escapeHtml(link.lifecycleState)}</td></tr>`).join('') || '<tr><td colspan="7"><div class="empty-state">没有折扣关系</div></td></tr>';
  }

  async function openDataEntity(id) {
    if (!id) return;
    if ($('dataState')) $('dataState').textContent = '读取实体…';
    const [detail, values] = await Promise.all([
      api('/platform/entities/' + encodeURIComponent(id)),
      api('/platform/values/' + encodeURIComponent(id)),
    ]);
    const entity = detail.entity || {};
    const rows = (values.values || []).map(item => `<tr><td><code>${escapeHtml(item.path)}</code></td><td class="muted">${escapeHtml(dataValue(item.value))}</td></tr>`).join('');
    if ($('dataEntityDetail')) $('dataEntityDetail').innerHTML = '<div class="muted">' + escapeHtml(entity.entityType) + ' · ' + escapeHtml(entity.source) + '</div><pre style="max-height:240px;overflow:auto;white-space:pre-wrap;word-break:break-all;font-size:12px;background:var(--surface-2);padding:10px;border-radius:8px">' + escapeHtml(JSON.stringify(entity.raw || {}, null, 2)) + '</pre><h3 style="font-size:13px;margin:10px 0 4px">字段值 ' + (values.values || []).length + '</h3><div class="table-wrap"><table class="discount-table"><thead><tr><th>路径</th><th>值</th></tr></thead><tbody>' + (rows || '<tr><td colspan="2"><div class="empty-state">没有字段值</div></td></tr>') + '</tbody></table></div>';
    if ($('dataState')) $('dataState').textContent = '实体已读取';
  }

  async function applyDataProjection() {
    const type = $('dataEntityType') ? $('dataEntityType').value : '';
    if (!type) { if ($('dataState')) $('dataState').textContent = '先选择实体类型'; return; }
    if ($('dataState')) $('dataState').textContent = '执行投影…';
    try {
      const result = await api('/platform/projections/apply', { method: 'POST', body: JSON.stringify({ entityType: type, confirm: true }) });
      if ($('dataState')) $('dataState').textContent = '投影完成：' + result.table + '，' + result.rows + ' 行，' + result.columns.length + ' 列';
      await loadDataView();
    } catch (error) {
      if ($('dataState')) $('dataState').textContent = '投影失败：' + error.message;
    }
  }

  if ($('refreshDataView')) $('refreshDataView').addEventListener('click', () => loadDataView().catch(error => { if ($('dataState')) $('dataState').textContent = error.message; }));
  if ($('dataEntityType')) $('dataEntityType').addEventListener('change', () => loadDataView().catch(error => { if ($('dataState')) $('dataState').textContent = error.message; }));
  if ($('dataApplyProjection')) $('dataApplyProjection').addEventListener('click', applyDataProjection);
  if ($('dataEntityList')) $('dataEntityList').addEventListener('click', event => { const button = event.target.closest('[data-entity-id]'); if (button) openDataEntity(button.dataset.entityId).catch(error => { if ($('dataState')) $('dataState').textContent = error.message; }); });
  loadDataView().catch(error => { if ($('dataState')) $('dataState').textContent = '加载失败：' + error.message; });
  })();
