/*!
 * B站手柄助手 · 设置页
 *
 * 功能：基本设置 / 实时手柄监视 / 按键映射 / 键位录制 / 虚拟手柄测试 / 配置导入导出
 */
(function () {
  'use strict';

  var D = window.BiliGamepadDefaults;
  var M = window.BiliGamepadMapping;
  var K = window.BiliGamepadKeys;

  function $(id) { return document.getElementById(id); }

  var config = M.normalizeConfig(null);
  var lastSavedJson = '';
  var saveTimer = 0;
  var saveStateTimer = 0;
  var recording = null;
  var monitorRaf = 0;
  var lastActiveSignature = '';
  var gamepadSignature = null;
  var axesRows = [];
  var monitorPadKeys = {};
  var virtualPadKeys = {};
  var mapRowEls = {};
  var virtualPressed = new Set();
  var virtualPointerSource = null;
  var virtualTab = null;
  var virtualKeepAlive = 0;

  var MAPPING_GROUPS = [
    { title: 'ABXY', sources: ['button:0', 'button:1', 'button:2', 'button:3'] },
    { title: '肩键 / 扳机', sources: ['button:4', 'button:5', 'button:6', 'button:7'] },
    { title: '功能键', sources: ['button:8', 'button:9', 'button:10', 'button:11', 'button:16'] },
    { title: '十字键', sources: ['button:12', 'button:13', 'button:14', 'button:15'] },
    { title: '左摇杆', sources: ['axis:0-', 'axis:0+', 'axis:1-', 'axis:1+'] },
    { title: '右摇杆', sources: ['axis:2-', 'axis:2+', 'axis:3-', 'axis:3+'] }
  ];

  /* 设置页自身的界面偏好（存在扩展页 localStorage，不影响扩展运行配置） */
  var UI_PREFS_KEY = 'bgp.ui.prefs';
  var uiPrefs = { autoScrollMapping: false };

  function loadUiPrefs() {
    try {
      var raw = localStorage.getItem(UI_PREFS_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') uiPrefs.autoScrollMapping = parsed.autoScrollMapping === true;
      }
    } catch (e) { /* ignore */ }
  }

  function saveUiPrefs() {
    try { localStorage.setItem(UI_PREFS_KEY, JSON.stringify(uiPrefs)); } catch (e) { /* ignore */ }
  }

  /* ================================================================== *
   * 工具
   * ================================================================== */
  function manifestVersion() {
    try { return chrome.runtime.getManifest().version; } catch (e) { return '1.0.0'; }
  }

  function shortPadName(id) {
    if (!id) return '游戏手柄';
    return String(id).split('(')[0].trim() || '游戏手柄';
  }

  function storageGet(keys) {
    return new Promise(function (resolve) {
      try {
        var ret = chrome.storage.local.get(keys, function (items) { resolve(items || {}); });
        if (ret && typeof ret.then === 'function') {
          ret.then(function (items) { resolve(items || {}); }, function () { resolve({}); });
        }
      } catch (e) { resolve({}); }
    });
  }

  function flashSaved() {
    var el = $('saveState');
    el.textContent = '已保存';
    el.classList.remove('error');
    el.classList.add('show');
    clearTimeout(saveStateTimer);
    saveStateTimer = setTimeout(function () { el.classList.remove('show'); }, 1100);
  }

  function flashError() {
    var el = $('saveState');
    el.textContent = '保存失败';
    el.classList.add('show', 'error');
    clearTimeout(saveStateTimer);
    saveStateTimer = setTimeout(function () { el.classList.remove('show', 'error'); }, 2400);
  }

  function persist() {
    config = M.normalizeConfig(config);
    var json = JSON.stringify(config);
    var changed = json !== lastSavedJson;
    lastSavedJson = json;
    var payload = {};
    payload[D.STORAGE_KEY] = config;

    try {
      var ret = chrome.storage.local.set(payload, function () {
        if (chrome.runtime.lastError) { flashError(); return; }
        if (changed) flashSaved();
      });
      if (ret && typeof ret.then === 'function') {
        ret.then(function () { if (changed) flashSaved(); }, function () { flashError(); });
      }
    } catch (e) {
      flashError();
    }
  }

  function save(immediate) {
    clearTimeout(saveTimer);
    if (immediate) persist();
    else saveTimer = setTimeout(persist, 200);
  }

  /* ================================================================== *
   * 手柄图形
   * ================================================================== */
  function keyTile(source) {
    return '<span class="pad-key" data-source="' + source + '">' + D.sourceLabel(source) + '</span>';
  }

  function buildPadGraphic(container, interactive) {
    if (!container) return {};
    var cell = '<span class="pad-cell"></span>';
    container.innerHTML =
      '<div class="pad-row">' +
        keyTile('button:4') + keyTile('button:6') +
        '<span class="pad-spacer"></span>' +
        keyTile('button:5') + keyTile('button:7') +
      '</div>' +
      '<div class="pad-row middle">' +
        '<div class="cluster">' +
          cell + keyTile('button:12') + cell +
          keyTile('button:14') + keyTile('button:13') + keyTile('button:15') +
        '</div>' +
        '<div class="cluster">' +
          cell + keyTile('button:3') + cell +
          keyTile('button:2') + cell + keyTile('button:1') +
          cell + keyTile('button:0') + cell +
        '</div>' +
      '</div>' +
      '<div class="pad-row">' +
        keyTile('button:8') + keyTile('button:9') +
        '<span class="pad-spacer"></span>' +
        keyTile('button:10') + keyTile('button:11') +
      '</div>' +
      '<div class="pad-row guide">' + keyTile('button:16') + '</div>';

    var map = {};
    Array.prototype.forEach.call(container.querySelectorAll('.pad-key'), function (el) {
      var source = el.getAttribute('data-source');
      if (!map[source]) map[source] = [];
      map[source].push(el);
    });
    if (interactive) container.classList.add('virtual');
    return map;
  }

  function buildAxes() {
    var box = $('axesGraphic');
    box.textContent = '';
    axesRows = [];

    D.AXIS_DEFS.forEach(function (def) {
      var row = document.createElement('div');
      row.className = 'axis-row';

      var label = document.createElement('span');
      label.className = 'axis-label';
      label.textContent = def.label;

      var track = document.createElement('div');
      track.className = 'axis-track';
      var thumb = document.createElement('i');
      thumb.className = 'axis-thumb';
      thumb.style.left = '50%';
      thumb.style.width = '0%';
      track.appendChild(thumb);

      var val = document.createElement('span');
      val.className = 'axis-val';
      val.textContent = '0.00';

      row.appendChild(label);
      row.appendChild(track);
      row.appendChild(val);
      box.appendChild(row);
      axesRows.push({ index: def.index, thumb: thumb, val: val });
    });
  }

  function setPadKeysActive(map, sources) {
    Object.keys(map).forEach(function (source) {
      var on = sources && sources.has(source);
      map[source].forEach(function (el) { el.classList.toggle('on', !!on); });
    });
  }

  /* ================================================================== *
   * 基本设置
   * ================================================================== */
  function renderBasic() {
    $('enabled').checked = config.enabled;
    $('hudEnabled').checked = config.hud.enabled;
    $('hudStatus').checked = config.hud.showStatus;
    $('hudPosition').value = config.hud.position;
    $('repeatEnabled').checked = config.holdRepeat.enabled;
    $('repeatDelay').value = config.holdRepeat.delay;
    $('repeatInterval').value = config.holdRepeat.interval;
    $('turboSpeed').value = config.turbo.speed;
    $('autoFallback').checked = config.turbo.autoFallback;
    $('dispatchTarget').value = config.dispatchTarget;
    $('deadzone').value = config.deadzone;
    $('deadzoneVal').textContent = Number(config.deadzone).toFixed(2);
    $('autoScrollMapping').checked = uiPrefs.autoScrollMapping;
    if (config.keyToggle && config.keyToggle.def) {
      $('pageShortcut').textContent = config.keyToggle.def.label || 'Alt+Shift+B';
    }
    $('keyToggleEnabled').checked = !!(config.keyToggle && config.keyToggle.enabled);
  }

  /* ================================================================== *
   * 按键映射
   * ================================================================== */
  function actionSelectOptions() {
    var groups = {};
    D.ACTION_GROUPS.forEach(function (name) { groups[name] = []; });
    D.ACTIONS.forEach(function (action) {
      var group = groups[action.group] || (groups[action.group] = []);
      group.push(action);
    });

    var fragment = document.createDocumentFragment();
    D.ACTION_GROUPS.forEach(function (groupName) {
      var actions = groups[groupName];
      if (!actions || !actions.length) return;
      var optgroup = document.createElement('optgroup');
      optgroup.label = groupName;
      actions.forEach(function (action) {
        var option = document.createElement('option');
        option.value = action.id;
        option.textContent = action.label;
        if (action.hint) option.title = action.hint;
        optgroup.appendChild(option);
      });
      fragment.appendChild(optgroup);
    });
    return fragment;
  }

  function renderMapping() {
    var box = $('mappingList');
    box.textContent = '';
    mapRowEls = {};

    MAPPING_GROUPS.forEach(function (group) {
      var groupEl = document.createElement('div');
      groupEl.className = 'map-group';

      var title = document.createElement('div');
      title.className = 'map-group-title';
      title.textContent = group.title;
      groupEl.appendChild(title);

      group.sources.forEach(function (source) {
        var row = document.createElement('div');
        row.className = 'map-row';
        row.setAttribute('data-source', source);

        var keyEl = document.createElement('span');
        keyEl.className = 'map-key';
        keyEl.textContent = D.sourceLabel(source);

        var arrow = document.createElement('span');
        arrow.className = 'map-arrow';
        arrow.textContent = '→';

        var select = document.createElement('select');
        select.className = 'map-select';
        select.setAttribute('data-source', source);
        select.appendChild(actionSelectOptions());

        var current = config.mapping[source] || 'none';
        select.value = current;
        var currentAction = D.ACTION_MAP[current];
        if (currentAction && currentAction.hint) select.title = currentAction.hint;

        select.addEventListener('change', function () {
          config.mapping[source] = select.value;
          var action = D.ACTION_MAP[select.value];
          select.title = action && action.hint ? action.hint : '';
          save();
        });

        row.appendChild(keyEl);
        row.appendChild(arrow);
        row.appendChild(select);
        groupEl.appendChild(row);
        mapRowEls[source] = row;
      });

      box.appendChild(groupEl);
    });

    lastActiveSignature = '';
  }

  function highlightSources(sources) {
    var list = Array.from(sources).sort();
    var signature = list.join(',');
    if (signature === lastActiveSignature) return;

    var previous = lastActiveSignature ? lastActiveSignature.split(',') : [];
    lastActiveSignature = signature;

    Object.keys(mapRowEls).forEach(function (source) {
      mapRowEls[source].classList.toggle('active', sources.has(source));
    });

    // 默认不滚动：正在盯着「实时手柄监视」时，页面自己滚走会很难受。
    // 只有用户主动开启「按键时自动滚动到映射行」才跟随定位。
    if (!uiPrefs.autoScrollMapping) return;

    for (var i = 0; i < list.length; i++) {
      if (previous.indexOf(list[i]) < 0 && mapRowEls[list[i]]) {
        locateRow(list[i]);
        break;
      }
    }
  }

  /** 把某个输入源的映射行滚动到视野中央并闪一下，用于「点击手柄图形定位」 */
  function locateRow(source) {
    var row = mapRowEls[source];
    if (!row) return;

    try {
      row.scrollIntoView({ block: 'center', behavior: 'smooth' });
    } catch (e) { /* ignore */ }

    row.classList.remove('located');
    // 触发一次重排，保证动画可以重新播放
    void row.offsetWidth;
    row.classList.add('located');
    clearTimeout(row.__locateTimer);
    row.__locateTimer = setTimeout(function () {
      row.classList.remove('located');
    }, 1600);
  }

  function bindMonitorPadClicks() {
    var pad = $('padGraphic');
    if (!pad) return;
    pad.addEventListener('click', function (event) {
      var tile = event.target.closest ? event.target.closest('.pad-key') : null;
      if (!tile) return;
      var source = tile.getAttribute('data-source');
      if (source) locateRow(source);
    });
  }

  /* ================================================================== *
   * 键位录制
   * ================================================================== */
  function renderKeyBindings() {
    var box = $('keyBindings');
    box.textContent = '';

    D.ACTIONS.forEach(function (action) {
      if (action.kind !== 'key') return;

      var row = document.createElement('div');
      row.className = 'keybind-row';
      row.setAttribute('data-action', action.id);

      var name = document.createElement('span');
      name.className = 'keybind-name';
      name.textContent = action.label;

      var def = D.resolveKey(action, config);
      var kbd = document.createElement('span');
      kbd.className = 'kbd';
      kbd.textContent = D.keyLabel(def);

      var recordBtn = document.createElement('button');
      recordBtn.className = 'btn mini';
      recordBtn.textContent = '录制';
      recordBtn.setAttribute('data-record', action.id);
      recordBtn.addEventListener('click', function () { startRecording(action.id); });

      row.appendChild(name);
      row.appendChild(kbd);
      row.appendChild(recordBtn);

      if (config.keys[action.id]) {
        var resetBtn = document.createElement('button');
        resetBtn.className = 'btn mini ghost';
        resetBtn.textContent = '默认';
        resetBtn.addEventListener('click', function () {
          delete config.keys[action.id];
          save(true);
          renderKeyBindings();
        });
        row.appendChild(resetBtn);
      }

      box.appendChild(row);
    });
  }

  function stopRecording() {
    if (recording) {
      recording.cleanup();
      recording = null;
      renderKeyBindings();
    }
  }

  function startRecording(actionId) {
    stopRecording();

    var btn = document.querySelector('[data-record="' + actionId + '"]');
    if (btn) {
      btn.textContent = '按下按键…';
      btn.classList.add('recording');
    }

    function onKey(event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        stopRecording();
        return;
      }
      if (['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock'].indexOf(event.key) >= 0) return;

      var def = K.keyDefFromEvent(event);
      if (!def) return;

      event.preventDefault();
      event.stopPropagation();
      config.keys[actionId] = def;
      save(true);

      if (recording) {
        recording.cleanup();
        recording = null;
      }
      renderKeyBindings();
    }

    document.addEventListener('keydown', onKey, true);
    recording = {
      cleanup: function () { document.removeEventListener('keydown', onKey, true); }
    };
  }

  /* ================================================================== *
   * 实时手柄监视
   * ================================================================== */
  function refreshGamepadOptions(pads) {
    var select = $('gamepadIndex');
    if (document.activeElement === select) return;

    var entries = [];
    var i;
    for (i = 0; i < (pads ? pads.length : 0); i++) {
      var pad = pads[i];
      if (!pad || pad.connected === false) continue;
      entries.push({ index: i, label: '#' + i + ' · ' + shortPadName(pad.id) });
    }

    var signature = entries.map(function (entry) { return entry.index + ':' + entry.label; }).join('|');
    if (signature === gamepadSignature) return;
    gamepadSignature = signature;

    var current = config.gamepadIndex;
    var currentValue = current === 'any' ? 'any' : String(current);

    select.textContent = '';
    var any = document.createElement('option');
    any.value = 'any';
    any.textContent = '任意手柄（推荐）';
    select.appendChild(any);

    entries.forEach(function (entry) {
      var option = document.createElement('option');
      option.value = String(entry.index);
      option.textContent = entry.label;
      select.appendChild(option);
    });

    var exists = current === 'any' || entries.some(function (e) { return String(e.index) === currentValue; });
    if (!exists) {
      var ghost = document.createElement('option');
      ghost.value = currentValue;
      ghost.textContent = '#' + currentValue + '（未连接）';
      select.appendChild(ghost);
    }
    select.value = currentValue;
  }

  function renderMonitor(pad) {
    var sources = pad ? M.collectSources(pad, config.deadzone) : new Set();

    setPadKeysActive(monitorPadKeys, sources);
    highlightSources(sources);

    var nameEl = $('monitorName');
    if (pad) {
      nameEl.textContent = shortPadName(pad.id) + ' 已连接';
      nameEl.className = 'monitor-name on';
    } else {
      nameEl.textContent = '未检测到手柄';
      nameEl.className = 'monitor-name off';
    }

    var axes = (pad && pad.axes) || [];
    axesRows.forEach(function (row) {
      var value = Number(axes[row.index]) || 0;
      value = Math.max(-1, Math.min(1, value));
      var center = 50;
      var width = Math.abs(value) * 50;
      var left = value >= 0 ? center : center - width;
      row.thumb.style.left = left + '%';
      row.thumb.style.width = width + '%';
      row.val.textContent = value.toFixed(2);
    });
  }

  function monitorLoop() {
    monitorRaf = requestAnimationFrame(monitorLoop);
    var pads = null;
    try { pads = navigator.getGamepads ? navigator.getGamepads() : null; } catch (e) { pads = null; }

    refreshGamepadOptions(pads);

    var pad = M.pickPad(pads, config.gamepadIndex);
    renderMonitor(pad);
  }

  /* ================================================================== *
   * 虚拟手柄（调试 / 无手柄时验证映射）
   * ================================================================== */
  function buildVirtualPad() {
    virtualPadKeys = buildPadGraphic($('virtualPad'), true);
    var pad = $('virtualPad');

    pad.addEventListener('pointerdown', function (event) {
      var tile = event.target.closest ? event.target.closest('.pad-key') : null;
      if (!tile) return;
      event.preventDefault();

      var source = tile.getAttribute('data-source');
      virtualPointerSource = source;
      virtualPressed.add(source);
      tile.classList.add('on');

      findVirtualTarget();
      pushVirtualState();
      startVirtualKeepAlive();
    });

    window.addEventListener('pointerup', function () {
      if (!virtualPointerSource) return;
      virtualPressed.delete(virtualPointerSource);
      virtualPointerSource = null;
      syncVirtualTiles();
      pushVirtualState();
      stopVirtualKeepAliveIfIdle();
    });

    window.addEventListener('blur', function () {
      if (!virtualPressed.size) return;
      virtualPressed.clear();
      virtualPointerSource = null;
      syncVirtualTiles();
      pushVirtualState();
      stopVirtualKeepAliveIfIdle();
    });
  }

  function syncVirtualTiles() {
    setPadKeysActive(virtualPadKeys, virtualPressed);
  }

  function startVirtualKeepAlive() {
    if (virtualKeepAlive) return;
    virtualKeepAlive = setInterval(function () {
      if (!virtualPressed.size) { stopVirtualKeepAliveIfIdle(); return; }
      pushVirtualState();
    }, 400);
  }

  function stopVirtualKeepAliveIfIdle() {
    if (virtualPressed.size) return;
    if (virtualKeepAlive) {
      clearInterval(virtualKeepAlive);
      virtualKeepAlive = 0;
    }
  }

  function buildVirtualPadState() {
    var buttons = [];
    var i;
    for (i = 0; i < 17; i++) {
      var pressed = virtualPressed.has('button:' + i);
      buttons.push({ pressed: pressed, value: pressed ? 1 : 0 });
    }
    var axes = [0, 0, 0, 0];
    for (i = 0; i < 4; i++) {
      var v = 0;
      if (virtualPressed.has('axis:' + i + '+')) v += 1;
      if (virtualPressed.has('axis:' + i + '-')) v -= 1;
      axes[i] = v;
    }
    return {
      index: 0,
      id: '虚拟手柄（设置页测试）',
      mapping: 'standard',
      connected: true,
      buttons: buttons,
      axes: axes
    };
  }

  function pushVirtualState() {
    if (!virtualTab || virtualTab.id === undefined) return;
    try {
      chrome.tabs.sendMessage(virtualTab.id, { type: 'BGP_FAKE_STATE', pad: buildVirtualPadState() }, { frameId: 0 }, function () {
        if (chrome.runtime.lastError) return;
      });
    } catch (e) { /* ignore */ }
  }

  function findVirtualTarget() {
    try {
      chrome.tabs.query({ url: ['*://*.bilibili.com/*', '*://bilibili.com/*'] }, function (tabs) {
        var list = (tabs || []).filter(function (tab) { return tab.id !== undefined; });
        virtualTab = list.length ? list[0] : null;
        var el = $('virtualTarget');
        if (virtualTab) {
          el.textContent = '发送到：' + (virtualTab.title || virtualTab.url || ('标签页 #' + virtualTab.id));
        } else {
          el.textContent = '未找到 B 站标签页，请先打开一个 B 站页面并刷新';
        }
      });
    } catch (e) { /* ignore */ }
  }

  /* ================================================================== *
   * 配置导入导出
   * ================================================================== */
  function exportConfig() {
    var blob = new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = 'bili-gamepad-config.json';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
  }

  function importConfig(file) {
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var parsed = JSON.parse(String(reader.result || '{}'));
        config = M.normalizeConfig(parsed);
        lastSavedJson = '';
        persist();
        renderAll();
      } catch (e) {
        alert('导入失败：文件不是有效的 JSON 配置');
      }
    };
    reader.readAsText(file);
  }

  function resetAll() {
    if (!confirm('确定恢复全部默认设置吗？当前自定义映射与键位会被清除。')) return;
    config = M.normalizeConfig(null);
    lastSavedJson = '';
    persist();
    renderAll();
  }

  function resetMapping() {
    if (!confirm('确定把按键映射恢复为默认值吗？')) return;
    config.mapping = D.clone(D.DEFAULT_MAPPING);
    config.keys = {};
    save(true);
    renderAll();
  }

  /* ================================================================== *
   * 快捷开关（键盘快捷键 + 手柄开关键）
   * ================================================================== */
  function loadToggleShortcut() {
    var el = $('toggleShortcut');
    if (!el) return;
    try {
      chrome.runtime.sendMessage({ type: 'BGP_GET_COMMANDS' }, function (response) {
        if (chrome.runtime.lastError) {
          el.textContent = 'Alt+Shift+B';
          return;
        }
        var list = (response && response.commands) || [];
        var target = null;
        for (var i = 0; i < list.length; i++) {
          if (list[i].name === 'toggle-bili-gamepad') { target = list[i]; break; }
        }
        el.textContent = (target && target.shortcut) ? target.shortcut : '未设置';
      });
    } catch (e) {
      el.textContent = 'Alt+Shift+B';
    }
  }

  function openShortcutSettings() {
    var isEdge = /Edg(e)?\//.test(navigator.userAgent);
    var url = isEdge ? 'edge://extensions/shortcuts' : 'chrome://extensions/shortcuts';
    var fallback = function () {
      var hint = $('toggleHint');
      if (hint) hint.textContent = '请手动在地址栏打开：' + url;
      try { navigator.clipboard.writeText(url); } catch (e) { /* ignore */ }
    };
    try {
      chrome.tabs.create({ url: url }, function () {
        if (chrome.runtime.lastError) fallback();
      });
    } catch (e) {
      fallback();
    }
  }

  function toggleNow() {
    try {
      chrome.runtime.sendMessage({ type: 'BGP_TOGGLE' }, function () {
        if (chrome.runtime.lastError) return;
      });
    } catch (e) { /* ignore */ }
  }

  /* ---- 页面内开关快捷键的录制 ---- */
  var pageShortcutRecording = null;

  function modifierLabels(def) {
    var parts = [];
    if (def.ctrl) parts.push('Ctrl');
    if (def.alt) parts.push('Alt');
    if (def.shift) parts.push('Shift');
    if (def.meta) parts.push('Meta');
    return parts;
  }

  function keyLabelOf(event) {
    if (event.key === ' ') return '空格';
    if (event.key.length === 1) return event.key.toUpperCase();
    return event.key;
  }

  function stopPageShortcutRecording() {
    if (!pageShortcutRecording) return;
    document.removeEventListener('keydown', pageShortcutRecording.onKey, true);
    pageShortcutRecording = null;
    var btn = $('recordPageShortcut');
    if (btn) {
      btn.textContent = '录制';
      btn.classList.remove('recording');
    }
  }

  function startPageShortcutRecording() {
    stopPageShortcutRecording();

    var btn = $('recordPageShortcut');
    if (btn) {
      btn.textContent = '请按组合键…';
      btn.classList.add('recording');
    }

    var onKey = function (event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        stopPageShortcutRecording();
        return;
      }
      if (['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock'].indexOf(event.key) >= 0) return;

      event.preventDefault();
      event.stopPropagation();

      var def = {
        key: event.key,
        code: event.code || '',
        keyCode: Number(event.keyCode) || 0,
        alt: !!event.altKey,
        shift: !!event.shiftKey,
        ctrl: !!event.ctrlKey,
        meta: !!event.metaKey,
        label: ''
      };

      if (!def.alt && !def.ctrl && !def.meta) {
        if (btn) {
          btn.textContent = '需要 Ctrl/Alt/Meta';
          setTimeout(stopPageShortcutRecording, 1200);
        }
        return;
      }

      var modifiers = modifierLabels(def).join('+');
      def.label = (modifiers ? modifiers + '+' : '') + keyLabelOf(event);

      config.keyToggle.enabled = true;
      config.keyToggle.def = def;
      save(true);
      stopPageShortcutRecording();
      renderBasic();
    };

    document.addEventListener('keydown', onKey, true);
    pageShortcutRecording = { onKey: onKey };
  }

  /* ================================================================== *
   * 事件绑定
   * ================================================================== */
  function clampNumber(value, min, max, fallback) {
    var n = parseFloat(value);
    if (!isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function bindControls() {
    $('enabled').addEventListener('change', function () { config.enabled = this.checked; save(true); });
    $('hudEnabled').addEventListener('change', function () { config.hud.enabled = this.checked; save(true); });
    $('hudStatus').addEventListener('change', function () { config.hud.showStatus = this.checked; save(true); });
    $('hudPosition').addEventListener('change', function () { config.hud.position = this.value; save(true); });
    $('dispatchTarget').addEventListener('change', function () { config.dispatchTarget = this.value; save(true); });

    $('gamepadIndex').addEventListener('change', function () {
      config.gamepadIndex = this.value === 'any' ? 'any' : clampNumber(this.value, 0, 15, 'any');
      if (config.gamepadIndex === 'any') this.value = 'any';
      save(true);
    });

    $('repeatEnabled').addEventListener('change', function () { config.holdRepeat.enabled = this.checked; save(true); });
    $('repeatDelay').addEventListener('input', function () {
      config.holdRepeat.delay = clampNumber(this.value, 40, 3000, 450);
      save();
    });
    $('repeatInterval').addEventListener('input', function () {
      config.holdRepeat.interval = clampNumber(this.value, 10, 500, 40);
      save();
    });
    $('turboSpeed').addEventListener('input', function () {
      config.turbo.speed = clampNumber(this.value, 1.05, 16, 3);
      save();
    });
    $('autoFallback').addEventListener('change', function () {
      config.turbo.autoFallback = this.checked;
      save(true);
    });
    $('autoScrollMapping').addEventListener('change', function () {
      uiPrefs.autoScrollMapping = this.checked;
      saveUiPrefs();
    });
    $('openShortcuts').addEventListener('click', openShortcutSettings);
    $('toggleNow').addEventListener('click', toggleNow);
    $('keyToggleEnabled').addEventListener('change', function () {
      config.keyToggle.enabled = this.checked;
      save(true);
    });
    $('recordPageShortcut').addEventListener('click', startPageShortcutRecording);
    $('deadzone').addEventListener('input', function () {
      config.deadzone = clampNumber(this.value, 0, 0.95, 0.35);
      $('deadzoneVal').textContent = Number(config.deadzone).toFixed(2);
      save();
    });

    $('resetMapping').addEventListener('click', resetMapping);
    $('virtualRefresh').addEventListener('click', findVirtualTarget);
    $('virtualRelease').addEventListener('click', function () {
      virtualPressed.clear();
      virtualPointerSource = null;
      syncVirtualTiles();
      pushVirtualState();
      stopVirtualKeepAliveIfIdle();
    });
    $('exportConfig').addEventListener('click', exportConfig);
    $('importConfigBtn').addEventListener('click', function () { $('importFile').click(); });
    $('importFile').addEventListener('change', function () {
      var file = this.files && this.files[0];
      if (file) importConfig(file);
      this.value = '';
    });
    $('resetAll').addEventListener('click', resetAll);

    chrome.storage.onChanged.addListener(function (changes, area) {
      if (area !== 'local' || !changes[D.STORAGE_KEY]) return;
      var incoming = changes[D.STORAGE_KEY].newValue;
      var json = JSON.stringify(incoming || {});
      if (json === lastSavedJson) return;
      lastSavedJson = json;
      config = M.normalizeConfig(incoming);
      renderAll();
    });
  }

  /* ================================================================== *
   * 渲染 & 启动
   * ================================================================== */
  function renderAll() {
    renderBasic();
    renderMapping();
    renderKeyBindings();
    stopRecording();
    gamepadSignature = null;
    syncVirtualTiles();
  }

  function init() {
    $('footerVersion').textContent = 'v' + manifestVersion();

    loadUiPrefs();
    monitorPadKeys = buildPadGraphic($('padGraphic'), false);
    buildAxes();
    buildVirtualPad();
    bindMonitorPadClicks();
    bindControls();
    loadToggleShortcut();

    storageGet([D.STORAGE_KEY]).then(function (items) {
      var stored = items[D.STORAGE_KEY];
      config = M.normalizeConfig(stored || null);
      // 首次使用 / 老版本配置迁移：规整结果与存储不一致时写回一次
      if (!stored || JSON.stringify(stored) !== JSON.stringify(config)) {
        lastSavedJson = '';
        persist();
      } else {
        lastSavedJson = JSON.stringify(config);
      }
      renderAll();

      findVirtualTarget();
      cancelAnimationFrame(monitorRaf);
      monitorRaf = requestAnimationFrame(monitorLoop);
    });
  }

  init();
})();
